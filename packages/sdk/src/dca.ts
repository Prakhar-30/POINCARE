import { safeErrorText } from "./errors.js";
import { getAddress, type Address } from "viem";
import { type PoolTokens, type Side, inputLeg, parseLeg, sideToZeroForOne, unitsOf, zeroForOneToSide } from "./pool.js";
import { BPS, WAD, decimalToWad, fromWad, wadToDecimal } from "./units.js";

/**
 * Pure DCA logic: building and validating order parameters, and an exact off-chain mirror of
 * PoincareDCA's slice rules. Nothing here touches the network; see dcaClient.ts for that.
 */

/** PoincareDCA.Status, in on-chain enum order. */
export const DCA_STATUS = [
  "ready",
  "unknown",
  "cancelled",
  "filled",
  "expired",
  "not-started",
  "waiting-for-slot",
  "spread-too-high",
  "trend-against",
  "below-limit",
  "paused",
  // v2 contract only (appended, so every earlier code keeps its number)
  "price-moved",
] as const;
export type DcaStatus = (typeof DCA_STATUS)[number];

export const DCA_STATUS_TEXT: Record<DcaStatus, string> = {
  ready: "The next slice can fill now.",
  unknown: "No such order.",
  cancelled: "The order was cancelled; its remaining budget was refunded.",
  filled: "Nothing is left to fill: the order completed, or what was left was refunded (see refunded).",
  expired: "The deadline passed; the unfilled budget can be refunded to the owner.",
  "not-started": "The order has not reached its start time.",
  "waiting-for-slot": "This slot is already filled; the next slice opens at the next slot.",
  "spread-too-high": "The trend spread on this order's side is above its cap; the slice is held.",
  "trend-against": "A trend runs with this order's side (the side the pool charges); the order is paused until it ends.",
  "below-limit": "The pool price is worse than the order's limit price.",
  paused: "The owner paused the order; no slice fills until it is resumed.",
  "price-moved":
    "A trade earlier in this block moved the price against the order by more than its max slippage; the slice waits for a later block.",
};

export const statusOf = (code: number): DcaStatus => DCA_STATUS[code] ?? "unknown";

export const MIN_INTERVAL = 60;
export const MAX_SLICES = 10_000;
const MAX_AHEAD_SEC = 5n * 365n * 86_400n;
/** PoincareDCA v2 caps minPriceWad at 2^128 - 1 (larger values could overflow the limit check). */
export const MAX_MIN_PRICE_WAD = (1n << 128n) - 1n;

/**
 * Default cap on the trend spread a slice may pay (bps), used when an order sets none.
 *
 * `maxSlippageBps` only bounds a move made earlier in the slice's OWN block and the fill against
 * the pool's CURRENT mid. A pool pushed at the end of one block and filled first in the next (the
 * slot times are public, so no keeper role is needed) passes both. Across blocks the only bounds
 * are the limit price and this cap: a push big enough to arm the pool's trend detector makes it
 * charge the order's side a spread, and the cap then holds the slice. Why 1% (battle test,
 * analysis/simulation/mc, F-3): in R1 (test/attack/R1R7CrossBlockDCA.t.sol) a push of 10% of the
 * reserve cost a slice 2,165 bps with no cap and no limit; a 2% cap still let a push that armed a
 * 1.33% spread through (234 bps lost, attacker +74 bps of the slice); a 1% cap held it, leaving
 * only pushes too small to arm the detector (41 bps worst, attacker +32 bps), below the default
 * 50 bps slippage. In S7 the cross-block shortfall was p95 857 bps uncapped vs 138-243 bps with a
 * cap of 0.5% or 2%. The cost: the spread is 0 outside a trend, so the cap holds nothing in a calm
 * market; in S4's honest trends the spread was above 1% in 66% of samples and above 2% in 61%, so
 * 1% holds a slice only slightly more often than 2%, and catch-up fills make held slices up. The
 * cap is not a hard bound (a push that does not arm the detector passes it, see F-1); the limit
 * price is. Pass 10_000 to switch it off.
 */
export const DEFAULT_MAX_SPREAD_BPS = 100;

