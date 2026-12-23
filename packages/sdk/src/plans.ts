import type { Address } from "viem";
import { DEFAULT_MAX_SPREAD_BPS, type DcaOrderInput } from "./dca.js";
import type { Side } from "./pool.js";
import { decimalToWad, wadToDecimal } from "./units.js";

/**
 * Exchange-style plan builders. Centralised exchanges describe DCA in two ways, and users arrive
 * expecting one of them:
 *
 *  - a RECURRING buy: a fixed amount every period, N times (Coinbase, Kraken, Binance Auto-Invest,
 *    OKX recurring buy, Bybit DCA bot);
 *  - a TWAP: one total spread evenly over a duration (Binance Spot TWAP, 5 min to 24 h).
 *
 * Both compile to the same PoincareDCA order. The Poincaré part is the PROTECTION preset: whether
 * a buy may pay the trend spread the pool charges the with-trend side.
 */

export const FREQUENCIES = {
  "5m": 300,
  "15m": 900,
  "1h": 3_600,
  "4h": 14_400,
  "1d": 86_400,
  "1w": 604_800,
} as const;
export type Frequency = keyof typeof FREQUENCIES;

export const FREQUENCY_LABEL: Record<Frequency, string> = {
  "5m": "Every 5 min",
  "15m": "Every 15 min",
  "1h": "Hourly",
  "4h": "Every 4 hours",
  "1d": "Daily",
  "1w": "Weekly",
};

export const PROTECTIONS = {
  /** Skip a buy while this side pays the trend spread; later buys make it up. The Poincaré default. */
  "spread-guard": { maxSpreadBps: 0, pauseOnTrend: false, catchUp: true },
  /** Also hold while a trend runs with this side, before the spread has even ramped. */
  "trend-pause": { maxSpreadBps: 0, pauseOnTrend: true, catchUp: true },
  /**
   * Buy every period through an ordinary trend, like a plain recurring buy, but hold while this
   * side's spread is above DEFAULT_MAX_SPREAD_BPS (1%). With no cap a pool pushed in the block
   * before a slot fills the slice at the pushed price (battle test F-3); the push arms the spread
   * and the cap holds the slice. To pay any spread, set `maxSpreadBps: 10_000` on the order.
   */
  "always": { maxSpreadBps: DEFAULT_MAX_SPREAD_BPS, pauseOnTrend: false, catchUp: true },
} as const;
export type Protection = keyof typeof PROTECTIONS;

export const PROTECTION_TEXT: Record<Protection, { title: string; detail: string }> = {
  "spread-guard": {
    title: "Spread guard",
    detail: "Never pays the trend spread. A fill that would pay it waits, and later fills catch up so the plan still finishes.",
  },
  "trend-pause": {
    title: "Trend pause",
    detail: "Also waits while a trend runs in your direction, before any spread is charged. Most patient.",
  },
  always: {
    title: "Always fill",
    detail:
      "Fills every period through an ordinary trend, like a plain recurring order on an exchange. Waits only while the trend spread on your side is above 1%, which is also what a pushed pool looks like; later fills catch up.",
  },
};

type Common = {
  side: Side;
  protection?: Protection;
  /** USDC per WETH: the most a buy pays / the least a sell accepts. Omit for the auto limit
   *  from `referencePrice`; `null` for none. */
  limitPrice?: string | number | null;
  /** The current price (USDC per WETH), for the auto limit (DEFAULT_LIMIT_TOLERANCE_BPS away). */
  referencePrice?: string | number;
  limitToleranceBps?: number;
  maxSlippageBps?: number;
  /** Unix seconds; omit to start now. */
  startTime?: number | bigint;
  recipient?: Address;
  /** The DCA contract's minimum planned slice for this side's input token (v2); see DcaOrderInput. */
  minSlice?: bigint;
};

/** A fixed amount every period, `count` times. The budget escrowed is amountPerBuy × count. */
export function recurringOrder(r: Common & { amountPerBuy: string | number | bigint; frequency: Frequency | number; count: number }): DcaOrderInput {
  const interval = typeof r.frequency === "number" ? r.frequency : FREQUENCIES[r.frequency];
  const times = BigInt(Math.max(0, Math.trunc(r.count)));
  const per = r.amountPerBuy;
  return {
    side: r.side,
    amount: typeof per === "bigint" ? per * times : wadToDecimal(decimalToWad(per) * times),
    slices: r.count,
    interval,
    startTime: r.startTime,
    ...PROTECTIONS[r.protection ?? "spread-guard"],
    limitPrice: r.limitPrice,
    referencePrice: r.referencePrice,
    limitToleranceBps: r.limitToleranceBps,
    maxSlippageBps: r.maxSlippageBps,
    recipient: r.recipient,
    minSlice: r.minSlice,
  };
}

/**
 * One total, spread evenly over `durationSec`. Slices default to one every five minutes (2..48);
 * the deadline is the end of the window, so a TWAP never runs past the duration you chose.
 */
export function twapOrder(t: Common & { total: string | number | bigint; durationSec: number; slices?: number }): DcaOrderInput {
  const slices = t.slices ?? twapSlices(t.durationSec);
  const interval = Math.max(60, Math.floor(t.durationSec / slices));
  return {
    side: t.side,
    amount: t.total,
    slices,
    interval,
    startTime: t.startTime,
    duration: t.durationSec,
    ...PROTECTIONS[t.protection ?? "spread-guard"],
    limitPrice: t.limitPrice,
    referencePrice: t.referencePrice,
    limitToleranceBps: t.limitToleranceBps,
    maxSlippageBps: t.maxSlippageBps,
    recipient: t.recipient,
    minSlice: t.minSlice,
  };
}

/** Default TWAP slicing: one buy every ~5 minutes, at least 2 and at most 48 buys. */
export function twapSlices(durationSec: number): number {
  return Math.min(48, Math.max(2, Math.round(durationSec / 300)));
}
