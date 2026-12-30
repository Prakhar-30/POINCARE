import { createPublicClient, http, parseAbi } from "viem";
import { CONTRACTS, IS_MAINNET } from "@/config/contracts";

/** Chainlink ETH / USD on Base (8 decimals). */
export const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
export const FEED_MAX_AGE = 3 * 3600; // seconds; the feed updates at least every 20 minutes
export const FEED_ABI = parseAbi(["function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)"]);
/** How far below the market a swap may fill before the app refuses to send it. */
export const MAX_BELOW_MARKET = 0.05;

// the chain's public endpoint, never VITE_RPC_URL: a wrong or compromised RPC must not set both the
// quote and the check against it
const independent = createPublicClient({ transport: http(CONTRACTS.rpcUrl, { timeout: 8_000 }) });

/** ETH's market price in USD from a second RPC, or null (testnet, stale feed, unreachable). */
export async function independentMarketPrice(): Promise<number | null> {
  if (!IS_MAINNET) return null;
  try {
    const r = await independent.readContract({ address: ETH_USD_FEED, abi: FEED_ABI, functionName: "latestRoundData" });
    return r[1] > 0n && Date.now() / 1000 - Number(r[3]) <= FEED_MAX_AGE ? Number(r[1]) / 1e8 : null;
  } catch {
    return null;
  }
}

/** How much worse than the market a swap fills (0.03 = 3% worse); 0 when it is better or unknown. */
export const belowMarket = (buying: boolean, execPrice: number, market: number | null) =>
  !market || !(execPrice > 0) ? 0 : Math.max(0, buying ? execPrice / market - 1 : 1 - execPrice / market);
