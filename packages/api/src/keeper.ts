import {
  type DcaStatus,
  type PoincareDeployment,
  type SlicePreview,
  type TxRequest,
  buildCloseExpiredTx,
  buildExecuteSliceTx,
  dcaAbi,
  getOpenOrderIds,
  inputLeg,
  lensAbi,
  parseLeg,
  previewSlice,
  requireDca,
  safeErrorText,
  wethInUsdc,
  zeroForOneToSide,
} from "@poincaretrade/sdk";
import { TxRevertedError, sendTx } from "@poincaretrade/sdk";
import { type Hash, type PublicClient, type WalletClient, WaitForTransactionReceiptTimeoutError, parseGwei } from "viem";

/** Why the keeper itself (not the contract) held a slice this pass. */
export type KeeperHold = "price-guard" | "dust" | "gas-price" | "would-revert" | "pending-tx" | "halted";

export type KeeperRun = {
  keeper: string;
  checked: number;
  executed: { id: bigint; hash: Hash; amountIn: bigint; spreadBps: number }[];
  refunded: { id: bigint; hash: Hash }[];
  held: Partial<Record<DcaStatus | KeeperHold, number>>;
  errors: { id: bigint; error: string }[];
  /** Orders left for the next run because this one hit its cap. */
  deferred: number;
  /** The keeper's ETH left for gas, in wei. */
  gasBalance?: bigint;
  /** The pool's move against its recent median when the pass ran, in bps (undefined: not checked). */
  priceMoveBps?: number;
};

/** Defaults for the keeper's own safety checks; every one can be overridden per run. */
export const KEEPER_DEFAULTS = {
  maxTx: 20,
  /** Hold every slice while the pool sits this far (bps) from its recent median price. */
  maxPriceMoveBps: 150,
  /** Of those, at most this many refunds, so a swarm of expired orders cannot crowd out fills. */
  maxRefunds: 5,
  /** How far back (seconds) the recent reference prices are read. */
  priceLookbackSec: [15, 60, 120] as readonly number[],
  /** Send nothing while gas costs more than this. Base and Unichain sit well under 0.1 gwei. */
  maxFeeGwei: 0.1, // Base usually runs near 0.01 gwei: a spike above this waits for the next pass
  /** Stop starting work after this long: cron calls again every minute. */
  budgetMs: 40_000,
  /** Skip orders whose planned slice is worth less than this, in USDC. */
  minSliceUsdc: "1",
};

/**
 * One keeper pass over the open DCA orders. For each order it asks the CONTRACT whether the next
 * slice may fill (canExecute: schedule, spread cap, trend pause, limit price) and sends
 * executeSlice only when the answer is "ready"; expired orders get their budget refunded to their
 * owner. The keeper cannot do anything else: the contract enforces every rule again on chain.
 *
 * On top of the contract's rules the keeper adds three checks of its own, none of which can move
 * anyone's funds, only decide whether to send now:
 *
 * - Price guard. A slice's slippage bound is taken from a quote inside the same transaction, so it
 *   measures against whatever state the pool is in when the slice lands. If the pool has been
 *   pushed away from where it traded over the last couple of minutes, every slice waits for a
 *   later pass (catch-up orders make the missed slot up). Refunds are never held.
 * - Dust floor. Orders whose planned slice is worth less than `minSliceUsdc` are skipped, so a
 *   swarm of near-empty orders cannot make the keeper pay gas every minute.
 * - Largest first. Ready slices go first, from the largest down, then a few expired refunds, so
 *   the per-pass cap always spends itself on the orders that matter.
 * - Dry run. Every slice and refund is simulated (eth_call) just before it is sent, and one that would
 *   revert is skipped for this pass (`would-revert`) without spending gas or a slot of the cap.
 *   `canExecute` can read "ready" for a slice that cannot fill: a token that blacklists the
 *   order's recipient (USDC-style) reverts every transfer to it (battle test F-4). Such an order
 *   stays open until its owner cancels it or its deadline refunds it; the keeper keeps scanning.
 */
