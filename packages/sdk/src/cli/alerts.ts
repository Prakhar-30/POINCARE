import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { safeErrorText } from "../errors.js";
import { type AlertsConfig, type Destination, HELP, UsageError, describeDestination, parseConfig, rpcFailure } from "./config.js";
import { deliver } from "./deliver.js";
import { type Alert, type AlertPayload, type RegimeSnapshot, alertPayload, alertsBetween, currentAlerts, parseSnapshot, serializeSnapshot, toSnapshot } from "../alerts.js";
import { createPoincareClient } from "../client.js";
import { assertChain } from "../dcaClient.js";

/**
 * poincare-alerts: watch the Poincaré pool and send an alert when its trend regime changes.
 * Runs on the user's own machine (or their CI); nothing is stored anywhere else.
 */

const MAX_PENDING = 100;
const RETRY_PENDING_MS = 60_000;

const log = (msg: string) => console.log(`${new Date().toISOString()}  ${msg}`);
const warn = (msg: string) => console.error(`${new Date().toISOString()}  ${msg}`);

/** The pool could not be read; the message already says what to do. */
class PoolReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoolReadError";
  }
}

/** One alert that did not reach one destination. */
type Failed = { d: Destination; payload: AlertPayload; retryable: boolean };

/** Send each payload to its destinations. Returns what did not get through. */
async function deliverAll(cfg: AlertsConfig, jobs: { d: Destination; payload: AlertPayload }[]): Promise<Failed[]> {
  const results = await Promise.all(jobs.map((j) => deliver(j.d, j.payload, { secret: cfg.secret })));
  const failed: Failed[] = [];
  results.forEach((r, i) => {
    if (r.ok) log(`  sent ${jobs[i].payload.event} to ${r.destination}`);
    else {
      warn(`  could not send ${jobs[i].payload.event} to ${r.destination}: ${r.error}${r.retryable ? "" : " (not retrying)"}`);
      failed.push({ ...jobs[i], retryable: r.retryable });
    }
  });
  return failed;
}

/** Log every alert and send it to every destination (or print it, with --dry-run). */
async function send(cfg: AlertsConfig, alerts: Alert[], chainId: number): Promise<Failed[]> {
  const jobs: { d: Destination; payload: AlertPayload }[] = [];
  for (const a of alerts) {
    const payload = alertPayload(a, chainId);
    log(`ALERT ${a.type}: ${a.summary}`);
    if (cfg.dryRun) console.log(JSON.stringify(payload, null, 2));
    else for (const d of cfg.destinations) jobs.push({ d, payload });
  }
  return jobs.length ? deliverAll(cfg, jobs) : [];
}

