import {
  encodeFunctionData,
  parseEventLogs,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { dcaAbi } from "./abi/dca.js";
import { erc20Abi } from "./abi/erc20.js";
import { type DcaEditParams, type DcaOrder, type DcaOrderParams, type DcaStatus, statusOf, toDcaOrder } from "./dca.js";
import { type PoincareDeployment, requireDca } from "./deployments.js";
import { LEG_SYMBOL, type Side, inputLeg, zeroForOneToSide } from "./pool.js";

/**
 * Explicit gas limits. Testnet eth_estimateGas mis-simulates calls that run through the hook,
 * so every transaction the SDK builds carries a limit with headroom instead of relying on it.
 */
export const DCA_GAS = {
  approve: 80_000n,
  createOrder: 450_000n,
  executeSlice: 1_500_000n,
  cancel: 200_000n,
  closeExpired: 200_000n,
  pause: 80_000n,
  resume: 80_000n,
  editOrder: 150_000n,
} as const;

/** An unsigned transaction: send it from any wallet. */
export type TxRequest = { chainId: number; to: Address; data: Hex; value: bigint; gas: bigint; description: string };

/** What PoincareDCA.canExecute reports for an order right now. */
export type SlicePreview = {
  status: DcaStatus;
  amountIn: bigint;
  quoteOut: bigint;
  minOut: bigint;
  spreadBps: number;
  slot: bigint;
  nextSlotAt: bigint;
};

const inputToken = (dep: PoincareDeployment, side: Side): Address => dep[inputLeg(side)];

// ---------------------------------------------------------------------------------------------
// reads
// ---------------------------------------------------------------------------------------------

export async function getOrder(client: PublicClient, dep: PoincareDeployment, id: bigint): Promise<DcaOrder | null> {
  const o = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "getOrder", args: [id] });
  if (o.owner === "0x0000000000000000000000000000000000000000") return null;
  return toDcaOrder(dep, id, o);
}

export async function getOrderIdsOf(client: PublicClient, dep: PoincareDeployment, owner: Address): Promise<readonly bigint[]> {
  return client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "ordersOf", args: [owner] });
}

export async function getOrdersOf(client: PublicClient, dep: PoincareDeployment, owner: Address, limit?: number): Promise<DcaOrder[]> {
  const ids = (await getOrderIdsOf(client, dep, owner)).slice(limit === undefined ? 0 : -limit);
  const orders = await Promise.all(ids.map((id) => getOrder(client, dep, id)));
  return orders.filter((o): o is DcaOrder => o !== null);
}

/** Every open order id, paging through openOrders. */
export async function getOpenOrderIds(client: PublicClient, dep: PoincareDeployment, pageSize = 200n): Promise<bigint[]> {
  const dca = requireDca(dep);
  const total = await client.readContract({ address: dca, abi: dcaAbi, functionName: "openOrderCount" });
  const ids: bigint[] = [];
  for (let off = 0n; off < total; off += pageSize) {
    ids.push(...(await client.readContract({ address: dca, abi: dcaAbi, functionName: "openOrders", args: [off, pageSize] })));
  }
  return ids;
}

/** The contract's own verdict on the next slice (spread, trend, limit, schedule). */
export async function previewSlice(client: PublicClient, dep: PoincareDeployment, id: bigint): Promise<SlicePreview> {
  const p = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "canExecute", args: [id] });
  return {
    status: statusOf(p.status),
    amountIn: p.amountIn,
    quoteOut: p.quoteOut,
    minOut: p.minOut,
    spreadBps: Number(p.spreadBps),
    slot: p.slot,
    nextSlotAt: p.nextSlotAt,
  };
}

/**
 * The owner's allowance to the DCA contract. Pass `atBlock` (the block of the owner's latest
 * transaction) right after a transaction: public RPCs balance reads across replicas, and a lagging
 * one answers from old state, e.g. an allowance the previous createOrder already spent. Reading at
 * an explicit block makes such a replica fail instead, and the read is retried until one has it.
 */
export async function allowanceFor(client: PublicClient, dep: PoincareDeployment, owner: Address, side: Side, atBlock?: bigint): Promise<bigint> {
  const read = (blockNumber?: bigint) =>
    client.readContract({ address: inputToken(dep, side), abi: erc20Abi, functionName: "allowance", args: [owner, requireDca(dep)], blockNumber });
  if (atBlock === undefined) return read();
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(atBlock);
    } catch (e) {
      if (attempt >= 10) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// unsigned transactions
// ---------------------------------------------------------------------------------------------

/** Approve exactly the order budget (never an unlimited allowance). */
export function buildApproveTx(dep: PoincareDeployment, side: Side, amount: bigint): TxRequest {
  return {
    chainId: dep.chainId,
    to: inputToken(dep, side),
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [requireDca(dep), amount] }),
    value: 0n,
    gas: DCA_GAS.approve,
    description: `Approve ${LEG_SYMBOL[inputLeg(side)]} for the DCA contract`,
  };
}

export function buildCreateOrderTx(dep: PoincareDeployment, p: DcaOrderParams): TxRequest {
  return {
    chainId: dep.chainId,
    to: requireDca(dep),
    data: encodeFunctionData({
      abi: dcaAbi,
      functionName: "createOrder",
      args: [{
        zeroForOne: p.zeroForOne,
        amountIn: p.amountIn,
        slices: p.slices,
        interval: p.interval,
        startTime: p.startTime,
        deadline: p.deadline,
        maxSpreadBps: p.maxSpreadBps,
        pauseOnTrend: p.pauseOnTrend,
        catchUp: p.catchUp,
        maxSlippageBps: p.maxSlippageBps,
        minPriceWad: p.minPriceWad,
        recipient: p.recipient,
      }],
    }),
    value: 0n,
    gas: DCA_GAS.createOrder,
    description: `Create a DCA order (${p.slices} slices)`,
  };
}