export async function runKeeper(opts: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  deployment: PoincareDeployment;
  /** Cap on transactions per pass (keeps one cron tick short). */
  maxTx?: number;
  maxPriceMoveBps?: number;
  priceLookbackBlocks?: readonly bigint[];
  maxFeeGwei?: number;
  /** Clock override for tests. */
  now?: () => number;
  /** USDC (a string or number), or base units (a bigint). */
  minSliceUsdc?: string | number | bigint;
}): Promise<KeeperRun> {
  const { publicClient, walletClient, deployment } = opts;
  const maxTx = Math.min(Math.max(1, Math.floor(opts.maxTx ?? KEEPER_DEFAULTS.maxTx)), 50);
  const maxMove = opts.maxPriceMoveBps ?? KEEPER_DEFAULTS.maxPriceMoveBps;
  const lookback = opts.priceLookbackBlocks ?? lookbackBlocks(deployment);
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const outOfTime = () => now() - startedAt > KEEPER_DEFAULTS.budgetMs;
  const minSlice = parseLeg(deployment, "usdc", opts.minSliceUsdc ?? KEEPER_DEFAULTS.minSliceUsdc);
  const account = walletClient.account;
  if (!account) throw new Error("keeper wallet has no account");
  const dca = requireDca(deployment);
  const allowed = await publicClient.readContract({ address: dca, abi: dcaAbi, functionName: "isKeeper", args: [account.address] });
  if (!allowed) throw new Error(`${account.address} is not an allowlisted keeper on ${dca}`);

  const run: KeeperRun = { keeper: account.address, checked: 0, executed: [], refunded: [], held: {}, errors: [], deferred: 0 };
  const hold = (k: DcaStatus | KeeperHold) => (run.held[k] = (run.held[k] ?? 0) + 1);

  // 1. Ask the contract about every open order.
  const ids = await getOpenOrderIds(publicClient, deployment);
  const expired: bigint[] = [];
  type Ready = Pick<SlicePreview, "amountIn" | "spreadBps" | "minOut"> & { id: bigint };
  const ready: Ready[] = [];
  // Start somewhere else each minute: if there are too many orders for one pass, all get a turn.
  const start = ids.length > SCAN_PAGE ? (Math.floor(startedAt / 60_000) * SCAN_PAGE) % ids.length : 0;
  const queue = [...ids.slice(start), ...ids.slice(0, start)];
  for (let i = 0; i < queue.length; i += SCAN_PAGE) {
    if (now() - startedAt > KEEPER_DEFAULTS.budgetMs / 2) {
      run.deferred += queue.length - i;
      break;
    }
    await Promise.all(queue.slice(i, i + SCAN_PAGE).map(async (id) => {
      run.checked++;
      try {
        const p = await previewSlice(publicClient, deployment, id);
        if (p.status === "expired") expired.push(id);
        else if (p.status === "ready") ready.push({ id, amountIn: p.amountIn, spreadBps: p.spreadBps, minOut: p.minOut });
        else hold(p.status);
      } catch (e) {
        run.errors.push({ id, error: safeErrorText(e) });
      }
    }));
  }

  // 2. Keeper-side checks on the ready slices: price guard, dust floor, size order.
  let fill: (Ready & { usdc: bigint })[] = [];
  if (ready.length > 0) {
    let mid: bigint | undefined;
    try {
      const g = await priceGuard(publicClient, deployment, lookback);
      mid = g.mid;
      run.priceMoveBps = g.moveBps;
      if (g.moveBps > maxMove) for (let i = 0; i < ready.length; i++) hold("price-guard");
    } catch (e) {
      // Fail closed: without a reference price there is no way to tell a pushed pool from a calm one.
      for (const r of ready) run.errors.push({ id: r.id, error: `price guard unavailable: ${safeErrorText(e)}` });
    }
    if (mid !== undefined && (run.priceMoveBps ?? Infinity) <= maxMove) {
      const at = mid;
      await Promise.all(ready.map(async (r) => {
        try {
          const usdc = await plannedSliceUsdc(publicClient, deployment, r.id, at);
          if (usdc < minSlice) hold("dust");
          else fill.push({ ...r, usdc });
        } catch (e) {
          run.errors.push({ id: r.id, error: safeErrorText(e) });
        }
      }));
      fill = fill.sort((a, b) => (a.usdc === b.usdc ? 0 : a.usdc > b.usdc ? -1 : 1));
    }
  }

  // 3. Send: slices largest first, then refunds, each dry-run first. Money only moves by the
  // contract's rules, so stopping early at the cap, the clock or a gas spike just waits a minute.
  const cap = parseGwei((opts.maxFeeGwei ?? KEEPER_DEFAULTS.maxFeeGwei).toFixed(9));
  const est = await publicClient.estimateFeesPerGas();
  const tooDear = est.maxFeePerGas > cap;
  // never let the wallet re-estimate at send time: sign at most `cap`
  const fees = { maxFeePerGas: cap, maxPriorityFeePerGas: est.maxPriorityFeePerGas < cap ? est.maxPriorityFeePerGas : cap };
  // an unconfirmed tx of ours (stuck, or another pass still running): send nothing behind it
  const [latestNonce, pendingNonce] = await Promise.all([
    publicClient.getTransactionCount({ address: account.address, blockTag: "latest" }),
    publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
  ]);
  let blocked = pendingNonce > latestNonce, reverts = 0;
  let sent = 0, refunds = 0;
  const attempt = async (id: bigint, tx: TxRequest): Promise<Hash | undefined> => {
    if (tooDear) return void hold("gas-price");
    if (blocked) return void hold("pending-tx");
    if (reverts >= 3) return void hold("halted");
    if (sent >= maxTx || outOfTime()) return void run.deferred++;
    try {
      await publicClient.call({ account, to: tx.to, data: tx.data });
    } catch {
      return void hold("would-revert"); // F-4: e.g. a recipient the token blacklists; skip it, keep scanning
    }
    sent++;
    try {
      const left = KEEPER_DEFAULTS.budgetMs - (now() - startedAt);
      return (await sendTx(walletClient, publicClient, tx, { fees, timeoutMs: Math.max(2_000, Math.min(20_000, left)) })).transactionHash;
    } catch (e) {
      if (e instanceof WaitForTransactionReceiptTimeoutError) blocked = true;
      if (e instanceof TxRevertedError) reverts++;
      run.errors.push({ id, error: safeErrorText(e) });
    }
  };
  for (const f of fill) {
    // `minOut` was read before the price guard passed: a push after that makes the fill revert
    const hash = await attempt(f.id, buildExecuteSliceTx(deployment, f.id, f.minOut));
    if (hash) run.executed.push({ id: f.id, hash, amountIn: f.amountIn, spreadBps: f.spreadBps });
  }
  for (const id of expired) {
    if (refunds >= KEEPER_DEFAULTS.maxRefunds) {
      run.deferred++;
      continue;
    }
    const hash = await attempt(id, buildCloseExpiredTx(deployment, id));
    if (hash) {
      refunds++;
      run.refunded.push({ id, hash });
    }
  }
  run.gasBalance = await publicClient.getBalance({ address: account.address });
  return run;
}

