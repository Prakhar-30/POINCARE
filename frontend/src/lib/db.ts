import { supabase, supabaseReady } from "./supabase";
import { CONTRACTS } from "@/config/contracts";
import { FUNCTIONS_BASE } from "@/config/api";

/** All rows are scoped to the current hook so redeploys don't mix histories. */
const HOOK = CONTRACTS.hook.toLowerCase();

export type SwapRow = {
  id?: number;
  tx_hash: string;
  log_index?: number;
  block_number?: number;
  ts?: string;
  trader: string;
  zero_for_one: boolean;
  side: "buy_weth" | "sell_weth";
  amount_in: number;
  amount_out: number;
  price: number;
  notional_usdc: number;
  kappa: number;
  trend: "none" | "up" | "down";
  spread_frac: number;
  with_trend: boolean;
  lvr_captured_usdc: number;
};

export type LpEvent = {
  tx_hash: string;
  ts?: string;
  wallet: string;
  kind: "add" | "remove";
  shares: number;
  amount0: number;
  amount1: number;
  value_usdc: number;
};

export type PoolTotals = {
  lvr_avoided: number;
  volume_usdc: number;
  swap_count: number;
  volume_24h: number;
};

const lc = (a: string) => a.toLowerCase();

/** Executed USDC/WETH price for a swap, derived from the legs so it is always
 *  positive and finite (the stored `price` can be noisy; the amounts are reliable). */
export function priceOf(t: Pick<SwapRow, "side" | "amount_in" | "amount_out" | "price" | "notional_usdc">): number {
  const weth = t.side === "buy_weth" ? t.amount_out : t.amount_in;
  const usdc = t.side === "buy_weth" ? t.amount_in : t.amount_out;
  if (weth > 0 && usdc > 0) return usdc / weth;
  if (Number.isFinite(t.price) && t.price > 0) return t.price;
  if (t.notional_usdc > 0 && weth > 0) return t.notional_usdc / weth;
  return 0;
}

/** Remember a wallet across sessions: first sight inserts it, every later session
 *  bumps last_seen + visit_count (server-side, so the counts survive any client). */
export async function touchWallet(address: string) {
  if (!supabaseReady) return;
  const { error } = await supabase.rpc("touch_wallet", { addr: lc(address) });
  if (error) console.warn("touchWallet", error.message);
}

export type WalletTotals = {
  total_wallets: number;
  new_7d: number;
  returning_wallets: number;
  active_24h: number;
};

/** Aggregate user counts for the dashboard (total / new this week / returning). */
export async function fetchWalletTotals(): Promise<WalletTotals> {
  const empty: WalletTotals = { total_wallets: 0, new_7d: 0, returning_wallets: 0, active_24h: 0 };
  if (!supabaseReady) return empty;
  const { data } = await supabase.rpc("wallet_totals").single();
  return (data as WalletTotals) ?? empty;
}

// ---- the visitor's own latest actions -----------------------------------------------------------
// Rows are written only by the `indexer` function, from the chain, about once a minute. Until it
// catches up, what this tab just did is kept here and merged in, so it shows at once.

const own: { swaps: SwapRow[]; lp: LpEvent[] } = { swaps: [], lp: [] };
export const noteSwap = (row: SwapRow) => { own.swaps.unshift({ ...row, trader: lc(row.trader), ts: new Date().toISOString() }); };
export const noteLp = (row: LpEvent) => { own.lp.unshift({ ...row, wallet: lc(row.wallet), ts: new Date().toISOString() }); };

/** `rows` with this tab's own rows in front, minus those the index already has. */
function withOwn<T extends { tx_hash: string }>(mine: T[], rows: T[]): T[] {
  const indexed = new Set(rows.map((r) => r.tx_hash));
  return [...mine.filter((r) => !indexed.has(r.tx_hash)), ...rows];
}

/** The `explain` function's written summary, or why there is none. It works from its own figures. */
export async function fetchReport(): Promise<{ body: string; createdAt: string }> {
  const res = await fetch(`${FUNCTIONS_BASE}/explain`, { method: "POST", signal: AbortSignal.timeout(60_000) });
  const out = (await res.json().catch(() => null)) as { body?: string; createdAt?: string; error?: string } | null;
  if (!res.ok || typeof out?.body !== "string" || !out.createdAt) throw new Error(out?.error ?? `HTTP ${res.status}`);
  return { body: out.body, createdAt: out.createdAt };
}