async function runOnce(cfg: AlertsConfig): Promise<number> {
  const poincare = createPoincareClient({ deployment: cfg.deployment, rpcUrl: cfg.rpcUrl });
  let reading;
  try {
    await assertChain(poincare.publicClient, cfg.deployment);
    reading = await poincare.regime();
  } catch (e) {
    throw new PoolReadError(rpcFailure(e, cfg.rpcUrl, cfg.deployment));
  }
  const next = toSnapshot(reading);
  let prev: RegimeSnapshot | null = null;
  if (cfg.statePath) {
    let text: string | null = null;
    try {
      text = await readFile(cfg.statePath, "utf8");
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
    }
    prev = parseSnapshot(text, cfg.deployment.chainId);
    if (text && !prev) warn(`ignoring ${cfg.statePath}: not a state file this version can read; starting a new baseline`);
  }
  if (prev && next.blockNumber < prev.blockNumber) {
    // a lagging RPC node: keep the newer saved reading rather than step back and re-alert
    log(`the RPC returned block ${next.blockNumber}, older than the saved ${prev.blockNumber}; nothing to do`);
    return 0;
  }
  const alerts = prev ? alertsBetween(prev, next, cfg.rules) : cfg.notifyCurrent ? currentAlerts(next, cfg.rules) : [];
  if (!prev && !cfg.notifyCurrent) log(`first reading saved as the baseline (block ${next.blockNumber}); alerts start from the next run`);
  else if (alerts.length === 0) log(`no change worth an alert (block ${next.blockNumber})`);
  const failed = await send(cfg, alerts, poincare.deployment.chainId);
  // Keep the old reading while a destination may come back (timeout, 429, 5xx), so the next run
  // sends again instead of losing the alert. A destination that refuses outright (other 4xx) will
  // not come back on its own; holding the reading for it would resend to the others forever.
  // A dry run saves nothing, so it never uses up a change before the real run sees it.
  const hold = failed.some((f) => f.retryable);
  if (cfg.statePath && !cfg.dryRun && !hold) {
    // a fresh name opened exclusively: a planted symlink at a fixed .tmp path cannot redirect the write
    const tmp = `${cfg.statePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, serializeSnapshot(next, cfg.deployment.chainId), { flag: "wx", mode: 0o600 });
    await rename(tmp, cfg.statePath);
  }
  return failed.length ? 1 : 0;
}

async function watch(cfg: AlertsConfig): Promise<number> {
  const poincare = createPoincareClient({ deployment: cfg.deployment, rpcUrl: cfg.rpcUrl });
  const chainId = poincare.deployment.chainId;
  let stopped = false;
  const stop = () => {
    stopped = true;
    log("stopping");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const targets = cfg.dryRun ? "printing only (--dry-run)" : cfg.destinations.map(describeDestination).join(", ");
  log(`watching the Poincaré pool on ${cfg.deployment.name} every ${cfg.intervalSec}s; alerts go to ${targets}`);

  let prev: RegimeSnapshot | null = null;
  let failures = 0;
  // Alerts a destination could not take yet (timeout, 429, 5xx), retried about once a minute.
  let pending: Failed[] = [];
  let lastRetry = Date.now();
  const queue = (f: Failed[]) => {
    if (!pending.length) lastRetry = Date.now(); // the first wait starts when something is queued
    pending.push(...f.filter((x) => x.retryable));
    if (pending.length > MAX_PENDING) {
      warn(`  dropping ${pending.length - MAX_PENDING} undelivered alert(s): too many waiting`);
      pending = pending.slice(-MAX_PENDING);
    }
  };
  let chainChecked = false;
  while (!stopped) {
    if (pending.length && Date.now() - lastRetry >= RETRY_PENDING_MS) {
      lastRetry = Date.now();
      log(`retrying ${pending.length} undelivered alert(s)`);
      const again = pending;
      pending = [];
      queue(await deliverAll(cfg, again));
    }
    try {
      if (!chainChecked) await assertChain(poincare.publicClient, cfg.deployment);
      chainChecked = true;
      const r = await poincare.regime();
      failures = 0;
      if (!prev || r.blockNumber > prev.blockNumber) {
        const next = toSnapshot(r);
        if (!prev) {
          log(`baseline at block ${next.blockNumber}: trend ${next.trend}, spread buy ${(next.spread.buy * 100).toFixed(2)}% / sell ${(next.spread.sell * 100).toFixed(2)}%, mid ${next.price.toFixed(2)}`);
          if (cfg.notifyCurrent) queue(await send(cfg, currentAlerts(next, cfg.rules), chainId));
          prev = next;
        } else {
          queue(await send(cfg, alertsBetween(prev, next, cfg.rules), chainId));
          prev = next;
        }
      }
    } catch (e) {
      failures++;
      // Back off on a failing RPC, up to a minute, and keep going.
      if (failures === 1 || failures % 10 === 0) warn(`${rpcFailure(e, cfg.rpcUrl, cfg.deployment)} Retrying.`);
    }
    const waitMs = Math.min(cfg.intervalSec * 1000 * 2 ** Math.min(failures, 4), 60_000);
    for (let waited = 0; waited < waitMs && !stopped; waited += 250) await new Promise((res) => setTimeout(res, 250));
  }
  return 0;
}

export async function main(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  let cfg: AlertsConfig | "help";
  try {
    cfg = parseConfig(argv, env);
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`poincare-alerts: ${e.message}\nRun with --help for usage.`);
      return 2;
    }
    throw e;
  }
  if (cfg === "help") {
    console.log(HELP);
    return 0;
  }
  try {
    return cfg.once ? await runOnce(cfg) : await watch(cfg);
  } catch (e) {
    if (e instanceof PoolReadError) warn(`poincare-alerts: ${e.message}`);
    else warn(`poincare-alerts failed: ${e instanceof Error ? `${e.name}: ${safeErrorText(e)}` : "unknown error"}`);
    return 1;
  }
}

main(process.argv.slice(2), process.env).then((code) => process.exit(code));
