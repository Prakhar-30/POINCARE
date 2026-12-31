import { DCA_GAS, assertChain, createPoincareClient, readPoolKey, safeErrorText } from "@poincaretrade/sdk";
import { parseGwei } from "viem";
import { type Db, type FunctionEnv, dbFromEnv } from "./db.js";
import { type Env, connect, makeApi, makeIndexer, makeKeeper } from "./index.js";
import { json } from "./json.js";
import { KEEPER_DEFAULTS, type KeeperRun } from "./keeper.js";
import { indexLaunches } from "./launchIndexer.js";
import { indexPool, poolIdOf } from "./poolIndexer.js";
import { DEFAULT_MODELS, createReport } from "./report.js";

/** The Supabase edge functions, each built from its environment. The files in
 *  frontend/supabase/functions only hand these their variables, so all of it is tested here. */

type Handler = (req: Request) => Promise<Response>;

const chainEnv = (env: FunctionEnv, extra: Partial<Env> = {}): Env => ({
  network: env.POINCARE_NETWORK,
  rpcUrl: env.POINCARE_RPC_URL || undefined,
  dcaAddress: env.POINCARE_DCA_ADDRESS || undefined,
  ...extra,
});

/** Constant-time comparison, so a secret cannot be guessed byte by byte. */
function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * The network this database was built for (the one row of `public.network`, written by baseline.sql
 * on mainnet and migration_011_network.sql on the testnet). A job writes nothing unless it matches
 * POINCARE_NETWORK, so a mainnet function pointed at the testnet project, or the other way round,
 * stops instead of mixing the two. Checked once per function instance.
 */
function networkGuard(db: Db, network: string | undefined) {
  let ok = false;
  return async () => {
    if (ok) return;
    const [row] = await db.select<{ name: string }>("network", "select=name");
    if (!row) throw new Error("this database has no network set: run migration_011_network.sql (testnet) or baseline.sql (mainnet)");
    if (row.name !== network) throw new Error(`this database is for ${row.name}, but POINCARE_NETWORK is ${network}`);
    ok = true;
  };
}

/**
 * A job only the scheduler may start (the x-cron-secret header), one run at a time. Every step is
 * tried even if another fails, and any failure answers 502 so it shows in the cron log and stops
 * the HEARTBEAT_URL ping an uptime monitor listens for.
 */
function cronJob(name: string, env: FunctionEnv, steps: Record<string, () => Promise<unknown>>): Handler {
  const secret = env.CRON_SECRET ?? "";
  const db = dbFromEnv(env);
  const sameNetwork = networkGuard(db, env.POINCARE_NETWORK);
  return async (req) => {
    const holder = crypto.randomUUID(); // a run that outlives its lease must not free the next run's
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (secret.length < 32 || !sameSecret(req.headers.get("x-cron-secret") ?? "", secret)) return json({ error: "unauthorized" }, 401);
    const result: Record<string, unknown> = {};
    let failed = false, leased = false;
    try {
      await sameNetwork(); // before anything is written, the lease included
      // longer than any run (the keeper's worst case is about 70 s); released when the run ends
      if (!(await db.rpc<boolean>("try_lease", { lease: name, seconds: 120, holder }))) return json({ skipped: "already running" }, 409);
      leased = true;
      for (const [step, run] of Object.entries(steps)) {
        try {
          result[step] = await run();
        } catch (e) {
          failed = true;
          result[step] = { error: safeErrorText(e) };
          console.error(name, step, safeErrorText(e));
        }
      }
    } catch (e) {
      failed = true;
      result.error = safeErrorText(e);
    } finally {
      if (leased) await db.rpc("release_lease", { lease: name, holder }).catch(() => {});
    }
    // one heartbeat per job (HEARTBEAT_URL_INDEXER, HEARTBEAT_URL_DCA_KEEPER), so a healthy indexer never hides a dead keeper
    const beat = env[`HEARTBEAT_URL_${name.toUpperCase().replace(/-/g, "_")}`];
    if (!failed && beat) await fetch(beat, { signal: AbortSignal.timeout(5_000) }).then((r) => r.body?.cancel(), () => {});
    return json(result, failed ? 502 : 200);
  };
}

/** `poincare-api`: the public HTTP API. */
export const poincareApi = (env: FunctionEnv, extra?: Partial<Env>): Handler => makeApi(chainEnv(env, extra));

/** `explain`: the Analytics page's written report. */
export function explain(env: FunctionEnv, extra?: Partial<Env>): Handler {
  const { deployment, publicClient } = connect(chainEnv(env, extra));
  const models = (env.GEMINI_MODELS ?? DEFAULT_MODELS).split(",").map((m) => m.trim()).filter(Boolean);
  const db = dbFromEnv(env);
  const sameNetwork = networkGuard(db, env.POINCARE_NETWORK);
  const report = createReport({ db, poincare: createPoincareClient({ deployment, publicClient }), apiKey: env.GEMINI_API_KEY, models });
  return async (req) => {
    if (req.method === "OPTIONS") return report(req);
    try {
      await sameNetwork();
    } catch (e) {
      console.error("explain", safeErrorText(e));
      return json({ error: "the report is not available right now" }, 503);
    }
    return report(req);
  };
}

