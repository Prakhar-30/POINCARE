import { UNICHAIN_SEPOLIA } from "../src/deployments.js";
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type AlertRules,
  type RegimeSnapshot,
  DEFAULT_ALERT_EVENTS,
  alertPayload,
  alertsBetween,
  currentAlerts,
  parseSnapshot,
  serializeSnapshot,
} from "../src/alerts.js";
import { UsageError, checkUrl, describeDestination, parseConfig } from "../src/cli/config.js";
import { type DeliverDeps, buildRequest, deliver, signBody } from "../src/cli/deliver.js";

const calm: RegimeSnapshot = {
  blockNumber: 100n, price: 2300, trend: "none", level: "calm", gated: false, withTrendSide: null,
  evidence: { up: 0, down: 0, threshold: 0.005, progress: 0 }, spread: { buy: 0, sell: 0 },
};
const upTrend: RegimeSnapshot = {
  ...calm, blockNumber: 101n, price: 2296.8, trend: "up", level: "engaged", withTrendSide: "buy",
  evidence: { up: 0.006, down: 0, threshold: 0.005, progress: 1 }, spread: { buy: 0.0483, sell: 0 },
};
const rules: AlertRules = { events: DEFAULT_ALERT_EVENTS };

describe("alertsBetween", () => {
  it("treats the first reading as a baseline", () => {
    expect(alertsBetween(null, upTrend, rules)).toEqual([]);
  });

  it("reports a trend start and an engaged spread, in plain words", () => {
    const a = alertsBetween(calm, upTrend, rules);
    expect(a.map((x) => x.type)).toEqual(["trend-started", "spread-engaged"]);
    expect(a[0].summary).toBe("Poincaré: confirmed up-trend; buyers push with it. Mid 2,296.80 USDC per WETH.");
    expect(a[1].summary).toContain("buyers now pay a 4.83% trend spread, kept by LPs");
    expect(a[1].side).toBe("buy");
  });

  it("reports the end and the release", () => {
    const ended = { ...calm, blockNumber: 102n };
    expect(alertsBetween(upTrend, ended, rules).map((x) => x.type)).toEqual(["trend-ended", "spread-released"]);
  });

  it("is edge-triggered: nothing while a state holds", () => {
    expect(alertsBetween(upTrend, { ...upTrend, blockNumber: 102n }, rules)).toEqual([]);
  });

  it("only follows the events asked for", () => {
    expect(alertsBetween(calm, upTrend, { events: ["spread-engaged"] }).map((x) => x.type)).toEqual(["spread-engaged"]);
    expect(alertsBetween(calm, upTrend, { events: [] })).toEqual([]);
  });

  it("spread threshold fires once on the way up", () => {
    const r: AlertRules = { events: [], spreadAbove: 0.03 };
    const a = alertsBetween(calm, upTrend, r);
    expect(a.map((x) => x.type)).toEqual(["spread-above"]);
    expect(a[0].summary).toContain("reached 3.00% or more: buyers pay 4.83%");
    expect(alertsBetween(upTrend, { ...upTrend, blockNumber: 102n, spread: { buy: 0.05, sell: 0 } }, r)).toEqual([]);
  });

  it("price thresholds fire on crossing only", () => {
    const r: AlertRules = { events: [], priceBelow: 2200, priceAbove: 2400 };
    const at = (price: number) => ({ ...calm, blockNumber: 101n, price });
    expect(alertsBetween(calm, at(2199), r).map((x) => x.type)).toEqual(["price-below"]);
    expect(alertsBetween({ ...calm, price: 2199 }, at(2150), r)).toEqual([]);
    expect(alertsBetween(calm, at(2401), r).map((x) => x.type)).toEqual(["price-above"]);
    expect(alertsBetween(calm, at(2300), r)).toEqual([]);
  });

  it("treats a zero price before as unknown, so a real drop still alerts", () => {
    const r: AlertRules = { events: [], priceBelow: 2200 };
    expect(alertsBetween({ ...calm, price: 0 }, { ...calm, blockNumber: 101n, price: 2100 }, r).map((x) => x.type)).toEqual(["price-below"]);
  });

  it("says nothing about a reading that is not newer (a lagging RPC node)", () => {
    expect(alertsBetween(upTrend, { ...calm, blockNumber: 99n }, rules)).toEqual([]);
    expect(alertsBetween(upTrend, { ...calm, blockNumber: 101n }, rules)).toEqual([]);
  });
});