/**
 * Default distance (bps) of the auto limit price from the current price, when an order gives a
 * `referencePrice` but no `limitPrice`: a buy pays at most price × 1.10, a sell accepts at least
 * price × 0.90. The limit is the one hard bound across blocks, and the only one left when the
 * detector does not arm (S7: with a limit 1-10% from market, cross-block shortfall p95 166 bps vs
 * 857 bps without). It is fixed at creation, so it must survive the plan's own drift: 10% is about
 * two standard deviations of a three-day ETH move (daily volatility ~3%), so an ordinary plan is
 * not stalled. A long plan in a trending market can reach it, and then waits (`below-limit`) until
 * the price comes back or the deadline refunds the rest; a short TWAP should pass a tighter
 * `limitToleranceBps` or its own `limitPrice`.
 */
export const DEFAULT_LIMIT_TOLERANCE_BPS = 1_000;

/** Human-friendly order description. Amounts are in the INPUT token (USDC to buy, WETH to sell). */
export type DcaOrderInput = {
  side: Side;
  /** Total budget. A bigint is base units; a string/number is token units ("1000" = 1000 USDC). */
  amount: string | number | bigint;
  slices: number;
  /** Seconds between slices (>= 60). */
  interval: number;
  /** Unix seconds; omit to start at the block the order is created in. */
  startTime?: number | bigint;
  /** Unix seconds. Defaults to one spare slot after the last planned slice. */
  deadline?: number | bigint;
  /** Alternative to `deadline`: seconds from the start (a TWAP's window). Ignored if `deadline` is set. */
  duration?: number;
  /** Hold a slot while the spread on this side is above this many bps. Default
   *  `DEFAULT_MAX_SPREAD_BPS` (100); 10_000 switches the cap off. */
  maxSpreadBps?: number;
  /** Hold while a trend runs with this side. Default false. */
  pauseOnTrend?: boolean;
  /** Grow later slices to make up skipped slots. Default true. */
  catchUp?: boolean;
  /**
   * Max shortfall (bps) vs a move made earlier in the slice's own block and vs the pool's current
   * mid net of fee and spread. Default 50. It does NOT bound a move made in an earlier block: use
   * `limitPrice` / `maxSpreadBps` for that.
   */
  maxSlippageBps?: number;
  /**
   * USDC per WETH: the most a buy pays, or the least a sell accepts. Omit to derive one from
   * `referencePrice` (see `DEFAULT_LIMIT_TOLERANCE_BPS`); `null` for no limit at all.
   */
  limitPrice?: string | number | null;
  /** The current pool price (USDC per WETH, e.g. `regime().price`), used for the auto limit. */
  referencePrice?: string | number;
  /** Distance of the auto limit from `referencePrice`, bps. Default `DEFAULT_LIMIT_TOLERANCE_BPS`. */
  limitToleranceBps?: number;
  /** Receives every fill. Defaults to the order owner. */
  recipient?: Address;
  /**
   * The DCA contract's minimum planned slice for this side's input token, in base units (v2
   * contracts set one per token; see `PoincareDeployment.dcaMinSlice`). Omit when there is none.
   */
  minSlice?: bigint;
};

/** PoincareDCA.OrderParams, ready to encode. */
export type DcaOrderParams = {
  zeroForOne: boolean;
  amountIn: bigint;
  slices: number;
  interval: number;
  startTime: bigint;
  deadline: bigint;
  maxSpreadBps: number;
  pauseOnTrend: boolean;
  catchUp: boolean;
  maxSlippageBps: number;
  minPriceWad: bigint;
  recipient: Address;
};

export class DcaParamError extends Error {
  /** The same reason string PoincareDCA reverts with. */
  readonly reason: string;
  constructor(reason: string, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "DcaParamError";
    this.reason = reason;
  }
}

const ZERO = "0x0000000000000000000000000000000000000000" as const;

/**
 * Limit price (USDC per WETH) -> PoincareDCA.minPriceWad (output per input in base units, WAD).
 * A buy pays USDC and receives WETH, so its floor is WETH per USDC = 1 / price.
 */
export function limitToMinPriceWad(pool: PoolTokens, side: Side, limitPrice: string | number): bigint {
  const p = decimalToWad(limitPrice);
  if (p === 0n) throw new DcaParamError("limitPrice", "must be above zero");
  const unit = unitsOf(pool);
  const min = side === "buy" ? (WAD * WAD * unit.weth) / (p * unit.usdc) : (p * unit.usdc) / unit.weth;
  if (min === 0n) throw new DcaParamError("limitPrice", "out of range"); // 0 would mean "no limit" on chain
  return min;
}

/**
 * The default limit for an order placed at `referencePrice` (USDC per WETH): `toleranceBps` worse
 * than it for the order's side (above it for a buy, below it for a sell). Returns a decimal string.
 */