/** Below this (wei) the keeper raises the alarm while it can still fill: about 10 slices at the default fee cap. */
const MIN_KEEPER_GAS = 10n * DCA_GAS.executeSlice * parseGwei(String(KEEPER_DEFAULTS.maxFeeGwei));

/** `dca-keeper`: fills due DCA slices with the keeper's key. */
export function dcaKeeper(env: FunctionEnv, extra?: Partial<Env>): Handler {
  if (!env.KEEPER_PRIVATE_KEY) throw new Error("KEEPER_PRIVATE_KEY is not set");
  const gwei = env.KEEPER_MAX_GWEI === undefined || env.KEEPER_MAX_GWEI === "" ? undefined : Number(env.KEEPER_MAX_GWEI);
  if (gwei !== undefined && !(gwei > 0 && gwei <= 10)) throw new Error("KEEPER_MAX_GWEI must be a number in (0, 10]");
  const keeper = makeKeeper({
    ...chainEnv(env, extra),
    privateKey: env.KEEPER_PRIVATE_KEY,
    maxTx: Number(env.KEEPER_MAX_TX) || undefined,
    maxFeeGwei: gwei,
  });
  // a dry wallet or a dead RPC fails order by order without throwing: that must stop the heartbeat too
  const health = (r: KeeperRun) => {
    if (r.errors.length > 0 && r.executed.length + r.refunded.length === 0) throw new Error(`nothing could be sent: ${r.errors[0].error}`);
    if (r.gasBalance !== undefined && r.gasBalance < MIN_KEEPER_GAS) throw new Error(`the keeper wallet ${r.keeper} is low on gas: top it up`);
    return r;
  };
  return cronJob("dca-keeper", env, { keeper: () => keeper().then(health) });
}

