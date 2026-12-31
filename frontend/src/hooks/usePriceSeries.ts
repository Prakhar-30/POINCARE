import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { fetchPriceBefore, fetchPriceSeries, priceOf, type PricePoint } from "@/lib/db";
import { queryFailed } from "@/lib/queryFailed";

export const PRICE_WINDOWS = [
  { key: "1H", ms: 3_600_000 },
  { key: "24H", ms: 86_400_000 },
  { key: "7D", ms: 7 * 86_400_000 },
  { key: "30D", ms: 30 * 86_400_000 },
  { key: "All", ms: Infinity },
] as const;
export type PriceWindowKey = (typeof PRICE_WINDOWS)[number]["key"];

/** `base` is the token the price is of, `quote` what it is priced in. */
export type ChartTrade = { t: number; p: number; buy: boolean; base: number; quote: number };

/** Where a chart's trades come from. */
export type PriceSource = {
  key: string;
  /** Trades since a time (null = all), oldest first, the newest `limit`. */
  since: (iso: string | null, limit: number) => Promise<ChartTrade[]>;
  /** The last trade before a time. */
  before: (iso: string) => Promise<ChartTrade | null>;
};

export type PriceSeries = {
  /** Trades inside the window, oldest first, thinned to at most MAX_POINTS. */
  trades: ChartTrade[];
  /** Price carried into the window from the last trade before it; null if there was none. */
  open: number | null;
  /** Window bounds in ms. `end` is now; `start` is now − window (or the first trade, for All). */
  start: number;
  end: number;
  /** True when "All" hit the row cap, so it starts later than the pool's first trade. */
  truncated: boolean;
};

const LIMIT = 5000;
const MAX_POINTS = 400; // plotting resolution

const toTrade = (r: PricePoint): ChartTrade | null => {
  const t = r.ts ? Date.parse(r.ts) : NaN;
  const p = priceOf(r);
  if (!Number.isFinite(t) || !(p > 0)) return null;
  const buy = r.side === "buy_weth";
  return { t, p, buy, base: buy ? r.amount_out : r.amount_in, quote: buy ? r.amount_in : r.amount_out };
};

/** The main pool: USDC per WETH. */
export const POOL_PRICES: PriceSource = {
  key: "pool",
  since: async (iso, limit) => (await fetchPriceSeries(iso, limit)).map(toTrade).filter((x) => x !== null),
  before: async (iso) => { const r = await fetchPriceBefore(iso); return r && toTrade(r); },
};

/**
 * Keeps the closing trade of each time bucket, so a dense window thins evenly across time
 * (not across row count) and the newest trade - the price the header shows - survives exactly.
 */
function thin(trades: ChartTrade[], start: number, end: number): ChartTrade[] {
  if (trades.length <= MAX_POINTS) return trades;
  const width = Math.max(1, (end - start) / MAX_POINTS);
  const out: ChartTrade[] = [];
  let bucket = -1;
  for (const tr of trades) {
    const b = Math.floor((tr.t - start) / width);
    if (b === bucket) out[out.length - 1] = tr;
    else {
      out.push(tr);
      bucket = b;
    }
  }
  return out;
}

/**
 * Price history for a window that ends NOW (wall clock), not at the newest trade.
 *
 * An AMM's price only moves when someone trades, so a quiet window is a flat line at the last
 * price, not an empty chart - and the price the window opens at is the last trade before it,
 * fetched separately, so the change shown is measured from the true opening price.
 */
export function usePriceSeries(source: PriceSource, windowKey: PriceWindowKey) {
  const win = PRICE_WINDOWS.find((w) => w.key === windowKey) ?? PRICE_WINDOWS[4];
  const q = useQuery({
    queryKey: ["priceSeries", source.key, win.key],
    queryFn: async (): Promise<PriceSeries> => {
      const end = Date.now();
      if (win.ms === Infinity) {
        const trades = await source.since(null, LIMIT);
        const start = trades[0]?.t ?? end;
        return { trades: thin(trades, start, end), open: null, start, end, truncated: trades.length >= LIMIT };
      }
      const since = new Date(end - win.ms).toISOString();
      const [trades, before] = await Promise.all([source.since(since, LIMIT), source.before(since)]);
      // a pool younger than the window starts at its first trade, not in the middle of an empty chart
      const start = before || !trades.length ? end - win.ms : trades[0].t;
      return { trades: thin(trades, start, end), open: before?.p ?? null, start, end, truncated: trades.length >= LIMIT };
    },
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

  return { series: q.data ?? null, loading: q.isLoading, failed: queryFailed(q), fetching: q.isFetching };
}