export function autoLimitPrice(side: Side, referencePrice: string | number, toleranceBps: number = DEFAULT_LIMIT_TOLERANCE_BPS): string {
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps >= 10_000) {
    throw new DcaParamError("limitTolerance", "0..9999 bps");
  }
  const ref = decimalToWad(referencePrice);
  if (ref === 0n) throw new DcaParamError("referencePrice", "must be above zero");
  const t = BigInt(toleranceBps);
  const wad = side === "buy" ? (ref * (BPS + t)) / BPS : (ref * (BPS - t)) / BPS;
  if (wad === 0n) throw new DcaParamError("referencePrice", "too small");
  return wadToDecimal(wad);
}

/**
 * True when an order has neither a limit price nor a spread cap. Such an order is bounded only
 * by `maxSlippageBps`, which does not cover a move made in an earlier block, so a public-schedule
 * cross-block sandwich can take a large share of each slice. Apps should warn before sending one.
 */
export function isUnprotectedAcrossBlocks(p: { minPriceWad: bigint; maxSpreadBps: number }): boolean {
  return p.minPriceWad === 0n && p.maxSpreadBps >= 10_000;
}

/** The inverse of limitToMinPriceWad, for display. */
export function minPriceWadToLimit(pool: PoolTokens, side: Side, minPriceWad: bigint): number | null {
  if (minPriceWad === 0n) return null;
  const unit = unitsOf(pool);
  return fromWad(side === "buy" ? (WAD * WAD * unit.weth) / (minPriceWad * unit.usdc) : (minPriceWad * unit.weth) / unit.usdc);
}

/** Build PoincareDCA.OrderParams from a human description, validated like the contract. */
export function buildOrderParams(pool: PoolTokens, input: DcaOrderInput, nowSec: number | bigint = Math.floor(Date.now() / 1000)): DcaOrderParams {
  if (input.side !== "buy" && input.side !== "sell") throw new DcaParamError("side", "must be buy or sell");
  const now = BigInt(nowSec);
  const startTime = input.startTime === undefined ? 0n : BigInt(input.startTime);
  const effectiveStart = startTime === 0n ? now : startTime;
  const slices = input.slices;
  const interval = input.interval;
  const deadline =
    input.deadline !== undefined
      ? BigInt(input.deadline)
      : input.duration !== undefined
        ? effectiveStart + BigInt(Math.max(0, Math.trunc(input.duration)))
        : effectiveStart + BigInt(Math.max(0, slices)) * BigInt(interval);
  const p: DcaOrderParams = {
    zeroForOne: sideToZeroForOne(pool, input.side),
    amountIn: parseLeg(pool, inputLeg(input.side), input.amount),
    slices,
    interval,
    startTime,
    deadline,
    maxSpreadBps: input.maxSpreadBps ?? DEFAULT_MAX_SPREAD_BPS,
    pauseOnTrend: input.pauseOnTrend ?? false,
    catchUp: input.catchUp ?? true,
    maxSlippageBps: input.maxSlippageBps ?? 50,
    minPriceWad: orderMinPriceWad(pool, input),
    recipient: input.recipient ? getAddress(input.recipient) : ZERO,
  };
  validateOrderParams(p, now, undefined, input.minSlice);
  return p;
}

/**
 * `input` with `referencePrice` set to the current price when it has neither a limit nor a
 * reference of its own, so `buildOrderParams` gives it the auto limit. A price of 0 (no pool
 * price) leaves it unchanged. The price is the pool's spot mid (`regime().price`): read it when
 * the user plans the order, so the limit is shown to them before they sign.
 */
export function withReferencePrice(input: DcaOrderInput, price: number): DcaOrderInput {
  if (input.limitPrice !== undefined || input.referencePrice !== undefined) return input;
  if (!Number.isFinite(price) || price <= 0) return input;
  return { ...input, referencePrice: price };
}

/** An explicit limit, else the auto limit from `referencePrice`, else none (`null` = none). */
function orderMinPriceWad(pool: PoolTokens, input: DcaOrderInput): bigint {
  if (input.limitPrice === null) return 0n;
  if (input.limitPrice !== undefined) return limitToMinPriceWad(pool, input.side, input.limitPrice);
  if (input.referencePrice === undefined) return 0n;
  return limitToMinPriceWad(pool, input.side, autoLimitPrice(input.side, input.referencePrice, input.limitToleranceBps));
}

