import { type DcaOrder, type PoincareDeployment, dcaAbi, formatLeg, getOrder, inputLeg, outputLeg, requireDca, spentOf, usdcPerWeth } from "@poincaretrade/sdk";
import type { PublicClient } from "viem";

/** One slice fill, as stored in public.dca_fills (amounts in token units). */
export type DcaFillRow = {
  dca: string;
  order_id: number;
  owner: string;
  side: "buy" | "sell";
  slot: number;
  amount_in: string;
  amount_out: string;
  /** USDC per WETH at execution. */
  price: number;
  spread_bps: number;
  block_number: number;
  ts: string;
  tx_hash: string;
  log_index: number;
};

/** An order's latest state, as stored in public.dca_orders. */
export type DcaOrderRow = {
  dca: string;
  order_id: number;
  owner: string;
  recipient: string;
  side: "buy" | "sell";
  status: "open" | "completed" | "refunded" | "cancelled";
  paused: boolean;
  amount_in: string;
  spent: string;
  remaining: string;
  refunded: string;
  amount_out: string;
  fills: number;
  slices: number;
  interval_sec: number;
  start_time: string;
  deadline: string;
  max_spread_bps: number;
  pause_on_trend: boolean;
  catch_up: boolean;
  created_block: number | null;
  updated_block: number;
};

export type IndexRun = { fromBlock: bigint; toBlock: bigint; fills: DcaFillRow[]; orders: DcaOrderRow[] };

const lower = (a: string) => a.toLowerCase();
const iso = (unixSec: bigint) => new Date(Number(unixSec) * 1000).toISOString();

export function statusOfRow(o: Pick<DcaOrder, "cancelled" | "remaining" | "refunded">): DcaOrderRow["status"] {
  if (o.cancelled) return "cancelled";
  if (o.remaining > 0n) return "open";
  return o.refunded > 0n ? "refunded" : "completed";
}

export function orderRow(dep: PoincareDeployment, o: DcaOrder, updatedBlock: bigint, createdBlock: bigint | null): DcaOrderRow {
  const input = (v: bigint) => formatLeg(dep, inputLeg(o.side), v);
  return {
    dca: lower(requireDca(dep)),
    order_id: Number(o.id),
    owner: lower(o.owner),
    recipient: lower(o.recipient),
    side: o.side,
    status: statusOfRow(o),
    paused: o.paused,
    amount_in: input(o.amountIn),
    spent: input(spentOf(o)),
    remaining: input(o.remaining),
    refunded: input(o.refunded),
    amount_out: formatLeg(dep, outputLeg(o.side), o.amountOut),
    fills: o.filled,
    slices: o.filled - o.scheduleFilled + o.slices,
    interval_sec: o.interval,
    start_time: iso(o.startTime),
    deadline: iso(o.deadline),
    max_spread_bps: o.maxSpreadBps,
    pause_on_trend: o.pauseOnTrend,
    catch_up: o.catchUp,
    created_block: createdBlock === null ? null : Number(createdBlock),
    updated_block: Number(updatedBlock),
  };
}

/**
 * Read every PoincareDCA event in [fromBlock, fromBlock + maxChunks * chunk) (capped at the head),
 * in `chunk`-block pages because public RPCs cap eth_getLogs at 1,000 blocks. Returns one row per
 * fill and the latest state of every order an event touched; the caller stores them and moves its
 * cursor to `toBlock`. Order state only changes through these events, so touched orders suffice.
 */
export async function indexDca(opts: {
  publicClient: PublicClient;
  deployment: PoincareDeployment;
  fromBlock: bigint;
  maxChunks?: number;
  chunk?: bigint;
  /** Stay this many blocks behind the head, where a reorg can still drop an event. */
  confirmations?: bigint;
}): Promise<IndexRun> {
  const { publicClient, deployment } = opts;
  const dca = requireDca(deployment);
  const chunk = opts.chunk ?? 1_000n;
  const head = (await publicClient.getBlockNumber()) - (opts.confirmations ?? 0n);
  const fromBlock = opts.fromBlock;
  if (fromBlock > head) return { fromBlock, toBlock: fromBlock - 1n, fills: [], orders: [] };
  const last = fromBlock + chunk * BigInt(opts.maxChunks ?? 10) - 1n;
  const target = last < head ? last : head;

  const logs = [];
  let toBlock = fromBlock - 1n;
  while (toBlock < target) {
    const from = toBlock + 1n;
    const to = from + chunk - 1n < target ? from + chunk - 1n : target;
    // a rate-limited page ends the run; the pages before it are kept, so catching up always advances
    const page = await publicClient.getContractEvents({ address: dca, abi: dcaAbi, fromBlock: from, toBlock: to })
      // the page's last block must exist, so a node ahead of the chain cannot move the cursor
      .then(async (p) => { await publicClient.getBlock({ blockNumber: to }); return p; })
      .catch((e) => { if (from === fromBlock) throw e; });
    if (!page) break;
    const seen = new Set<string>();
    logs.push(...page.filter((l) => l.address.toLowerCase() === dca.toLowerCase() && l.blockNumber >= from && l.blockNumber <= to && !l.removed
      && !seen.has(`${l.transactionHash}:${l.logIndex}`) && !!seen.add(`${l.transactionHash}:${l.logIndex}`)));
    toBlock = to;
  }

  const touched = new Map<bigint, bigint | null>(); // id -> created block, if created in range
  for (const l of logs) {
    const id = (l.args as { id?: bigint }).id;
    if (id === undefined) continue; // KeeperSet, OwnershipTransferred, ...
    if (!touched.has(id)) touched.set(id, null);
    if (l.eventName === "OrderCreated") touched.set(id, l.blockNumber);
  }
  const orders = new Map<bigint, DcaOrder>();
  await Promise.all([...touched.keys()].map(async (id) => {
    const o = await getOrder(publicClient, deployment, id);
    if (o) orders.set(id, o);
  }));

  const sliceLogs = logs.filter((l) => l.eventName === "SliceExecuted");
  const blockTs = new Map<bigint, bigint>();
  await Promise.all([...new Set(sliceLogs.map((l) => l.blockNumber))].map(async (b) => {
    blockTs.set(b, (await publicClient.getBlock({ blockNumber: b })).timestamp);
  }));

  const fills: DcaFillRow[] = [];
  for (const l of sliceLogs) {
    const a = l.args as { id: bigint; slot: bigint; amountIn: bigint; amountOut: bigint; spreadBps: bigint };
    const o = orders.get(a.id);
    if (!o) continue;
    const amountIn = formatLeg(deployment, inputLeg(o.side), a.amountIn);
    const amountOut = formatLeg(deployment, outputLeg(o.side), a.amountOut);
    fills.push({
      dca: lower(dca),
      order_id: Number(a.id),
      owner: lower(o.owner),
      side: o.side,
      slot: Number(a.slot),
      amount_in: amountIn,
      amount_out: amountOut,
      price: usdcPerWeth(deployment, o.side === "buy" ? { usdc: a.amountIn, weth: a.amountOut } : { usdc: a.amountOut, weth: a.amountIn }),
      spread_bps: Number(a.spreadBps),
      block_number: Number(l.blockNumber),
      ts: iso(blockTs.get(l.blockNumber) ?? 0n),
      tx_hash: l.transactionHash,
      log_index: l.logIndex,
    });
  }

  return {
    fromBlock,
    toBlock,
    fills,
    orders: [...orders.values()].map((o) => orderRow(deployment, o, toBlock, touched.get(o.id) ?? null)),
  };
}
