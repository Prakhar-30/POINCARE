import { hookAbi } from "@poincaretrade/sdk";
import { type Address, type Hex, type PublicClient, parseAbi } from "viem";
import { hookSwapEvent, readAll } from "./poolIndexer.js";

/** One trade in a launch pool, as stored in public.launch_swaps. Amounts are base units: positive
 *  was paid in, negative was paid out. The site knows each token's decimals, this table does not. */
export type LaunchSwapRow = {
  tx_hash: string; log_index: number; block_number: number; ts: string;
  factory: string; hook: string; amount0: string; amount1: string;
  /** What the pool held after the trade's block: its price, free of the fees in the amounts. */
  reserve0: string; reserve1: string;
};
export type LaunchRun = { fromBlock: bigint; toBlock: bigint; swaps: LaunchSwapRow[]; /** The run stopped before the head. */ behind: boolean };

const factoryAbi = parseAbi(["function pools() view returns (address[])"]);

/** Trades below this many base units on either side are left out: they cost nothing to make up. */
const DUST = 1_000n;
/** Rows one run may produce before it leaves the rest to the next. */
const MAX_ROWS = 400;

const abs = (v: bigint) => (v < 0n ? -v : v);

/** Every trade in the factory's pools over [fromBlock, head - confirmations], page by page. */
export async function indexLaunches(opts: {
  publicClient: PublicClient;
  factory: Address;
  fromBlock: bigint;
  chunk?: bigint;
  maxChunks?: number;
  confirmations?: bigint;
  /** Read at least to this block, however many rows that gives. */
  reach?: bigint;
}): Promise<LaunchRun> {
  const { publicClient: client, factory, fromBlock } = opts;
  const chunk = opts.chunk ?? 1_000n;
  const head = (await client.getBlockNumber()) - (opts.confirmations ?? 0n);
  // the pools are read after the head, so one opened before it is never missed
  const pools = await client.readContract({ address: factory, abi: factoryAbi, functionName: "pools" });
  const run: LaunchRun = { fromBlock, toBlock: fromBlock - 1n, swaps: [], behind: false };
  if (pools.length === 0) return head < fromBlock ? run : { ...run, toBlock: head };
  const ours = new Set(pools.map((p) => p.toLowerCase()));

  const readPage = async (from: bigint, to: bigint) => {
    const logs = await client.getLogs({ address: [...pools], event: hookSwapEvent, fromBlock: from, toBlock: to, strict: true });
    // a page counts as read only if its last block exists: a node ahead of the chain cannot move the cursor
    await client.getBlock({ blockNumber: to });
    const seen = new Set<string>();
    const trades = logs.filter((l) => ours.has(l.address.toLowerCase()) && l.blockNumber >= from && l.blockNumber <= to && !l.removed
      && abs(l.args.amount0) >= DUST && abs(l.args.amount1) >= DUST
      && !seen.has(`${l.transactionHash}:${l.logIndex}`) && !!seen.add(`${l.transactionHash}:${l.logIndex}`));
    const at = (l: { address: Address; blockNumber: bigint }) => `${l.address}:${l.blockNumber}`;
    const [times, reserves] = await Promise.all([
      readAll([...new Set(trades.map((l) => l.blockNumber))], async (b) => new Date(Number((await client.getBlock({ blockNumber: b })).timestamp) * 1000).toISOString()),
      readAll([...new Set(trades.map(at))], async (key) => {
        const [address, block] = key.split(":") as [Address, string];
        return (await client.readContract({ address, abi: hookAbi, functionName: "reserves", blockNumber: BigInt(block) })) as readonly [bigint, bigint];
      }),
    ]);
    return trades.map((l): LaunchSwapRow => {
      const [reserve0, reserve1] = reserves.get(at(l))!.map(String);
      return {
        tx_hash: (l.transactionHash as Hex).toLowerCase(), log_index: l.logIndex, block_number: Number(l.blockNumber), ts: times.get(l.blockNumber)!,
        factory: factory.toLowerCase(), hook: l.address.toLowerCase(), amount0: String(l.args.amount0), amount1: String(l.args.amount1), reserve0, reserve1,
      };
    });
  };

  const full = () => run.toBlock >= (opts.reach ?? 0n) && run.swaps.length >= MAX_ROWS;
  for (let page = 0, from = fromBlock; from <= head && page < (opts.maxChunks ?? 10) && !full(); page++, from += chunk) {
    const to = from + chunk - 1n < head ? from + chunk - 1n : head;
    // a rate-limited page ends the run; the pages before it are kept, so catching up always advances
    const rows = await readPage(from, to).catch((e) => { if (page === 0) throw e; });
    if (!rows) break;
    run.swaps.push(...rows);
    run.toBlock = to;
  }
  run.behind = run.toBlock < head;
  return run;
}
