import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { indexLaunches } from "../src/launchIndexer.js";

const FACTORY = "0x00000000000000000000000000000000000000Fa", A = "0x00000000000000000000000000000000000000Aa", B = "0x00000000000000000000000000000000000000Bb";
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const swap = (n: number, address: string, amount0: bigint, amount1: bigint, over = {}) => ({
  address, blockNumber: 50n, transactionHash: tx(n), logIndex: 1, removed: false,
  args: { amount0, amount1 }, ...over,
});
function run(logs: object[], opts: { pools?: string[]; head?: bigint; failFrom?: bigint } & Partial<Parameters<typeof indexLaunches>[0]> = {}) {
  const { pools = [A, B], head = 100n, failFrom, ...rest } = opts;
  const asked: unknown[] = [];
  const publicClient = {
    getBlockNumber: async () => head,
    readContract: async (q: { functionName: string; address: string; blockNumber?: bigint }) => (q.functionName === "pools" ? pools : [q.address === A ? 7n : 9n, q.blockNumber]),
    getLogs: async (q: { address: string[]; fromBlock: bigint }) => {
      if (failFrom !== undefined && q.fromBlock >= failFrom) throw new Error("rate limited");
      asked.push(q.address);
      return logs;
    },
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_700_000_000n + blockNumber }),
  } as unknown as PublicClient;
  return { asked, result: indexLaunches({ publicClient, factory: FACTORY, fromBlock: 1n, ...rest }) };
}

describe("indexLaunches", () => {
  it("records buys and sells of every pool, with what the pool held after its block", async () => {
    const { asked, result } = run([swap(1, A, 10_000n, -5_000n), swap(2, B, -8_000n, 4_000n)]);
    const r = await result;
    expect(asked).toEqual([[A, B]]);
    expect(r.swaps.map((s) => [s.hook, s.amount0, s.amount1, s.reserve0, s.reserve1])).toEqual([[A.toLowerCase(), "10000", "-5000", "7", "50"], [B.toLowerCase(), "-8000", "4000", "9", "50"]]);
    expect([r.toBlock, r.behind, r.swaps[0].factory]).toEqual([100n, false, FACTORY.toLowerCase()]);
  });

  it("drops what a wrong RPC could add: other contracts, other blocks, duplicates, removed logs, and dust", async () => {
    const good = swap(1, A, 10_000n, -5_000n);
    const r = await run([good, good, swap(2, FACTORY, 10_000n, -5_000n), swap(3, A, 10_000n, -5_000n, { blockNumber: 500n }), swap(4, A, 10_000n, -5_000n, { removed: true }), swap(5, A, 999n, -5_000n), swap(6, A, 5_000n, -1n)]).result;
    expect(r.swaps.map((s) => s.tx_hash)).toEqual([tx(1)]);
  });

  it("with no pool yet moves on without asking for logs, and never backwards", async () => {
    const none = run([], { pools: [] });
    expect([(await none.result).toBlock, none.asked.length]).toEqual([100n, 0]);
    expect((await run([], { pools: [], head: 5n, fromBlock: 10n }).result).toBlock).toBe(9n);
  });

  it("keeps the pages it read when a later one fails, and fails when the first does", async () => {
    const r = await run([], { chunk: 10n, failFrom: 31n }).result;
    expect([r.toBlock, r.behind]).toEqual([30n, true]);
    await expect(run([], { failFrom: 1n }).result).rejects.toThrow("rate limited");
  });
});