/** `indexer`: copies the pool's, the DCA contract's and the launch pools' events into the database. */
export function indexer(env: FunctionEnv, extra?: Partial<Env>): Handler {
  const db = dbFromEnv(env);
  const chain = chainEnv(env, extra);
  const { deployment, publicClient, blocks } = connect(chain);
  const maxChunks = Number(env.INDEX_MAX_CHUNKS) || 10;
  const chunk = Number(env.INDEX_LOG_CHUNK) || 1_000;
  const overlap = blocks(60); // re-read the last minute, so a small reorg cannot leave a hole
  if (BigInt(chunk) * BigInt(maxChunks) < 2n * overlap) throw new Error(`INDEX_LOG_CHUNK x INDEX_MAX_CHUNKS must cover at least ${2n * overlap} blocks, or the indexer never catches up`);

  /** Read on from a contract's cursor, store, then move the cursor: a failure repeats the range. */
  const advance = async (contract: string, start: bigint, run: (from: bigint, reach?: bigint) => Promise<{ toBlock: bigint; rows: number; behind: boolean }>) => {
    const [cur] = await db.select<{ last_block: number }>("index_cursor", `select=last_block&contract=eq.${contract}`);
    const next = cur ? BigInt(cur.last_block) + 1n - overlap : start;
    const from = next > start ? next : start;
    const { toBlock, rows, behind } = await run(from, cur && BigInt(cur.last_block) + overlap); // at least a minute of new blocks, or it falls behind the chain
    // `from` is the cursor less a minute of blocks: reading nothing means the RPC is behind the cursor
    if (cur && toBlock < from) throw new Error(`no progress: the chain head is behind the cursor (${cur.last_block})`);
    if (cur && behind && toBlock <= BigInt(cur.last_block)) throw new Error(`no progress: the run stopped at ${toBlock}, before the cursor (${cur.last_block})`);
    if (toBlock >= from && (!cur || toBlock > BigInt(cur.last_block))) await db.rpc("advance_cursor", { contract, block: Number(toBlock) });
    return { from, toBlock, rows };
  };

  type EventKey = { tx_hash: string; log_index: number; block_number: number };
  /**
   * Store a re-read range over what the table holds for it. A stored event missing from the new
   * answer was dropped or moved by a reorg only if its block no longer holds its transaction;
   * if it still does, the answer was incomplete, and the run fails before it erases real history.
   * Returns the step that writes, so every table is checked before any is changed.
   */
  const replaceEvents = async (table: string, filter: string, rows: EventKey[], from: bigint, to: bigint) => {
    const id = (r: EventKey) => `${r.tx_hash}:${r.log_index}`;
    const keep = new Set(rows.map(id)), txs = new Set(rows.map((r) => `${r.tx_hash}:${r.block_number}`));
    const gone: EventKey[] = [];
    for (let offset = 0; ; ) {
      const page = await db.select<EventKey>(table, `select=tx_hash,log_index,block_number&${filter}&block_number=gte.${from}&block_number=lte.${to}&order=block_number,log_index&limit=1000&offset=${offset}`);
      gone.push(...page.filter((r) => !keep.has(id(r))));
      if (page.length === 0) break;
      offset += page.length;
    }
    for (const r of gone.filter((g) => !txs.has(`${g.tx_hash}:${g.block_number}`))) {
      const { transactions } = await publicClient.getBlock({ blockNumber: BigInt(r.block_number) });
      if ((transactions as string[]).includes(r.tx_hash)) throw new Error(`the RPC left out a stored event (${r.tx_hash}): nothing was changed`);
    }
    return async () => {
      await db.upsert(table, rows, "tx_hash,log_index");
      for (const r of gone) await db.remove(table, `tx_hash=eq.${r.tx_hash}&log_index=eq.${r.log_index}`);
    };
  };

  const pool = async () => {
    await assertChain(publicClient, deployment);
    const poolId = poolIdOf(deployment, await readPoolKey(publicClient, deployment));
    const hook = deployment.hook.toLowerCase();
    return advance(hook, deployment.deployBlock, async (fromBlock, reach) => {
      const r = await indexPool({ publicClient, deployment, poolId, fromBlock, chunk: BigInt(chunk), maxChunks, confirmations: blocks(10), reach });
      if (r.toBlock < fromBlock) return { toBlock: r.toBlock, rows: 0, behind: r.behind };
      // a row the table's checks would refuse must not stall every later one: log it and go on
      const inBounds = (v: number) => Number.isFinite(v) && v >= 0 && v < 1e12;
      const swaps = r.swaps.filter((s) => inBounds(s.notional_usdc)), lpEvents = r.lpEvents.filter((l) => inBounds(l.value_usdc));
      for (const x of [...r.swaps.filter((s) => !swaps.includes(s)), ...r.lpEvents.filter((l) => !lpEvents.includes(l))]) console.error("indexer: row outside table bounds skipped", x.tx_hash, x.log_index);
      const store = [await replaceEvents("lp_events", `hook=eq.${hook}`, lpEvents, fromBlock, r.toBlock), await replaceEvents("swaps", `hook=eq.${hook}`, swaps, fromBlock, r.toBlock)];
      for (const write of store) await write();
      // a sample is always part of a swap or a deposit, so the checks above cover these too
      await db.remove("detector_samples", `hook=eq.${hook}&block_number=gte.${fromBlock}&block_number=lte.${r.toBlock}`);
      await db.upsert("detector_samples", r.samples, "hook,block_number");
      const day = new Date(Number((await publicClient.getBlock({ blockNumber: fromBlock })).timestamp) * 1000).toISOString().slice(0, 10);
      await db.rpc("refresh_pool_daily", { for_hook: hook, from_day: day });
      return { toBlock: r.toBlock, behind: r.behind, rows: swaps.length + lpEvents.length + r.samples.length };
    });
  };

  const dcaIndex = deployment.dca ? makeIndexer({ ...chain, maxChunks, chunk }) : null;
  const dca = async () => {
    const contract = deployment.dca!.toLowerCase();
    return advance(contract, dcaIndex!.startBlock, async (from) => {
      const r = await dcaIndex!.run(from);
      const updated_at = new Date().toISOString();
      // the created block is only known in the run that saw OrderCreated: never overwrite it with null
      const known = r.orders.filter((o) => o.created_block !== null);
      const unknown = r.orders.filter((o) => o.created_block === null).map(({ created_block: _, ...o }) => o);
      for (const rows of [known, unknown]) await db.upsert("dca_orders", rows.map((o) => ({ ...o, updated_at })), "dca,order_id");
      if (r.toBlock >= from) await (await replaceEvents("dca_fills", `dca=eq.${contract}`, r.fills, from, r.toBlock))();
      return { toBlock: r.toBlock, behind: r.behind, rows: r.orders.length + r.fills.length };
    });
  };

  const launches = async () => {
    await assertChain(publicClient, deployment);
    const factory = deployment.launchFactory!;
    return advance(factory.toLowerCase(), deployment.launchFactoryDeployBlock ?? deployment.deployBlock, async (fromBlock, reach) => {
      const r = await indexLaunches({ publicClient, factory, fromBlock, chunk: BigInt(chunk), maxChunks, confirmations: blocks(10), reach });
      if (r.toBlock >= fromBlock) await (await replaceEvents("launch_swaps", `factory=eq.${factory.toLowerCase()}`, r.swaps, fromBlock, r.toBlock))();
      return { toBlock: r.toBlock, behind: r.behind, rows: r.swaps.length };
    });
  };

  return cronJob("indexer", env, { pool, ...(dcaIndex && { dca }), ...(deployment.launchFactory && { launches }) });
}
