import { readFile, rename, writeFile } from "node:fs/promises";
import { type AlertsConfig, HELP, UsageError, describeDestination, parseConfig } from "./config.js";
import { deliver } from "./deliver.js";
import { type Alert, type RegimeSnapshot, alertPayload, alertsBetween, currentAlerts, parseSnapshot, serializeSnapshot, toSnapshot } from "../alerts.js";
import { createPoincareClient } from "../client.js";

/**
 * poincare-alerts: watch the Poincaré pool and send an alert when its trend regime changes.
 * Runs on the user's own machine (or their CI); nothing is stored anywhere else.
 */

const log = (msg: string) => console.log(`${new Date().toISOString()}  ${msg}`);
const warn = (msg: string) => console.error(`${new Date().toISOString()}  ${msg}`);

/** Send every alert to every destination. Returns false if any delivery failed. */
async function send(cfg: AlertsConfig, alerts: Alert[], chainId: number): Promise<boolean> {
  let allOk = true;
  for (const a of alerts) {
    const payload = alertPayload(a, chainId);
    log(`ALERT ${a.type}: ${a.summary}`);
    if (cfg.dryRun) {
      console.log(JSON.stringify(payload, null, 2));
      continue;
    }
    const results = await Promise.all(cfg.destinations.map((d) => deliver(d, payload, { secret: cfg.secret })));
    for (const r of results) {
      if (r.ok) log(`  sent to ${r.destination}`);
      else {
        allOk = false;
        warn(`  could not send to ${r.destination}: ${r.error}`);
      }
    }
  }
  return allOk;
}

async function runOnce(cfg: AlertsConfig): Promise<number> {
  const poincare = createPoincareClient({ rpcUrl: cfg.rpcUrl });
  const next = toSnapshot(await poincare.regime());
  let prev: RegimeSnapshot | null = null;
  if (cfg.statePath) {
    let text: string | null = null;
    try {
      text = await readFile(cfg.statePath, "utf8");
    } catch (e: any) {
      if (e?.code !== "ENOENT") throw e;
    }
    prev = parseSnapshot(text);
    if (text && !prev) warn(`ignoring ${cfg.statePath}: not a state file this version can read; starting a new baseline`);
  }
  const alerts = prev ? alertsBetween(prev, next, cfg.rules) : cfg.notifyCurrent ? currentAlerts(next, cfg.rules) : [];
  if (!prev && !cfg.notifyCurrent) log(`first reading saved as the baseline (block ${next.blockNumber}); alerts start from the next run`);
  else if (alerts.length === 0) log(`no change worth an alert (block ${next.blockNumber})`);
  const ok = await send(cfg, alerts, poincare.deployment.chainId);
  // Save only after every alert went out: a failed delivery is retried on the next run instead of lost.
  if (cfg.statePath && ok) {
    const tmp = `${cfg.statePath}.tmp`;
    await writeFile(tmp, serializeSnapshot(next));
    await rename(tmp, cfg.statePath);
  }
  return ok ? 0 : 1;
}

async function watch(cfg: AlertsConfig): Promise<number> {
  const poincare = createPoincareClient({ rpcUrl: cfg.rpcUrl });
  const chainId = poincare.deployment.chainId;
  let stopped = false;
  const stop = () => {
    stopped = true;
    log("stopping");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  const targets = cfg.dryRun ? "printing only (--dry-run)" : cfg.destinations.map(describeDestination).join(", ");
  log(`watching the Poincaré pool every ${cfg.intervalSec}s; alerts go to ${targets}`);

  let prev: RegimeSnapshot | null = null;
  let failures = 0;
  while (!stopped) {
    try {
      const r = await poincare.regime();
      failures = 0;
      if (!prev || r.blockNumber !== prev.blockNumber) {
        const next = toSnapshot(r);
        if (!prev) {
          log(`baseline at block ${next.blockNumber}: trend ${next.trend}, spread buy ${(next.spread.buy * 100).toFixed(2)}% / sell ${(next.spread.sell * 100).toFixed(2)}%, mid ${next.price.toFixed(2)}`);
          if (cfg.notifyCurrent) await send(cfg, currentAlerts(next, cfg.rules), chainId);
        } else {
          await send(cfg, alertsBetween(prev, next, cfg.rules), chainId);
        }
        prev = next;
      }
    } catch (e) {
      failures++;
      // Back off on a failing RPC, up to a minute, and keep going.
      if (failures === 1 || failures % 10 === 0) warn(`could not read the pool (${e instanceof Error ? e.name : "Error"}); retrying`);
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
    warn(`poincare-alerts failed: ${e instanceof Error ? `${e.name}: ${e.message.split("\n")[0]}` : String(e)}`);
    return 1;
  }
}

main(process.argv.slice(2), process.env).then((code) => process.exit(code));
