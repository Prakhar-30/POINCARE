import { describe, expect, it } from "vitest";
import { type PublicClient, encodeAbiParameters, encodeEventTopics, parseAbi, zeroAddress } from "viem";
import { entryPoint07Address } from "viem/account-abstraction";
import { UNICHAIN_SEPOLIA, dcaAbi } from "@poincaretrade/sdk";
import { BASE_SHAPED } from "../../sdk/test/fixtures.js";
import { indexPool, poolIdOf } from "../src/poolIndexer.js";

const W = 10n ** 18n;
const POOL = poolIdOf(UNICHAIN_SEPOLIA, { fee: 0x800000, tickSpacing: 60 });
const USER = "0x00000000000000000000000000000000000000A1", ROUTER = "0x00000000000000000000000000000000000000b2";
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as const;

type Log = Record<string, any>;
function client(logs: Log[], head = 100n, regime: { kappa: bigint; trend: number } = { kappa: 0n, trend: 0 }) {
  const asked: [bigint, bigint][] = [];
  const reads: [string, bigint][] = [];
  return { asked, reads, client: {
    readContract: async ({ functionName, blockNumber }: { functionName: string; blockNumber: bigint }) => {
      reads.push([functionName, blockNumber]);
      return functionName === "kappa" ? regime.kappa : regime.trend;
    },
    getBlockNumber: async () => head,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => { asked.push([fromBlock, toBlock]); return logs; },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_700_000_000n + blockNumber }),
    getTransaction: async () => ({ from: USER }),
  } as unknown as PublicClient };
}
const swap = (logIndex: number, amount0: bigint, amount1: bigint, over: Log = {}): Log => ({
  eventName: "HookSwap", address: UNICHAIN_SEPOLIA.hook, blockNumber: 50n, transactionHash: tx(1), logIndex,
  args: { poolId: POOL, sender: ROUTER, amount0, amount1, hookLPfeeAmount0: 0n, hookLPfeeAmount1: 0n }, ...over,
});
const sample = (trend: number, kappaWad: bigint, dep = UNICHAIN_SEPOLIA): Log => ({
  eventName: "DetectorSample", address: dep.hook, blockNumber: 50n, transactionHash: tx(1), logIndex: 0,
  args: { blockNumber: 50n, priceWad: W / 2000n, r: 0n, sPos: 0n, sNeg: 0n, dWad: W, sigmaWad: 0n, kappaWad, trend, feeWad: 0n },
});
const run = (logs: Log[], opts = {}) => indexPool({ publicClient: client(logs).client, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 1n, ...opts });