/**
 * PoincareDCA._validate, with the same reason strings. `dca` rejects the contract as recipient;
 * `minSlice` is the contract's minimum planned slice for the order's input token (v2).
 */
export function validateOrderParams(p: DcaOrderParams, nowSec: bigint, dca?: Address, minSlice?: bigint): void {
  const start = p.startTime === 0n ? nowSec : p.startTime;
  if (p.amountIn <= 0n) throw new DcaParamError("amountIn");
  if (!Number.isInteger(p.slices) || p.slices <= 0 || p.slices > MAX_SLICES) throw new DcaParamError("slices", `1..${MAX_SLICES}`);
  if (p.amountIn < BigInt(p.slices)) throw new DcaParamError("amountIn below slices");
  if (!Number.isInteger(p.interval) || p.interval < MIN_INTERVAL) throw new DcaParamError("interval", `at least ${MIN_INTERVAL}s`);
  if (start < nowSec) throw new DcaParamError("startTime", "in the past");
  // the contract allows any date; one this far out is milliseconds passed as seconds, and would lock the budget until cancelled
  if (start > nowSec + MAX_AHEAD_SEC || p.deadline > nowSec + 2n * MAX_AHEAD_SEC) throw new DcaParamError("startTime", "more than 5 years ahead: dates are in seconds, not milliseconds");
  if (!inBps(p.maxSpreadBps) || !inBps(p.maxSlippageBps)) throw new DcaParamError("bps", "0..10000");
  if (dca && p.recipient.toLowerCase() === dca.toLowerCase()) throw new DcaParamError("recipient");
  const lastPlanned = start + BigInt(p.slices - 1) * BigInt(p.interval);
  if (p.deadline <= lastPlanned) throw new DcaParamError("deadline", "every slice must open before the deadline");
  validateSize(p.amountIn, p.slices, p.minPriceWad, minSlice);
}

/** PoincareDCA._validateSize (v2): the limit price fits 128 bits, each planned slice meets the minimum. */
function validateSize(budget: bigint, slices: number, minPriceWad: bigint, minSlice?: bigint): void {
  if (minPriceWad > MAX_MIN_PRICE_WAD) throw new DcaParamError("minPrice", "limit price out of range");
  if (minSlice !== undefined && minSlice > 0n && budget / BigInt(slices) < minSlice) {
    throw new DcaParamError("slice size", `each slice must be at least ${minSlice} base units`);
  }
}

const inBps = (v: number) => Number.isInteger(v) && v >= 0 && v <= 10_000;

/** An order as PoincareDCA.getOrder returns it, plus derived fields. */
export type DcaOrder = {
  id: bigint;
  owner: Address;
  recipient: Address;
  side: Side;
  zeroForOne: boolean;
  pauseOnTrend: boolean;
  catchUp: boolean;
  cancelled: boolean;
  paused: boolean;
  maxSpreadBps: number;
  maxSlippageBps: number;
  /** Planned fills of the CURRENT schedule. */
  slices: number;
  interval: number;
  /** Fills over the order's life. */
  filled: number;
  /** Fills in the current schedule (resets when the order is edited). */
  scheduleFilled: number;
  startTime: bigint;
  deadline: bigint;
  lastSlotPlusOne: bigint;
  /** Total deposited; never changes. */
  amountIn: bigint;
  /** What the current schedule spreads (amountIn, then the remainder at each edit). */
  scheduleBudget: bigint;
  remaining: bigint;
  amountOut: bigint;
  /** Returned to the owner on cancel or expiry. */
  refunded: bigint;
  minPriceWad: bigint;
};

export function toDcaOrder(pool: PoolTokens, id: bigint, o: Omit<DcaOrder, "id" | "side">): DcaOrder {
  return { ...o, id, side: zeroForOneToSide(pool, o.zeroForOne) };
}

/** Slot geometry: which slot `now` is in, the last slot before the deadline, the next opening. */
export function slotInfo(o: Pick<DcaOrder, "startTime" | "interval" | "deadline">, now: bigint) {
  const interval = BigInt(o.interval);
  // the last slot opening strictly before the deadline (a slot AT the deadline has no window)
  const lastSlot = o.deadline > o.startTime ? (o.deadline - o.startTime - 1n) / interval : 0n;
  let slot = now >= o.startTime ? (now - o.startTime) / interval : 0n;
  if (slot > lastSlot) slot = lastSlot; // only at the deadline instant itself
  const next = o.startTime + (slot + 1n) * interval;
  return { slot, lastSlot, nextSlotAt: now < o.startTime ? o.startTime : next < o.deadline ? next : 0n };
}

