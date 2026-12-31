import { type PoincareDeployment, dcaAbi, fromPair, getOrder, hookAbi, marketPrice, marketTrend, sideToZeroForOne, fromWad } from "@poincaretrade/sdk";
import { type Address, type Hex, type PublicClient, encodeAbiParameters, formatUnits, keccak256, parseAbi, parseAbiItem, parseEventLogs, zeroAddress } from "viem";
import { entryPoint06Address, entryPoint07Address, entryPoint08Address, entryPoint09Address } from "viem/account-abstraction";

/**
 * The pool's history, read from the hook's own events and nothing else. A caller can ask for no
 * row and supply no number, so the figures on the site cannot be forged.
 */

export type SwapRow = {
  tx_hash: string; log_index: number; block_number: number; ts: string; hook: string; trader: string;
  zero_for_one: boolean; side: "buy_weth" | "sell_weth"; amount_in: number; amount_out: number; price: number; notional_usdc: number;
  kappa: number; trend: string; spread_frac: number; with_trend: boolean; lvr_captured_usdc: number;
};
export type LpRow = {
  tx_hash: string; log_index: number; block_number: number; ts: string; hook: string; wallet: string;
  kind: "add" | "remove"; shares: number; amount0: number; amount1: number; value_usdc: number;
};
export type SampleRow = {
  hook: string; block_number: number; ts: string; price: number; r: number; s_pos: number; s_neg: number;
  d: number; sigma: number; kappa: number; trend: string; fee: number;
};
export type PoolRun = { fromBlock: bigint; toBlock: bigint; swaps: SwapRow[]; lpEvents: LpRow[]; samples: SampleRow[]; /** The run stopped before the head. */ behind: boolean };

export const hookSwapEvent = parseAbiItem("event HookSwap(bytes32 indexed poolId, address indexed sender, int128 amount0, int128 amount1, uint128 hookLPfeeAmount0, uint128 hookLPfeeAmount1)");
const events = [hookSwapEvent, parseAbiItem("event HookModifyLiquidity(bytes32 indexed poolId, address indexed sender, int128 amount0, int128 amount1)")] as const;
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const userOperation = parseAbi(["event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"]);
const ENTRY_POINTS = new Set([entryPoint06Address, entryPoint07Address, entryPoint08Address, entryPoint09Address].map((a) => a.toLowerCase()));
const detectorSample = hookAbi.find((x) => x.type === "event" && x.name === "DetectorSample")!;

const LOCKED = "0x000000000000000000000000000000000000dead";

/** Rows one run may produce before it stops at a page boundary and leaves the rest to the next. */
const MAX_ROWS = 400;

export function poolIdOf(dep: PoincareDeployment, key: { fee: number; tickSpacing: number }): Hex {
  const [c0, c1] = sideToZeroForOne(dep, "buy") ? [dep.usdc, dep.weth] : [dep.weth, dep.usdc];
  return keccak256(encodeAbiParameters(
    [{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }],
    [c0, c1, key.fee, key.tickSpacing, dep.hook],
  ));
}

