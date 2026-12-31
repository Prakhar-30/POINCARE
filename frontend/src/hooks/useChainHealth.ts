import { useRef } from "react";
import { useBlock } from "wagmi";
import { IS_LIVE } from "@/config/contracts";
import { queryFailed } from "@/lib/queryFailed";

/** 45 s without a new block (they come every second or faster), or a last block this far behind the
 *  device: minutes of slack, because a device clock can be off by that much. */
const STUCK_AFTER_MS = 45_000;
const BEHIND_S = 300;

/** True when the chain cannot be read, or the RPC is serving old blocks: figures on screen may be stale. */
export function useChainOffline(): boolean {
  const block = useBlock({ query: { enabled: IS_LIVE, refetchInterval: 15_000, retry: 1 } });
  const newest = useRef({ number: -1n, at: 0 });
  if (block.data && block.data.number > newest.current.number) newest.current = { number: block.data.number, at: block.dataUpdatedAt };
  if (queryFailed(block)) return true;
  if (!block.data) return false;
  return block.dataUpdatedAt - newest.current.at > STUCK_AFTER_MS || block.dataUpdatedAt / 1000 - Number(block.data.timestamp) > BEHIND_S;
}
