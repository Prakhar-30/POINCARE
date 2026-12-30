import { parseArgs } from "node:util";
import { type PoincareDeployment, deploymentOf } from "../deployments.js";
import { ALERT_EVENTS, type AlertEvent, type AlertRules, DEFAULT_ALERT_EVENTS } from "../alerts.js";

/** `poincare-alerts` configuration, parsed from flags and the environment. Pure: no I/O. */

export type Destination =
  | { kind: "webhook"; url: string }
  | { kind: "discord"; url: string }
  | { kind: "slack"; url: string }
  | { kind: "telegram"; token: string; chatId: string };

export type AlertsConfig = {
  rules: AlertRules;
  destinations: Destination[];
  /** HMAC secret for webhook signatures, from the environment; never from a flag. */
  secret?: string;
  deployment: PoincareDeployment;
  rpcUrl?: string;
  intervalSec: number;
  once: boolean;
  statePath?: string;
  notifyCurrent: boolean;
  dryRun: boolean;
};

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export const HELP = `poincare-alerts: get told when the Poincaré pool's trend regime changes.

It reads the live pool and sends an alert to your webhook, Discord, Slack or Telegram when a
trend starts, ends or flips, when a trend spread engages or is released, or when a threshold is
crossed. It runs on your machine and keeps nothing on any server.

Usage
  npx -y -p @poincaretrade/sdk -p viem@2 poincare-alerts [options]

What to alert on (default: trend-started,trend-ended,trend-flipped,spread-engaged,spread-released)
  --on <events>          Comma-separated: ${ALERT_EVENTS.join(", ")}
  --spread-above <pct>   When the trend spread reaches this percent or more, e.g. 3
  --price-below <usdc>   When the price falls below this many USDC per WETH, e.g. 2200
  --price-above <usdc>   When the price rises above this many USDC per WETH

Where to send it (at least one, unless --dry-run)
  --webhook <url>        JSON POST to your endpoint (or env POINCARE_WEBHOOK_URL); repeatable
  --discord <url>        A Discord channel webhook (or env DISCORD_WEBHOOK_URL)
  --slack <url>          A Slack incoming webhook (or env SLACK_WEBHOOK_URL)
  --telegram             Telegram, using env TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID
                         The chat id is a user id, or -100… for a channel or group;
                         in a channel or group, add the bot as an admin first.
  Discord and Slack webhook URLs are secrets: prefer the environment variables.

How to run
  --interval <sec>       Seconds between reads while watching (default 6, 2 to 300)
  --once --state <file>  Read once, compare with the last reading saved in <file>, alert, save,
                         exit. For cron jobs and GitHub Actions. The first run only saves.
                         If a destination is down (timeout, 429, 5xx), the reading is not saved
                         and the next run tries again; with --dry-run nothing is saved.
  --notify-current       Also alert on the state as it is at the first reading
  --dry-run              Print alerts instead of sending them
  --network <name>       base or unichain-sepolia (or env POINCARE_NETWORK; default: unichain-sepolia,
                         the testnet pool)
  --rpc <url>            RPC endpoint for that network (or env POINCARE_RPC_URL; default: its public RPC)
                         The public endpoint can be slow or rate limited: use your own for
                         anything long-running.
  -h, --help             Show this help

Webhook signatures
  Set POINCARE_ALERT_SECRET and every webhook request carries
  X-Poincare-Timestamp and X-Poincare-Signature: sha256=HMAC(secret, "<timestamp>.<body>").

Docs: https://www.poincaretrade.in/docs/alerts`;

const isLocalHost = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";

