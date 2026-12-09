/**
 * `explain` — the detector's narration endpoint.
 *
 * Turns the detector's numbers into a plain-English read. It exists as an edge
 * function for two reasons, both structural rather than incidental:
 *
 *  1. The Gemini key must never reach the browser. Anything a Vite app can read
 *     at runtime is in the bundle, so the call has to happen server-side.
 *  2. Generation is metered by a free tier. The same question has the same
 *     answer for a given block's regime, so
 *     every note is written to `ai_notes` once and served from cache after. The
 *     cache IS the rate-limit strategy; the cooldown below is only the backstop
 *     for a burst of genuine cache misses.
 *
 * The model is never asked to predict a price or advise a trade. It is given
 * numbers this pool already computed on-chain and asked to say what they mean —
 * which is a summarising job, and the only one it is allowed to fail at, because
 * the client carries a deterministic fallback narrator for when it does.
 *
 * Deploy:
 *   supabase functions deploy explain --no-verify-jwt
 *   supabase secrets set GEMINI_API_KEY=...
 *     # optional: GEMINI_MODEL=...            preferred model
 *     # optional: GEMINI_FALLBACK_MODELS=a,b  tried in order when it is busy or retired
 */

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Overridable by the GEMINI_MODEL secret, which is the right lever when Google
// retires a model: the secret takes effect without redeploying the function.
// gemini-2.5-flash was retired for new projects and the API names this as its
// replacement, so it is the default rather than the newest available model.
const MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-3.6-flash";
const API_KEY = Deno.env.get("GEMINI_API_KEY") ?? "";

/**
 * Models to fall back to, in order, when the preferred one cannot answer.
 *
 * A 503 from Gemini means that model is busy, not that the request was wrong, and the lighter
 * tiers are less contended precisely because fewer callers reach for them. For a summarising
 * job over numbers the pool already computed, a lite model is a perfectly good second choice -
 * this is not a task where the frontier model earns its place.
 *
 * Overridable by GEMINI_FALLBACK_MODELS (comma-separated) so a retirement can be worked around
 * without redeploying, the same reason GEMINI_MODEL exists. Set it empty to disable fallback.
 */
const FALLBACKS = (
  Deno.env.get("GEMINI_FALLBACK_MODELS") ?? "gemini-3.5-flash-lite,gemini-2.5-flash-lite"
)
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);

/** The preferred model first, then the fallbacks, with any duplicate of the primary dropped. */
const CHAIN = [MODEL, ...FALLBACKS.filter((m) => m !== MODEL)];

/** Statuses where trying a DIFFERENT model is worth doing; a key problem is not one of them. */
const TRY_NEXT_MODEL = new Set([404, 429, 500, 502, 503, 504]);

/**
 * Namespace for every cached note this version of the function writes.
 *
 * The cache key is the question, so an answer written once is served forever and
 * there is otherwise no way to invalidate one short of deleting rows by hand.
 * Bumping this retires the whole previous generation at once. Bump it whenever
 * the output would change for the same question: a prompt edit, a length or
 * formatting change, a model family change.
 *
 * v2: raised the token ceiling after v1 answers were truncated mid-sentence by
 * Gemini 3.x thought tokens counting against it.
 * v3: the length rule moved out of SYSTEM into each task, so the existing `regime` answers
 * were written under a different instruction than the one that produces them now.
 * v4: plain-language prompt that keeps the internals out of every answer.
 */
const CACHE_VERSION = "v5";

/** Minimum seconds between live generations per (hook, kind). Cache hits ignore it. */
const COOLDOWN_S = 20;
/**
 * Token ceiling for a generation.
 *
 * Deliberately far above what three sentences need. Gemini 3.x reasons before it
 * answers and those thought tokens count against this same budget, so a limit
 * sized to the visible answer gets spent on reasoning and the reply is truncated
 * mid-sentence. The prompt constrains the length; this only stops a runaway.
 */
// Gemini 3.x counts THINKING tokens against this ceiling, which is what truncated v1 answers
// mid-sentence. The `report` task asks for four paragraphs where `regime` asks for three
// sentences, so the headroom has to cover the longer answer plus whatever reasoning precedes it.
const MAX_OUTPUT_TOKENS = 4096;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });

const admin = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  { auth: { persistSession: false } },
);

/**
 * Reduce the client's payload to plain scalars before it reaches the prompt.
 *
 * The facts are numbers computed by the client from on-chain data, but "computed
 * by the client" means "chosen by whoever is calling", so strings are truncated,
 * nesting is bounded, and anything else is dropped. A caller cannot smuggle
 * instructions in through a field the prompt then interpolates.
 */
function sanitize(value: unknown, depth = 0, key = ""): unknown {
  if (depth > 3) return null;
  if (typeof value === "number") return Number.isFinite(value) ? roundFor(key, value) : 0;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.slice(0, 120).replace(/[\r\n]+/g, " ");
  if (Array.isArray(value)) return value.slice(0, 24).map((v) => sanitize(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value).slice(0, 40)) {
      if (!/^[a-zA-Z0-9_]{1,40}$/.test(k)) continue;
      out[k] = sanitize(v, depth + 1, k);
    }
    return out;
  }
  return null;
}

/** Round by what the field holds, so the model never quotes "42.083333 percent": percents to
 *  0.1 (spreads to 0.01, they are small), dollars to whole dollars, anything else to 0.01. */
function roundFor(key: string, x: number): number {
  const to = (dp: number) => Number(x.toFixed(dp));
  if (/^spread|SpreadWhen/i.test(key) && /Pct$/.test(key)) return to(2);
  if (/Pct$/.test(key)) return to(1);
  if (/Usdc$/.test(key)) return Math.abs(x) >= 10 ? Math.round(x) : to(2);
  return to(2);
}

