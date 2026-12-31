import { useQuery } from "@tanstack/react-query";
import { IS_MAINNET } from "@/config/contracts";
import { independentMarketPrice } from "@/lib/marketCheck";

/** ETH's market price in USD (Chainlink on Base, through the second RPC): a check on the pool's price,
 *  which never reads it. `unknown` is true once it was asked for and could not be had. */
export function useMarketPrice(): { market: number | null; unknown: boolean } {
  const { data } = useQuery({ queryKey: ["marketPrice"], queryFn: independentMarketPrice, enabled: IS_MAINNET, refetchInterval: 30_000 });
  return { market: data ?? null, unknown: data === null };
}
