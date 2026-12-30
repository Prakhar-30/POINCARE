import { type Regime, type RegimeLevel, diffRegime } from "./regime.js";
import type { Side } from "./pool.js";

/**
 * Regime alerts: decide, from two readings of the pool, what is worth telling someone about.
 * Pure functions only (no network, no Node APIs), so they run anywhere and are fully testable.
 * The `poincare-alerts` command (src/cli) is a thin loop around these.
 */

/** Detector events an alert can follow (the same names as wait_for_regime_change). */
export const ALERT_EVENTS = ["trend-started", "trend-ended", "trend-flipped", "evidence-building", "spread-engaged", "spread-released"] as const;
export type AlertEvent = (typeof ALERT_EVENTS)[number];

/** What `poincare-alerts` follows when no events are named. */
export const DEFAULT_ALERT_EVENTS: readonly AlertEvent[] = ["trend-started", "trend-ended", "trend-flipped", "spread-engaged", "spread-released"];

export type AlertType = AlertEvent | "spread-above" | "price-below" | "price-above";

export type AlertRules = {
  /** Detector events to alert on. */
  events: readonly AlertEvent[];
  /** Alert when the larger side's trend spread rises to this fraction or more (0.03 = 3%). */
  spreadAbove?: number;
  /** Alert when the mid price falls below this many USDC per WETH. */
  priceBelow?: number;
  /** Alert when the mid price rises above this many USDC per WETH. */
  priceAbove?: number;
};

/** The part of a regime reading that alerts need, small enough to keep between runs. */
export type RegimeSnapshot = {
  blockNumber: bigint;
  price: number;
  trend: Regime["trend"];
  level: RegimeLevel;
  gated: boolean;
  withTrendSide: Side | null;
  evidence: { up: number; down: number; threshold: number; progress: number };
  spread: { buy: number; sell: number };
};

export type Alert = {
  type: AlertType;
  /** One plain-English line, ready for a chat message. */
  summary: string;
  side?: Side;
  /** The rule's threshold, for threshold alerts. */
  threshold?: number;
  snapshot: RegimeSnapshot;
};

export function toSnapshot(r: Regime): RegimeSnapshot {
  return {
    blockNumber: r.blockNumber,
    price: r.price,
    trend: r.trend,
    level: r.level,
    gated: r.gated,
    withTrendSide: r.withTrendSide,
    evidence: { up: r.evidence.up, down: r.evidence.down, threshold: r.evidence.threshold, progress: r.evidence.progress },
    spread: { buy: r.spread.buy, sell: r.spread.sell },
  };
}

const SNAPSHOT_VERSION = 2; // 2: carries chainId, so a mainnet reading is never compared with a testnet one

/** Snapshot -> JSON for a state file (blockNumber as a string). */
export function serializeSnapshot(s: RegimeSnapshot, chainId: number): string {
  return JSON.stringify({ version: SNAPSHOT_VERSION, chainId, ...s, blockNumber: s.blockNumber.toString() }, null, 2) + "\n";
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isSide = (v: unknown): v is Side | null => v === null || v === "buy" || v === "sell";

/** A state file back into a snapshot; null when it is missing, from another version or chain, or malformed. */
export function parseSnapshot(text: string | null | undefined, chainId: number): RegimeSnapshot | null {
  if (!text) return null;
  let o: any;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || o.version !== SNAPSHOT_VERSION || o.chainId !== chainId) return null;
  if (typeof o.blockNumber !== "string" || !/^\d+$/.test(o.blockNumber)) return null;
  if (!isNum(o.price) || !["up", "down", "none"].includes(o.trend) || !["calm", "building", "engaged"].includes(o.level)) return null;
  if (typeof o.gated !== "boolean" || !isSide(o.withTrendSide)) return null;
  const e = o.evidence, sp = o.spread;
  if (!e || !isNum(e.up) || !isNum(e.down) || !isNum(e.threshold) || !isNum(e.progress)) return null;
  if (!sp || !isNum(sp.buy) || !isNum(sp.sell)) return null;
  return {
    blockNumber: BigInt(o.blockNumber),
    price: o.price,
    trend: o.trend,
    level: o.level,
    gated: o.gated,
    withTrendSide: o.withTrendSide,
    evidence: { up: e.up, down: e.down, threshold: e.threshold, progress: e.progress },
    spread: { buy: sp.buy, sell: sp.sell },
  };
}

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;
const usd = (x: number) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const who = (s: Side) => (s === "buy" ? "buyers" : "sellers");
const maxSpread = (s: RegimeSnapshot) => Math.max(s.spread.buy, s.spread.sell);
const chargedSide = (s: RegimeSnapshot): Side => (s.spread.buy >= s.spread.sell ? "buy" : "sell");

/** A calm, trendless reading: what "before" looks like when alerting on the current state. */
function calmBefore(next: RegimeSnapshot): RegimeSnapshot {
  return {
    ...next,
    trend: "none",
    level: "calm",
    gated: false,
    withTrendSide: null,
    evidence: { ...next.evidence, up: 0, down: 0, progress: 0 },
    spread: { buy: 0, sell: 0 },
  };
}

