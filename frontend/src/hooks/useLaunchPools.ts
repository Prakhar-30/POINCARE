import { useAccount, useBalance, useReadContracts } from "wagmi";
import { zeroAddress, type Address } from "viem";
import { CONTRACTS, ERC20_ABI, HOOK_ABI, LAUNCH_FACTORY_ABI, hasLaunchFactory } from "@/config/contracts";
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
const INVISIBLE = /[\p{C}\p{Z}\u115F\u1160\u3164\uFFA0\u2800]/gu;
/** Latin look-alikes from other scripts, folded before comparing with our own symbols. */
const LOOKALIKE: Record<string, string> = { А: "A", В: "B", С: "C", Е: "E", Н: "H", Т: "T", Ѕ: "S", Ԁ: "D", Ԝ: "W", Ս: "U", Ϲ: "C", Ε: "E", Η: "H", Τ: "T", Ꭰ: "D", Ꮃ: "W", Ꮪ: "S", Ꮯ: "C", Ꭼ: "E", Ꮋ: "H", Ꭲ: "T" };
const RESERVED = new Set(["ETH", "WETH", "USDC", CONTRACTS.nativeSymbol.toUpperCase()]);
const OURS = [NATIVE, CONTRACTS.weth, CONTRACTS.usdc];
const cleanSymbol = (s: string, a: Address) => {
  const t = [...s.normalize("NFKC").replace(INVISIBLE, "").replace(/(\p{M}{2})\p{M}+/gu, "$1")].slice(0, 12).join("") || "?";
  const folded = [...t.toUpperCase()].map((c) => LOOKALIKE[c] ?? c).join("");
  // anyone can call a token "USDC": one that is not ours carries the end of its address
  return RESERVED.has(folded) && !OURS.some((o) => same(o, a)) ? `${t}·${a.slice(-4)}` : t;
};

/**
 * Everything the Launch screen shows, read from the factory in three batched rounds: what it
 * lists and has opened, then each entry's state, then the tokens' symbols and decimals.
 */
export function useLaunchPools() {
  const { address } = useAccount();
  const me = address ?? zeroAddress;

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
  const meta = useReadContracts({
    contracts: erc20s.flatMap((a) => [
      { address: a, abi: ERC20_ABI, functionName: "symbol" },
      { address: a, abi: ERC20_ABI, functionName: "decimals" },
    ] as const),
    query: { enabled: erc20s.length > 0, staleTime: Infinity },
  });
  const tokenOf = (a: Address): LaunchToken | undefined => {
    if (a === NATIVE) return NATIVE_TOKEN;
    const i = erc20s.findIndex((x) => same(x, a));
    const symbol = meta.data?.[2 * i]?.result as string | undefined;
    const decimals = meta.data?.[2 * i + 1]?.result as number | undefined;
    return symbol === undefined || decimals === undefined ? undefined : { address: a, symbol: cleanSymbol(symbol, a), decimals };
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
  return {
    tokens: listedTokens.map(tokenOf).filter(defined),
    quotes: liveQuotes.map(tokenOf).filter(defined),
    pools,
    /** The pool of `token` against `quote`, if it has been opened. */
    poolFor: (token: Address, quote: Address) => pools.find((p) => same(p.token.address, token) && same(p.quote.address, quote)),
    loading: hasLaunchFactory && (lists.isLoading || state.isLoading || meta.isLoading),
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