/** The pool's latest swaps, newest first. */
export async function fetchTape(limit: number): Promise<SwapRow[]> {
  if (!supabaseReady) return own.swaps;
  const { data, error } = await supabase.from("swaps").select("*").eq("hook", HOOK).order("ts", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  return withOwn(own.swaps, (data as SwapRow[]) ?? []);
}

/** The fields the price chart needs from a swap (a projection of SwapRow). */
export type PricePoint = Pick<SwapRow, "ts" | "side" | "amount_in" | "amount_out" | "price" | "notional_usdc">;

/**
 * Price history for the chart, straight from the backend rather than the loaded tape
 * (whose depth depends on how many pages the user happened to load). Hook-scoped;
 * `sinceIso` null = all time. Returns ascending by time, newest `limit` rows.
 */
export async function fetchPriceSeries(sinceIso: string | null, limit = 2000): Promise<PricePoint[]> {
  if (!supabaseReady) return [];
  let q = supabase
    .from("swaps")
    .select("ts,side,amount_in,amount_out,price,notional_usdc")
    .eq("hook", HOOK)
    .order("ts", { ascending: false })
    .limit(limit);
  if (sinceIso) q = q.gte("ts", sinceIso);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return ((data as PricePoint[]) ?? []).reverse();
}

/** The last trade strictly before `sinceIso`: the price a chart window opens at. */
export async function fetchPriceBefore(sinceIso: string): Promise<PricePoint | null> {
  if (!supabaseReady) return null;
  const { data, error } = await supabase
    .from("swaps")
    .select("ts,side,amount_in,amount_out,price,notional_usdc")
    .eq("hook", HOOK)
    .lt("ts", sinceIso)
    .order("ts", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return ((data as PricePoint[]) ?? [])[0] ?? null;
}

/** One calendar day (UTC) of this hook's swaps: volume, the trend spread kept for LPs, count. */
export type EarningsDay = { day: string; volume: number; kept: number; swaps: number; /** volume of swaps that pushed with a trend (paid the spread) */ paidVolume: number };

/** Per-day totals, oldest first, summed by the indexer. */
export async function fetchDailyEarnings(): Promise<EarningsDay[]> {
  if (!supabaseReady) throw new Error("no backend configured");
  const { data, error } = await supabase.from("pool_daily").select("day,volume,kept,swaps,paid_volume").eq("hook", HOOK).order("day", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).filter((r) => !Number.isNaN(Date.parse(r.day))).map((r) => ({ day: String(r.day), volume: Number(r.volume), kept: Number(r.kept), swaps: Number(r.swaps), paidVolume: Number(r.paid_volume) }));
}

/** Totals for this hook. Zeros before the first swap; throws when the backend cannot be read, so the
 *  screens show a dash and never a made-up zero. */
export async function fetchPoolTotals(): Promise<PoolTotals> {
  if (!supabaseReady) throw new Error("no backend configured");
  const { data, error } = await supabase.from("v_pool_totals_by_hook").select("lvr_avoided,volume_usdc,swap_count,volume_24h").eq("hook", HOOK).maybeSingle();
  if (error) throw new Error(error.message);
  const v = (data ?? {}) as Partial<Record<keyof PoolTotals, number | string>>;
  return { lvr_avoided: Number(v.lvr_avoided) || 0, volume_usdc: Number(v.volume_usdc) || 0, swap_count: Number(v.swap_count) || 0, volume_24h: Number(v.volume_24h) || 0 };
}

export type WalletProfile = { address: string; first_seen: string; last_seen: string; visit_count: number };

/** The connected wallet's own row: when it first used the app and how often it returns. */
export async function fetchWalletProfile(address: string): Promise<WalletProfile | null> {
  if (!supabaseReady) return null;
  const { data } = await supabase.rpc("wallet_profile", { addr: lc(address) }).maybeSingle();
  return (data as WalletProfile) ?? null;
}

/** One wallet's swaps on this hook, newest first. */
export async function fetchWalletSwaps(address: string, limit = 500): Promise<SwapRow[]> {
  const mine = own.swaps.filter((r) => r.trader === lc(address));
  if (!supabaseReady) return mine;
  const { data, error } = await supabase
    .from("swaps")
    .select("*")
    .eq("hook", HOOK)
    .eq("trader", lc(address))
    .order("ts", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return withOwn(mine, (data as SwapRow[]) ?? []);
}

export async function fetchLpEvents(address: string): Promise<LpEvent[]> {
  const mine = own.lp.filter((r) => r.wallet === lc(address));
  if (!supabaseReady) return mine;
  // Hook-scoped like every other query: without it, deposits into an earlier deployment show up
  // as history (and as "deposited") for the current pool.
  const { data, error } = await supabase.from("lp_events").select("*").eq("hook", HOOK).eq("wallet", lc(address)).order("ts", { ascending: false });
  if (error) throw new Error(error.message);
  return withOwn(mine, (data as LpEvent[]) ?? []);
}

/** Live tape: invoke cb whenever a new swap is inserted. Returns an unsubscribe fn.
 *  Uses a unique channel name per call so React 18 StrictMode's double-mount can't
 *  reuse an already-subscribed channel (which makes `.on()` throw). */
export function subscribeSwaps(cb: (row: SwapRow) => void): () => void {
  if (!supabaseReady) return () => {};
  try {
    const channel = supabase
      .channel(`swaps-tape-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "swaps", filter: `hook=eq.${HOOK}` }, (payload) => cb(payload.new as SwapRow))
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  } catch (e) {
    console.warn("subscribeSwaps", e); // realtime is a nice-to-have; polling still refreshes the tape
    return () => {};
  }
}

// ---- launch pools (indexed from every pool of the launch factory) -------------------------------

/** A trade in a launch pool: base units, positive paid in, negative paid out, and what the pool held after it. */
export type LaunchTradeRow = { ts: string; amount0: string; amount1: string; reserve0: string; reserve1: string };
/** A pool's last 24 hours, and what it held when they are measured from. */
export type LaunchDayRow = { hook: string; volume0: string; volume1: string; swaps: number; open0: string; open1: string };

/** Numerics as text, so a token with many units keeps its digits. */
const LAUNCH_TRADE = "ts,amount0::text,amount1::text,reserve0::text,reserve1::text";
const launchTrades = (hook: string) => supabase.from("launch_swaps").select(LAUNCH_TRADE).eq("hook", lc(hook)).order("ts", { ascending: false }).order("log_index", { ascending: false });

/** A pool's trades since `sinceIso` (null = all), oldest first, the newest `limit` of them. */
export async function fetchLaunchTrades(hook: string, sinceIso: string | null, limit: number): Promise<LaunchTradeRow[]> {
  const q = launchTrades(hook).limit(limit);
  const { data, error } = await (sinceIso ? q.gte("ts", sinceIso) : q);
  if (error) throw new Error(error.message);
  return (data as LaunchTradeRow[]).reverse();
}

export async function fetchLaunchTradeBefore(hook: string, sinceIso: string): Promise<LaunchTradeRow | null> {
  const { data, error } = await launchTrades(hook).lt("ts", sinceIso).limit(1);
  if (error) throw new Error(error.message);
  return (data as LaunchTradeRow[])[0] ?? null;
}

/** The last 24 hours of the given pools; a pool with no trade in them has no row. */
export async function fetchLaunchDays(hooks: string[]): Promise<LaunchDayRow[]> {
  if (!supabaseReady) throw new Error("no backend configured");
  const { data, error } = await supabase.from("v_launch_day").select("hook,volume0::text,volume1::text,swaps,open0::text,open1::text").in("hook", hooks.map(lc));
  if (error) throw new Error(error.message);
  return data as LaunchDayRow[];
}

// ---- DCA (indexed from PoincareDCA by the indexer function) ----------------

const DCA = (CONTRACTS.dca || "").toLowerCase();

export type DcaOrderDbRow = {
  dca: string;
  order_id: number;
  owner: string;
  recipient: string;
  side: "buy" | "sell";
  status: "open" | "completed" | "refunded" | "cancelled";
  paused: boolean;
  amount_in: string;
  spent: string;
  remaining: string;
  refunded: string;
  amount_out: string;
  fills: number;
  slices: number;
  interval_sec: number;
  start_time: string;
  deadline: string;
  max_spread_bps: number;
  pause_on_trend: boolean;
  catch_up: boolean;
  updated_block: number;
};

export type DcaFillDbRow = {
  order_id: number;
  owner: string;
  side: "buy" | "sell";
  slot: number;
  amount_in: string;
  amount_out: string;
  price: number;
  spread_bps: number;
  block_number: number;
  ts: string;
  tx_hash: string;
  log_index: number;
};

/** An owner's DCA orders from the index, newest first. Null when the index is unreachable or not
 *  set up, so callers fall back to the chain. */
export async function fetchDcaOrders(owner: string): Promise<{ rows: DcaOrderDbRow[]; indexedTo: number } | null> {
  if (!supabaseReady || !DCA) return null;
  const { data, error } = await supabase.from("dca_orders").select("*").eq("dca", DCA).eq("owner", owner.toLowerCase()).order("order_id", { ascending: false }).limit(200);
  if (error || !data) return null;
  const rows = data as DcaOrderDbRow[];
  return { rows, indexedTo: rows.reduce((m, r) => Math.max(m, Number(r.updated_block) || 0), 0) };
}

/** An owner's DCA fills from the index, newest first; null when the index is unreachable. */
export async function fetchDcaFills(owner: string, limit = 200): Promise<DcaFillDbRow[] | null> {
  if (!supabaseReady || !DCA) return null;
  const { data, error } = await supabase.from("dca_fills").select("order_id,owner,side,slot,amount_in,amount_out,price,spread_bps,block_number,ts,tx_hash,log_index")
    .eq("dca", DCA).eq("owner", owner.toLowerCase()).order("ts", { ascending: false }).limit(limit);
  if (error || !data) return null;
  return data as DcaFillDbRow[];
}
