import type { PoincareClient } from "@poincaretrade/sdk";
import { safeErrorText } from "@poincaretrade/sdk";
import type { Db } from "./db.js";
import { json } from "./json.js";

/**
 * The plain-English pool report on the Analytics page. Every visitor reads the same note, written
 * at most a few times an hour from figures this function reads itself. A caller sends nothing that
 * reaches the model and cannot make it write more often, so the endpoint is no free chatbot and
 * its cost does not depend on traffic.
 */

/** Serve a note this long before writing a new one. */
const FRESH_MS = 10 * 60_000;
/** Model runs allowed per ten minutes (retries after a failure) and per day. */
const PER_WINDOW = 3, PER_DAY = 200;
/** Gemini counts its own thinking against this, so it sits well above what the report needs. */
const MAX_OUTPUT_TOKENS = 3_000;
/** Statuses where another model may still answer; a rejected key fails on all of them. */
const TRY_NEXT_MODEL = new Set([404, 429, 500, 502, 503, 504]);
export const DEFAULT_MODELS = "gemini-3.6-flash,gemini-3.5-flash-lite,gemini-2.5-flash-lite";

const SYSTEM = `You explain, in plain words, what Poincare is doing right now. Poincare is a Uniswap v4
pool that notices when its market is trending. Once its trend logic confirms a real trend, swaps that
push with the trend pay a spread (capped), and liquidity providers keep it. Swaps against the trend,
and every swap in a calm market, pay the plain pool price.

How to read the numbers you are given:
- trend is none, up or down. riskLevel is calm, watching (a trend may be forming) or engaged
  (a confirmed trend, one side pays).
- progressToTrendPct is how close the pool is to confirming a trend, from 0 to 100.
- choppy is true when the market is moving but not in one clear direction, so nothing is charged.
- spreadNowPct is the spread charged right now; spreadCapPct is the most it can ever be.
- The other fields are history (how often a spread applied) and flow (volume, what LPs kept).

Rules:
- Stay at the level of what is happening and what it means for traders and LPs. Never explain how
  the trend logic or the pricing works internally, and never name statistical methods, internal
  parameters, formulas or symbols. Say "the pool's trend logic", not the name of any test.
- Never predict a price, never suggest a trade, never give financial advice.
- No preamble, no headings, no markdown. Plain prose.
- Be specific: cite the actual numbers you were given.
- Length and shape are set by the task below, which overrides any default.`;

const TASK = `Write a short standing report on this pool for a liquidity provider who is deciding
whether it is worth leaving money here. Cover, in this order and as three separate paragraphs
separated by a blank line:

1. WHAT IS HAPPENING NOW. Calm, a trend forming, or a confirmed trend, and who pays a spread.

2. WHAT IT HAS DONE. Over the samples and swaps given: how often a spread applied, what share of
volume actually paid it, and what LPs kept as a result. If nothing has traded yet, say exactly
that rather than describing an empty pool as calm.

3. WHAT TO WATCH. In plain words, the kind of market that is good for an LP here (clear trends,
where the spread is charged) and the kind that is not (choppy markets that go nowhere), and which
one the current numbers look like.

Around 3 to 5 sentences per paragraph at most. Do not invent figures that are not in the data.
Do not tell anyone to deposit or withdraw. Plain text only: no markdown, lists, links or web addresses.`;

type Note = { body: string; model: string | null; created_at: string };

export async function reportFacts(db: Db, poincare: PoincareClient) {
  const hook = poincare.deployment.hook.toLowerCase();
  const [r, samples, totals] = await Promise.all([
    poincare.regime(),
    db.select<{ kappa: number; trend: string }>("detector_samples", `select=kappa,trend&hook=eq.${hook}&order=block_number.desc&limit=240`),
    db.select<Record<"swap_count" | "volume_usdc" | "paid_volume" | "lvr_avoided", number>>("v_pool_totals_by_hook", `select=*&hook=eq.${hook}`),
  ]);
  const round = (x: number, dp: number) => Number((Number.isFinite(x) ? x : 0).toFixed(dp));
  const share = (n: number, of: number) => (of > 0 ? round((n / of) * 100, 1) : 0);
  const usd = (x: number) => round(x, Math.abs(x) >= 10 ? 0 : 2);
  const kappas = samples.map((s) => Number(s.kappa));
  const charged = samples.filter((_, i) => kappas[i] > 0);
  let longest = 0;
  for (let i = 0, run = 0; i < kappas.length; i++) longest = Math.max(longest, (run = kappas[i] > 0 ? run + 1 : 0));
  const t = totals[0];
  const volume = Number(t?.volume_usdc ?? 0), paid = Number(t?.paid_volume ?? 0);
  return {
    trend: (["none", "up", "down"] as const).find((x) => x === r.trend) ?? "none",
    riskLevel: r.level === "engaged" ? "engaged" : r.level === "building" ? "watching" : "calm",
    progressToTrendPct: round(Math.min(1, r.evidence.progress) * 100, 1),
    choppy: r.gated,
    spreadNowPct: round(Math.max(r.spread.buy, r.spread.sell) * 100, 2),
    spreadCapPct: round(r.kappaMax * 100, 1),
    samples: samples.length,
    engagedPct: share(charged.length, samples.length),
    calmPct: share(samples.length - charged.length, samples.length),
    upPct: share(charged.filter((s) => s.trend === "up").length, samples.length),
    downPct: share(charged.filter((s) => s.trend === "down").length, samples.length),
    longestTrendRun: longest,
    avgSpreadWhenChargedPct: round((kappas.reduce((a, k) => a + k, 0) / (charged.length || 1)) * 100, 2),
    swaps: round(Number(t?.swap_count ?? 0), 0),
    volumeUsdc: usd(volume),
    withTrendVolumeUsdc: usd(paid),
    freeVolumeUsdc: usd(volume - paid),
    paidSpreadPct: share(paid, volume),
    keptByLpUsdc: usd(Number(t?.lvr_avoided ?? 0)),
  };
}

