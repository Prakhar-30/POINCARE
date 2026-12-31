import { encodeFunctionData, getAddress, isAddress, maxUint256, zeroAddress, type Address, type PublicClient } from "viem";
import { erc20Abi } from "./abi/erc20.js";
import { hookAbi } from "./abi/hook.js";
import { lensAbi } from "./abi/lens.js";
import { routerAbi } from "./abi/router.js";
import type { TxRequest } from "./dcaClient.js";
import type { PoincareDeployment } from "./deployments.js";
import { type Quote, quoteExactInput } from "./quote.js";
import { LEG_SYMBOL, type PoolTokens, type Side, inputLeg, outputLeg, sideToZeroForOne, marketPrice } from "./pool.js";
import { BPS } from "./units.js";

/** Explicit gas limits: testnet eth_estimateGas mis-simulates calls that run through the hook. */
export const SWAP_GAS = { approve: 80_000n, swap: 3_000_000n } as const;

/** The most the pool can charge a side, whatever a quote claims. */
const MAX_SPREAD = 0.05, MAX_FEE = 0.003;

/** Slippage above this is refused: past 10% a "swap" is more likely a mistake than a trade. */
export const MAX_SWAP_SLIPPAGE_BPS = 1_000;
export const DEFAULT_SWAP_SLIPPAGE_BPS = 50;
/** How long the signed swap stays valid. Kept short so a stale transaction cannot be replayed later. */
export const DEFAULT_SWAP_DEADLINE_SEC = 600;
export const MAX_SWAP_DEADLINE_SEC = 3_600;

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };

export class SwapParamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwapParamError";
  }
}

export type SwapOptions = {
  /** Max shortfall vs the quote, in bps. Default 50 (0.5%), at most 1000. */
  slippageBps?: number;
  /** Who receives the output. Defaults to the sender; anything else is flagged in `warnings`. */
  recipient?: Address;
  /** Seconds the swap stays valid. Default 600, at most 3600. */
  deadlineSec?: number;
  /** Unix seconds "now" (tests). */
  now?: number;
};

export type SwapPlan = {
  side: Side;
  from: Address;
  recipient: Address;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  quote: Quote;
  /** The floor the router enforces: the quote less the slippage allowance. */
  minOut: bigint;
  slippageBps: number;
  deadline: bigint;
  /** The sender's current allowance to the router for the input token. */
  allowance: bigint;
  /** Things the signer should read before sending. */
  warnings: string[];
  /** In order: an exact-amount approve (only if the allowance is short), then the swap. */
  transactions: TxRequest[];
};

/** The pool key, read from the hook itself so fee and tick spacing never drift from the deployment. */
export async function readPoolKey(client: PublicClient, dep: PoincareDeployment): Promise<PoolKey> {
  const k = await client.readContract({ address: dep.hook, abi: hookAbi, functionName: "poolKey" });
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const tokens = [k.currency0, k.currency1];
  if (!same(k.hooks, dep.hook) || ![dep.usdc, dep.weth].every((t) => tokens.some((c) => same(c, t)))) {
    throw new Error("the RPC returned a pool that is not Poincaré's");
  }
  return { currency0: k.currency0, currency1: k.currency1, fee: Number(k.fee), tickSpacing: Number(k.tickSpacing), hooks: k.hooks };
}

export function swapTokens(dep: PoolTokens, side: Side): { tokenIn: Address; tokenOut: Address } {
  return { tokenIn: dep[inputLeg(side)], tokenOut: dep[outputLeg(side)] };
}

/** Floor = quote * (1 - slippage), rounded down. */
export function minOutFor(amountOut: bigint, slippageBps: number): bigint {
  return (amountOut * (BPS - BigInt(slippageBps))) / BPS;
}

/** Approve exactly `amount` of the input token to the router. Never an unlimited allowance. */
export function buildSwapApproveTx(dep: PoincareDeployment, side: Side, amount: bigint): TxRequest {
  const { tokenIn } = swapTokens(dep, side);
  return {
    chainId: dep.chainId,
    to: tokenIn,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [dep.router, amount] }),
    value: 0n,
    gas: SWAP_GAS.approve,
    description: `Approve exactly this swap's ${LEG_SYMBOL[inputLeg(side)]} for the router`,
  };
}

export function buildSwapTx(
  dep: PoincareDeployment,
  key: PoolKey,
  p: { side: Side; amountIn: bigint; minOut: bigint; recipient: Address; deadline: bigint },
): TxRequest {
  return {
    chainId: dep.chainId,
    to: dep.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactTokensForTokens",
      args: [p.amountIn, p.minOut, sideToZeroForOne(dep, p.side), key, "0x", p.recipient, p.deadline],
    }),
    value: 0n,
    gas: SWAP_GAS.swap,
    description: `Swap on the Poincaré pool (${p.side === "buy" ? "USDC → WETH" : "WETH → USDC"})`,
  };
}

