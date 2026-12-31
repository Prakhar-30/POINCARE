import type { PostHog } from "posthog-js";
import { NETWORK } from "@/config/contracts";
import { errorKind } from "@/lib/errors";

/**
 * Product analytics (PostHog), privacy-first and inert without a key.
 *
 * - Off unless VITE_POSTHOG_KEY is set; the PostHog client is loaded in its own chunk only then,
 *   so the landing page pays nothing for it when analytics is off.
 * - Cookieless: persistence lives in memory, so there is nothing to consent to and a returning
 *   visitor is a new anonymous session. `person_profiles: "always"` gives each session an
 *   anonymous profile (a random ID, no identify() call), so a visit's journey can be followed.
 * - Respects Do Not Track; no session recording; no remote scripts (surveys, toolbar) are pulled
 *   in, which also keeps the content-security policy simple.
 * - Never sends wallet addresses, transaction hashes, balances or amounts: `scrub` removes them from
 *   every property, and clicks are not auto-captured. Events carry only coarse properties (side, plan
 *   kind, slice count) and the `network`, so mainnet and testnet can never be mixed up.
 * - The full event list and the Base dashboard are in analytics/posthog/ (README.md).
 *
 * Vercel Analytics (page views, Web Vitals) keeps running alongside; PostHog adds product events.
 */

type Props = Record<string, string | number | boolean | null | undefined>;

const KEY = import.meta.env.VITE_POSTHOG_KEY;
const HOST = import.meta.env.VITE_POSTHOG_HOST || "https://eu.i.posthog.com";

let ph: PostHog | null = null;
let started = false;
// events fired before the client finishes loading, replayed once it does (bounded)
const queue: [string, Props | undefined][] = [];

const dntOn = () => {
  if (typeof navigator === "undefined") return false;
  const n = navigator as Navigator & { msDoNotTrack?: string };
  return n.doNotTrack === "1" || n.msDoNotTrack === "1" || (window as Window & { doNotTrack?: string }).doNotTrack === "1";
};

export const analyticsEnabled = () => Boolean(KEY) && !dntOn();

export async function initAnalytics(): Promise<void> {
  if (started || !analyticsEnabled() || typeof window === "undefined") return;
  started = true;
  try {
    const { default: posthog } = await import("posthog-js");
    posthog.init(KEY!, {
      api_host: HOST,
      persistence: "memory",
      person_profiles: "always",
      capture_pageview: false, // client-side navigation: pageviews are sent from the router
      capture_pageleave: true,
      autocapture: false, // the events below say more, and a clicked link can hold an address
      disable_session_recording: true,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      advanced_disable_flags: true, // no feature flags in use: skip that request
      respect_dnt: true,
      before_send: (event) => {
        if (!event) return event;
        // $set and $set_once repeat the first URL and referrer outside the properties
        return { ...(scrub({ ...event }) as typeof event), timestamp: event.timestamp, properties: { ...(scrub(event.properties) as object), network: NETWORK } };
      },
    });
    ph = posthog;
    for (const [e, p] of queue.splice(0)) ph.capture(e, p);
  } catch {
    /* analytics must never break the app */
  }
}

/** Record a product event. A no-op when analytics is off. */
export function track(event: string, props?: Props): void {
  if (!analyticsEnabled()) return;
  if (ph) ph.capture(event, props);
  else if (queue.length < 50) queue.push([event, props]);
}

/** URL parameters that never go to analytics. `amt` is the amount typed on the trade ticket,
 *  which lives in the URL so a link can carry a trade. */
const PRIVATE_PARAMS = ["amt"];

/** The query string without the private parameters ("?tab=trade&amt=5" → "?tab=trade"). */
export function publicSearch(search: string): string {
  const p = new URLSearchParams(search);
  for (const k of [...p.keys()]) if (PRIVATE_PARAMS.includes(k.toLowerCase())) p.delete(k);
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Addresses and hashes out of every string, and private parameters out of every URL, at any depth. */
export function scrub(v: unknown): unknown {
  if (typeof v === "string") return (/^https?:/.test(v) ? publicUrl(v) : v).replace(/(0x)?[0-9a-f]{40,}/gi, "0x…");
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)]));
  return v;
}

type Flow = "swap" | "deposit" | "withdrawal" | "dca_plan" | "dca_cancel" | "dca_refund" | "launch_swap" | "launch_deposit" | "launch_withdrawal";

/**
 * A transaction flow as `<flow>_submitted`, then `<flow>_confirmed` or `<flow>_failed`, so each has its
 * own funnel. The outcome is also sent as `transaction_confirmed` or `transaction_failed`, for figures
 * across every flow, such as a visitor's first transaction of any kind.
 */
export function trackFlow(flow: Flow, props?: Props) {
  track(`${flow}_submitted`, props);
  const outcome = (state: "confirmed" | "failed", p?: Props) => {
    track(`${flow}_${state}`, p);
    track(`transaction_${state}`, { ...p, flow });
  };
  return {
    confirmed: () => outcome("confirmed", props),
    failed: (e: unknown) => outcome("failed", { ...props, reason: errorKind(e) }),
  };
}

const once = new Set<string>();
/** An event worth counting once per page load, such as "looked at a quote". */
export function trackOnce(event: string, props?: Props): void {
  if (once.has(event)) return;
  once.add(event);
  track(event, props);
}

function publicUrl(href: string): string {
  try {
    const u = new URL(href);
    u.search = publicSearch(u.search);
    return u.toString();
  } catch {
    return href;
  }
}

/** A page view for the route (`/app?tab=trade` → path "/app", query "tab=trade"). `search` is
 *  expected already stripped of private parameters (see `publicSearch`). */
export function trackPageview(pathname: string, search: string): void {
  track("$pageview", {
    $current_url: typeof window !== "undefined" ? publicUrl(window.location.href) : undefined,
    path: pathname,
    query: search.replace(/^\?/, "") || undefined,
  });
}
