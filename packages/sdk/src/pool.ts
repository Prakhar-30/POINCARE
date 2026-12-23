import type { PoincareDeployment } from "./deployments.js";
import { WAD, formatAmount, fromWad, toAmount } from "./units.js";

/**
 * Token order and decimals. Uniswap v4 sorts a pool's tokens by address, so USDC is currency0 on
 * Unichain Sepolia but currency1 on Base, where it also has 6 decimals. The hook's own price
 * (token1 per token0) and its Up / Down trend flip with that order. Everything else in the SDK
 * speaks USDC and WETH, buy and sell, and USDC per WETH (what the charts show); this file is the
 * one place that converts.
 */
export type PoolTokens = Pick<PoincareDeployment, "usdc" | "weth" | "decimals">;

export type Leg = "usdc" | "weth";
export const LEG_SYMBOL: Record<Leg, string> = { usdc: "USDC", weth: "WETH" };
export type Legs<T = bigint> = Record<Leg, T>;
/** buy = pay USDC for WETH; sell = pay WETH for USDC. */
export type Side = "buy" | "sell";

/** Cusum.Trend as the hook stores it: 0 None, 1 Up, 2 Down (hook orientation). */
export type HookTrend = 0 | 1 | 2;
/** Trend of the USDC-per-WETH market price. */
export type MarketTrend = "none" | "up" | "down";

export const usdcIsToken0 = (pool: PoolTokens): boolean => BigInt(pool.usdc) < BigInt(pool.weth);

/** An on-chain (token0, token1) pair as named legs. */
export const fromPair = <T>(pool: PoolTokens, [a0, a1]: readonly [T, T]): Legs<T> =>
  usdcIsToken0(pool) ? { usdc: a0, weth: a1 } : { usdc: a1, weth: a0 };

/** Named legs in the pool's (token0, token1) order. */
export const toPair = <T>(pool: PoolTokens, { usdc, weth }: Legs<T>): [T, T] => (usdcIsToken0(pool) ? [usdc, weth] : [weth, usdc]);

export const inputLeg = (side: Side): Leg => (side === "buy" ? "usdc" : "weth");
export const outputLeg = (side: Side): Leg => (side === "buy" ? "weth" : "usdc");

export const sideToZeroForOne = (pool: PoolTokens, side: Side): boolean => (side === "buy") === usdcIsToken0(pool);
export const zeroForOneToSide = (pool: PoolTokens, zeroForOne: boolean): Side => (zeroForOne === usdcIsToken0(pool) ? "buy" : "sell");

/** Token units ("1000") to base units; a bigint is taken as already in base units. */
export const parseLeg = (pool: PoolTokens, leg: Leg, v: string | number | bigint): bigint => toAmount(v, pool.decimals[leg]);
export const formatLeg = (pool: PoolTokens, leg: Leg, v: bigint): string => formatAmount(v, pool.decimals[leg]);
/** "1000 USDC" */
export const describeLeg = (pool: PoolTokens, leg: Leg, v: bigint): string => `${formatLeg(pool, leg, v)} ${LEG_SYMBOL[leg]}`;

/** One whole token of each leg, in base units. */
export const unitsOf = (pool: PoolTokens): Legs => ({ usdc: 10n ** BigInt(pool.decimals.usdc), weth: 10n ** BigInt(pool.decimals.weth) });

/** USDC per WETH implied by two amounts in base units; 0 when there is no WETH. */
export function usdcPerWeth(pool: PoolTokens, { usdc, weth }: Legs): number {
  const unit = unitsOf(pool);
  return weth === 0n ? 0 : fromWad((usdc * WAD * unit.weth) / (weth * unit.usdc));
}

/** The hook's price (token1 per token0, raw units, WAD) as USDC per WETH. */
export const marketPrice = (pool: PoolTokens, priceWad: bigint): number => usdcPerWeth(pool, fromPair(pool, [WAD, priceWad]));

/** A WETH amount valued in USDC base units at the hook's price (token1 per token0, WAD). */
export function wethInUsdc(pool: PoolTokens, weth: bigint, priceWad: bigint): bigint {
  const at = fromPair(pool, [WAD, priceWad]);
  return at.weth === 0n ? 0n : (weth * at.usdc) / at.weth;
}

/** The hook's trend as the USDC-per-WETH chart shows it: inverted when USDC is token0. */
export function marketTrend(pool: PoolTokens, t: HookTrend | number): MarketTrend {
  if (t !== 1 && t !== 2) return "none";
  return (t === 1) === usdcIsToken0(pool) ? "down" : "up";
}

/**
 * The side a trend makes "with-trend": the side the hook charges its spread on once kappa ramps.
 * Buyers push an up-trend, sellers a down-trend (PoincareHook._spreadGiven).
 */
export function withTrendSide(pool: PoolTokens, t: HookTrend | number): Side | null {
  const trend = marketTrend(pool, t);
  return trend === "none" ? null : trend === "up" ? "buy" : "sell";
}