const simple = (fn: "executeSlice" | "cancel" | "closeExpired" | "pause" | "resume", label: string) => (dep: PoincareDeployment, id: bigint): TxRequest => ({
  chainId: dep.chainId,
  to: requireDca(dep),
  data: encodeFunctionData({ abi: dcaAbi, functionName: fn, args: [id] }),
  value: 0n,
  gas: DCA_GAS[fn],
  description: `${label} DCA order #${id}`,
});

const executeSlice = simple("executeSlice", "Fill a slice of");
/** Fill the current slot's slice. Only a keeper or the order's owner may send it. With `minOut` (the
 *  `minOut` of a `previewSlice`), the fill reverts if the pool is pushed between that read and it. */
export const buildExecuteSliceTx = (dep: PoincareDeployment, id: bigint, minOut = 0n): TxRequest =>
  minOut > 0n && dep.dcaMinOut
    ? { ...executeSlice(dep, id), data: encodeFunctionData({ abi: dcaAbi, functionName: "executeSliceMin", args: [id, minOut] }) }
    : executeSlice(dep, id);
/** Cancel and refund. Only the order's owner may send it. */
export const buildCancelTx = simple("cancel", "Cancel");
/** Hold the order. Only the order's owner may send it. */
export const buildPauseTx = simple("pause", "Pause");
/** Let a paused order fill again. Only the order's owner may send it. */
export const buildResumeTx = simple("resume", "Resume");

/** Re-plan the remaining budget (build the params with buildEditParams). Owner only. */
export function buildEditTx(dep: PoincareDeployment, id: bigint, p: DcaEditParams): TxRequest {
  return {
    chainId: dep.chainId,
    to: requireDca(dep),
    data: encodeFunctionData({
      abi: dcaAbi,
      functionName: "editOrder",
      args: [id, {
        slices: p.slices, interval: p.interval, startTime: p.startTime, deadline: p.deadline, maxSpreadBps: p.maxSpreadBps,
        pauseOnTrend: p.pauseOnTrend, catchUp: p.catchUp, maxSlippageBps: p.maxSlippageBps, minPriceWad: p.minPriceWad,
      }],
    }),
    value: 0n,
    gas: DCA_GAS.editOrder,
    description: `Edit DCA order #${id} (${p.slices} slices)`,
  };
}
/** After the deadline, refund the unfilled budget to the owner. Anyone may send it. */
export const buildCloseExpiredTx = simple("closeExpired", "Refund expired");

/** Everything a wallet must sign to open this order: an approval if needed, then the order.
 *  `atBlock`: see allowanceFor (pass it when the owner transacted moments ago). */
export async function planCreateOrder(
  client: PublicClient,
  dep: PoincareDeployment,
  owner: Address,
  p: DcaOrderParams,
  opts: { atBlock?: bigint } = {},
): Promise<TxRequest[]> {
  const side = zeroForOneToSide(dep, p.zeroForOne);
  const allowance = await allowanceFor(client, dep, owner, side, opts.atBlock);
  return [...(allowance < p.amountIn ? [buildApproveTx(dep, side, p.amountIn)] : []), buildCreateOrderTx(dep, p)];
}

// ---------------------------------------------------------------------------------------------
// sending
// ---------------------------------------------------------------------------------------------

export class TxRevertedError extends Error {
  constructor(readonly hash: Hash) {
    super(`transaction ${hash} reverted`);
    this.name = "TxRevertedError";
  }
}

/** Refuse an RPC that serves another chain: its answers would be about someone else's contracts. */
export async function assertChain(client: PublicClient, dep: PoincareDeployment): Promise<void> {
  const id = await client.getChainId();
  if (id !== dep.chainId) throw new WrongChainError(dep.chainId, id);
}

export class WrongChainError extends Error {
  constructor(expected: number, actual: number | undefined) {
    super(`expected chain ${expected}, got ${actual ?? "none"}`);
    this.name = "WrongChainError";
  }
}

/** Send one TxRequest with its explicit gas, wait for it, and fail loudly on a revert. Signs only
 *  for the chain the transaction was built for. */
export async function sendTx(
  wallet: WalletClient,
  client: PublicClient,
  tx: TxRequest,
  opts: { account?: Account | Address; chain?: Chain; timeoutMs?: number; fees?: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } } = {},
): Promise<TransactionReceipt> {
  const account = opts.account ?? wallet.account;
  if (!account) throw new Error("the wallet client has no account");
  const chain = opts.chain ?? wallet.chain;
  if (chain?.id !== tx.chainId) throw new WrongChainError(tx.chainId, chain?.id);
  const hash = await wallet.sendTransaction({
    account,
    chain,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    gas: tx.gas,
    ...opts.fees, // explicit caps: the wallet never re-estimates fees at send time
  });
  let replaced: string | undefined;
  // a sped-up copy is the same transaction; a cancelled or different one is not ours
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: opts.timeoutMs, onReplaced: (r) => { if (r.reason !== "repriced") replaced = r.reason; } });
  if (replaced) throw new Error(`transaction ${hash} was ${replaced}`);
  if (receipt.status !== "success") throw new TxRevertedError(hash);
  return receipt;
}

/** The order id from a createOrder receipt. */
export function orderIdFromReceipt(dep: PoincareDeployment, receipt: TransactionReceipt): bigint {
  const dca = requireDca(dep).toLowerCase();
  const logs = parseEventLogs({ abi: dcaAbi, eventName: "OrderCreated", logs: receipt.logs.filter((l) => l.address.toLowerCase() === dca) });
  if (!logs.length) throw new Error("no OrderCreated event in this receipt");
  return logs[0].args.id;
}
