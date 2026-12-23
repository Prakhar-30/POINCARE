import {
  type DcaStatus,
  type PoincareDeployment,
  buildCloseExpiredTx,
  buildExecuteSliceTx,
  dcaAbi,
  getOpenOrderIds,
  inputLeg,
  lensAbi,
  parseLeg,
  previewSlice,
  requireDca,
  sendTx,
  wethInUsdc,
  zeroForOneToSide,
} from "@poincaretrade/sdk";
import type { Hash, PublicClient, WalletClient } from "viem";

/** Why the keeper itself (not the contract) held a slice this pass. */
export type KeeperHold = "price-guard" | "dust" | "would-revert";

export type KeeperRun = {
  keeper: string;
  checked: number;
  executed: { id: bigint; hash: Hash; amountIn: bigint; spreadBps: number }[];
  refunded: { id: bigint; hash: Hash }[];
  held: Partial<Record<DcaStatus | KeeperHold, number>>;
  errors: { id: bigint; error: string }[];
  /** Orders left for the next run because this one hit its cap. */
  deferred: number;
  /** The pool's move against its recent median when the pass ran, in bps (undefined: not checked). */
  priceMoveBps?: number;
};

/** Defaults for the keeper's own safety checks; every one can be overridden per run. */
export const KEEPER_DEFAULTS = {
  maxTx: 20,
  /** Hold every slice while the pool sits this far (bps) from its recent median price. */
  maxPriceMoveBps: 150,
  /** How far back (blocks) the recent reference prices are read. Unichain makes ~1 block/s. */
  priceLookbackBlocks: [15n, 60n, 120n] as readonly bigint[],
  /** Skip orders whose planned slice is worth less than this, in USDC. */
  minSliceUsdc: "1",
};

/**
 * One keeper pass over the open DCA orders. For each order it asks the CONTRACT whether the next
 * slice may fill (canExecute: schedule, spread cap, trend pause, limit price) and sends
 * executeSlice only when the answer is "ready"; expired orders get their budget refunded to their
 * owner. The keeper cannot do anything else: the contract enforces every rule again on chain.
 *
 * On top of the contract's rules the keeper adds three checks of its own, none of which can move
 * anyone's funds, only decide whether to send now:
 *
 * - Price guard. A slice's slippage bound is taken from a quote inside the same transaction, so it
 *   measures against whatever state the pool is in when the slice lands. If the pool has been
 *   pushed away from where it traded over the last couple of minutes, every slice waits for a
 *   later pass (catch-up orders make the missed slot up). Refunds are never held.
 * - Dust floor. Orders whose planned slice is worth less than `minSliceUsdc` are skipped, so a
 *   swarm of near-empty orders cannot make the keeper pay gas every minute.
 * - Largest first. Expired refunds go first, then ready slices from the largest down, so the
 *   per-pass cap always spends itself on the orders that matter.
 * - Dry run. Every slice is simulated (eth_call) just before it is sent, and one that would
 *   revert is skipped for this pass (`would-revert`) without spending gas or a slot of the cap.
 *   `canExecute` can read "ready" for a slice that cannot fill: a token that blacklists the
 *   order's recipient (USDC-style) reverts every transfer to it (battle test F-4). Such an order
 *   stays open until its owner cancels it or its deadline refunds it; the keeper keeps scanning.
 */
