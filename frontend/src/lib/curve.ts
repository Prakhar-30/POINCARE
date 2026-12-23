import type { Side } from "@/lib/poincare-sdk";

// Local float model of the on-chain pricing pipeline (a = b = 0 base):
//   effIn   = amountIn * (1 - fee)     vol-scaled base fee, charged on input
//   baseOut = constant-product(effIn)
//   out     = baseOut * (1 - spread)   directional spread, with-trend side only
//
// Executable numbers come wei-exact from the PoincareLens (see useQuote); this model is
// the instant fallback and the source of the comparison fields (what a 0-fee CP pool and
// a 0.3%-fee pool would have given). Those are counterfactuals, so floats are fine.

const NORMAL_FEE = 0.003; // the conventional pool we compare against

export type Quote = {
  out: number; // what Poincaré gives (after vol fee + directional spread)
  baseOut: number; // what a 0-fee constant-product pool gives
  feeOut: number; // what a 0.3%-fee pool gives
  execPrice: number; // USDC per WETH for this trade
  impact: number; // fraction vs mid
  spread: number; // directional spread applied (fraction)
  fee: number; // vol-scaled base fee applied (fraction)
  withTrend: boolean; // did this trade pay the trend spread
  /** USDC value of the trade (the USDC leg). */
  notionalUsdc: number;
  /** USDC value the directional spread returned to LPs (LVR a normal pool would leak). */
  lvrToLps: number;
  /** Output-token savings vs a 0.3% fee pool (can be negative when with-trend). */
  savedVsFee: number;
};

/**
 * @param usdc USDC reserve (human), weth WETH reserve (human)
 * @param amountIn human input amount
 * @param spread directional spread fraction for this side (from the hook)
 * @param fee vol-scaled base fee fraction (from the hook; 0 on older deployments)
 */
export function quote(usdc: number, weth: number, amountIn: number, side: Side, spread: number, fee = 0): Quote {
  const buy = side === "buy";
  const mid = weth > 0 ? usdc / weth : 0; // USDC per WETH
  if (!amountIn || amountIn <= 0 || usdc <= 0 || weth <= 0) {
    return { out: 0, baseOut: 0, feeOut: 0, execPrice: mid, impact: 0, spread, fee, withTrend: spread > 0, notionalUsdc: 0, lvrToLps: 0, savedVsFee: 0 };
  }

  const k = usdc * weth;
  const cpOut = (amt: number) => (buy ? weth - k / (usdc + amt) : usdc - k / (weth + amt));
  const baseOut = cpOut(amountIn);
  const out = cpOut(amountIn * (1 - fee)) * (1 - spread);
  const feeOut = baseOut * (1 - NORMAL_FEE);

  const execPrice = buy ? amountIn / out : out / amountIn;
  const impact = mid > 0 ? Math.abs(execPrice - mid) / mid : 0;

  const notionalUsdc = buy ? amountIn : amountIn * mid;
  const lvrToLps = buy ? baseOut * spread * mid : baseOut * spread;
  const savedVsFeeOutTok = out - feeOut; // output-token units
  const savedVsFee = buy ? savedVsFeeOutTok * mid : savedVsFeeOutTok;

  return { out, baseOut, feeOut, execPrice, impact, spread, fee, withTrend: spread > 0, notionalUsdc, lvrToLps, savedVsFee };
}