/**
 * The alerts between two readings. With no previous reading there is nothing to compare, so this
 * returns none: the first reading is a baseline (use `currentAlerts` to report the state as it is).
 * A reading that is not newer than `prev` gives none.
 * Every alert is edge-triggered: it fires when a condition starts, not on every reading while it holds.
 */
export function alertsBetween(prev: RegimeSnapshot | null, next: RegimeSnapshot, rules: AlertRules): Alert[] {
  // an older reading (a lagging RPC node) is not news: nothing to say until the pool moves past prev
  if (!prev || next.blockNumber <= prev.blockNumber) return [];
  return collect(prev, next, rules, false);
}

/** Alerts for the state right now, as if the pool had just been calm (for a first reading). */
export function currentAlerts(next: RegimeSnapshot, rules: AlertRules): Alert[] {
  return collect(calmBefore(next), next, rules, true);
}

function collect(prev: RegimeSnapshot, next: RegimeSnapshot, rules: AlertRules, fromCalm: boolean): Alert[] {
  const out: Alert[] = [];
  const mid = `Mid ${usd(next.price)} USDC per WETH.`;
  for (const e of diffRegime(prev, next)) {
    if (!rules.events.includes(e.type)) continue;
    switch (e.type) {
      case "trend-started":
        out.push({ type: e.type, snapshot: next, side: e.withTrendSide, summary: `Poincaré: confirmed ${e.trend}-trend; ${who(e.withTrendSide)} push with it. ${mid}` });
        break;
      case "trend-ended":
        out.push({ type: e.type, snapshot: next, summary: `Poincaré: the ${e.previous}-trend ended. ${mid}` });
        break;
      case "trend-flipped":
        out.push({ type: e.type, snapshot: next, side: e.withTrendSide, summary: `Poincaré: the trend flipped from ${e.from} to ${e.to}; ${who(e.withTrendSide)} now push with it. ${mid}` });
        break;
      case "evidence-building":
        out.push({ type: e.type, snapshot: next, summary: `Poincaré: evidence for a${e.direction === "up" ? "n up" : " down"}-trend is building (${Math.round(e.progress * 100)}% of the threshold). ${mid}` });
        break;
      case "spread-engaged":
        out.push({ type: e.type, snapshot: next, side: e.side, summary: `Poincaré: ${who(e.side)} now pay a ${pct(e.spread)} trend spread, kept by LPs. ${mid}` });
        break;
      case "spread-released":
        out.push({ type: e.type, snapshot: next, side: e.side, summary: `Poincaré: the trend spread on ${who(e.side)} was released; they trade at the normal fee again. ${mid}` });
        break;
    }
  }
  if (rules.spreadAbove !== undefined && maxSpread(prev) < rules.spreadAbove && maxSpread(next) >= rules.spreadAbove) {
    const side = chargedSide(next);
    out.push({ type: "spread-above", snapshot: next, side, threshold: rules.spreadAbove, summary: `Poincaré: the trend spread reached ${pct(rules.spreadAbove)} or more: ${who(side)} pay ${pct(next.spread[side])}. ${mid}` });
  }
  if (rules.priceBelow !== undefined && next.price > 0 && next.price < rules.priceBelow && (fromCalm || prev.price <= 0 || prev.price >= rules.priceBelow)) {
    out.push({ type: "price-below", snapshot: next, threshold: rules.priceBelow, summary: `Poincaré: the price is below ${usd(rules.priceBelow)} USDC per WETH (now ${usd(next.price)}).` });
  }
  if (rules.priceAbove !== undefined && next.price > rules.priceAbove && (fromCalm || prev.price <= rules.priceAbove)) {
    out.push({ type: "price-above", snapshot: next, threshold: rules.priceAbove, summary: `Poincaré: the price is above ${usd(rules.priceAbove)} USDC per WETH (now ${usd(next.price)}).` });
  }
  return out;
}

export type AlertPayload = {
  source: "poincare-alerts";
  version: 1;
  event: AlertType;
  summary: string;
  chainId: number;
  blockNumber: string;
  price: number;
  trend: Regime["trend"];
  spread: { buy: number; sell: number };
  side?: Side;
  threshold?: number;
  /** ISO time the alert was raised. */
  at: string;
};

/** The JSON body a webhook receives. Documented on the Regime alerts docs page. */
export function alertPayload(a: Alert, chainId: number, now: Date = new Date()): AlertPayload {
  return {
    source: "poincare-alerts",
    version: 1,
    event: a.type,
    summary: a.summary,
    chainId,
    blockNumber: a.snapshot.blockNumber.toString(),
    price: a.snapshot.price,
    trend: a.snapshot.trend,
    spread: { ...a.snapshot.spread },
    ...(a.side ? { side: a.side } : {}),
    ...(a.threshold !== undefined ? { threshold: a.threshold } : {}),
    at: now.toISOString(),
  };
}
