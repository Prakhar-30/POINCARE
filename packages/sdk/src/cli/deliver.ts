import { createHmac } from "node:crypto";
import type { AlertPayload } from "../alerts.js";
import { type Destination, describeDestination } from "./config.js";

/** Sending one alert to one destination, with a timeout and a short retry. */

export type DeliverDeps = {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Unix seconds, for the signature timestamp. */
  nowSec: () => number;
};

export const defaultDeps: DeliverDeps = {
  fetch: (...a) => fetch(...a),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  nowSec: () => Math.floor(Date.now() / 1000),
};

const RETRY_DELAYS_MS = [1_000, 3_000];
const TIMEOUT_MS = 10_000;
const USER_AGENT = "poincare-alerts";

/** HMAC-SHA256 over "<timestamp>.<body>", hex. Receivers recompute it to check the alert is theirs. */
export function signBody(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

type Request = { url: string; body: string; headers: Record<string, string> };

export function buildRequest(d: Destination, payload: AlertPayload, opts: { secret?: string; nowSec: number }): Request {
  const json = { "content-type": "application/json", "user-agent": USER_AGENT };
  switch (d.kind) {
    case "webhook": {
      const body = JSON.stringify(payload);
      const headers: Record<string, string> = { ...json };
      if (opts.secret) {
        headers["x-poincare-timestamp"] = String(opts.nowSec);
        headers["x-poincare-signature"] = `sha256=${signBody(opts.secret, opts.nowSec, body)}`;
      }
      return { url: d.url, body, headers };
    }
    case "discord":
      // allowed_mentions: none, so text in a summary can never ping @everyone
      return { url: d.url, body: JSON.stringify({ content: payload.summary.slice(0, 2000), allowed_mentions: { parse: [] } }), headers: json };
    case "slack":
      return { url: d.url, body: JSON.stringify({ text: payload.summary }), headers: json };
    case "telegram":
      return {
        url: `https://api.telegram.org/bot${d.token}/sendMessage`,
        body: JSON.stringify({ chat_id: d.chatId, text: payload.summary, disable_web_page_preview: true }),
        headers: json,
      };
  }
}

/** `retryable`: a timeout, network error, 429 or 5xx, which may work later. Any other 4xx will not. */
export type DeliveryResult = { ok: true; destination: string } | { ok: false; destination: string; error: string; retryable: boolean };

/** Retry on a timeout, a network error, 429 or 5xx; never on other 4xx (the request itself is wrong). */
export async function deliver(d: Destination, payload: AlertPayload, opts: { secret?: string }, deps: DeliverDeps = defaultDeps): Promise<DeliveryResult> {
  const destination = describeDestination(d);
  let lastError = "";
  let retryable = true;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) await deps.sleep(RETRY_DELAYS_MS[attempt - 1]);
    // Re-sign on every attempt so the timestamp stays fresh.
    const req = buildRequest(d, payload, { secret: opts.secret, nowSec: deps.nowSec() });
    try {
      const res = await deps.fetch(req.url, { method: "POST", headers: req.headers, body: req.body, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return { ok: true, destination };
      lastError = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) {
        retryable = false;
        break;
      }
    } catch (e) {
      // Only the error's kind and message: a fetch error can echo the URL, which may carry a token.
      const name = e instanceof Error ? e.name : "Error";
      lastError = name === "TimeoutError" ? "timed out" : `${name}: request failed`;
    }
  }
  return { ok: false, destination, error: lastError, retryable };
}
