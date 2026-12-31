import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { formatUnits } from "viem";
import type { ChartOf } from "@/components/ui/PoolChart";
import { CONTRACTS } from "@/config/contracts";
import type { LaunchPool } from "@/hooks/useLaunchPools";
import { useMarketPrice } from "@/hooks/useMarketPrice";
import type { ChartTrade } from "@/hooks/usePriceSeries";
import { fetchLaunchDays, fetchLaunchTradeBefore, fetchLaunchTrades, type LaunchTradeRow } from "@/lib/db";
import { fmtNum, fmtPrice, fmtUsd } from "@/lib/format";
import { sameAddress, sortPair } from "@/lib/launch";

const units = (v: bigint, decimals: number) => Math.abs(Number(formatUnits(v, decimals)));
const tokenIsFirst = (p: LaunchPool) => sameAddress(sortPair(p.token.address, p.quote.address)[0], p.token.address);

/** Two amounts in currency order, as [token, quote]. */
const inPair = <T,>(p: LaunchPool, a: T, b: T): [T, T] => (tokenIsFirst(p) ? [a, b] : [b, a]);

/** Quote per token of a pool holding these amounts; 0 when it holds none. */
const priceAt = (p: LaunchPool, token: bigint, quote: bigint) => (token > 0n ? units(quote, p.quote.decimals) / units(token, p.token.decimals) : 0);

/** A stored trade as the chart reads it: at the pool's price after it, not at what one trader paid. */
function readTrade(pool: LaunchPool, r: LaunchTradeRow): ChartTrade {
  const [token, quote] = inPair(pool, BigInt(r.amount0), BigInt(r.amount1));
  return {
    t: Date.parse(r.ts), p: priceAt(pool, ...inPair(pool, BigInt(r.reserve0), BigInt(r.reserve1))), buy: quote > 0n,
    base: units(token, pool.token.decimals), quote: units(quote, pool.quote.decimals),
  };
}

/** A pool's price chart, in the token it is paired with. */
export function useLaunchChart(pool: LaunchPool): ChartOf {
  // the pool object is new on every poll; the chart changes only with the pair
  return useMemo(() => {
    const read = (rows: LaunchTradeRow[]) => rows.map((r) => readTrade(pool, r)).filter((x) => x.p > 0);
    const { symbol } = pool.quote;
    return {
      source: {
        key: pool.hook,
        since: async (iso, limit) => read(await fetchLaunchTrades(pool.hook, iso, limit)),
        before: async (iso) => {
          const r = await fetchLaunchTradeBefore(pool.hook, iso);
          return r && readTrade(pool, r);
        },
      },
      base: pool.token.symbol,
      quote: symbol,
      price: (p) => `${fmtPrice(p)} ${symbol}`,
      axis: fmtPrice,
      value: (q) => `${fmtNum(q, q >= 1 ? 2 : 5)} ${symbol}`,
    };
  }, [pool.hook, pool.token.symbol, pool.token.decimals, pool.quote.symbol]); // eslint-disable-line react-hooks/exhaustive-deps
}

export type LaunchStats = {
  /** Quote per token. */
  price: number;
  /** Dollars per quote token; null when the ETH price is not known. */
  usd: number | null;
  /** What the pool holds on both sides, in the quote token. */
  liquidity: number;
  /** Null while unread, or when the history cannot be reached. */
  day: { change: number; volume: number; trades: number } | null;
};

/** Price, size and last 24 hours of each pool: the first two from the chain, the last from the index. */
export function useLaunchStats(pools: LaunchPool[]): (p: LaunchPool) => LaunchStats {
  const { market } = useMarketPrice();
  const hooks = pools.map((p) => p.hook);
  const days = useQuery({ queryKey: ["launchDays", hooks.join()], queryFn: () => fetchLaunchDays(hooks), enabled: hooks.length > 0, refetchInterval: 20_000 });

  return (p) => {
    const price = priceAt(p, p.rToken, p.rQuote);
    const row = days.data?.find((d) => sameAddress(d.hook, p.hook));
    const open = row && priceAt(p, ...inPair(p, BigInt(row.open0), BigInt(row.open1)));
    return {
      price,
      usd: sameAddress(p.quote.address, CONTRACTS.usdc) ? 1 : market,
      liquidity: 2 * units(p.rQuote, p.quote.decimals),
      day: !days.data ? null : {
        change: open && price ? price / open - 1 : 0,
        volume: row ? units(BigInt(inPair(p, row.volume0, row.volume1)[1]), p.quote.decimals) : 0,
        trades: row?.swaps ?? 0,
      },
    };
  };
}

/** The connected wallet's part of a pool, 0 to 1. */
export const shareOf = (p: LaunchPool) => (p.supply > 0n ? Number((p.shares * 1_000_000_000n) / p.supply) / 1e9 : 0);

/** An amount of the quote token in dollars, or in the token itself when its price is not known. */
export function quoteValue(v: number, s: LaunchStats, symbol: string) {
  if (s.usd === null) return `${fmtNum(v, v >= 1 ? 2 : 5)} ${symbol}`;
  const usd = v * s.usd;
  return fmtUsd(usd, { compact: usd >= 1e4, dp: usd >= 1e4 ? 1 : 2 });
}

export const tokenPrice = (s: LaunchStats, symbol: string) =>
  s.price === 0 ? "—" : s.usd === null ? `${fmtPrice(s.price)} ${symbol}` : `$${fmtPrice(s.price * s.usd)}`;
