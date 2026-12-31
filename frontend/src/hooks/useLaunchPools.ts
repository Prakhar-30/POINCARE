import { useRef } from "react";
import { useQueries } from "@tanstack/react-query";
import { useAccount, useBalance, usePublicClient, useReadContracts } from "wagmi";
import { zeroAddress, type Address } from "viem";
import { CONTRACTS, ERC20_ABI, HOOK_ABI, LAUNCH_FACTORY_ABI, hasLaunchFactory } from "@/config/contracts";
import { shorten } from "@/lib/format";
import { NATIVE } from "@/lib/launch";

export type LaunchToken = { address: Address; symbol: string; decimals: number };

export type LaunchPool = {
  hook: Address;
  /** The listed side and the quote side, whichever sorts first on chain. */
  token: LaunchToken;
  quote: LaunchToken;
  rToken: bigint;
  rQuote: bigint;
  supply: bigint;
  /** The connected wallet's LP shares (18 decimals). */
  shares: bigint;
  paused: boolean;
};

const factory = { address: CONTRACTS.launchFactory as Address, abi: LAUNCH_FACTORY_ABI } as const;
const NATIVE_TOKEN: LaunchToken = { address: NATIVE, symbol: CONTRACTS.nativeSymbol, decimals: 18 };
const unique = (xs: Address[]) => [...new Set(xs.map((x) => x.toLowerCase()))] as Address[];
const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();
const refetchInterval = 8000;
/** A token names itself, so its symbol is untrusted text: no control, text-direction or invisible
 *  characters, no stacked accents, and short. */
const INVISIBLE = /[\p{C}\p{Z}\p{DI}\u2800]/gu;
const RESERVED = new Set(["ETH", "WETH", "USDC", CONTRACTS.nativeSymbol.toUpperCase()]);
const OURS = [NATIVE, CONTRACTS.weth, CONTRACTS.usdc];
export const cleanSymbol = (s: string, a: Address) => {
  const t = [...s.normalize("NFKC").replace(INVISIBLE, "").replace(/(\p{M}{2})\p{M}+/gu, "$1")].slice(0, 12).join("") || "?";
  // anyone can call a token "USDC", or spell it with look-alike letters: a name that is ours or is
  // not plain ASCII carries the end of its address, unless the token is ours
  const plain = /^[\x21-\x7e]+$/.test(t) && !RESERVED.has(t.toUpperCase());
  return plain || OURS.some((o) => same(o, a)) ? t : `${t}·${a.slice(-4)}`;
};

/**
 * Everything the Launch screen shows, read from the factory in three batched rounds: what it
 * lists and has opened, then each entry's state, then the tokens' symbols and decimals.
 */
