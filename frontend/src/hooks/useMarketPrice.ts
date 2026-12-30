import { parseAbi } from "viem";
import { useReadContract } from "wagmi";
import { IS_MAINNET } from "@/config/contracts";

/** Chainlink ETH / USD on Base (8 decimals). Only a sanity check on what is shown: the pool never reads it. */
const FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
const MAX_AGE = 3 * 3600; // seconds; the feed updates at least every 20 minutes

/** ETH's market price in USD, or null when unknown (testnet, or an old or missing answer). */
export function useMarketPrice(): number | null {
  const { data } = useReadContract({
    address: FEED,
    abi: parseAbi(["function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)"]),
    functionName: "latestRoundData",
    query: { enabled: IS_MAINNET, refetchInterval: 30_000 },
  });
  if (!data || data[1] <= 0n || Date.now() / 1000 - Number(data[3]) > MAX_AGE) return null;
  return Number(data[1]) / 1e8;
}