/** PoincareDCA._sliceAmount. */
export function sliceAmount(o: Pick<DcaOrder, "scheduleBudget" | "remaining" | "slices" | "scheduleFilled" | "catchUp">, slot: bigint, lastSlot: bigint): bigint {
  const base = o.scheduleBudget / BigInt(o.slices);
  let amt = base;
  if (o.catchUp) {
    const slotsLeft = lastSlot - slot + 1n;
    const even = (o.remaining + slotsLeft - 1n) / slotsLeft;
    if (even > amt) amt = even;
  }
  if (o.scheduleFilled + 1 >= o.slices || amt > o.remaining) amt = o.remaining;
  return amt;
}

/** What PoincareDCA.editOrder takes: a new schedule and rules for the REMAINING budget. */
export type DcaEditParams = {
  slices: number;
  interval: number;
  startTime: bigint;
  deadline: bigint;
  maxSpreadBps: number;
  pauseOnTrend: boolean;
  catchUp: boolean;
  maxSlippageBps: number;
  minPriceWad: bigint;
};

/** Human-friendly edit. Anything omitted keeps the order's current value. */
export type DcaEditInput = {
  slices?: number;
  interval?: number;
  startTime?: number | bigint;
  deadline?: number | bigint;
  /** Alternative to `deadline`: seconds from the new start. */
  duration?: number;
  maxSpreadBps?: number;
  pauseOnTrend?: boolean;
  catchUp?: boolean;
  maxSlippageBps?: number;
  /** USDC per WETH; `null` removes the limit. */
  limitPrice?: string | number | null;
  /** The contract's minimum planned slice for the order's input token (v2); see DcaOrderInput. */
  minSlice?: bigint;
};

/**
 * Edit params validated exactly like PoincareDCA.editOrder: the remaining budget is re-planned
 * from the new start. The deadline defaults to one spare slot after the last new slice.
 */
export function buildEditParams(pool: PoolTokens, o: DcaOrder, input: DcaEditInput, nowSec: number | bigint = Math.floor(Date.now() / 1000)): DcaEditParams {
  const now = BigInt(nowSec);
  if (o.cancelled || o.remaining === 0n) throw new DcaParamError("closed", "the order is no longer open");
  const slices = input.slices ?? o.slices;
  const interval = input.interval ?? o.interval;
  const startTime = input.startTime === undefined ? 0n : BigInt(input.startTime);
  const start = startTime === 0n ? now : startTime;
  const deadline =
    input.deadline !== undefined
      ? BigInt(input.deadline)
      : input.duration !== undefined
        ? start + BigInt(Math.max(0, Math.trunc(input.duration)))
        : start + BigInt(Math.max(0, slices)) * BigInt(interval);
  const p: DcaEditParams = {
    slices,
    interval,
    startTime,
    deadline,
    maxSpreadBps: input.maxSpreadBps ?? o.maxSpreadBps,
    pauseOnTrend: input.pauseOnTrend ?? o.pauseOnTrend,
    catchUp: input.catchUp ?? o.catchUp,
    maxSlippageBps: input.maxSlippageBps ?? o.maxSlippageBps,
    minPriceWad:
      input.limitPrice === undefined ? o.minPriceWad : input.limitPrice === null ? 0n : limitToMinPriceWad(pool, o.side, input.limitPrice),
  };
  // same schedule rules as createOrder, with the remaining budget as the budget
  validateOrderParams(
    {
      zeroForOne: o.zeroForOne, amountIn: o.remaining, slices: p.slices, interval: p.interval, startTime: p.startTime,
      deadline: p.deadline, maxSpreadBps: p.maxSpreadBps, pauseOnTrend: p.pauseOnTrend, catchUp: p.catchUp,
      maxSlippageBps: p.maxSlippageBps, minPriceWad: p.minPriceWad, recipient: o.recipient,
    },
    now,
    undefined,
    input.minSlice,
  );
  return p;
}

export type SlicePlan = {
  status: DcaStatus;
  amountIn: bigint;
  /** Only when `quoteOut` was supplied and the time/spread/trend checks passed. */
  minOut: bigint;
  slot: bigint;
  nextSlotAt: bigint;
};