export function useLaunchPools() {
  const { address } = useAccount();
  const me = address ?? zeroAddress;
  const client = usePublicClient();

  const lists = useReadContracts({
    contracts: [
      { ...factory, functionName: "tokens" },
      { ...factory, functionName: "quotes" },
      { ...factory, functionName: "pools" },
    ],
    query: { enabled: hasLaunchFactory, refetchInterval },
  });
  const tokenAddrs = unique((lists.data?.[0]?.result as Address[] | undefined) ?? []);
  const quoteAddrs = unique((lists.data?.[1]?.result as Address[] | undefined) ?? []);
  const hooks = (lists.data?.[2]?.result as Address[] | undefined) ?? [];

  const state = useReadContracts({
    contracts: [
      ...tokenAddrs.map((t) => ({ ...factory, functionName: "listed", args: [t] }) as const),
      ...quoteAddrs.map((q) => ({ ...factory, functionName: "isQuote", args: [q] }) as const),
      ...hooks.flatMap((h) => {
        const hook = { address: h, abi: HOOK_ABI } as const;
        return [
          { ...hook, functionName: "poolKey" },
          { ...hook, functionName: "reserves" },
          { ...hook, functionName: "totalSupply" },
          { ...hook, functionName: "balanceOf", args: [me] },
          { ...hook, functionName: "paused" },
        ] as const;
      }),
    ],
    query: { enabled: lists.isSuccess, refetchInterval },
  });
  const at = (i: number) => state.data?.[i]?.result;
  const listedTokens = tokenAddrs.filter((_, i) => at(i) === true);
  const liveQuotes = quoteAddrs.filter((_, i) => at(tokenAddrs.length + i) === true);
  const poolAt = (i: number) => tokenAddrs.length + quoteAddrs.length + i * 5;
  const keys = hooks.map((_, i) => at(poolAt(i)) as readonly [Address, Address, number, number, Address] | undefined);

  const erc20s = unique([...tokenAddrs, ...quoteAddrs, ...keys.flatMap((k) => (k ? [k[0], k[1]] : []))]).filter((a) => a !== NATIVE);
  // one request each: a token that burns all the gas or answers nonsense can only break its own row
  const meta = useQueries({
    queries: erc20s.map((address) => ({
      queryKey: ["token-meta", address],
      queryFn: async () => {
        const [symbol, decimals] = await Promise.allSettled([
          client!.readContract({ address, abi: ERC20_ABI, functionName: "symbol" }),
          client!.readContract({ address, abi: ERC20_ABI, functionName: "decimals" }),
        ]);
        return {
          symbol: symbol.status === "fulfilled" ? cleanSymbol(symbol.value, address) : shorten(address),
          decimals: decimals.status === "fulfilled" ? decimals.value : undefined,
        };
      },
      enabled: !!client,
      staleTime: Infinity,
    })),
  });
  const tokenOf = (a: Address): LaunchToken | undefined => {
    if (a === NATIVE) return NATIVE_TOKEN;
    const m = meta[erc20s.findIndex((x) => same(x, a))]?.data;
    return m && { address: a, symbol: m.symbol, decimals: m.decimals ?? 18 };
  };

  const pools: LaunchPool[] = hooks.flatMap((hook, i) => {
    const k = keys[i];
    const token0 = k && tokenOf(k[0]);
    const token1 = k && tokenOf(k[1]);
    if (!token0 || !token1) return [];
    const [r0, r1] = (at(poolAt(i) + 1) as readonly [bigint, bigint] | undefined) ?? [0n, 0n];
    const quoteFirst = quoteAddrs.some((q) => same(q, token0.address));
    return [{
      hook,
      token: quoteFirst ? token1 : token0,
      quote: quoteFirst ? token0 : token1,
      rToken: quoteFirst ? r1 : r0,
      rQuote: quoteFirst ? r0 : r1,
      supply: (at(poolAt(i) + 2) as bigint | undefined) ?? 0n,
      shares: (at(poolAt(i) + 3) as bigint | undefined) ?? 0n,
      paused: at(poolAt(i) + 4) === true,
    }];
  });

  const defined = <T,>(x: T | undefined): x is T => x !== undefined;
  const loading = hasLaunchFactory && (lists.isLoading || state.isLoading || meta.some((m) => m.isLoading));
  const read = { me, tokens: listedTokens.map(tokenOf).filter(defined), quotes: liveQuotes.map(tokenOf).filter(defined), pools };
  // A new pool, token or wallet is a new question to the chain. Until its answer is here the last one
  // stays, or a ticket being filled in would disappear; another wallet's deposits never do.
  const last = useRef<typeof read>(undefined);
  if (!loading) last.current = read;
  const shown = last.current ?? read;
  const shownPools = shown.me === me ? shown.pools : shown.pools.map((p) => ({ ...p, shares: 0n }));
  return {
    tokens: shown.tokens,
    quotes: shown.quotes,
    pools: shownPools,
    /** The pool of `token` against `quote`, if it has been opened. */
    poolFor: (token: Address, quote: Address) => shownPools.find((p) => same(p.token.address, token) && same(p.quote.address, quote)),
    loading: loading && !last.current,
    error: lists.isError,
    refetch: () => { void lists.refetch(); void state.refetch(); },
  };
}

/** The connected wallet's balance of a launch token or native ETH, in base units. */
export function useTokenBalance(token?: LaunchToken) {
  const { address } = useAccount();
  const native = token?.address === NATIVE;
  const eth = useBalance({ address, query: { enabled: !!address && native, refetchInterval } });
  const erc = useReadContracts({
    contracts: [{ address: token?.address as Address, abi: ERC20_ABI, functionName: "balanceOf", args: [address ?? zeroAddress] }],
    query: { enabled: !!address && !!token && !native, refetchInterval },
  });
  return {
    value: native ? eth.data?.value : (erc.data?.[0]?.result as bigint | undefined),
    refetch: () => { void eth.refetch(); void erc.refetch(); },
  };
}