describe("indexPool", () => {
  it("records every swap of a transaction under the person who sent it, not the router", async () => {
    const r = await run([swap(3, 100n * W, -W / 20n), swap(7, -100n * W, W / 20n)]);
    expect(r.swaps.map((s) => [s.log_index, s.side, s.amount_in, s.amount_out, s.price, s.trader])).toEqual([
      [3, "buy_weth", 100, 0.05, 2000, USER.toLowerCase()], [7, "sell_weth", 0.05, 100, 2000, USER.toLowerCase()],
    ]);
  });

  it("charges the spread only to the side that pushes with the trend", async () => {
    const seen = await Promise.all([1, 2].map((t) => run([sample(t, W / 100n), swap(3, 100n * W, -W / 20n), swap(7, -100n * W, W / 20n)])));
    for (const r of seen) {
      const paid = r.swaps.filter((s) => s.with_trend);
      expect(paid).toHaveLength(1);
      expect(paid[0].side).toBe(paid[0].trend === "up" ? "buy_weth" : "sell_weth");
      expect(paid[0].lvr_captured_usdc).toBeCloseTo(1);
      expect(r.swaps.find((s) => !s.with_trend)!.lvr_captured_usdc).toBe(0);
    }
    expect(new Set(seen.map((r) => r.samples[0].trend))).toEqual(new Set(["up", "down"]));
  });

  it("charges swaps between samples by the last sample, as a hook with a sample interval does", async () => {
    const at = (b: bigint, l: Log) => ({ ...l, blockNumber: b, transactionHash: tx(Number(b)) });
    const c = client([at(50n, sample(2, W / 100n)), at(50n, swap(3, 100n * W, -W / 20n)), at(53n, swap(1, 100n * W, -W / 20n)), at(54n, swap(1, -100n * W, W / 20n))]);
    const r = await indexPool({ publicClient: c.client, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 1n });
    expect(r.swaps.map((s) => [s.block_number, s.kappa, s.with_trend])).toEqual([[50, 0.01, true], [53, 0.01, true], [54, 0.01, false]]);
    expect(c.reads).toEqual([]); // every swap came after a sample in the page
  });

  it("reads the regime in force before the page when a swap comes before any sample", async () => {
    const c = client([{ ...swap(1, 100n * W, -W / 20n), blockNumber: 40n }], 100n, { kappa: W / 50n, trend: 2 }); // 2 reads as "up" on this deployment
    const r = await indexPool({ publicClient: c.client, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 10n });
    expect(c.reads).toEqual([["kappa", 39n], ["trend", 39n]]); // the block before the swap: the page may start before the hook existed
    expect(r.swaps[0]).toMatchObject({ kappa: 0.02, trend: "up", with_trend: true });
  });

  it("ignores events of another contract, another pool or outside the range, whatever the RPC returns", async () => {
    const r = await run([
      swap(1, W, -W, { address: ROUTER }),
      swap(2, W, -W, { args: { poolId: tx(9), sender: ROUTER, amount0: W, amount1: -W } }),
      swap(3, W, -W, { blockNumber: 5_000n }),
    ]);
    expect(r.swaps).toEqual([]);
  });

  it("takes deposit and withdrawal shares from the mint and burn, not from the caller", async () => {
    const at = (logIndex: number, from: string, to: string, value: bigint, hash = tx(1)): Log =>
      ({ eventName: "Transfer", address: UNICHAIN_SEPOLIA.hook, blockNumber: 50n, transactionHash: hash, logIndex, args: { from, to, value } });
    const liq = (logIndex: number, a0: bigint, a1: bigint, hash = tx(1)): Log =>
      ({ eventName: "HookModifyLiquidity", address: UNICHAIN_SEPOLIA.hook, blockNumber: 50n, transactionHash: hash, logIndex, args: { poolId: POOL, sender: ROUTER, amount0: a0, amount1: a1 } });
    const r = await run([
      liq(1, -2000n * W, -W), at(2, zeroAddress, "0x000000000000000000000000000000000000dEaD", 1000n), at(3, zeroAddress, USER, 44n * W),
      liq(4, 1000n * W, W / 2n, tx(2)), at(5, USER, zeroAddress, 22n * W, tx(2)), at(6, USER, ROUTER, 9n * W, tx(2)),
    ]);
    expect(r.lpEvents.map((e) => [e.kind, e.wallet, e.shares, e.amount0, e.amount1, e.value_usdc])).toEqual([
      ["add", USER.toLowerCase(), 44, 2000, 1, 4000], ["remove", USER.toLowerCase(), 22, 1000, 0.5, 2000],
    ]);
  });

  it("credits a smart wallet's swap to the wallet, not the bundler that sent it", async () => {
    const op = (logIndex: number, sender: string, address: string = entryPoint07Address) => ({
      address, logIndex, data: encodeAbiParameters([{ type: "uint256" }, { type: "bool" }, { type: "uint256" }, { type: "uint256" }], [0n, true, 0n, 0n]),
      topics: encodeEventTopics({ abi: parseAbi(["event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)"]), args: { userOpHash: tx(1), sender: sender as `0x${string}`, paymaster: zeroAddress } }),
    });
    const go = async (to: string) => (await indexPool({ deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 1n, publicClient: {
      ...client([swap(3, 100n * W, -W / 20n), swap(7, 100n * W, -W / 20n)]).client,
      getTransaction: async () => ({ from: USER, to }), getTransactionReceipt: async () => ({ logs: [op(4, ROUTER, ROUTER), op(5, "0x00000000000000000000000000000000000000c1"), op(9, "0x00000000000000000000000000000000000000c2")] }),
    } as unknown as PublicClient })).swaps.map((s) => s.trader.slice(-2));
    expect(await go(entryPoint07Address)).toEqual(["c1", "c2"]);
    expect(await go(ROUTER)).toEqual(["a1", "a1"]); // a contract that only pretends to be an entry point
  });

  it("credits a scheduled order's fill to the order's owner, not the keeper that sent it", async () => {
    const dep = UNICHAIN_SEPOLIA, owner = "0x00000000000000000000000000000000000000d1";
    const fill = (logIndex: number, id: bigint, address: string) => ({
      address, logIndex, data: encodeAbiParameters([{ type: "uint64" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }, { type: "uint32" }, { type: "uint256" }], [0n, W, W, 0n, 1, 0n]),
      topics: encodeEventTopics({ abi: dcaAbi, eventName: "SliceExecuted", args: { id } }),
    });
    const base = client([swap(3, 100n * W, -W / 20n)]).client;
    const go = async (to: string, emitter: string) => (await indexPool({ deployment: dep, poolId: POOL, fromBlock: 1n, publicClient: {
      ...base, getTransaction: async () => ({ from: USER, to }), getTransactionReceipt: async () => ({ logs: [fill(8, 7n, emitter)] }),
      readContract: async (c: { functionName: string; args?: [bigint] }) => (c.functionName === "getOrder" && c.args![0] === 7n ? { owner } : base.readContract(c as never)),
    } as unknown as PublicClient })).swaps.map((s) => s.trader);
    expect(await go(dep.dca!, dep.dca!)).toEqual([owner]);
    expect(await go(dep.dca!, ROUTER)).toEqual([USER.toLowerCase()]); // the fill event must come from the DCA itself
    expect(await go(ROUTER, dep.dca!)).toEqual([USER.toLowerCase()]);
  });

  it("never asks for plain LP-token transfers, which anyone can spam", async () => {
    const asked: any[] = [];
    const c = client([swap(3, W, -W)]).client;
    await indexPool({ deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 1n, publicClient: { ...c, getLogs: async (q: any) => { asked.push(...(q.events ?? [q.event]).map((e: any) => e.name)); return c.getLogs(q); } } as unknown as PublicClient });
    expect(asked).toEqual(["HookSwap", "HookModifyLiquidity", "DetectorSample"]);
  });

  it("reads past its own cursor however many rows that takes", async () => {
    const c = { ...client([], 50_000n).client, getLogs: async ({ fromBlock }: { fromBlock: bigint }) => Array.from({ length: 500 }, (_, i) => swap(i, W, -W, { blockNumber: fromBlock })) } as unknown as PublicClient;
    const go = (reach?: bigint) => indexPool({ publicClient: c, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 0n, chunk: 100n, reach });
    expect(await go()).toMatchObject({ toBlock: 99n, behind: true });
    expect((await go(250n)).toBlock).toBe(299n);
  });

  it("reads Base's order and decimals (WETH is currency0, USDC has 6)", async () => {
    const poolId = poolIdOf(BASE_SHAPED, { fee: 0x800000, tickSpacing: 60 });
    const log = swap(3, -W / 20n, 100_000_000n, { address: BASE_SHAPED.hook });
    log.args.poolId = poolId;
    const r = await indexPool({ publicClient: client([log]).client, deployment: BASE_SHAPED, poolId, fromBlock: 1n });
    expect(r.swaps[0]).toMatchObject({ side: "buy_weth", amount_in: 100, amount_out: 0.05, price: 2000, notional_usdc: 100, zero_for_one: false });
  });

  it("stops a safe distance behind the head and never past its page budget", async () => {
    const near = client([]);
    expect((await indexPool({ publicClient: near.client, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 1n, confirmations: 10n })).toBlock).toBe(90n);
    const far = client([], 50_000n);
    expect((await indexPool({ publicClient: far.client, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 0n, maxChunks: 2 })).toBlock).toBe(1_999n);
    expect(far.asked).toEqual([[0n, 999n], [1_000n, 1_999n]]);
  });

  it("keeps the pages it read when a later one is refused, and fails if none was", async () => {
    const c = client([], 50_000n);
    let calls = 0;
    const flaky = { ...c.client, getLogs: async () => { if (++calls > 2) throw new Error("rate limit"); return []; } } as unknown as PublicClient;
    const go = () => indexPool({ publicClient: flaky, deployment: UNICHAIN_SEPOLIA, poolId: POOL, fromBlock: 0n });
    expect((await go()).toBlock).toBe(1_999n);
    await expect(go()).rejects.toThrow(/rate limit/);
  });
});
