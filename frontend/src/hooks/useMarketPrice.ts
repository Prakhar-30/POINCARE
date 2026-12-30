import { useReadContract } from "wagmi";
import { IS_MAINNET } from "@/config/contracts";
import { ETH_USD_FEED as FEED, FEED_ABI, FEED_MAX_AGE as MAX_AGE } from "@/lib/marketCheck";

/** Chainlink ETH / USD on Base: a sanity check on what is shown (the pool never reads it). */

/** ETH's market price in USD, or null when unknown (testnet, or an old or missing answer). */
export function useMarketPrice(): number | null {
  const { data } = useReadContract({
    address: FEED,
    abi: FEED_ABI,
    functionName: "latestRoundData",
    query: { enabled: IS_MAINNET, refetchInterval: 30_000 },
  });
  if (!data || data[1] <= 0n || Date.now() / 1000 - Number(data[3]) > MAX_AGE) return null;
  return Number(data[1]) / 1e8;
}