/**
 * PoincareDCA._preview without the chain reads: supply the spread this block (bps, rounded up),
 * whether a trend runs with the order's side, and optionally the Lens quote for the slice.
 *
 * v2 contracts add two checks, mirrored when their inputs are supplied: `lastFillAt` (the
 * contract's `lastFillAt(id)`) spaces the first fill after an edit, and `priceMoved` says a swap
 * earlier in this block moved the mid against the order by more than its max slippage.
 */
export function planSlice(
  o: DcaOrder,
  ctx: { now: bigint; spreadBps: number; trendWithSide: boolean; quoteOut?: bigint; lastFillAt?: bigint; priceMoved?: boolean },
): SlicePlan {
  const plan: SlicePlan = { status: "ready", amountIn: 0n, minOut: 0n, slot: 0n, nextSlotAt: 0n };
  const done = (status: DcaStatus) => ({ ...plan, status });
  if (o.cancelled) return done("cancelled");
  if (o.remaining === 0n) return done("filled");
  if (ctx.now > o.deadline) return done("expired");
  if (o.paused) return done("paused");
  if (ctx.now < o.startTime) return { ...done("not-started"), nextSlotAt: o.startTime };

  const { slot, lastSlot, nextSlotAt } = slotInfo(o, ctx.now);
  plan.slot = slot;
  plan.nextSlotAt = nextSlotAt;
  plan.amountIn = sliceAmount(o, slot, lastSlot);
  if (o.lastSlotPlusOne > slot) return done("waiting-for-slot");
  if (o.scheduleFilled === 0 && ctx.lastFillAt && ctx.now < ctx.lastFillAt + BigInt(MIN_INTERVAL)) {
    const at = ctx.lastFillAt + BigInt(MIN_INTERVAL);
    return { ...done("waiting-for-slot"), nextSlotAt: at < o.deadline ? at : 0n };
  }
  if (ctx.spreadBps > o.maxSpreadBps) return done("spread-too-high");
  if (o.pauseOnTrend && ctx.trendWithSide) return done("trend-against");
  if (o.maxSlippageBps < 10_000 && ctx.priceMoved) return done("price-moved");
  if (ctx.quoteOut === undefined) return plan;

  const limitOut = o.minPriceWad === 0n ? 0n : (plan.amountIn * o.minPriceWad + WAD - 1n) / WAD;
  if (ctx.quoteOut < limitOut) return done("below-limit");
  const slipOut = (ctx.quoteOut * (BPS - BigInt(o.maxSlippageBps))) / BPS;
  plan.minOut = limitOut > slipOut ? limitOut : slipOut;
  return plan;
}

/** What a slice of `amountIn` swaps: its input less the fill fee, rounded as the contract does. */
export const afterFillFee = (amountIn: bigint, feeBps = 0): bigint => amountIn - (amountIn * BigInt(feeBps)) / BPS;

/**
 * planSlice with the quote filled in: when the slice would otherwise be ready, quote what it swaps
 * (its input less `fillFeeBps`, the deployment's `dcaFillFeeBps`) and re-plan, so a limit price above the market reports "below-limit" (as the contract would)
 * instead of "ready", and minOut is the real floor.
 */
export async function planSliceQuoted(
  o: DcaOrder,
  ctx: Omit<Parameters<typeof planSlice>[1], "quoteOut"> & { fillFeeBps?: number },
  quoteOut: (amountIn: bigint) => Promise<bigint>,
): Promise<SlicePlan & { quoteError?: string }> {
  const first = planSlice(o, ctx);
  if (first.status !== "ready" || first.amountIn === 0n) return first;
  let out: bigint;
  try {
    out = await quoteOut(afterFillFee(first.amountIn, ctx.fillFeeBps));
  } catch (e) {
    // A failed quote (e.g. a slice larger than the pool can fill) must not sink the whole plan.
    return { ...first, quoteError: safeErrorText(e) };
  }
  return planSlice(o, { ...ctx, quoteOut: out });
}

/** Input actually swapped so far: the budget minus what is left and what was refunded. */
export const spentOf = (o: Pick<DcaOrder, "amountIn" | "remaining" | "refunded">): bigint => o.amountIn - o.remaining - o.refunded;

/** Share of the budget actually swapped, 0..1 (a refunded order stops short of 1). */
export const progressOf = (o: Pick<DcaOrder, "amountIn" | "remaining" | "refunded">): number =>
  o.amountIn === 0n ? 0 : Number((spentOf(o) * 10_000n) / o.amountIn) / 10_000;
