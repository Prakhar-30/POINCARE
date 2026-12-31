import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DCA_STATUS_TEXT,
  type DcaOrder,
  type DcaOrderInput,
  type PoincareClient,
  type PoincareDeployment,
  type Regime,
  type RegimeEvent,
  type TxRequest,
  buildOrderParams,
  diffRegime,
  minPriceWadToLimit,
  orderIdFromReceipt,
  planSliceQuoted,
  progressOf,
  spentOf,
  LEG_SYMBOL,
  SHARE_DECIMALS,
  describeLeg,
  formatAmount,
  formatLeg,
  inputLeg,
  outputLeg,
  MAX_SWAP_SLIPPAGE_BPS,
  trendOnsets,
  wadToBpsUp,
  withReferencePrice,
} from "@poincaretrade/sdk";
import { getAddress, type Address, type TransactionReceipt } from "viem";
import { z } from "zod";
import { describeRegime, fail, ok as result } from "./format.js";
import { registerPrompts } from "./prompts.js";

/** The user's own key, if they configured one. Without it every write tool returns unsigned txs. */
export type Signer = {
  address: Address;
  send: (tx: TxRequest) => Promise<TransactionReceipt>;
  /** Largest order this key may open or re-plan, in USDC value. */
  maxOrderUsdc?: number;
  /** Largest sell in WETH, checked without any price read. */
  maxOrderWeth?: number;
};

/** The most an order sent from the configured key may give up per fill (spread or slippage). */
const MAX_SENT_BPS = 1_000;
/** The furthest an explicit limit on a sent order may sit from the current price (fraction). */
const MAX_LIMIT_DISTANCE = 0.25;
const CONFIRM_TTL_SEC = 600;

export type ServerOptions = {
  poincare: PoincareClient;
  signer?: Signer;
  /** Clock override for tests. */
  now?: () => number;
};

const side = z.enum(["buy", "sell"]).describe("buy = pay USDC for WETH; sell = pay WETH for USDC");
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "an 0x address");
const orderId = z.union([z.number().int().positive(), z.string().regex(/^\d+$/)]).describe("DCA order id");
const sendFlag = z
  .boolean()
  .optional()
  .describe("Broadcast with the key configured in POINCARE_PRIVATE_KEY. Omit or false to get unsigned transactions instead.");

const confirmCode = z
  .string()
  .optional()
  .describe("With send=true: the confirmCode an identical call without it returned. Show the user that preview and get their yes first.");

const orderShape = {
  side,
  amount: z.string().regex(/^\d+(\.\d+)?$/).describe("Total budget in the input token (USDC to buy, WETH to sell), e.g. \"1000\""),
  slices: z.number().int().min(1).max(10_000).describe("Number of fills"),
  intervalSec: z.number().int().min(60).describe("Seconds between fills (>= 60)"),
  startTime: z.number().int().optional().describe("Unix seconds; omit to start immediately"),
  deadline: z.number().int().optional().describe("Unix seconds; default one spare interval after the last planned fill"),
  maxSpreadBps: z.number().int().min(0).max(10_000).optional().describe("Skip a fill while the trend spread on this side exceeds this (bps). 0 = never pay the spread. Default 100; 10000 = no cap (then only the limit price bounds a fill against a pool pushed in an earlier block)"),
  pauseOnTrend: z.boolean().optional().describe("Hold fills while a trend runs with this side (the side the pool charges); resume when it ends. Default false"),
  catchUp: z.boolean().optional().describe("Grow later fills to make up skipped ones, so the order completes by the deadline. Default true"),
  maxSlippageBps: z.number().int().min(0).max(10_000).optional().describe("Max shortfall (bps) vs a move earlier in the same block and vs the current mid. Default 50. Does not bound a move made in an earlier block: the limit price and the spread cap do"),
  limitPrice: z
    .union([z.string().regex(/^\d+(\.\d+)?$/), z.literal("none")])
    .optional()
    .describe("USDC per WETH: the most a buy pays / the least a sell accepts. Default: 10% from the current price. \"none\" for no limit"),
  recipient: address.optional().describe("Receives every fill; default the owner"),
};