/** Orders previewed together (one multicall). */
const SCAN_PAGE = 50;

const lookbackBlocks = (dep: PoincareDeployment): bigint[] => KEEPER_DEFAULTS.priceLookbackSec.map((s) => BigInt(Math.round((s * 1000) / dep.blockMs)));

/**
 * The pool's executable mid now, and how far (bps) it sits from the median of its mids a few
 * blocks back. A pool pushed just before a slice shows up here; ordinary drift over two minutes
 * stays well inside the default 1.5%.
 */
export async function priceGuard(
  client: PublicClient,
  dep: PoincareDeployment,
  lookback: readonly bigint[] = lookbackBlocks(dep),
): Promise<{ mid: bigint; reference: bigint; moveBps: number }> {
  const head = await client.getBlockNumber();
  const read = (blockNumber?: bigint) =>
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "midPriceWad", blockNumber }) as Promise<bigint>;
  const mid = await read();
  const past = await Promise.all(lookback.filter((b) => head > b).map((b) => read(head - b)));
  if (mid === 0n || past.length === 0) throw new Error("no reference price");
  const sorted = [...past].sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
  const reference = sorted[Math.floor(sorted.length / 2)];
  if (reference === 0n) throw new Error("no reference price");
  const diff = mid > reference ? mid - reference : reference - mid;
  return { mid, reference, moveBps: Number((diff * 10_000n) / reference) };
}

/** USDC value (base units) of one planned slice (the current schedule's even share) at the hook's price `mid`. */
async function plannedSliceUsdc(client: PublicClient, dep: PoincareDeployment, id: bigint, mid: bigint): Promise<bigint> {
  const o = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "getOrder", args: [id] });
  const share = BigInt(o.scheduleBudget) / BigInt(o.slices === 0 ? 1 : o.slices);
  return inputLeg(zeroForOneToSide(dep, o.zeroForOne)) === "usdc" ? share : wethInUsdc(dep, share, mid);
}
