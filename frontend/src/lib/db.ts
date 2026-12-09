import { supabase, supabaseReady } from "./supabase";
import { CONTRACTS } from "@/config/contracts";
import type { DetectorPoint } from "@/lib/onchain";

/** All rows are scoped to the current hook so redeploys don't mix histories. */
const HOOK = CONTRACTS.hook.toLowerCase();

export type SwapRow = {
  id?: number;
  tx_hash: string;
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
  const { data } = await supabase.from("v_wallet_totals").select("*").single();
  return (data as WalletTotals) ?? empty;
}

// ---- writes ---------------------------------------------------------------------------------
// The browser never inserts rows itself. It hands a transaction hash to the `record` edge
// function, which checks the transaction on chain and stores what the chain says (see
// supabase/functions/record). After migration_007 the public key cannot insert at all.

type RecordRequest =
  | { kind: "swap"; tx_hash: string }
  | { kind: "lp"; tx_hash: string; lp_kind: "add" | "remove"; shares: number };

/** "rejected": the function looked and refused (a bad or foreign tx), so retrying cannot help.
 *  "retry": we never got an answer about the tx itself (RPC outage, network, function down). */
async function invokeRecord(body: object): Promise<"ok" | "rejected" | "retry"> {
  try {
    const { error } = await supabase.functions.invoke("record", { body });
    if (!error) return "ok";
    const status = (error as { context?: { status?: number } }).context?.status;
    console.warn("record", status ?? "", error.message);
    return status === 400 || status === 422 ? "rejected" : "retry";
  } catch (e) {
    console.warn("record", e);
    return "retry";
  }
}

// Writes that failed for a reason on our side wait here and are retried on later visits, so an
// RPC outage delays a row instead of losing it. Per-browser, capped, and best effort: storage
// can be unavailable (private mode), in which case the write is simply not retried.
const PENDING_KEY = "poincare-pending-records";
const PENDING_MAX = 50;