/**
 * Plan an exact-input swap: quote it through the Lens, set a slippage floor, and return the
 * unsigned transactions (an exact approve only when the allowance is short, then the swap).
 * Nothing is sent and no key is needed.
 *
 * The approve and the swap are two transactions, so if the swap is never sent or fails, the
 * approval stays on `dep.router`. On PoincareRouter that is harmless (only the approver can spend
 * it: the payer is always msg.sender). On hookmate's V4Router a leftover approval can be spent
 * by anyone through a non-canonical `swap(bytes,uint256)` call (finding F-2), so on a deployment
 * still pointing at it, revoke a leftover approval (approve 0).
 */
export async function planSwap(
  client: PublicClient,
  dep: PoincareDeployment,
  from: Address,
  side: Side,
  amountIn: bigint,
  opts: SwapOptions = {},
): Promise<SwapPlan> {
  if (side !== "buy" && side !== "sell") throw new SwapParamError("side must be buy or sell");
  if (!isAddress(from, { strict: false }) || getAddress(from) === zeroAddress) throw new SwapParamError("from must be a non-zero address");
  if (amountIn <= 0n) throw new SwapParamError("amount must be greater than zero");
  const slippageBps = opts.slippageBps ?? DEFAULT_SWAP_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SWAP_SLIPPAGE_BPS) {
    throw new SwapParamError(`slippageBps must be an integer in 0..${MAX_SWAP_SLIPPAGE_BPS}`);
  }
  const deadlineSec = opts.deadlineSec ?? DEFAULT_SWAP_DEADLINE_SEC;
  if (!Number.isInteger(deadlineSec) || deadlineSec < 60 || deadlineSec > MAX_SWAP_DEADLINE_SEC) {
    throw new SwapParamError(`deadlineSec must be an integer in 60..${MAX_SWAP_DEADLINE_SEC}`);
  }
  const sender = getAddress(from);
  let recipient = sender;
  if (opts.recipient !== undefined) {
    if (!isAddress(opts.recipient, { strict: false }) || getAddress(opts.recipient) === zeroAddress) {
      throw new SwapParamError("recipient must be a non-zero address");
    }
    recipient = getAddress(opts.recipient);
  }

  const { tokenIn, tokenOut } = swapTokens(dep, side);
  const [quote, key, allowance, midWad] = await Promise.all([
    quoteExactInput(client, dep, side, amountIn),
    readPoolKey(client, dep),
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [sender, dep.router] }),
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "midPriceWad" }),
  ]);
  if (quote.amountOut === 0n) throw new SwapParamError("this amount quotes to zero output; try a larger amount");
  // the quote and the mid come from the same pool: if they disagree by more than the spread, the fee
  // and 10% of price impact, the trade is too large for the pool or the RPC is answering wrongly
  const mid = marketPrice(dep, midWad as bigint);
  const worse = side === "buy" ? quote.price / mid - 1 : 1 - quote.price / mid;
  // the quote states its own spread and fee, so neither may explain more than the contract can charge
  if (!(mid > 0) || !(worse <= Math.min(quote.spread, MAX_SPREAD) + Math.min(quote.fee, MAX_FEE) + 0.1)) {
    throw new SwapParamError(`the quote (${quote.price.toFixed(2)} USDC per WETH) is more than 10% from the pool's price (${mid.toFixed(2)}): try a smaller amount, or check the RPC`);
  }
  const minOut = minOutFor(quote.amountOut, slippageBps);
  if (minOut === 0n) throw new SwapParamError("the slippage floor rounds to zero; try a larger amount or lower slippage");

  const now = BigInt(opts.now ?? Math.floor(Date.now() / 1000));
  const deadline = now + BigInt(deadlineSec);

  const warnings: string[] = [];
  if (recipient !== sender) warnings.push(`The output goes to ${recipient}, not to the sender ${sender}. Only sign if you meant that.`);
  if (allowance === maxUint256) {
    warnings.push("This wallet has an UNLIMITED approval to the router for the input token. It is not needed: consider revoking it and approving exact amounts.");
  }
  const impact = worse - quote.spread - quote.fee;
  if (impact > 0.01) warnings.push(`This trade is large for the pool: it moves the price against you by ${(impact * 100).toFixed(1)}%. Splitting it up costs less.`);
  if (quote.spread > 0) {
    warnings.push(`This side pays a trend spread of ${(quote.spread * 100).toFixed(2)}% right now. Waiting for the trend to end avoids it.`);
  }

  const transactions: TxRequest[] = [];
  if (allowance < amountIn) transactions.push(buildSwapApproveTx(dep, side, amountIn));
  transactions.push(buildSwapTx(dep, key, { side, amountIn, minOut, recipient, deadline }));

  return { side, from: sender, recipient, tokenIn, tokenOut, amountIn, quote, minOut, slippageBps, deadline, allowance, warnings, transactions };
}
