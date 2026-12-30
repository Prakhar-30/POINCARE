import { useBlock } from "wagmi";
import { IS_LIVE } from "@/config/contracts";

/** True when the chain cannot be read, or the RPC is serving old blocks: figures on screen may be stale. */
/** 30 s = 150 blocks on Base, 30 on Unichain Sepolia: slack for clock skew, not for a lagging RPC. */
const STALE_AFTER_S = 30;

export function useChainOffline(): boolean {
  const { data, isError } = useBlock({ query: { enabled: IS_LIVE, refetchInterval: 15_000, retry: 2 } });
  return isError || (data !== undefined && Date.now() / 1000 - Number(data.timestamp) > STALE_AFTER_S);
}