/** https only, except plain http to this machine (for testing a local receiver). */
export function checkUrl(raw: string, label: string, hosts?: string[]): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UsageError(`${label} is not a valid URL`);
  }
  if (u.username || u.password) throw new UsageError(`${label} must not contain a username or password`);
  const local = isLocalHost(u.hostname);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new UsageError(`${label} must use https (plain http is allowed only for localhost)`);
  }
  if (hosts && !local && !hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`))) {
    throw new UsageError(`${label} must be a ${hosts.join(" or ")} URL`);
  }
  return u.toString();
}

function positive(raw: string | undefined, flag: string, max?: number): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new UsageError(`${flag} must be a positive number`);
  const n = Number(raw);
  if (!(n > 0) || (max !== undefined && n > max)) throw new UsageError(`${flag} must be greater than 0${max !== undefined ? ` and at most ${max}` : ""}`);
  return n;
}

export function parseConfig(argv: string[], env: Record<string, string | undefined>): AlertsConfig | "help" {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        on: { type: "string" },
        "spread-above": { type: "string" },
        "price-below": { type: "string" },
        "price-above": { type: "string" },
        webhook: { type: "string", multiple: true },
        discord: { type: "string" },
        slack: { type: "string" },
        telegram: { type: "boolean" },
        interval: { type: "string" },
        once: { type: "boolean" },
        state: { type: "string" },
        "notify-current": { type: "boolean" },
        "dry-run": { type: "boolean" },
        network: { type: "string" },
        rpc: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const v = parsed.values;
  if (v.help) return "help";

  let events: AlertEvent[] = [...DEFAULT_ALERT_EVENTS];
  if (v.on !== undefined) {
    const names = v.on.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = names.filter((n) => !(ALERT_EVENTS as readonly string[]).includes(n));
    if (bad.length) throw new UsageError(`unknown event${bad.length > 1 ? "s" : ""}: ${bad.join(", ")}. Valid: ${ALERT_EVENTS.join(", ")}`);
    events = [...new Set(names)] as AlertEvent[];
  }
  const spreadPct = positive(v["spread-above"], "--spread-above", 100);
  const priceBelow = positive(v["price-below"], "--price-below");
  const priceAbove = positive(v["price-above"], "--price-above");
  if (priceBelow !== undefined && priceAbove !== undefined && priceBelow >= priceAbove) {
    throw new UsageError("--price-below must be lower than --price-above");
  }
  const rules: AlertRules = { events, spreadAbove: spreadPct === undefined ? undefined : spreadPct / 100, priceBelow, priceAbove };
  if (rules.events.length === 0 && spreadPct === undefined && priceBelow === undefined && priceAbove === undefined) {
    throw new UsageError("nothing to alert on: give --on events or a threshold");
  }

  const destinations: Destination[] = [];
  const webhooks = [...(v.webhook ?? []), ...(env.POINCARE_WEBHOOK_URL ? [env.POINCARE_WEBHOOK_URL] : [])];
  for (const w of [...new Set(webhooks)]) destinations.push({ kind: "webhook", url: checkUrl(w, "the webhook URL") });
  const discord = v.discord ?? env.DISCORD_WEBHOOK_URL;
  if (discord) destinations.push({ kind: "discord", url: checkUrl(discord, "the Discord webhook URL", ["discord.com", "discordapp.com"]) });
  const slack = v.slack ?? env.SLACK_WEBHOOK_URL;
  if (slack) destinations.push({ kind: "slack", url: checkUrl(slack, "the Slack webhook URL", ["hooks.slack.com"]) });
  if (v.telegram) {
    const token = env.TELEGRAM_BOT_TOKEN?.trim(), chatId = env.TELEGRAM_CHAT_ID?.trim();
    if (!token || !chatId) throw new UsageError("--telegram needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the environment");
    if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
      throw new UsageError("TELEGRAM_BOT_TOKEN does not look like a bot token. Copy the whole token @BotFather gave you: digits, a colon, then letters, digits, - and _ (no spaces or quotes)");
    }
    if (!/^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(chatId)) {
      throw new UsageError("TELEGRAM_CHAT_ID must be a numeric chat id (a user id, or -100… for a channel or group) or an @channel name");
    }
    destinations.push({ kind: "telegram", token, chatId });
  }
  const dryRun = Boolean(v["dry-run"]);
  if (destinations.length === 0 && !dryRun) {
    throw new UsageError("no destination: give --webhook, --discord, --slack or --telegram (or --dry-run to just print)");
  }

  const intervalSec = v.interval === undefined ? 6 : Number(v.interval);
  if (!Number.isInteger(intervalSec) || intervalSec < 2 || intervalSec > 300) throw new UsageError("--interval must be a whole number of seconds from 2 to 300");

  const once = Boolean(v.once);
  const notifyCurrent = Boolean(v["notify-current"]);
  if (v.state !== undefined && !once) throw new UsageError("--state is only used with --once");
  if (once && v.state === undefined && !notifyCurrent) {
    throw new UsageError("--once needs --state <file> to remember the last reading (or --notify-current to report the state as it is)");
  }

  let deployment: PoincareDeployment;
  try {
    deployment = deploymentOf(v.network ?? env.POINCARE_NETWORK ?? "unichain-sepolia");
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const rpc = v.rpc ?? env.POINCARE_RPC_URL;
  return {
    rules,
    destinations,
    secret: env.POINCARE_ALERT_SECRET || undefined,
    deployment,
    rpcUrl: rpc ? checkUrl(rpc, "the RPC URL") : undefined,
    intervalSec,
    once,
    statePath: v.state,
    notifyCurrent,
    dryRun,
  };
}

/** Why the pool could not be read, and what to do about it. Names the RPC by host only: a URL
 *  path or query can carry an API key. */
export function rpcFailure(e: unknown, rpcUrl: string | undefined, dep: PoincareDeployment): string {
  const kind = e instanceof Error ? e.name : "Error";
  if (rpcUrl) {
    let host = "your RPC";
    try {
      host = new URL(rpcUrl).host;
    } catch {}
    return `could not read the pool from ${host} (${kind}). Check that the RPC URL is right and serves ${dep.name} (chain ${dep.chainId}), or try another one with --rpc or POINCARE_RPC_URL.`;
  }
  return `could not read the pool from the public ${dep.name} RPC (${kind}). It may be down or rate limiting you: use your own RPC with --rpc <url> or POINCARE_RPC_URL.`;
}

/** Where an alert goes, for logs: never the full URL or a token, which can be secrets. */
export function describeDestination(d: Destination): string {
  switch (d.kind) {
    case "webhook": {
      const u = new URL(d.url);
      return `webhook ${u.protocol}//${u.host}`;
    }
    case "discord":
      return "Discord";
    case "slack":
      return "Slack";
    case "telegram":
      return "Telegram";
  }
}
