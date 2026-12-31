import { UNICHAIN_SEPOLIA, dcaAbi, withDca } from "@poincaretrade/sdk";
import { decodeFunctionData, type Hex, type PublicClient, type WalletClient } from "viem";
import { describe, expect, it } from "vitest";
import { BASE_SHAPED } from "../../sdk/test/fixtures.js";
import { runKeeper } from "../src/keeper.js";

const W = 10n ** 18n;
const DCA = "0x00000000000000000000000000000000000000Dc";
const KEEPER = "0x00000000000000000000000000000000000000Ee";
const dep = withDca(UNICHAIN_SEPOLIA, DCA);

// PoincareDCA.Status codes: 0 ready, 4 expired, 7 spread-too-high, 8 trend-against
type FakeOrder = { zeroForOne: boolean; scheduleBudget: bigint; slices: number };
type FakeOpts = {
  keeper?: boolean;
  /** pool mid now, and at every past block (WAD); `pastThrows` makes historical reads fail */
  midNow?: bigint;
  midPast?: bigint;
  pastThrows?: boolean;
  orders?: Record<string, FakeOrder>;
  /** executeSlice reverts for these ids (e.g. a recipient the token blacklists) */
  revertIds?: bigint[];
  maxFeePerGas?: bigint;
  /** the priority fee the RPC suggests (a hostile one may say anything) */
  priorityFee?: bigint;
  /** an unconfirmed transaction of the keeper's is waiting */
  pendingTx?: boolean;
  /** every receipt comes back reverted */
  receiptsRevert?: boolean;
  chainId?: number;
};
const MID = 434_000_000_000_000n; // ~1/2304 WETH per USDC
const BIG: FakeOrder = { zeroForOne: true, scheduleBudget: 1000n * W, slices: 10 }; // 100 USDC slices

function fakeChain(statusById: Record<string, number>, opts: FakeOpts = {}) {
  const sent: { fn: string; id: bigint; minOut?: bigint; gas: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }[] = [];
  const simulated: string[] = [];
  const ids = Object.keys(statusById).map(BigInt);
  const publicClient = {
    getBlockNumber: async () => 1_000_000n,
    estimateFeesPerGas: async () => ({ maxFeePerGas: opts.maxFeePerGas ?? 10_000_000n, maxPriorityFeePerGas: opts.priorityFee ?? 1_000_000n }),
    getTransactionCount: async ({ blockTag }: { blockTag: string }) => (blockTag === "pending" && opts.pendingTx ? 8 : 7),
    getBalance: async () => W / 100n,
    readContract: async ({ functionName, args, blockNumber }: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      switch (functionName) {
        case "midPriceWad":
          if (blockNumber === undefined) return opts.midNow ?? MID;
          if (opts.pastThrows) throw new Error("missing trie node");
          return opts.midPast ?? MID;
        case "getOrder": {
          const id = (args as [bigint])[0].toString();
          return opts.orders?.[id] ?? BIG;
        }
        case "isKeeper": return opts.keeper ?? true;
        case "openOrderCount": return BigInt(ids.length);
        case "openOrders": {
          const [off, lim] = args as [bigint, bigint];
          return ids.slice(Number(off), Number(off + lim));
        }
        case "canExecute": {
          const id = (args as [bigint])[0];
          return { status: statusById[id.toString()], amountIn: W, quoteOut: W, minOut: W, spreadBps: 0n, slot: 0n, nextSlotAt: 0n };
        }
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: opts.receiptsRevert ? "reverted" : "success", transactionHash: hash }),
    call: async ({ data }: { data: Hex }) => {
      const d = decodeFunctionData({ abi: dcaAbi, data });
      simulated.push(d.functionName);
      if (opts.revertIds?.includes((d.args as [bigint])[0])) throw new Error("execution reverted: blacklisted");
      return { data: "0x" };
    },
  } as unknown as PublicClient;
  const walletClient = {
    account: { address: KEEPER },
    chain: { id: opts.chainId ?? 1301 },
    sendTransaction: async ({ data, gas, maxFeePerGas, maxPriorityFeePerGas }: { data: Hex; gas: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }) => {
      const d = decodeFunctionData({ abi: dcaAbi, data });
      sent.push({ fn: d.functionName, id: (d.args as [bigint])[0], minOut: (d.args as readonly bigint[])[1], gas, maxFeePerGas, maxPriorityFeePerGas });
      return `0x${sent.length.toString(16).padStart(64, "0")}` as Hex;
    },
  } as unknown as WalletClient;
  return { publicClient, walletClient, sent, simulated };
}