export async function runKeeper(opts: {
  publicClient: PublicClient;
  walletClient: WalletClient;
  deployment: PoincareDeployment;
  /** Cap on transactions per pass (keeps one cron tick short). */
  maxTx?: number;
  maxPriceMoveBps?: number;
  priceLookbackBlocks?: readonly bigint[];
  /** USDC (a string or number), or base units (a bigint). */
  minSliceUsdc?: string | number | bigint;
}): Promise<KeeperRun> {
  const { publicClient, walletClient, deployment } = opts;
  const maxTx = opts.maxTx ?? KEEPER_DEFAULTS.maxTx;
  const maxMove = opts.maxPriceMoveBps ?? KEEPER_DEFAULTS.maxPriceMoveBps;
  const lookback = opts.priceLookbackBlocks ?? KEEPER_DEFAULTS.priceLookbackBlocks;
  const minSlice = parseLeg(deployment, "usdc", opts.minSliceUsdc ?? KEEPER_DEFAULTS.minSliceUsdc);
  const account = walletClient.account;
  if (!account) throw new Error("keeper wallet has no account");
  const dca = requireDca(deployment);
  const allowed = await publicClient.readContract({ address: dca, abi: dcaAbi, functionName: "isKeeper", args: [account.address] });
  if (!allowed) throw new Error(`${account.address} is not an allowlisted keeper on ${dca}`);

  const run: KeeperRun = { keeper: account.address, checked: 0, executed: [], refunded: [], held: {}, errors: [], deferred: 0 };
  const hold = (k: DcaStatus | KeeperHold) => (run.held[k] = (run.held[k] ?? 0) + 1);

  // 1. Ask the contract about every open order.
  const ids = await getOpenOrderIds(publicClient, deployment);
  const expired: bigint[] = [];
  const ready: { id: bigint; amountIn: bigint; spreadBps: number }[] = [];
  for (const id of ids) {
    run.checked++;
    try {
      const p = await previewSlice(publicClient, deployment, id);
      if (p.status === "expired") expired.push(id);
      else if (p.status === "ready") ready.push({ id, amountIn: p.amountIn, spreadBps: p.spreadBps });
      else hold(p.status);
    } catch (e) {
      run.errors.push({ id, error: errText(e) });
    }
  }

  // 2. Keeper-side checks on the ready slices: price guard, dust floor, size order.
  let fill: { id: bigint; amountIn: bigint; spreadBps: number; usdc: bigint }[] = [];
  if (ready.length > 0) {
    let mid: bigint | undefined;
    try {
      const g = await priceGuard(publicClient, deployment, lookback);
      mid = g.mid;
      run.priceMoveBps = g.moveBps;
      if (g.moveBps > maxMove) for (let i = 0; i < ready.length; i++) hold("price-guard");
    } catch (e) {
      // Fail closed: without a reference price there is no way to tell a pushed pool from a calm one.
      for (const r of ready) run.errors.push({ id: r.id, error: `price guard unavailable: ${errText(e)}` });
    }
    if (mid !== undefined && (run.priceMoveBps ?? Infinity) <= maxMove) {
      for (const r of ready) {
        try {
          const usdc = await plannedSliceUsdc(publicClient, deployment, r.id, mid);
          if (usdc < minSlice) hold("dust");
          else fill.push({ ...r, usdc });
        } catch (e) {
          run.errors.push({ id: r.id, error: errText(e) });
        }
      }
      fill = fill.sort((a, b) => (a.usdc === b.usdc ? 0 : a.usdc > b.usdc ? -1 : 1));
    }
  }

  // 3. Send: refunds first (they only return money), then slices largest first, up to the cap.
  let sent = 0;
  for (const id of expired) {
    if (sent >= maxTx) {
      run.deferred++;
      continue;
    }
    sent++;
    try {
      const r = await sendTx(walletClient, publicClient, buildCloseExpiredTx(deployment, id));
      run.refunded.push({ id, hash: r.transactionHash });
    } catch (e) {
      run.errors.push({ id, error: errText(e) });
    }
  }
  for (const f of fill) {
    if (sent >= maxTx) {
      run.deferred++;
      continue;
    }
    const tx = buildExecuteSliceTx(deployment, f.id);
    try {
      await publicClient.call({ account, to: tx.to, data: tx.data });
    } catch {
      hold("would-revert"); // F-4: e.g. a recipient the token blacklists; skip it, keep scanning
      continue;
    }
    sent++;
    try {
      const r = await sendTx(walletClient, publicClient, tx);
      run.executed.push({ id: f.id, hash: r.transactionHash, amountIn: f.amountIn, spreadBps: f.spreadBps });
    } catch (e) {
      run.errors.push({ id: f.id, error: errText(e) });
    }
  }
  return run;
}

function errText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 200);
}

/**
 * The pool's executable mid now, and how far (bps) it sits from the median of its mids a few
 * blocks back. A pool pushed just before a slice shows up here; ordinary drift over two minutes
 * stays well inside the default 1.5%.
 */
export async function priceGuard(
  client: PublicClient,
  dep: PoincareDeployment,
  lookback: readonly bigint[] = KEEPER_DEFAULTS.priceLookbackBlocks,
): Promise<{ mid: bigint; reference: bigint; moveBps: number }> {
  const head = await client.getBlockNumber();
  const read = (blockNumber?: bigint) =>
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "midPriceWad", blockNumber }) as Promise<bigint>;
  const mid = await read();
  const past = await Promise.all(lookback.filter((b) => head > b).map((b) => read(head - b)));
  if (mid === 0n || past.length === 0) throw new Error("no reference price");
  const sorted = [...past].sort((a, b) => (a === b ? 0 : a < b ? -1 : 1));
  const reference = sorted[Math.floor(sorted.length / 2)];
  if (reference === 0n) throw new Error("no reference price");
  const diff = mid > reference ? mid - reference : reference - mid;
  return { mid, reference, moveBps: Number((diff * 10_000n) / reference) };
}

/** USDC value (base units) of one planned slice (the current schedule's even share) at the hook's price `mid`. */
async function plannedSliceUsdc(client: PublicClient, dep: PoincareDeployment, id: bigint, mid: bigint): Promise<bigint> {
  const o = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "getOrder", args: [id] });
  const share = BigInt(o.scheduleBudget) / BigInt(o.slices === 0 ? 1 : o.slices);
  return inputLeg(zeroForOneToSide(dep, o.zeroForOne)) === "usdc" ? share : wethInUsdc(dep, share, mid);
}