describe("currentAlerts", () => {
  it("reports the state as it is now", () => {
    expect(currentAlerts(upTrend, rules).map((x) => x.type)).toEqual(["trend-started", "spread-engaged"]);
    expect(currentAlerts(calm, rules)).toEqual([]);
    expect(currentAlerts({ ...calm, price: 2100 }, { events: [], priceBelow: 2200 }).map((x) => x.type)).toEqual(["price-below"]);
  });
});

describe("state file", () => {
  it("round-trips, and rejects anything malformed", () => {
    expect(parseSnapshot(serializeSnapshot(upTrend, 8453), 8453)).toEqual(upTrend);
    expect(parseSnapshot(null, 8453)).toBeNull();
    expect(parseSnapshot("not json", 8453)).toBeNull();
    expect(parseSnapshot(JSON.stringify({ version: 2, chainId: 8453 }), 8453)).toBeNull();
    const bad = JSON.parse(serializeSnapshot(upTrend, 8453));
    // a testnet reading is no baseline for mainnet
    expect(parseSnapshot(serializeSnapshot(upTrend, 1301), 8453)).toBeNull();
    bad.trend = "sideways";
    expect(parseSnapshot(JSON.stringify(bad), 8453)).toBeNull();
    bad.trend = "up";
    bad.blockNumber = "12abc";
    expect(parseSnapshot(JSON.stringify(bad), 8453)).toBeNull();
  });
});

describe("alertPayload", () => {
  it("is the documented JSON shape", () => {
    const p = alertPayload(alertsBetween(calm, upTrend, rules)[1], 1301, new Date("2026-12-07T00:00:00Z"));
    expect(p).toEqual({
      source: "poincare-alerts", version: 1, event: "spread-engaged", summary: expect.any(String), chainId: 1301,
      blockNumber: "101", price: 2296.8, trend: "up", spread: { buy: 0.0483, sell: 0 }, side: "buy", at: "2026-12-07T00:00:00.000Z",
    });
  });
});