function readPending(): RecordRequest[] {
  try {
    const v = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function writePending(list: RecordRequest[]) {
  try {
    if (list.length) localStorage.setItem(PENDING_KEY, JSON.stringify(list.slice(-PENDING_MAX)));
    else localStorage.removeItem(PENDING_KEY);
  } catch { /* storage unavailable */ }
}

async function record(req: RecordRequest) {
  if (!supabaseReady) return;
  if ((await invokeRecord(req)) === "retry") {
    writePending([...readPending().filter((p) => !(p.kind === req.kind && p.tx_hash === req.tx_hash)), req]);
  }
}

/** Retry writes an earlier outage left behind. Called once when the app opens. */
export async function flushPendingRecords() {
  if (!supabaseReady) return;
  const list = readPending();
  if (!list.length) return;
  const still: RecordRequest[] = [];
  for (const req of list) if ((await invokeRecord(req)) === "retry") still.push(req);
  writePending(still);
}

/** Record a confirmed swap. Only the hash is sent: amounts, trader and spread come from the receipt. */
export async function recordSwap(row: SwapRow) {
  await record({ kind: "swap", tx_hash: row.tx_hash });
}

/** Record a deposit or withdrawal. `shares` is the minted/burned LP figure the receipt does not decode. */
export async function recordLpEvent(evt: LpEvent) {
  await record({ kind: "lp", tx_hash: evt.tx_hash, lp_kind: evt.kind, shares: evt.shares });
}

// detector_samples: the on-chain DetectorSample trace, mirrored for history

/** Largest block span one `samples` call may cover (the function's MAX_RANGE is 1000). */
const SAMPLE_SPAN = 999;

/**
 * Ask the function to mirror the DetectorSample logs for the blocks these points came from. The
 * function reads the logs itself, so a caller can request a sync but never supply a sample.
 * Idempotent (unique hook, block_number), and not queued: any later visitor syncs the same range.
 */
export async function recordDetectorSamples(points: DetectorPoint[]) {
  if (!supabaseReady || points.length === 0) return;
  const blocks = points.map((p) => p.block_number).filter((b) => Number.isFinite(b) && b > 0);
  if (!blocks.length) return;
  const lo = Math.min(...blocks), hi = Math.max(...blocks);
  for (let from = lo; from <= hi; from += SAMPLE_SPAN + 1) {
    await invokeRecord({ kind: "samples", hook: HOOK, from_block: from, to_block: Math.min(hi, from + SAMPLE_SPAN) });
  }
}

/** Detector history for this hook, ascending by block (newest `limit` samples). */
export async function fetchDetectorSeries(limit = 240): Promise<DetectorPoint[]> {
  if (!supabaseReady) return [];
  const { data } = await supabase
    .from("detector_samples")
    .select("block_number,price,r,s_pos,s_neg,d,sigma,kappa,trend,fee")
    .eq("hook", HOOK)
    .order("block_number", { ascending: false })
    .limit(limit);
  return ((data as DetectorPoint[]) ?? []).reverse();
}

// ai_notes: the narration endpoint (the Gemini key lives server-side, never here)

export type Explanation = { body: string; model: string | null; cached: boolean };

/** Why a narration request did not produce text. Shown as a badge tooltip. */
export type ExplainFailure = { reason: string };

/**
 * Ask the `explain` edge function to narrate a set of facts.
 *
 * Never throws and never blocks rendering: the caller has a deterministic local
 * narration to fall back to, so a failure returns the REASON rather than an
 * error. Surfacing it matters, because a retired model or an unset secret
 * otherwise looks identical to "no model configured" from the UI, and the
 * difference is only visible in the function logs.
 */
export type ExplainKind = "regime" | "report";

/**
 * Failures that will NOT fix themselves, so a caller that retries should stop.
 *
 * The distinction matters because the two groups look identical from the UI and are fixed very
 * differently. "cooling down" and an exhausted quota clear on their own given time and are worth
 * waiting out. "unknown kind" means the deployed function does not have the task the client is
 * asking for - it clears when someone redeploys it, and never before. Retrying that every 30
 * seconds forever is a request loop that can only ever fail.
 */
const PERMANENT = [
  "unknown kind",          // the deployed function has no such task
  "not configured",        // no GEMINI_API_KEY on the project
  "backend not configured",
  "api key rejected",      // the key is wrong or revoked, not merely busy
  "model not found",       // the model name was retired
];

export const isPermanentFailure = (reason: string | null): boolean =>
  !!reason && PERMANENT.some((p) => reason.toLowerCase().includes(p));

export async function requestExplanation(
  kind: ExplainKind,
  cacheKey: string,
  facts: unknown,
): Promise<Explanation | ExplainFailure> {
  if (!supabaseReady) return { reason: "backend not configured" };
  try {
    const { data, error } = await supabase.functions.invoke("explain", {
      body: { kind, hook: HOOK, cacheKey, facts },
    });
    if (data?.body) {
      return { body: data.body as string, model: data.model ?? null, cached: Boolean(data.cached) };
    }

    // The function answers failures with a JSON body ("cooling down", "generation
    // failed", "not configured"), but supabase-js turns any non-2xx into a
    // FunctionsHttpError and leaves that body unread on the Response. Pull it out,
    // or the UI only ever learns "Edge Function returned a non-2xx status code".
    let reason = (data?.error as string | undefined) ?? error?.message ?? "no response";
    const ctx = (error as { context?: Response } | null)?.context;
    if (ctx && typeof ctx.json === "function") {
      try {
        const body = await ctx.json();
        if (typeof body?.error === "string") reason = body.error;
      } catch {
        // Non-JSON error body; the status-derived message is the best available.
      }
    }
    console.warn("requestExplanation", reason);
    return { reason };
  } catch (e) {
    console.warn("requestExplanation", e);
    return { reason: e instanceof Error ? e.message : "request failed" };
  }
}

/** Narrow an explanation result to the success case. */
export const isExplanation = (r: Explanation | ExplainFailure): r is Explanation => "body" in r;

export async function fetchTape(limit = 24): Promise<SwapRow[]> {
  if (!supabaseReady) return [];
  const { data } = await supabase.from("swaps").select("*").eq("hook", HOOK).order("ts", { ascending: false }).limit(limit);
  return (data as SwapRow[]) ?? [];
}

/** Paged history (newest first) for the "load more" tape. */
export async function fetchTapePage(limit: number, offset: number): Promise<SwapRow[]> {
  if (!supabaseReady) return [];
  const { data } = await supabase
    .from("swaps")
    .select("*")
    .eq("hook", HOOK)
    .order("ts", { ascending: false })
    .range(offset, offset + limit - 1);
  return (data as SwapRow[]) ?? [];
}

/** Timestamp of the newest recorded trade; the anchor for chart windows (replayed
 *  history carries historical timestamps, so "now" is the wrong anchor). */
export async function fetchLatestTradeTs(): Promise<string | null> {
  if (!supabaseReady) return null;
  const { data } = await supabase.from("swaps").select("ts").eq("hook", HOOK).order("ts", { ascending: false }).limit(1);
  return data?.[0]?.ts ?? null;
}

/** Drop duplicate tx hashes, keeping the first occurrence. */
export const dedupeByTx = (list: SwapRow[]) => {
  const seen = new Set<string>();
  return list.filter((r) => (seen.has(r.tx_hash) ? false : (seen.add(r.tx_hash), true)));
};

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
  const { data } = await q;
  return ((data as PricePoint[]) ?? []).reverse();
}

/** The last trade strictly before `sinceIso`: the price a chart window opens at. */
export async function fetchPriceBefore(sinceIso: string): Promise<PricePoint | null> {
  if (!supabaseReady) return null;
  const { data } = await supabase
    .from("swaps")
    .select("ts,side,amount_in,amount_out,price,notional_usdc")
    .eq("hook", HOOK)
    .lt("ts", sinceIso)
    .order("ts", { ascending: false })
    .limit(1);
  return ((data as PricePoint[]) ?? [])[0] ?? null;
}

/** One calendar day (UTC) of this hook's swaps: volume, the trend spread kept for LPs, count. */
export type EarningsDay = { day: string; volume: number; kept: number; swaps: number; /** volume of swaps that pushed with a trend (paid the spread) */ paidVolume: number };

/** Every swap this hook has recorded, summed per UTC day, oldest first. Pages the table (the
 *  API caps a read at 1000 rows) and reads only the three columns it needs. */
export async function fetchDailyEarnings(): Promise<EarningsDay[]> {
  if (!supabaseReady) return [];
  const PAGE = 1000;
  const by = new Map<string, EarningsDay>();
  for (let from = 0; from < 100_000; from += PAGE) {
    const { data, error } = await supabase
      .from("swaps")
      .select("ts, notional_usdc, lvr_captured_usdc, with_trend")
      .eq("hook", HOOK)
      .order("ts", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { ts: string | null; notional_usdc: number | null; lvr_captured_usdc: number | null; with_trend: boolean | null }[];
    for (const r of rows) {
      if (!r.ts) continue;
      const day = String(r.ts).slice(0, 10);
      const b = by.get(day) ?? { day, volume: 0, kept: 0, swaps: 0, paidVolume: 0 };
      b.volume += Number(r.notional_usdc) || 0;
      if (r.with_trend) b.paidVolume += Number(r.notional_usdc) || 0;
      b.kept += Number(r.lvr_captured_usdc) || 0;
      b.swaps += 1;
      by.set(day, b);
    }
    if (rows.length < PAGE) break;
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}

/** Totals for this hook only. `v_pool_totals` sums every hook that ever wrote to `swaps`, and
 *  the API has aggregates switched off, so page this hook's rows and add them up here. */
export async function fetchPoolTotals(): Promise<PoolTotals> {
  const empty: PoolTotals = { lvr_avoided: 0, volume_usdc: 0, swap_count: 0, volume_24h: 0 };
  if (!supabaseReady) return empty;
  // One row from the per-hook view (migration_006) when it exists; this runs every few seconds
  // per visitor, so summing server-side matters. Until the view is created, page and sum here.
  const view = await supabase.from("v_pool_totals_by_hook").select("lvr_avoided,volume_usdc,swap_count,volume_24h").eq("hook", HOOK).maybeSingle();
  if (!view.error) {
    const v = view.data as Record<keyof PoolTotals, number | string> | null;
    return v
      ? { lvr_avoided: Number(v.lvr_avoided) || 0, volume_usdc: Number(v.volume_usdc) || 0, swap_count: Number(v.swap_count) || 0, volume_24h: Number(v.volume_24h) || 0 }
      : empty;
  }
  const PAGE = 1000;
  const since = Date.now() - 24 * 3600 * 1000;
  const out = { ...empty };
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("swaps")
      .select("notional_usdc, lvr_captured_usdc, ts")
      .eq("hook", HOOK)
      .order("ts", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return from ? out : empty;
    const rows = (data ?? []) as { notional_usdc: number | null; lvr_captured_usdc: number | null; ts: string }[];
    for (const r of rows) {
      out.swap_count++;
      out.volume_usdc += Number(r.notional_usdc) || 0;
      out.lvr_avoided += Number(r.lvr_captured_usdc) || 0;
      if (Date.parse(r.ts) > since) out.volume_24h += Number(r.notional_usdc) || 0;
    }
    if (rows.length < PAGE) return out;
  }
}

export type WalletProfile = { address: string; first_seen: string; last_seen: string; visit_count: number };

/** The connected wallet's own row: when it first used the app and how often it returns. */
export async function fetchWalletProfile(address: string): Promise<WalletProfile | null> {
  if (!supabaseReady) return null;
  const { data } = await supabase.from("wallets").select("address,first_seen,last_seen,visit_count").eq("address", lc(address)).maybeSingle();
  return (data as WalletProfile) ?? null;
}

/** One wallet's swaps on this hook, newest first. */
export async function fetchWalletSwaps(address: string, limit = 500): Promise<SwapRow[]> {
  if (!supabaseReady) return [];
  const { data } = await supabase
    .from("swaps")
    .select("*")
    .eq("hook", HOOK)
    .eq("trader", lc(address))
    .order("ts", { ascending: false })
    .limit(limit);
  return (data as SwapRow[]) ?? [];
}

export async function fetchLpEvents(address: string): Promise<LpEvent[]> {
  if (!supabaseReady) return [];
  // Hook-scoped like every other query: without it, deposits into an earlier deployment show up
  // as history (and as "deposited") for the current pool.
  const { data } = await supabase.from("lp_events").select("*").eq("hook", HOOK).eq("wallet", lc(address)).order("ts", { ascending: false });
  return (data as LpEvent[]) ?? [];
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

// ---- DCA (indexed from PoincareDCA by the dca-keeper function, migration_009) ----------------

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
