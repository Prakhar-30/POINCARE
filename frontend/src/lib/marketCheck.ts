import { createPublicClient, http, isAddressEqual, parseAbi, zeroAddress, type Address } from "viem";
import { CONTRACTS, IS_MAINNET, LAUNCH_FACTORY_ABI } from "@/config/contracts";
import { quoteLaunch } from "@/lib/launchQuote";
import type { LaunchPool } from "@/hooks/useLaunchPools";

/** Chainlink ETH / USD on Base (8 decimals). */
export const ETH_USD_FEED = "0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70";
export const FEED_MAX_AGE = 3 * 3600; // seconds; the feed updates at least every 20 minutes
export const FEED_ABI = parseAbi(["function latestRoundData() view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80)"]);
/** How far from the market a price may be before it takes a consent, or a swap is refused. */
export const MAX_OFF_MARKET = 0.05;

// the chain's public endpoint, never VITE_RPC_URL: a wrong or compromised RPC must not set both the
// quote and the check against it
const independent = createPublicClient({ transport: http(CONTRACTS.rpcUrl, { timeout: 8_000 }) });

/** The launch factory's own answer for a pair's pool, from that second RPC: the address about to be approved must match it. */
export async function confirmLaunchPool(token: Address, quote: Address, hook: Address): Promise<void> {
  for (let tries = 0; ; tries++) {
    const pool = await independent.readContract({ address: CONTRACTS.launchFactory as Address, abi: LAUNCH_FACTORY_ABI, functionName: "poolOf", args: [token, quote] }).catch(() => null);
    if (pool && isAddressEqual(pool, hook)) return;
    // a pool opened a moment ago may not have reached the second RPC yet
    if (tries === 4 || (pool && !isAddressEqual(pool, zeroAddress))) throw new Error("This pool's address could not be confirmed with a second source. Nothing was approved. Try again in a moment.");
    await new Promise((r) => setTimeout(r, 1_500));
  }
}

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

/** What a launch pool pays, asked through that second RPC. A new token has no market price to compare with,
 *  so this is what stops one wrong RPC from setting the minimum of a trade. */
export async function confirmLaunchQuote(pool: LaunchPool, buying: boolean, amount: bigint, min: bigint): Promise<void> {
  const out = await quoteLaunch(independent, pool, buying, amount).catch(() => null);
  if (out === null) throw new Error("The price could not be checked with a second source. Nothing was sent. Try again in a moment.");
  // the two sources can be a block apart; anything more means one of them is wrong
  if (min * 100n < out * 90n) throw new Error("The price could not be confirmed: two sources disagree. Nothing was sent. Try again in a moment.");
}