/** Read [fromBlock, head - confirmations], one `chunk`-block page at a time, at most `maxChunks` pages. */
export async function indexPool(opts: {
  publicClient: PublicClient;
  deployment: PoincareDeployment;
  poolId: Hex;
  fromBlock: bigint;
  chunk?: bigint;
  maxChunks?: number;
  confirmations?: bigint;
  /** Read at least to this block, however many rows that gives: a run that stops inside its re-read range never advances. */
  reach?: bigint;
}): Promise<PoolRun> {
  const { publicClient: client, deployment: dep, poolId, fromBlock } = opts;
  const chunk = opts.chunk ?? 1_000n;
  const head = (await client.getBlockNumber()) - (opts.confirmations ?? 0n);
  const run: PoolRun = { fromBlock, toBlock: fromBlock - 1n, swaps: [], lpEvents: [], samples: [], behind: false };

  /** Who made the swap at a log index: the sender, the smart wallet when a bundler sent it, or the order's owner when a DCA keeper did. */
  const traderOf = async (hash: Hex): Promise<(logIndex: number) => string> => {
    const tx = await client.getTransaction({ hash });
    const from = tx.from.toLowerCase(), to = tx.to?.toLowerCase();
    const viaDca = !!to && to === dep.dca?.toLowerCase();
    if (!to || (!viaDca && !ENTRY_POINTS.has(to))) return () => from;
    const logs = (await client.getTransactionReceipt({ hash })).logs.filter((l) => l.address.toLowerCase() === to);
    // both contracts close each swap they carried with their own event, so a swap belongs to the next one
    const closers = viaDca
      ? await Promise.all(parseEventLogs({ abi: dcaAbi, eventName: "SliceExecuted", logs }).map(async (l) => ({ at: l.logIndex, who: (await getOrder(client, dep, l.args.id))?.owner })))
      : parseEventLogs({ abi: userOperation, logs }).map((l) => ({ at: l.logIndex, who: l.args.sender }));
    return (logIndex) => closers.find((c) => c.at > logIndex)?.who?.toLowerCase() ?? from;
  };

  const readPage = async (from: bigint, to: bigint) => {
    const range = { address: dep.hook, fromBlock: from, toBlock: to, strict: true } as const;
    const main = await client.getLogs({ ...range, events: [...events, detectorSample] });
    // LP-token mints and burns only: anyone can fill a page with plain transfers for almost nothing
    const shares = main.some((l) => l.eventName === "HookModifyLiquidity")
      ? await Promise.all([client.getLogs({ ...range, event: transfer, args: { from: zeroAddress } }), client.getLogs({ ...range, event: transfer, args: { to: zeroAddress } })])
      : [];
    const all = [...main, ...shares.flat()];
    // a page counts as read only if its last block exists: a node ahead of the chain cannot move the cursor
    await client.getBlock({ blockNumber: to });
    // re-check what the RPC was asked for: only this hook, only this pool, only this range, each log
    // once and in chain order (a duplicated log would make the batch insert fail on every run)
    const seen = new Set<string>();
    const logs = all
      .filter((l) => l.address.toLowerCase() === dep.hook.toLowerCase() && l.blockNumber >= from && l.blockNumber <= to
        && (!("poolId" in l.args) || l.args.poolId === poolId) && !l.removed
        && !seen.has(`${l.transactionHash}:${l.logIndex}`) && !!seen.add(`${l.transactionHash}:${l.logIndex}`))
      .sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
    const moves = logs.filter((l) => l.eventName === "HookSwap" || l.eventName === "HookModifyLiquidity");
    const swapTxs = new Set(moves.filter((l) => l.eventName === "HookSwap").map((l) => l.transactionHash));
    const samples = logs.filter((l) => l.eventName === "DetectorSample");
    const [times, senders] = await Promise.all([
      readAll([...new Set([...moves, ...samples].map((l) => l.blockNumber))], async (b) => new Date(Number((await client.getBlock({ blockNumber: b })).timestamp) * 1000).toISOString()),
      readAll([...swapTxs], traderOf),
    ]);
    return { logs, moves, samples, times, senders };
  };

  const hook = dep.hook.toLowerCase();
  // the regime in force since the last sample: a hook built with a sample interval (Base) samples
  // once per interval, and every swap in between pays the spread that sample set
  let carry: { kappa: number; trend: string } | undefined;
  const regimeBefore = async (block: bigint) => {
    const at = { address: dep.hook, abi: hookAbi, blockNumber: block } as const;
    const [k, t] = await Promise.all([
      client.readContract({ ...at, functionName: "kappa" }) as Promise<bigint>,
      client.readContract({ ...at, functionName: "trend" }) as Promise<number>,
    ]);
    return { kappa: fromWad(k), trend: marketTrend(dep, Number(t)) };
  };
  const units = (leg: "usdc" | "weth", v: bigint) => Math.abs(Number(formatUnits(v, dep.decimals[leg])));

  const full = () => run.toBlock >= (opts.reach ?? 0n) && run.swaps.length + run.lpEvents.length + run.samples.length >= MAX_ROWS;
  for (let page = 0, from = fromBlock; from <= head && page < (opts.maxChunks ?? 10) && !full(); page++, from += chunk) {
    const to = from + chunk - 1n < head ? from + chunk - 1n : head;
    // a rate-limited page ends the run; the pages before it are kept, so catching up always advances
    const read = await readPage(from, to).catch((e) => { if (page === 0) throw e; });
    if (!read) break;
    const { logs, moves, samples, times, senders } = read;

    // one sample opens each block whose statistics move; every swap from it until the next sample
    // is charged by it
    const atBlock = new Map<bigint, { kappa: number; trend: string }>();
    for (const l of samples) {
      const a = l.args as unknown as Record<"priceWad" | "r" | "sPos" | "sNeg" | "dWad" | "sigmaWad" | "kappaWad" | "feeWad", bigint> & { trend: number };
      const kappa = fromWad(a.kappaWad), trend = marketTrend(dep, Number(a.trend));
      atBlock.set(l.blockNumber, { kappa, trend });
      run.samples.push({
        hook, block_number: Number(l.blockNumber), ts: times.get(l.blockNumber)!, price: marketPrice(dep, a.priceWad),
        r: fromWad(a.r), s_pos: fromWad(a.sPos), s_neg: fromWad(a.sNeg), d: fromWad(a.dWad), sigma: fromWad(a.sigmaWad), kappa, trend, fee: fromWad(a.feeWad),
      });
    }

    // LP shares are the hook's own token: a deposit mints them, a withdrawal burns them (the
    // first deposit also locks a dust amount at 0xdead)
    type Shares = { from: Address; to: Address; value: bigint };
    const shareMoves = logs.filter((l) => l.eventName === "Transfer").map((l) => ({ tx: l.transactionHash, at: l.logIndex, ...(l.args as Shares) }));
    const sharesFor = (tx: Hex, at: number, add: boolean) =>
      shareMoves
        .filter((m) => m.tx === tx && (add ? m.from === zeroAddress && m.to.toLowerCase() !== LOCKED : m.to === zeroAddress))
        .sort((x, y) => Math.abs(x.at - at) - Math.abs(y.at - at))[0];

    const firstSample = samples.length ? samples[0].blockNumber : undefined;
    const firstSwap = moves.find((l) => l.eventName === "HookSwap")?.blockNumber;
    if (!carry && firstSwap !== undefined && (firstSample === undefined || firstSwap < firstSample)) {
      // read next to the swap, not before the page: the page can start before the hook existed
      carry = await regimeBefore(firstSwap - 1n);
    }
    // the latest sample at or before a block, walked in chain order
    const sampleBlocks = [...atBlock.keys()];
    let next = 0;
    const regimeAt = (block: bigint) => {
      while (next < sampleBlocks.length && sampleBlocks[next] <= block) carry = atBlock.get(sampleBlocks[next++]);
      return carry ?? { kappa: 0, trend: "none" };
    };

    for (const l of moves) {
      const { amount0, amount1 } = l.args as { amount0: bigint; amount1: bigint };
      const legs = fromPair(dep, [amount0, amount1]);
      const usdc = units("usdc", legs.usdc), weth = units("weth", legs.weth);
      const common = { tx_hash: l.transactionHash.toLowerCase(), log_index: l.logIndex, block_number: Number(l.blockNumber), ts: times.get(l.blockNumber)!, hook };
      if (l.eventName === "HookSwap") {
        const buy = legs.usdc > 0n; // positive = paid in
        const { kappa, trend } = regimeAt(l.blockNumber);
        const withTrend = kappa > 0 && trend === (buy ? "up" : "down");
        run.swaps.push({
          ...common, trader: senders.get(l.transactionHash)!(l.logIndex), zero_for_one: sideToZeroForOne(dep, buy ? "buy" : "sell"), side: buy ? "buy_weth" : "sell_weth",
          amount_in: buy ? usdc : weth, amount_out: buy ? weth : usdc, price: weth > 0 ? usdc / weth : 0, notional_usdc: usdc,
          kappa, trend, spread_frac: withTrend ? kappa : 0, with_trend: withTrend, lvr_captured_usdc: withTrend ? usdc * kappa : 0,
        });
      } else {
        const add = amount0 < 0n || amount1 < 0n; // negative = paid to the pool
        const t = sharesFor(l.transactionHash, l.logIndex, add);
        run.lpEvents.push({
          ...common, wallet: (t ? (add ? t.to : t.from) : (l.args as { sender: Address }).sender).toLowerCase(), kind: add ? "add" : "remove",
          shares: t ? fromWad(t.value) : 0, amount0: usdc, amount1: weth,
          value_usdc: usdc * 2, // liquidity moves at the pool's ratio, so both sides are worth the same
        });
      }
    }
    regimeAt(to); // the page's last sample carries into the next page
    run.toBlock = to;
  }
  run.behind = run.toBlock < head;
  return run;
}

/** Read each key once, 20 at a time. */
export async function readAll<K, V>(keys: K[], read: (k: K) => Promise<V>): Promise<Map<K, V>> {
  const out = new Map<K, V>();
  for (let i = 0; i < keys.length; i += 20) {
    await Promise.all(keys.slice(i, i + 20).map(async (k) => out.set(k, await read(k))));
  }
  return out;
}
