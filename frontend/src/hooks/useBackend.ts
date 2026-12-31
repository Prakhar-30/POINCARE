import { useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchDailyEarnings, fetchLpEvents, fetchPoolTotals, fetchTape, fetchWalletProfile, fetchWalletSwaps, fetchWalletTotals, subscribeSwaps, touchWallet } from "@/lib/db";
import { queryFailed } from "@/lib/queryFailed";

/** Register the connected wallet once per browser session; first sight counts it as
 *  a new user, every later session as a returning one (see v_wallet_totals). */
export function useWalletIdentity() {
  const { address, isConnected } = useAccount();
  useEffect(() => {
    if (!isConnected || !address) return;
    const key = `poincare-touched-${address.toLowerCase()}`;
    if (sessionStorage.getItem(key)) return; // one visit per session, not per page load
    sessionStorage.setItem(key, "1");
    void touchWallet(address);
  }, [isConnected, address]);
}

/** Pool-wide totals (LVR avoided, volume), polled. */
export function usePoolTotals() {
  return useQuery({ queryKey: ["poolTotals"], queryFn: fetchPoolTotals, refetchInterval: 20_000 });
}

/** Volume and LP earnings per day, all time (for the Analytics chart). */
export function useDailyEarnings() {
  return useQuery({ queryKey: ["dailyEarnings"], queryFn: fetchDailyEarnings, staleTime: 60_000, refetchInterval: 60_000 });
}

/** User counts: total / new this week / returning / active 24h. */
export function useWalletTotals() {
  return useQuery({ queryKey: ["walletTotals"], queryFn: fetchWalletTotals, refetchInterval: 30000 });
}

/** Everything the app has recorded for the connected wallet: profile, swaps, liquidity events. */
export function useWalletActivity() {
  const { address } = useAccount();
  const enabled = Boolean(address);
  const addr = address ?? "";
  const profile = useQuery({ queryKey: ["walletProfile", addr], queryFn: () => fetchWalletProfile(addr), enabled, refetchInterval: 60000 });
  const swaps = useQuery({ queryKey: ["walletSwaps", addr], queryFn: () => fetchWalletSwaps(addr), enabled, refetchInterval: 15000 });
  const lp = useQuery({ queryKey: ["walletLp", addr], queryFn: () => fetchLpEvents(addr), enabled, refetchInterval: 15000 });

  return {
    address,
    profile: profile.data ?? null,
    swaps: swaps.data ?? [],
    lpEvents: lp.data ?? [],
    /** The history could not be read: an empty list is then unknown, not "no trades". */
    failed: queryFailed(swaps) || queryFailed(lp),
    loading: profile.isLoading || swaps.isLoading || lp.isLoading,
  };
}

/** The pool's latest swaps, kept fresh by realtime inserts. `loadMore` widens the window. */
export function useTape(page = 20) {
  const qc = useQueryClient();
  const [limit, setLimit] = useState(page);
  const q = useQuery({ queryKey: ["tape", limit], queryFn: () => fetchTape(limit), refetchInterval: 30_000, placeholderData: keepPreviousData });

  useEffect(() => subscribeSwaps(() => {
    void qc.invalidateQueries({ queryKey: ["tape"] });
    void qc.invalidateQueries({ queryKey: ["poolTotals"] });
  }), [qc]);

  const rows = q.data ?? [];
  return { rows, loadMore: () => setLimit((l) => l + page), hasMore: rows.length >= limit, loading: q.isLoading, loadingMore: q.isPlaceholderData };
}