type OrderArgs = { [K in keyof typeof orderShape]: z.infer<(typeof orderShape)[K]> };

function toInput(a: OrderArgs): DcaOrderInput {
  return {
    side: a.side,
    amount: a.amount,
    slices: a.slices,
    interval: a.intervalSec,
    startTime: a.startTime,
    deadline: a.deadline,
    maxSpreadBps: a.maxSpreadBps,
    pauseOnTrend: a.pauseOnTrend,
    catchUp: a.catchUp,
    maxSlippageBps: a.maxSlippageBps,
    limitPrice: a.limitPrice === "none" ? null : a.limitPrice,
    recipient: a.recipient as Address | undefined,
  };
}

/** What the signer should read before opening this order. */
function orderWarnings(owner: Address, a: OrderArgs): string[] {
  const w: string[] = [];
  if (a.recipient && getAddress(a.recipient) !== owner) w.push(`Every fill goes to ${getAddress(a.recipient)}, not to the owner ${owner}. Only sign if you meant that.`);
  if (a.limitPrice === "none") w.push("This order has no price limit: fills follow the pool price wherever it goes.");
  return w;
}

function orderView(dep: PoincareDeployment, o: DcaOrder) {
  const input = (v: bigint) => describeLeg(dep, inputLeg(o.side), v);
  return {
    ...o,
    tokenIn: LEG_SYMBOL[inputLeg(o.side)],
    tokenOut: LEG_SYMBOL[outputLeg(o.side)],
    amountInFormatted: input(o.amountIn),
    remainingFormatted: input(o.remaining),
    amountOutFormatted: describeLeg(dep, outputLeg(o.side), o.amountOut),
    spentFormatted: input(spentOf(o)),
    refundedFormatted: input(o.refunded),
    progress: progressOf(o),
    limitPrice: minPriceWadToLimit(dep, o.side, o.minPriceWad),
    startsAt: new Date(Number(o.startTime) * 1000).toISOString(),
    deadlineAt: new Date(Number(o.deadline) * 1000).toISOString(),
  };
}

