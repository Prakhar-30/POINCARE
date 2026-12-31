import { isAddress, type Address } from "viem";
import { CONTRACTS, hasLaunchFactory } from "@/config/contracts";
import { useUrlParams } from "@/hooks/useParam";

/** A launched token and what it is paired with; null is the main WETH / USDC pool. */
export type Pair = { token: Address; quote: Address } | null;

/** The pool Swap and Earn work on, from the URL (`&token=0x…&quote=0x…`), so any page can link to it. */
export function usePair(): [Pair, (p: Pair, clear?: Record<string, "">) => void] {
  const [params, write] = useUrlParams();
  const token = params.get("token") ?? "";
  const quote = params.get("quote") ?? CONTRACTS.weth;
  const pair = hasLaunchFactory && isAddress(token, { strict: false }) && isAddress(quote, { strict: false }) ? { token, quote } : null;
  return [pair, (p, clear) => write({ ...clear, token: p?.token ?? "", quote: p?.quote ?? "" })];
}