describe("parseConfig", () => {
  const W = "https://example.com/hook";
  it("defaults to the main events and needs a destination", () => {
    const c = parseConfig(["--webhook", W], {});
    expect(c).not.toBe("help");
    if (c === "help") return;
    expect(c.rules.events).toEqual(DEFAULT_ALERT_EVENTS);
    expect(c.destinations).toEqual([{ kind: "webhook", url: W }]);
    expect(c.intervalSec).toBe(6);
    expect(() => parseConfig([], {})).toThrow(/no destination/);
    expect(parseConfig(["--dry-run"], {})).toMatchObject({ dryRun: true, destinations: [] });
  });

  it("reads thresholds as percentages and prices", () => {
    const c = parseConfig(["--dry-run", "--on", "spread-engaged", "--spread-above", "3", "--price-below", "2200"], {});
    if (c === "help") throw new Error();
    expect(c.rules).toMatchObject({ events: ["spread-engaged"], spreadAbove: 0.03, priceBelow: 2200 });
  });

  it("takes secrets only from the environment", () => {
    const c = parseConfig(["--telegram"], { TELEGRAM_BOT_TOKEN: "123456:ABC-def_g", TELEGRAM_CHAT_ID: "-100123", POINCARE_ALERT_SECRET: "s3cret", DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/x" });
    if (c === "help") throw new Error();
    expect(c.destinations.map((d) => d.kind)).toEqual(["discord", "telegram"]);
    expect(c.secret).toBe("s3cret");
    expect(() => parseConfig(["--telegram"], {})).toThrow(/TELEGRAM_BOT_TOKEN/);
    expect(() => parseConfig(["--telegram"], { TELEGRAM_BOT_TOKEN: "nope", TELEGRAM_CHAT_ID: "1" })).toThrow(/bot token/);
    expect(() => parseConfig(["--secret", "x", "--dry-run"], {})).toThrow(UsageError);
  });

  it("refuses unsafe or wrong URLs", () => {
    expect(() => checkUrl("http://example.com/x", "u")).toThrow(/https/);
    expect(checkUrl("http://localhost:8787/x", "u")).toBe("http://localhost:8787/x");
    expect(() => checkUrl("https://user:pw@example.com", "u")).toThrow(/username/);
    expect(() => checkUrl("ftp://example.com", "u")).toThrow(/https/);
    expect(() => parseConfig(["--discord", "https://evil.example/api/webhooks/1"], {})).toThrow(/discord.com/);
    expect(() => parseConfig(["--slack", "https://hooks.slack.com.evil.io/x"], {})).toThrow(/hooks.slack.com/);
  });

  it("validates everything else", () => {
    expect(() => parseConfig(["--dry-run", "--on", "moon"], {})).toThrow(/unknown event/);
    expect(() => parseConfig(["--dry-run", "--spread-above", "0"], {})).toThrow(/greater than 0/);
    expect(() => parseConfig(["--dry-run", "--spread-above", "150"], {})).toThrow(/at most 100/);
    expect(() => parseConfig(["--dry-run", "--price-below", "2400", "--price-above", "2200"], {})).toThrow(/lower than/);
    expect(() => parseConfig(["--dry-run", "--interval", "1"], {})).toThrow(/interval/);
    expect(() => parseConfig(["--dry-run", "--once"], {})).toThrow(/--state/);
    expect(() => parseConfig(["--dry-run", "--state", "s.json"], {})).toThrow(/only used with --once/);
    expect(() => parseConfig(["--dry-run", "--on", ""], {})).toThrow(/nothing to alert on/);
    expect(() => parseConfig(["--dry-run", "extra"], {})).toThrow(UsageError);
    expect(parseConfig(["--help"], {})).toBe("help");
  });

  it("logs a destination without its secret parts", () => {
    expect(describeDestination({ kind: "webhook", url: "https://example.com/hook/very-secret-path?token=abc" })).toBe("webhook https://example.com");
    expect(describeDestination({ kind: "telegram", token: "123:abc", chatId: "1" })).toBe("Telegram");
  });
});

describe("delivery", () => {
  const payload = alertPayload(alertsBetween(calm, upTrend, rules)[0], 1301, new Date(0));

  it("signs webhook bodies so a receiver can verify them", () => {
    const req = buildRequest({ kind: "webhook", url: "https://example.com/h" }, payload, { secret: "s3cret", nowSec: 1700000000 });
    expect(req.headers["x-poincare-timestamp"]).toBe("1700000000");
    // exactly what a receiver does
    const expected = createHmac("sha256", "s3cret").update(`1700000000.${req.body}`).digest("hex");
    expect(req.headers["x-poincare-signature"]).toBe(`sha256=${expected}`);
    expect(signBody("s3cret", 1700000000, req.body)).toBe(expected);
    expect(JSON.parse(req.body).event).toBe("trend-started");
    expect(buildRequest({ kind: "webhook", url: "https://example.com/h" }, payload, { nowSec: 1 }).headers["x-poincare-signature"]).toBeUndefined();
  });

  it("formats chat messages and never lets Discord ping anyone", () => {
    const d = JSON.parse(buildRequest({ kind: "discord", url: "https://discord.com/api/webhooks/1/x" }, payload, { nowSec: 1 }).body);
    expect(d).toEqual({ content: payload.summary, allowed_mentions: { parse: [] } });
    expect(JSON.parse(buildRequest({ kind: "slack", url: "https://hooks.slack.com/x" }, payload, { nowSec: 1 }).body)).toEqual({ text: payload.summary });
    const t = buildRequest({ kind: "telegram", token: "123:abc", chatId: "-1" }, payload, { nowSec: 1 });
    expect(t.url).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    expect(JSON.parse(t.body)).toMatchObject({ chat_id: "-1", text: payload.summary });
  });

  const deps = (responses: Array<number | Error>): DeliverDeps & { calls: RequestInit[] } => {
    const calls: RequestInit[] = [];
    return {
      calls,
      sleep: async () => {},
      nowSec: () => 1,
      fetch: (async (_url: string, init: RequestInit) => {
        calls.push(init);
        const r = responses.shift();
        if (r instanceof Error) throw r;
        return { ok: r! >= 200 && r! < 300, status: r } as Response;
      }) as unknown as typeof fetch,
    };
  };
  const hook = { kind: "webhook" as const, url: "https://example.com/h" };

  it("retries temporary failures, then succeeds", async () => {
    const d = deps([503, Object.assign(new Error("x"), { name: "TimeoutError" }), 200]);
    expect(await deliver(hook, payload, {}, d)).toEqual({ ok: true, destination: "webhook https://example.com" });
    expect(d.calls).toHaveLength(3);
    expect(d.calls[0].redirect).toBe("error");
  });

  it("does not retry a request the receiver rejected", async () => {
    const d = deps([400, 200]);
    expect(await deliver(hook, payload, {}, d)).toEqual({ ok: false, destination: "webhook https://example.com", error: "HTTP 400", retryable: false });
    expect(d.calls).toHaveLength(1);
  });

  it("marks rate limits and server errors as worth trying later", async () => {
    expect(await deliver(hook, payload, {}, deps([429, 502, 500]))).toMatchObject({ ok: false, error: "HTTP 500", retryable: true });
    expect(await deliver(hook, payload, {}, deps([404]))).toMatchObject({ ok: false, error: "HTTP 404: your endpoint refused the request", retryable: false });
  });

  it("gives up after three attempts, without echoing the URL or token", async () => {
    const d = deps([new TypeError("fetch failed: https://api.telegram.org/bot123:abc"), new TypeError("x"), new TypeError("x")]);
    const r = await deliver({ kind: "telegram", token: "123:abc", chatId: "1" }, payload, {}, d);
    expect(r).toEqual({ ok: false, destination: "Telegram", error: "TypeError: request failed", retryable: true });
    expect(JSON.stringify(r)).not.toContain("123:abc");
  });
});

describe("helpful errors", () => {
  it("rpcFailure names the host only and points to --rpc", async () => {
    const { rpcFailure } = await import("../src/cli/config.js");
    const pub = rpcFailure(Object.assign(new Error("HTTP request failed. URL: https://x"), { name: "HttpRequestError" }), undefined, UNICHAIN_SEPOLIA);
    expect(pub).toMatch(/public Unichain Sepolia RPC \(HttpRequestError\)/);
    expect(pub).toMatch(/--rpc <url> or POINCARE_RPC_URL/);
    const own = rpcFailure(new Error("x"), "https://rpc.example.com/v2/SECRETKEY", UNICHAIN_SEPOLIA);
    expect(own).toMatch(/rpc\.example\.com/);
    expect(own).not.toMatch(/SECRETKEY/);
    expect(own).toMatch(/chain 1301/);
  });

  it("refusalHint explains Telegram and webhook refusals", async () => {
    const { refusalHint } = await import("../src/cli/deliver.js");
    const tg = { kind: "telegram", token: "1:a", chatId: "1" } as const;
    expect(refusalHint(tg, 401)).toMatch(/TELEGRAM_BOT_TOKEN/);
    expect(refusalHint(tg, 400)).toMatch(/TELEGRAM_CHAT_ID/);
    expect(refusalHint(tg, 403)).toMatch(/admin/);
    expect(refusalHint({ kind: "discord", url: "https://discord.com/api/webhooks/1/x" }, 404)).toMatch(/Discord webhook URL is wrong/);
    expect(refusalHint({ kind: "webhook", url: "https://e.com" }, 403)).toMatch(/endpoint refused/);
    expect(refusalHint({ kind: "slack", url: "https://hooks.slack.com/x" }, 400)).toBe("");
  });

  it("a pasted placeholder token is rejected with a clear message", () => {
    expect(() => parseConfig(["--telegram"], { TELEGRAM_BOT_TOKEN: "123456:ABC…", TELEGRAM_CHAT_ID: "-100123" })).toThrow(/@BotFather/);
  });
});
