import { useReadContracts } from "wagmi";
import { CONTRACTS, IS_LIVE, HOOK_ABI, type TrendLabel } from "@/config/contracts";
import { fromPair, marketTrend, sideToZeroForOne, usdcPerWeth } from "@/lib/poincare-sdk";
import { fromWad } from "@/lib/units";
import { keepLastGood } from "@/lib/keepLastGood";

const BUY = sideToZeroForOne(CONTRACTS, "buy");
const hook = { address: CONTRACTS.hook as `0x${string}`, abi: HOOK_ABI } as const;

export type PoolState = {
  /** USDC reserve, raw wei */
  usdc: bigint;
  /** WETH reserve, raw wei */
  weth: bigint;
  /** USDC per WETH */
  price: number;
  kappa: number; // WAD fraction -> number (e.g. 0.03)
  trend: TrendLabel;
  directionalEfficiency: number; // 0..1
  /** Spread a buy (USDC -> WETH) pays this block (projected when available). */
  spreadBuy: number;
  /** Spread a sell (WETH -> USDC) pays this block (projected when available). */
  spreadSell: number;
  /** Live volatility estimate σ̂ (per-block log-return units). 0 on pre-2026-07 hooks. */
  sigma: number;
  /** Vol-scaled base fee in force (fraction). 0 on pre-2026-07 hooks. */
  fee: number;
  /** v3 emergency pause: swaps and deposits stop, withdrawals stay open. false on older hooks. */
  paused: boolean;
  /** v3 protocol cut, as fractions of the fee and of the spread. null on older hooks. */
  protocolShare: { fee: number; spread: number } | null;
  loading: boolean;
  /** False until reserves and fees have been read, so a figure is never shown as zero when it is unknown. */
  known: boolean;
};

/** Live read of the deployed PoincareHook on Base. Polls every block-ish.
 *  Reads that the deployed hook doesn't support yet (older deployment) fail soft and
 *  fall back: previewSpread -> effectiveSpread, sigma/fee -> 0, paused -> false. */
export function usePoolState(): PoolState {
  const { data, isLoading } = useReadContracts({
    contracts: [
      { ...hook, functionName: "reserves" },
      { ...hook, functionName: "kappa" },
      { ...hook, functionName: "trend" },
      { ...hook, functionName: "directionalEfficiency" },
      { ...hook, functionName: "effectiveSpread", args: [BUY] },
      { ...hook, functionName: "effectiveSpread", args: [!BUY] },
      { ...hook, functionName: "previewSpread", args: [BUY] },
      { ...hook, functionName: "previewSpread", args: [!BUY] },
      { ...hook, functionName: "sigmaWad" },
      { ...hook, functionName: "currentFeeWad" },
      { ...hook, functionName: "paused" },
      { ...hook, functionName: "protocolFeeShareBps" },
      { ...hook, functionName: "protocolSpreadShareBps" },
    ],
    query: { enabled: IS_LIVE, refetchInterval: 4000, structuralSharing: keepLastGood },
  });

  const reserves = data?.[0]?.result as readonly [bigint, bigint] | undefined;
  const { usdc, weth } = fromPair(CONTRACTS, reserves ?? [0n, 0n]);

  const kappaRaw = (data?.[1]?.result as bigint) ?? 0n;
  const trendIdx = Number((data?.[2]?.result as number | bigint) ?? 0);
  const dRaw = (data?.[3]?.result as bigint) ?? 0n;

  // Prefer the this-block projection; fall back to the stored spread on older hooks.
  const previewBuy = data?.[6]?.result as readonly [bigint, bigint] | undefined;
  const previewSell = data?.[7]?.result as readonly [bigint, bigint] | undefined;
  const sBuy = previewBuy?.[0] ?? ((data?.[4]?.result as bigint) ?? 0n);
  const sSell = previewSell?.[0] ?? ((data?.[5]?.result as bigint) ?? 0n);
  const feeWad = previewBuy?.[1] ?? ((data?.[9]?.result as bigint) ?? 0n);
  const feeShare = data?.[11]?.result as number | undefined;
  const spreadShare = data?.[12]?.result as number | undefined;

  return {
    usdc,
    weth,
    price: usdcPerWeth(CONTRACTS, { usdc, weth }),
    kappa: fromWad(kappaRaw),
    trend: marketTrend(CONTRACTS, trendIdx),
    directionalEfficiency: fromWad(dRaw),
    spreadBuy: fromWad(sBuy),
    spreadSell: fromWad(sSell),
    sigma: fromWad((data?.[8]?.result as bigint) ?? 0n),
    fee: fromWad(feeWad),
    paused: data?.[10]?.result === true,
    protocolShare: feeShare === undefined || spreadShare === undefined ? null : { fee: feeShare / 10_000, spread: spreadShare / 10_000 },
    loading: isLoading,
    known: reserves !== undefined && (previewBuy !== undefined || data?.[9]?.result !== undefined),
  };
}