/** A note every visitor sees: plain prose, 2-4 paragraphs, with figures, no links or markup. */
export function usableNote(text: string): boolean {
  const paras = text.split(/\n{2,}/);
  return text.length >= 200 && text.length <= 4_000 && paras.length >= 2 && paras.length <= 4
    && !/https?:|www\.|[<>\[\]`*#]|\b[a-z0-9-]+\.(?:com|xyz|io|org|net|app|finance)\b/i.test(text);
}

async function generate(opts: { apiKey: string; models: string[]; fetchFn: typeof fetch; budget: () => Promise<boolean> }, prompt: string): Promise<{ text: string; model: string }> {
  let status = 0;
  for (const model of opts.models) {
    if (!(await opts.budget())) break;
    const res = await opts.fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: MAX_OUTPUT_TOKENS },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    status = res.status;
    if (!res.ok) {
      await res.body?.cancel();
      if (TRY_NEXT_MODEL.has(status)) continue;
      break;
    }
    const candidate = (await res.json().catch(() => null))?.candidates?.[0];
    const text = (candidate?.content?.parts ?? []).map((p: { text?: string }) => p?.text ?? "").join("").trim();
    // a cut-off answer must never be stored: it would be served to everyone until the next one
    if (candidate?.finishReason === "STOP" && usableNote(text)) return { text, model };
  }
  throw new Error(`no model answered (last status ${status})`);
}

export function createReport(opts: { db: Db; poincare: PoincareClient; apiKey?: string; models?: string[]; fetchFn?: typeof fetch; now?: () => number }) {
  const { db, poincare } = opts;
  const now = opts.now ?? Date.now;
  const hook = poincare.deployment.hook.toLowerCase();
  const answer = (n: Note, cached: boolean) => json({ body: n.body, model: n.model, createdAt: n.created_at, cached });

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return json({ ok: true });
    if (req.method !== "POST" && req.method !== "GET") return json({ error: "GET or POST only" }, 405);
    await req.body?.cancel(); // nothing a caller sends is read
    let last: Note | undefined;
    try {
      [last] = await db.select<Note>("ai_notes", `select=body,model,created_at&hook=eq.${hook}&kind=eq.report&order=created_at.desc&limit=1`);
      if (last && now() - Date.parse(last.created_at) < FRESH_MS) return answer(last, true);
      if (!opts.apiKey) return last ? answer(last, true) : json({ error: "not configured" }, 503);
      // one writer at a time: callers that find the note stale while it is being written share the last one
      if (!(await db.rpc<boolean>("try_lease", { lease: `report:${hook}`, seconds: 95 }))) return last ? answer(last, true) : json({ error: "cooling down" }, 429);
      const slot = await db.rpc<boolean>("take_slot", { slot: `report:${hook}`, max_uses: PER_WINDOW, window_sec: FRESH_MS / 1000 });
      if (!slot) return last ? answer(last, true) : json({ error: "cooling down" }, 429);

      const facts = await reportFacts(db, poincare);
      const out = await generate({ apiKey: opts.apiKey, models: opts.models ?? DEFAULT_MODELS.split(","), fetchFn: opts.fetchFn ?? fetch, budget: () => db.rpc<boolean>("take_slot", { slot: "report:day", max_uses: PER_DAY, window_sec: 86_400 }) }, `${TASK}\n\nData:\n${JSON.stringify(facts, null, 1)}`);
      const note: Note = { body: out.text, model: out.model, created_at: new Date(now()).toISOString() };
      await db.upsert("ai_notes", [{ hook, kind: "report", cache_key: note.created_at, ...note }], "hook,kind,cache_key");
      return answer(note, false);
    } catch (e) {
      console.error("report:", opts.apiKey ? safeErrorText(e).replaceAll(opts.apiKey, "[key]") : safeErrorText(e));
      return last ? answer(last, true) : json({ error: "report unavailable" }, 502);
    }
  };
}