describe("runKeeper", () => {
  it("fills ready orders, refunds expired ones, and only counts held ones", async () => {
    const c = fakeChain({ "1": 0, "2": 7, "3": 8, "4": 4, "5": 0, "6": 10 });
    const run = await runKeeper({ ...c, deployment: dep });
    expect(c.sent.map((s) => [s.fn, s.id])).toEqual([["executeSlice", 1n], ["executeSlice", 5n], ["closeExpired", 4n]]);
    expect(c.sent.every((s) => s.gas > 0n)).toBe(true); // explicit gas, no estimation
    expect(run.executed.map((e) => e.id)).toEqual([1n, 5n]);
    expect(run.refunded.map((e) => e.id)).toEqual([4n]);
    expect(run.held).toEqual({ "spread-too-high": 1, "trend-against": 1, paused: 1 }); // a paused order is never sent
    expect(run.checked).toBe(6);
    expect(run.errors).toEqual([]);
  });

  it("sends the least it read before the price guard passed, where the contract takes one", async () => {
    const c = fakeChain({ "1": 0 });
    await runKeeper({ ...c, deployment: { ...dep, dcaMinOut: true } });
    expect(c.sent.map((s) => [s.fn, s.id, s.minOut])).toEqual([["executeSliceMin", 1n, W]]);
  });

  it("caps transactions per pass and defers the rest", async () => {
    const c = fakeChain({ "1": 0, "2": 0, "3": 0 });
    const run = await runKeeper({ ...c, deployment: dep, maxTx: 2 });
    expect(c.sent).toHaveLength(2);
    expect(run.deferred).toBe(1);
  });

  it("refuses to run with a key the contract does not allow", async () => {
    const c = fakeChain({ "1": 0 }, { keeper: false });
    await expect(runKeeper({ ...c, deployment: dep })).rejects.toThrow("not an allowlisted keeper");
    expect(c.sent).toHaveLength(0);
  });

  it("a failing order does not stop the pass", async () => {
    const c = fakeChain({ "1": 0, "2": 0 });
    const orig = c.walletClient.sendTransaction;
    let first = true;
    (c.walletClient as unknown as { sendTransaction: unknown }).sendTransaction = async (a: never) => {
      if (first) { first = false; throw new Error("nonce too low"); }
      return orig(a);
    };
    const run = await runKeeper({ ...c, deployment: dep });
    expect(run.errors).toEqual([{ id: 1n, error: "nonce too low" }]);
    expect(run.executed.map((e) => e.id)).toEqual([2n]);
  });

  it("holds every slice while the pool is pushed away from its recent price, but still refunds", async () => {
    const c = fakeChain({ "1": 0, "2": 4, "3": 0 }, { midNow: (MID * 103n) / 100n }); // pool 3% off
    const run = await runKeeper({ ...c, deployment: dep });
    expect(c.sent.map((s) => [s.fn, s.id])).toEqual([["closeExpired", 2n]]);
    expect(run.held["price-guard"]).toBe(2);
    expect(run.priceMoveBps).toBe(300);
    expect(run.executed).toEqual([]);
  });

  it("fills normally when the move is inside the guard", async () => {
    const c = fakeChain({ "1": 0 }, { midNow: (MID * 1005n) / 1000n }); // 0.5%
    const run = await runKeeper({ ...c, deployment: dep });
    expect(run.executed.map((e) => e.id)).toEqual([1n]);
    expect(run.priceMoveBps).toBe(50);
  });

  it("fails closed when the reference price cannot be read", async () => {
    const c = fakeChain({ "1": 0, "2": 4 }, { pastThrows: true });
    const run = await runKeeper({ ...c, deployment: dep });
    expect(c.sent.map((s) => s.fn)).toEqual(["closeExpired"]);
    expect(run.errors).toHaveLength(1);
    expect(run.errors[0].error).toMatch(/price guard unavailable/);
  });

  it("F-4: a ready slice that would revert is skipped without gas, and the pass keeps going", async () => {
    // order 2 reads ready in canExecute but its recipient is blacklisted by the token
    const c = fakeChain({ "1": 0, "2": 0, "3": 0, "4": 4 }, { revertIds: [2n] });
    const run = await runKeeper({ ...c, deployment: dep, maxTx: 3 });
    expect(c.sent.map((s) => [s.fn, s.id])).toEqual([["executeSlice", 1n], ["executeSlice", 3n], ["closeExpired", 4n]]);
    expect(run.held["would-revert"]).toBe(1);
    expect(run.executed.map((e) => e.id)).toEqual([1n, 3n]);
    expect(run.errors).toEqual([]);
    expect(run.deferred).toBe(0); // the skipped slice did not use a slot of the cap
    expect(c.simulated).toEqual(["executeSlice", "executeSlice", "executeSlice", "closeExpired"]);
  });

  it("skips dust orders and sends the largest slices first", async () => {
    const orders: Record<string, FakeOrder> = {
      "1": { zeroForOne: true, scheduleBudget: 10_000n, slices: 10_000 }, // 1 wei slices: dust
      "2": { zeroForOne: true, scheduleBudget: 100n * W, slices: 10 }, //    10 USDC slices
      "3": { zeroForOne: false, scheduleBudget: 1n * W, slices: 10 }, //     0.1 WETH ~ 230 USDC slices
      "4": { zeroForOne: true, scheduleBudget: 500n * W, slices: 5 }, //     100 USDC slices
    };
    const c = fakeChain({ "1": 0, "2": 0, "3": 0, "4": 0 }, { orders });
    const run = await runKeeper({ ...c, deployment: dep, maxTx: 2 });
    expect(c.sent.map((s) => s.id)).toEqual([3n, 4n]);
    expect(run.held.dust).toBe(1);
    expect(run.deferred).toBe(1);
  });

  it("values slices the same way on a Base-shaped pool (WETH first, 6-decimal USDC)", async () => {
    const USDC = 10n ** 6n;
    const orders: Record<string, FakeOrder> = {
      "1": { zeroForOne: false, scheduleBudget: 9n * USDC, slices: 10 }, //   0.9 USDC slices: dust
      "2": { zeroForOne: false, scheduleBudget: 20n * USDC, slices: 10 }, //  2 USDC slices
      "3": { zeroForOne: true, scheduleBudget: W, slices: 10 }, //            0.1 WETH = 350 USDC slices
      "4": { zeroForOne: false, scheduleBudget: 500n * USDC, slices: 5 }, //  100 USDC slices
      "5": { zeroForOne: true, scheduleBudget: W / 1000n, slices: 10 }, //    0.0001 WETH = 0.35 USDC slices: dust
    };
    const mid = 3_500n * USDC; // USDC base units per WETH, as the Lens returns it on Base
    const c = fakeChain({ "1": 0, "2": 0, "3": 0, "4": 0, "5": 0 }, { orders, midNow: mid, midPast: mid, chainId: 8453 });
    const run = await runKeeper({ ...c, deployment: withDca(BASE_SHAPED, DCA) });
    expect(c.sent.map((s) => s.id)).toEqual([3n, 4n, 2n]);
    expect(run.held.dust).toBe(2);
  });

  it("a swarm of expired orders cannot crowd out the fills", async () => {
    const statuses = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [String(i + 1), i === 119 ? 0 : 4]));
    const c = fakeChain(statuses);
    const run = await runKeeper({ ...c, deployment: dep });
    expect(run.checked).toBe(120);
    expect(c.sent[0]).toMatchObject({ fn: "executeSlice", id: 120n });
    expect(run.refunded).toHaveLength(5);
    expect(run.deferred).toBe(114);
  });

  it("sends nothing during a gas spike, and nothing once its time is up", async () => {
    const dear = fakeChain({ "1": 0, "2": 4 }, { maxFeePerGas: 50n * 10n ** 9n });
    expect((await runKeeper({ ...dear, deployment: dep })).held["gas-price"]).toBe(2);
    expect(dear.sent).toEqual([]);
    const slow = fakeChain({ "1": 0 });
    const clock = [0, 0]; // the pass starts, the scan runs, then a slow RPC eats the rest
    const run = await runKeeper({ ...slow, deployment: dep, now: () => clock.pop() ?? 60_000 });
    expect(slow.sent).toEqual([]);
    expect(run.deferred).toBe(1);
  });

  it("looks back the same time on every chain, whatever its block speed", async () => {
    const blocks: bigint[] = [];
    const c = fakeChain({ "1": 0 }, { chainId: 8453 });
    const read = c.publicClient.readContract;
    (c.publicClient as { readContract: unknown }).readContract = async (a: never) => {
      const b = (a as { blockNumber?: bigint }).blockNumber;
      if (b) blocks.push(1_000_000n - b);
      return read(a);
    };
    await runKeeper({ ...c, deployment: withDca({ ...BASE_SHAPED, blockMs: 200 }, DCA) });
    expect(blocks).toEqual([75n, 300n, 600n]);
  });

  it("signs at most the fee cap, whatever the RPC suggests at send time", async () => {
    const c = fakeChain({ "1": 0, "2": 0 }, { priorityFee: 400_000_000_000n });
    await runKeeper({ ...c, deployment: dep, maxFeeGwei: 0.1 });
    expect(c.sent.length).toBe(2);
    for (const t of c.sent) {
      expect(t.maxFeePerGas).toBe(100_000_000n);
      expect(t.maxPriorityFeePerGas).toBe(100_000_000n);
    }
  });

  it("sends nothing behind an unconfirmed transaction of its own", async () => {
    const c = fakeChain({ "1": 0, "2": 0 }, { pendingTx: true });
    const run = await runKeeper({ ...c, deployment: dep });
    expect(c.sent).toHaveLength(0);
    expect(run.held["pending-tx"]).toBe(2);
  });

  it("stops after three reverts and never sends more than 50 a pass", async () => {
    const c = fakeChain(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), 0])), { receiptsRevert: true });
    const run = await runKeeper({ ...c, deployment: dep, maxTx: 100_000 });
    expect(c.sent).toHaveLength(3);
    expect(run.held.halted).toBe(7);
  });
});
