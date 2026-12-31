import type { Address, PublicClient } from "viem";
import { CONTRACTS, QUOTER_ABI } from "@/config/contracts";
import { NATIVE, sameAddress, sortPair } from "@/lib/launch";
import type { LaunchPool } from "@/hooks/useLaunchPools";

/** The v4 key of a launch pool and the direction of a trade in it. */
export function launchTrade(pool: LaunchPool, buying: boolean) {
  const [currency0, currency1] = sortPair(pool.token.address, pool.quote.address);
  const [pay, get] = buying ? [pool.quote, pool.token] : [pool.token, pool.quote];
  return {
    key: { currency0, currency1, fee: CONTRACTS.fee, tickSpacing: CONTRACTS.tickSpacing, hooks: pool.hook } as const,
    zeroForOne: sameAddress(pay.address, currency0),
    pay,
    get,
    payNative: pay.address === NATIVE,
  };
}

/** What `amount` in would give right now, from the pool's own code. */
export async function quoteLaunch(client: Pick<PublicClient, "simulateContract">, pool: LaunchPool, buying: boolean, amount: bigint): Promise<bigint> {
  const { key, zeroForOne } = launchTrade(pool, buying);
  const { result } = await client.simulateContract({
    address: CONTRACTS.quoter as Address, abi: QUOTER_ABI, functionName: "quoteExactInputSingle",
    args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }],
  });
  return result[0];
}