/** Hex SHA-256 of a string. */
async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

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

const TASK: Record<string, string> = {
  regime:
    "Describe the pool's CURRENT state: calm, a trend forming, or a confirmed trend, and which " +
    "side (if any) is paying a spread. At most 3 sentences.",

  // The Analytics page's standing report, for a liquidity provider deciding whether this pool
  // is doing anything for them. A template literal, so line breaks need no escaping.
  report: `Write a short standing report on this pool for a liquidity provider who is deciding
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
Do not tell anyone to deposit or withdraw.`,
};

async function generateWith(model: string, prompt: string): Promise<string> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: MAX_OUTPUT_TOKENS },
      }),
    },
  );

  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);

  const data = await res.json();
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .map((p: { text?: string }) => p?.text ?? "")
    .join("")
    .trim();
  if (!text) throw new Error("gemini returned no text");

  // A truncated answer must never reach the cache. The cache key is the question,
  // so a half-sentence written once would be served as the answer forever, and the
  // local narration it falls back to is a better answer than a cut-off one.
  if (candidate?.finishReason && candidate.finishReason !== "STOP") {
    throw new Error(`gemini stopped early: ${candidate.finishReason}`);
  }
  return text;
}

/**
 * Walk the chain until one model answers, and report which did.
 *
 * Stops immediately on anything that is not a capacity or availability problem: a rejected key
 * will be rejected by every model, and hammering three of them with it only turns one clear
 * failure into three confusing ones. The last error is rethrown so the caller can classify it.
 */
async function generate(prompt: string): Promise<{ text: string; model: string }> {
  let last: unknown;
  for (const model of CHAIN) {
    try {
      return { text: await generateWith(model, prompt), model };
    } catch (e) {
      last = e;
      const msg = e instanceof Error ? e.message : String(e);
      const status = Number(/gemini (\d{3})/.exec(msg)?.[1] ?? 0);
      if (!TRY_NEXT_MODEL.has(status)) throw e;
      console.warn(`model ${model} unavailable (${status}); trying next`);
    }
  }
  throw last instanceof Error ? last : new Error("all models unavailable");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let body: { kind?: string; hook?: string; cacheKey?: string; facts?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "invalid json" }, 400);
  }

  const kind = String(body.kind ?? "");
  const hook = String(body.hook ?? "").toLowerCase();
  // The facts are what the note is written from, so they are part of its key: a note written
  // from one set of numbers is never served for another (a client that asked before all its
  // data loaded, or a caller posting made-up figures, gets a note only for those same figures).
  // Namespaced, so bumping CACHE_VERSION retires every previously cached answer.
  const facts = sanitize(body.facts);
  const factsHash = (await sha256(JSON.stringify(facts))).slice(0, 16);
  const cacheKey = `${CACHE_VERSION}:${String(body.cacheKey ?? "").slice(0, 100)}:${factsHash}`;

  if (!TASK[kind]) return json({ error: "unknown kind" }, 400);
  if (!/^0x[0-9a-f]{40}$/.test(hook)) return json({ error: "bad hook" }, 400);
  if (!body.cacheKey) return json({ error: "missing cacheKey" }, 400);

  // 1. Cache: the same question always resolves here after the first asking.
  const cached = await admin
    .from("ai_notes")
    .select("body, model, created_at")
    .eq("hook", hook)
    .eq("kind", kind)
    .eq("cache_key", cacheKey)
    .maybeSingle();

  if (cached.data) {
    return json({ body: cached.data.body, model: cached.data.model, cached: true });
  }

  if (!API_KEY) return json({ error: "not configured", fallback: true }, 503);

  // 2. Cooldown: a burst of genuine misses must not drain the daily free-tier
  //    budget. The client renders its own deterministic narration instead.
  const recent = await admin
    .from("ai_notes")
    .select("created_at")
    .eq("hook", hook)
    .eq("kind", kind)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (recent.data) {
    const age = (Date.now() - new Date(recent.data.created_at).getTime()) / 1000;
    if (age < COOLDOWN_S) return json({ error: "cooling down", fallback: true }, 429);
  }

  // 3. Generate, persist, return.
  const prompt = `${TASK[kind]}\n\nData:\n${JSON.stringify(facts, null, 1)}`;

  let text: string;
  let usedModel = MODEL;
  try {
    const out = await generate(prompt);
    text = out.text;
    usedModel = out.model;
  } catch (e) {
    console.error("generate failed", e);
    // "generation failed" collapsed every upstream problem into one message, which is the
    // difference between "wait a minute" and "your key is wrong" - and a caller that retries
    // needs to tell those apart. `generate` throws `gemini <status>: <body>`, so the status is
    // there to be read.
    const msg = e instanceof Error ? e.message : String(e);
    const status = Number(/gemini (\d{3})/.exec(msg)?.[1] ?? 0);
    const invalidKey = /API_KEY_INVALID|PERMISSION_DENIED|API key not valid/i.test(msg);

    if (invalidKey || status === 401 || status === 403) {
      return json({ error: "api key rejected", fallback: true }, 502);
    }
    if (status === 429) return json({ error: "model quota exhausted", fallback: true }, 429);
    if (status === 503) return json({ error: "model busy", fallback: true }, 503);
    if (status === 404) return json({ error: "model not found", fallback: true }, 502);
    return json({ error: "generation failed", fallback: true }, 502);
  }

  const { error } = await admin
    .from("ai_notes")
    .insert({ hook, kind, cache_key: cacheKey, model: usedModel, body: text });
  // A duplicate means a concurrent request won the race; its note is equivalent.
  if (error && error.code !== "23505") console.warn("cache write failed", error.message);

  return json({ body: text, model: usedModel, cached: false });
});
