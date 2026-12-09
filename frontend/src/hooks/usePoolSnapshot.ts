import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { API_BASE } from "@/config/api";
import type { TrendLabel } from "@/config/contracts";
import { fromWei } from "@/lib/units";
import { usePoolState } from "@/hooks/usePoolState";

/**
 * The pool's size and state right now, read two ways.
 *
 * First choice is the browser's own read of the hook (usePoolState, refreshed every few seconds).
 * If that read has failed (the public RPC is down or rate limiting), the same figures come from
 * Poincaré's API, which reads the chain server-side through its own endpoint. Either way the
 * numbers are on-chain state; `source` says which path produced them.
 */
export type PoolSnapshot = {
  /** USDC and WETH held by the pool, in tokens. */
  usdc: number;
  weth: number;
  /** USDC per WETH. */
  price: number;
  /** Pool value in USDC: USDC + WETH at the pool price. */
  tvl: number;
  trend: TrendLabel;
  /** Spread charged to buyers / sellers of WETH right now (fractions). */
  buy: number;
  sell: number;
  source: "chain" | "api";
};

const DEAD = "0x000000000000000000000000000000000000dEaD";

async function fetchJson(path: string) {
  const res = await fetch(`${API_BASE}${path}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** The API path: reserves from /lp/position (for any owner), state from /regime. */
async function fetchFromApi(): Promise<PoolSnapshot> {
  const [lp, rg] = await Promise.all([fetchJson(`/lp/position?owner=${DEAD}`), fetchJson("/regime")]);
  const usdc = fromWei(BigInt(lp.reserves.usdc), "USDC");
  const weth = fromWei(BigInt(lp.reserves.weth), "WETH");
  const price = Number(lp.price) || (weth > 0 ? usdc / weth : 0);
  const r = rg.regime ?? {};
  const trend: TrendLabel = r.trend === "up" || r.trend === "down" ? r.trend : "none";
  return { usdc, weth, price, tvl: usdc + weth * price, trend, buy: Number(r.spread?.buy) || 0, sell: Number(r.spread?.sell) || 0, source: "api" };
}

export function usePoolSnapshot(): { data: PoolSnapshot | null; loading: boolean } {
  const s = usePoolState();
  const chainOk = s.r1 > 0n && s.price > 0;
  // Only asked when the browser's own read came back empty.
  const api = useQuery({
    queryKey: ["poolSnapshotApi"],
    queryFn: fetchFromApi,
    enabled: !s.loading && !chainOk,
    refetchInterval: 30_000,
    retry: 1,
  });
  // Memoised so the object keeps its identity until a figure changes.
  const chain = useMemo<PoolSnapshot | null>(() => {
    if (!chainOk) return null;
    const usdc = fromWei(s.r0, "USDC");
    const weth = fromWei(s.r1, "WETH");
    return { usdc, weth, price: s.price, tvl: usdc + weth * s.price, trend: s.trend, buy: s.spreadZeroForOne, sell: s.spreadOneForZero, source: "chain" };
  }, [chainOk, s.r0, s.r1, s.price, s.trend, s.spreadZeroForOne, s.spreadOneForZero]);
  if (chain) return { data: chain, loading: false };
  return { data: api.data ?? null, loading: s.loading || api.isLoading };
}