export function createServer(opts: ServerOptions): McpServer {
  const { poincare, signer } = opts;
  const dep = poincare.deployment;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const server = new McpServer(
    { name: "poincare", version: "0.2.0" },
    { instructions: `Connected to ${dep.name} (chain ${dep.chainId}): ${dep.testnet ? "test tokens with no value" : "real funds"}. Say which network you are on when you give prices or build transactions.` },
  );
  /** Every answer names its network, so a testnet price is never passed on as a mainnet one. */
  const ok = (data: Record<string, unknown>) => result({ network: dep.name, chainId: dep.chainId, ...data });
  registerPrompts(server);
  // an argument no tool knows (a misspelt "limit") is refused, never dropped in silence
  const registerTool = server.registerTool.bind(server) as (name: string, config: { inputSchema?: z.ZodRawShape }, run: never) => unknown;
  server.registerTool = ((name: string, config: { inputSchema?: z.ZodRawShape }, handler: never) =>
    registerTool(name, { ...config, inputSchema: z.strictObject(config.inputSchema ?? {}) as never }, handler)) as typeof server.registerTool;

  type RunResult =
    | { sent: false; transactions: TxRequest[]; note: string }
    | { sent: true; transactions: { hash: string; block: bigint; status: string }[]; receipts: TransactionReceipt[] };

  const run = async (txs: TxRequest[], send: boolean | undefined): Promise<RunResult> => {
    if (!send) return { sent: false, transactions: txs, note: "Unsigned. Sign and send these in order from the owner's wallet." };
    if (!signer) throw new Error("send=true needs POINCARE_PRIVATE_KEY in the MCP server's environment");
    const receipts: TransactionReceipt[] = [];
    for (const tx of txs) receipts.push(await signer.send(tx));
    return { sent: true, transactions: receipts.map((r) => ({ hash: r.transactionHash, block: r.blockNumber, status: r.status })), receipts };
  };

  /**
   * Sending an order from the user's key takes two identical calls: the first returns a one-use
   * code with what would happen, the second repeats it with the code and gets back the very
   * transactions that were previewed, whatever the price has done since. A changed argument, or a
   * single call slipped in by text the agent read, sends nothing.
   */
  const pending = new Map<string, { args: string; expires: number; txs: TxRequest[] }>();
  const confirmed = async (tool: string, { confirm, ...args }: { confirm?: string } & Record<string, unknown>, build: () => Promise<TxRequest[]>): Promise<{ confirmCode?: string; txs: TxRequest[] }> => {
    const key = JSON.stringify([tool, Object.entries(args).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))]);
    const hit = confirm === undefined ? undefined : pending.get(confirm);
    if (hit) pending.delete(confirm!);
    if (hit && hit.args === key && hit.expires >= now()) return { txs: hit.txs };
    if (confirm !== undefined) throw new Error("this confirmCode is unknown, used, expired, or belongs to different arguments: preview again without it");
    const txs = await build();
    const confirmCode = crypto.randomUUID().slice(0, 8);
    pending.set(confirmCode, { args: key, expires: now() + CONFIRM_TTL_SEC, txs });
    return { confirmCode, txs };
  };

  /** What an order sent from the configured key may never do, whoever asks. */
  const checkSendable = async (o: { side: "buy" | "sell"; budget: string | bigint; recipient?: string; limitPrice?: string; maxSpreadBps?: number; maxSlippageBps?: number }) => {
    if (!signer) throw new Error("send=true needs POINCARE_PRIVATE_KEY in the MCP server's environment");
    if (o.recipient && getAddress(o.recipient) !== getAddress(signer.address)) throw new Error("send=true only pays the configured key's own address: leave `recipient` out, or sign the unsigned transactions yourself");
    if (o.limitPrice === "none") throw new Error("send=true needs a price limit: omit limitPrice for the default, or set one");
    if ((o.maxSpreadBps ?? 0) > MAX_SENT_BPS || (o.maxSlippageBps ?? 0) > MAX_SENT_BPS) throw new Error(`send=true allows at most ${MAX_SENT_BPS} bps of spread and slippage`);
    const units = Number(typeof o.budget === "bigint" ? formatLeg(dep, inputLeg(o.side), o.budget) : o.budget);
    if (o.side === "sell" && signer.maxOrderWeth !== undefined && !(units <= signer.maxOrderWeth)) throw new Error(`this order sells ${units} WETH, over the ${signer.maxOrderWeth} WETH cap set in POINCARE_MAX_ORDER_WETH`);
    if (o.limitPrice !== undefined) {
      // a limit far from the market is no limit: 1e-18 USDC per WETH would let a sell fill at any price
      const mid = (await poincare.regime()).price, lim = Number(o.limitPrice);
      const off = o.side === "buy" ? lim / mid - 1 : 1 - lim / mid;
      if (!(off <= MAX_LIMIT_DISTANCE)) throw new Error(`send=true needs a limit within ${MAX_LIMIT_DISTANCE * 100}% of the current price (${mid.toFixed(2)} USDC per WETH)`);
    }
    if (signer.maxOrderUsdc === undefined) return;
    const usdc = o.side === "buy" ? units : units * (await poincare.regime()).price;
    if (!(usdc <= signer.maxOrderUsdc)) throw new Error(`this order is worth about ${usdc.toFixed(2)} USDC, over the ${signer.maxOrderUsdc} USDC cap set in POINCARE_MAX_ORDER_USDC`);
  };

  const ownerOf = (given?: string): Address => {
    if (given) return getAddress(given);
    if (signer) return signer.address;
    throw new Error("pass `owner` (no signing key is configured)");
  };

  // ---------------------------------------------------------------- regime

  server.registerTool(
    "get_regime",
    {
      title: "Current trend regime",
      description:
        "What the next swap on the Poincaré WETH/USDC pool sees this block: the confirmed trend (CUSUM, data-dependent), evidence toward the threshold, which side pays the trend spread and how much, base fee and mid price. Market orientation: USDC per WETH.",
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        const r = await poincare.regime();
        return ok({ summary: describeRegime(r), regime: r });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "get_regime_history",
    {
      title: "Trend history",
      description: "The hook's own detector samples over recent blocks, with where trends started, ended or flipped.",
      inputSchema: { blocks: z.number().int().min(100).max(20_000).optional().describe("How many recent blocks to scan (default 3000)") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ blocks }) => {
      try {
        const head = await poincare.publicClient.getBlockNumber();
        let span = BigInt(blocks ?? 3000);
        let samples = await poincare.history(head > span ? head - span : 0n, head);
        // The hook samples only on swaps. With the default window, a quiet pool is looked at once
        // more over the widest window; an explicit `blocks` is always honoured as asked.
        let widened = false;
        if (samples.length === 0 && blocks === undefined) {
          widened = true;
          span = 20_000n;
          samples = await poincare.history(head > span ? head - span : 0n, head);
        }
        const fromBlock = head > span ? head - span : 0n;
        return ok({
          fromBlock,
          toBlock: head,
          sampleCount: samples.length,
          onsets: trendOnsets(samples),
          latest: samples.slice(-10),
          ...(widened ? { widened: "No samples in the default window, so the full 20,000 blocks were scanned." } : {}),
          ...(samples.length === 0
            ? { note: `No swaps in the last ${span} blocks, so the detector recorded no samples (it samples only when someone trades). Call get_regime for the current state.` }
            : {}),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "wait_for_regime_change",
    {
      title: "Wait for a trend onset",
      description:
        "Block until the regime changes (trend started/ended/flipped, evidence building, spread engaged/released) or the timeout passes. Use it to react to the onset of a trend instead of polling.",
      inputSchema: {
        timeoutSec: z.number().int().min(5).max(300).optional().describe("Give up after this many seconds (default 60)"),
        events: z
          .array(z.enum(["trend-started", "trend-ended", "trend-flipped", "evidence-building", "spread-engaged", "spread-released"]))
          .optional()
          .describe("Only return on these event types (default: any)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ timeoutSec, events }) => {
      try {
        let prev: Regime = await poincare.regime();
        const deadline = Date.now() + (timeoutSec ?? 60) * 1000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2_000));
          const next = await poincare.regime();
          const hit = diffRegime(prev, next).filter((e: RegimeEvent) => !events || events.includes(e.type));
          prev = next;
          if (hit.length) return ok({ changed: true, events: hit, summary: describeRegime(next), regime: next });
        }
        return ok({ changed: false, summary: describeRegime(prev), regime: prev });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "quote",
    {
      title: "Quote a swap",
      description: "Exact-input quote from the pool's Lens (matches router execution in the same block to the wei), with the spread and fee this side pays.",
      inputSchema: { side, amount: z.string().regex(/^\d+(\.\d+)?$/).describe("Input amount: USDC to buy, WETH to sell") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ side: s, amount }) => {
      try {
        const q = await poincare.quote(s, amount);
        return ok({ ...q, amountOutFormatted: describeLeg(dep, outputLeg(s), q.amountOut) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "swap_build",
    {
      title: "Build a swap (unsigned)",
      description:
        "Plan an exact-input swap on the Poincaré pool and return UNSIGNED transactions for the owner's own wallet: an exact-amount approve (only if the allowance is short, never unlimited), then the router swap with a minimum-received floor from the Lens quote. Never sends, even if a key is configured. Leave `recipient` unset unless the user explicitly asked to send the output to another address.",
      inputSchema: {
        owner: address.describe("The wallet that will sign and pay"),
        side,
        amount: z.string().regex(/^\d+(\.\d+)?$/).describe("Input amount: USDC to buy, WETH to sell"),
        slippageBps: z.number().int().min(0).max(MAX_SWAP_SLIPPAGE_BPS).optional().describe("Max shortfall vs the quote in bps (default 50, max 1000)"),
        recipient: address.optional().describe("Receives the output; defaults to the owner. Only set when the user explicitly asks."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ owner, side: s, amount, slippageBps, recipient }) => {
      try {
        const p = await poincare.swap.plan(getAddress(owner), s, amount, { slippageBps, recipient: recipient as Address | undefined, now: now() });
        return ok({
          sent: false,
          summary: `Pay ${describeLeg(dep, inputLeg(s), p.amountIn)}, receive about ${describeLeg(dep, outputLeg(s), p.quote.amountOut)} (at least ${describeLeg(dep, outputLeg(s), p.minOut)}). Trend spread on this side: ${(p.quote.spread * 100).toFixed(2)}%, fee ${(p.quote.fee * 100).toFixed(2)}%.`,
          warnings: p.warnings,
          plan: p,
          note: "Unsigned. Sign and send these in order from the owner's wallet before the deadline.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---------------------------------------------------------------- liquidity

  server.registerTool(
    "get_position",
    {
      title: "LP position",
      description: "An address's Poincaré LP shares, its share of the pool, what the shares redeem for right now (USDC and WETH), and their value at the pool's reserve price.",
      inputSchema: { owner: address.describe("The LP's address") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ owner }) => {
      try {
        const p = await poincare.lp.position(getAddress(owner));
        return ok({
          summary: p.shares === 0n
            ? "This address holds no Poincaré LP shares."
            : `${(p.sharePct * 100).toFixed(4)}% of the pool: redeems for ${describeLeg(dep, "usdc", p.usdc)} and ${describeLeg(dep, "weth", p.weth)}, about ${p.valueUsdc.toFixed(2)} USDC at ${p.price.toFixed(2)} USDC per WETH.`,
          position: p,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  const lpSlippage = z.number().int().min(0).max(MAX_SWAP_SLIPPAGE_BPS).optional().describe("Max shortfall on each side in bps (default 50, max 1000)");
  const decimal = z.string().regex(/^\d+(\.\d+)?$/);

  server.registerTool(
    "lp_add_build",
    {
      title: "Build a liquidity deposit (unsigned)",
      description:
        "Plan a deposit at the pool's current ratio and return UNSIGNED transactions: exact-amount approvals only where short (never unlimited), then addLiquidity with real minimums. Give exactly one side (usdc or weth); the other is sized from the reserves. Never sends. Moving capital is the user's decision: build only when they asked to add liquidity.",
      inputSchema: {
        owner: address.describe("The wallet that will sign and deposit"),
        usdc: decimal.optional().describe("USDC to deposit (the WETH side is sized for you)"),
        weth: decimal.optional().describe("WETH to deposit (the USDC side is sized for you)"),
        slippageBps: lpSlippage,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ owner, usdc, weth, slippageBps }) => {
      try {
        const p = await poincare.lp.planAdd(getAddress(owner), { usdc, weth }, { slippageBps, now: now() });
        return ok({
          sent: false,
          summary: `Deposit ${describeLeg(dep, "usdc", p.usdc)} and ${describeLeg(dep, "weth", p.weth)} (at least ${formatLeg(dep, "usdc", p.usdcMin)} and ${formatLeg(dep, "weth", p.wethMin)}), for about ${formatAmount(p.expectedShares, SHARE_DECIMALS)} LP shares.`,
          warnings: p.warnings,
          plan: p,
          note: "Unsigned. Sign and send these in order from the owner's wallet before the deadline.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "lp_remove_build",
    {
      title: "Build a liquidity withdrawal (unsigned)",
      description:
        "Plan a withdrawal of a percentage of the position (above 0, at most 100) or an exact share count, and return the UNSIGNED removeLiquidity transaction with minimums from the current reserves. Never sends. Moving capital is the user's decision: build only when they asked to withdraw.",
      inputSchema: {
        owner: address.describe("The LP's wallet, which will sign"),
        percent: z.number().gt(0).max(100).optional().describe("Share of the position to withdraw, above 0 and at most 100, e.g. 50 or 0.5"),
        shares: z.string().regex(/^\d+$/).optional().describe("Exact LP shares to burn, in base units (18 decimals)"),
        slippageBps: lpSlippage,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ owner, percent, shares, slippageBps }) => {
      try {
        const p = await poincare.lp.planRemove(getAddress(owner), { percent, shares: shares === undefined ? undefined : BigInt(shares) }, { slippageBps, now: now() });
        return ok({
          sent: false,
          summary: `Burn ${formatAmount(p.shares, SHARE_DECIMALS)} LP shares for about ${describeLeg(dep, "usdc", p.usdc)} and ${describeLeg(dep, "weth", p.weth)} (at least ${formatLeg(dep, "usdc", p.usdcMin)} and ${formatLeg(dep, "weth", p.wethMin)}).`,
          warnings: p.warnings,
          plan: p,
          note: "Unsigned. Sign and send it from the LP's wallet before the deadline.",
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  // ---------------------------------------------------------------- DCA

  server.registerTool(
    "dca_plan_order",
    {
      title: "Plan a spread-aware DCA order",
      description:
        "Validate a DCA order exactly as the contract will, show its schedule, and say what the first fill would do under the current regime. Sends nothing.",
      inputSchema: orderShape,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const t = now();
        const r = await poincare.regime();
        // F-3: no limit given -> the auto limit around the current price, as dca_create_order sets it
        const p = buildOrderParams(dep, { minSlice: dep.dcaMinSlice?.[inputLeg(args.side)], ...withReferencePrice(toInput(args as OrderArgs), r.price) }, t);
        const start = p.startTime === 0n ? BigInt(t) : p.startTime;
        const sideSpread = args.side === "buy" ? r.raw.spreadBuy : r.raw.spreadSell;
        const first = await planSliceQuoted(
          {
            id: 0n, owner: "0x0000000000000000000000000000000000000000", recipient: p.recipient, side: args.side,
            zeroForOne: p.zeroForOne, pauseOnTrend: p.pauseOnTrend, catchUp: p.catchUp, cancelled: false, paused: false,
            maxSpreadBps: p.maxSpreadBps, maxSlippageBps: p.maxSlippageBps, slices: p.slices, interval: p.interval,
            filled: 0, startTime: start, deadline: p.deadline, lastSlotPlusOne: 0n, amountIn: p.amountIn,
            remaining: p.amountIn, amountOut: 0n, minPriceWad: p.minPriceWad, scheduleBudget: p.amountIn, scheduleFilled: 0, refunded: 0n,
          },
          { now: BigInt(t), spreadBps: wadToBpsUp(sideSpread), trendWithSide: r.withTrendSide === args.side, fillFeeBps: dep.dcaFillFeeBps },
          async (amountIn) => (await poincare.quote(args.side, amountIn)).amountOut,
        );
        const schedule = Array.from({ length: Math.min(p.slices, 12) }, (_, i) => ({
          slice: i + 1,
          opensAt: new Date(Number(start + BigInt(i * p.interval)) * 1000).toISOString(),
        }));
        return ok({
          params: p,
          perSlice: describeLeg(dep, inputLeg(args.side), p.amountIn / BigInt(p.slices)),
          fillFee: `${(dep.dcaFillFeeBps ?? 0) / 100}% of each fill, taken from its input; nothing on what is refunded`,
          schedule,
          deadlineAt: new Date(Number(p.deadline) * 1000).toISOString(),
          firstFillNow: {
            status: first.status,
            meaning: DCA_STATUS_TEXT[first.status],
            ...(first.quoteError ? { quoteError: `Could not quote the first slice, so the limit and slippage were not checked: ${first.quoteError}` } : {}),
          },
          regime: describeRegime(r),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "dca_create_order",
    {
      title: "Create a DCA order",
      description:
        "Escrow the budget in the PoincareDCA contract and open the order. Returns the unsigned approve + create transactions. With send=true and a configured key, the first call returns a preview and a confirmCode; show it to the user, and only on their yes repeat the call with that code.",
      inputSchema: { ...orderShape, owner: address.optional().describe("Order owner; defaults to the configured key's address"), send: sendFlag, confirm: confirmCode },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async (args) => {
      try {
        const from = ownerOf(args.owner);
        if (args.send && signer && from.toLowerCase() !== signer.address.toLowerCase()) {
          throw new Error("send=true creates the order from the configured key; `owner` must be that address");
        }
        const order = args as unknown as OrderArgs;
        const warnings = orderWarnings(from, order);
        if (args.send) await checkSendable({ ...order, budget: order.amount });
        let limitPrice: number | null | undefined; // the limit these transactions carry, the automatic one included
        const build = async () => {
          const input = order.limitPrice === undefined ? withReferencePrice(toInput(order), (await poincare.regime()).price) : toInput(order);
          limitPrice = minPriceWadToLimit(dep, order.side, buildOrderParams(dep, input, now()).minPriceWad);
          return poincare.dca.build.create(from, input);
        };
        const { txs, confirmCode } = args.send ? await confirmed("dca_create_order", args, build) : { txs: await build(), confirmCode: undefined };
        if (confirmCode) return ok({ sent: false, owner: from, confirmCode, limitPrice, warnings, transactions: txs, note: "Nothing was sent. Show this to the user, the limit price (USDC per WETH) included; on their yes, repeat the call with confirm set to confirmCode. Exactly these transactions are then sent." });
        const res = await run(txs, args.send);
        if (res.sent) {
          const id = orderIdFromReceipt(poincare.deployment, res.receipts[res.receipts.length - 1]);
          return ok({ sent: true, orderId: id, transactions: res.transactions });
        }
        return ok({ owner: from, recipient: args.recipient ?? from, limitPrice, warnings, ...res });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "dca_get_order",
    {
      title: "Get a DCA order",
      description: "An order's state and progress, plus the contract's own verdict on its next fill.",
      inputSchema: { id: orderId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ id }) => {
      try {
        const o = await poincare.dca.order(BigInt(id));
        if (!o) return fail(new Error(`no DCA order #${id}`));
        const next = await poincare.dca.preview(BigInt(id));
        return ok({ order: orderView(dep, o), nextFill: { ...next, meaning: DCA_STATUS_TEXT[next.status] } });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "dca_list_orders",
    {
      title: "List DCA orders",
      description: "Every DCA order an address has opened, newest last, with each one's next-fill status.",
      inputSchema: { owner: address.optional().describe("Defaults to the configured key's address") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ owner }) => {
      try {
        const orders = await poincare.dca.ordersOf(ownerOf(owner));
        const views = await Promise.all(
          orders.slice(-50).map(async (o) => {
            const next = await poincare.dca.preview(o.id);
            return { ...orderView(dep, o), nextFill: next.status };
          }),
        );
        return ok({ count: orders.length, orders: views });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "dca_preview_slice",
    {
      title: "Can the next fill run now?",
      description: "PoincareDCA.canExecute: the next fill's size, quote, floor, the spread this block, and why it would be held if it would.",
      inputSchema: { id: orderId },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ id }) => {
      try {
        const p = await poincare.dca.preview(BigInt(id));
        return ok({ ...p, meaning: DCA_STATUS_TEXT[p.status] });
      } catch (e) {
        return fail(e);
      }
    },
  );

  const orderAction = (
    name: string,
    title: string,
    description: string,
    build: (id: bigint) => TxRequest,
    destructive: boolean,
    precheck?: (id: bigint, send: boolean) => Promise<void>,
  ) =>
    server.registerTool(
      name,
      { title, description, inputSchema: { id: orderId, send: sendFlag }, annotations: { readOnlyHint: false, destructiveHint: destructive, openWorldHint: true } },
      async ({ id, send }) => {
        try {
          const n = BigInt(id);
          if (precheck) await precheck(n, Boolean(send));
          const res = await run([build(n)], send);
          return ok({ orderId: n, sent: res.sent, transactions: res.transactions, ...(res.sent ? {} : { note: res.note }) });
        } catch (e) {
          return fail(e);
        }
      },
    );

  orderAction(
    "dca_execute_slice",
    "Fill the next slice now",
    "Fill the current slot's slice of your own order (keepers do this automatically; the owner may too). Checks the contract's verdict first and refuses if the fill would be held.",
    (id) => poincare.dca.build.execute(id),
    false,
    async (id) => {
      const p = await poincare.dca.preview(id);
      if (p.status !== "ready") throw new Error(`not fillable now: ${p.status}. ${DCA_STATUS_TEXT[p.status]}`);
    },
  );
  /** An open order; when sending an owner-only action, it must belong to the configured key. */
  const openOrder = async (id: bigint) => {
    const o = await poincare.dca.order(id);
    if (!o) throw new Error(`no DCA order #${id}`);
    if (o.cancelled || o.remaining === 0n) throw new Error(`DCA order #${id} is closed`);
    return o;
  };
  const ownedOpen = async (id: bigint, send: boolean) => {
    const o = await openOrder(id);
    if (send && signer && o.owner.toLowerCase() !== signer.address.toLowerCase()) {
      throw new Error(`DCA order #${id} belongs to ${o.owner}, not the configured key`);
    }
    return o;
  };

  orderAction(
    "dca_cancel_order",
    "Cancel a DCA order",
    "Cancel your order and refund its unfilled budget. Only the owner can.",
    (id) => poincare.dca.build.cancel(id),
    true,
    async (id, send) => void (await ownedOpen(id, send)),
  );
  orderAction(
    "dca_close_expired",
    "Refund an expired order",
    "After the deadline, return an order's unfilled budget to its owner. Anyone may send this; the refund always goes to the owner.",
    (id) => poincare.dca.build.closeExpired(id),
    false,
    async (id) => {
      if (BigInt(now()) <= (await openOrder(id)).deadline) throw new Error(`DCA order #${id} has not expired yet`);
    },
  );

  orderAction(
    "dca_pause_order",
    "Pause a DCA order",
    "Hold your order: no buy fills until you resume it. It can still be cancelled, and with catch-up the buys it misses are made up after resuming. Owner only.",
    (id) => poincare.dca.build.pause(id),
    false,
    async (id, send) => {
      if ((await ownedOpen(id, send)).paused) throw new Error(`DCA order #${id} is already paused`);
    },
  );
  orderAction(
    "dca_resume_order",
    "Resume a DCA order",
    "Let a paused order fill again. Owner only.",
    (id) => poincare.dca.build.resume(id),
    false,
    async (id, send) => {
      if (!(await ownedOpen(id, send)).paused) throw new Error(`DCA order #${id} is not paused`);
    },
  );

  server.registerTool(
    "dca_edit_order",
    {
      title: "Edit a DCA order",
      description:
        "Re-plan an open order's REMAINING budget from now: a new number of buys and interval, and optionally new protection, slippage, limit and end time. Side, recipient and budget cannot change; a paused order stays paused. Validates like the contract. Owner only.",
      inputSchema: {
        id: orderId,
        slices: z.number().int().min(1).max(10_000).optional().describe("Buys to spread the remaining budget over"),
        intervalSec: z.number().int().min(60).optional().describe("Seconds between buys"),
        durationSec: z.number().int().min(60).optional().describe("Alternative end: the new schedule's window in seconds"),
        deadline: z.number().int().optional().describe("Unix seconds; default one spare interval after the last new buy"),
        maxSpreadBps: z.number().int().min(0).max(10_000).optional(),
        pauseOnTrend: z.boolean().optional(),
        catchUp: z.boolean().optional(),
        maxSlippageBps: z.number().int().min(0).max(10_000).optional(),
        limitPrice: z.union([z.string().regex(/^\d+(\.\d+)?$/), z.literal("none")]).optional().describe("USDC per WETH, or \"none\" to remove the limit"),
        send: sendFlag,
        confirm: confirmCode,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      try {
        const id = BigInt(a.id);
        const o = await ownedOpen(id, Boolean(a.send));
        if (a.send) await checkSendable({ side: o.side, budget: o.remaining, ...a });
        const build = async () => [await poincare.dca.build.edit(id, {
          slices: a.slices,
          interval: a.intervalSec,
          duration: a.durationSec,
          deadline: a.deadline,
          maxSpreadBps: a.maxSpreadBps,
          pauseOnTrend: a.pauseOnTrend,
          catchUp: a.catchUp,
          maxSlippageBps: a.maxSlippageBps,
          limitPrice: a.limitPrice === "none" ? null : a.limitPrice,
        })];
        const { txs, confirmCode } = a.send ? await confirmed("dca_edit_order", a, build) : { txs: await build(), confirmCode: undefined };
        if (confirmCode) return ok({ orderId: id, sent: false, confirmCode, transactions: txs, note: "Nothing was sent. Show this to the user; on their yes, repeat the call with confirm set to confirmCode." });
        const res = await run(txs, a.send);
        return ok({ orderId: id, sent: res.sent, transactions: res.transactions, ...(res.sent ? {} : { note: res.note }) });
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}
