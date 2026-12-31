import { createPublicClient, http, type Address, type Chain, type PublicClient, type TransactionReceipt, type WalletClient } from "viem";
import { base, unichainSepolia } from "viem/chains";
import { DcaParamError, type DcaEditInput, type DcaOrder, type DcaOrderInput, buildEditParams, buildOrderParams, withReferencePrice } from "./dca.js";
import * as dca from "./dcaClient.js";
import { type PoincareDeployment, UNICHAIN_SEPOLIA } from "./deployments.js";
import { quoteExactInput } from "./quote.js";
import { type SwapOptions, planSwap, readPoolKey } from "./swap.js";
import { type LpOptions, planAddLiquidity, planRemoveLiquidity, readPosition } from "./lp.js";
import { type Regime, type RegimeEvent, readRegime, regimeHistory, watchRegime } from "./regime.js";
import { type Side, inputLeg, parseLeg } from "./pool.js";

export type PoincareClientOptions = {
  deployment?: PoincareDeployment;
  /** Overrides the deployment's public RPC. */
  rpcUrl?: string;
  /** Bring your own viem public client instead. */
  publicClient?: PublicClient;
  /** Needed only for the write helpers (create / cancel / execute / refund). */
  walletClient?: WalletClient;
};

/** The viem chain of a deployment. */
export function chainOf(dep: PoincareDeployment): Chain {
  const chain = [unichainSepolia, base].find((c) => c.id === dep.chainId);
  if (!chain) throw new Error(`no viem chain for chain id ${dep.chainId}: pass your own publicClient`);
  return chain as Chain;
}

/**
 * One object with everything: regime reads and watching, quotes, and DCA orders. Reads need no
 * wallet. Writes go through `walletClient` when one is given; every write also exists as an
 * unsigned `build*` transaction for wallets and agents that sign elsewhere.
 */
export function createPoincareClient(opts: PoincareClientOptions = {}) {
  const deployment = opts.deployment ?? UNICHAIN_SEPOLIA;
  // the contract's own minimum slice, so an order it would refuse fails here with a clear reason
  const orderParams = (input: DcaOrderInput) => buildOrderParams(deployment, { minSlice: deployment.dcaMinSlice?.[inputLeg(input.side)], ...input });
  const editParams = (o: DcaOrder, input: DcaEditInput) => buildEditParams(deployment, o, { minSlice: deployment.dcaMinSlice?.[inputLeg(o.side)], ...input });
  const publicClient =
    opts.publicClient ??
    (createPublicClient({ chain: chainOf(deployment), transport: http(opts.rpcUrl ?? deployment.rpcUrl) }) as PublicClient);
  const wallet = opts.walletClient;

  const needWallet = (): WalletClient => {
    if (!wallet) throw new Error("this call sends a transaction: pass walletClient to createPoincareClient");
    return wallet;
  };
  // Block of this client's latest mined transaction: reads that decide the next transaction are
  // pinned to it, so a lagging RPC replica cannot answer from before it (see allowanceFor).
  let lastBlock: bigint | undefined;
  const send = async (tx: dca.TxRequest): Promise<TransactionReceipt> => {
    const r = await dca.sendTx(needWallet(), publicClient, tx);
    if (lastBlock === undefined || r.blockNumber > lastBlock) lastBlock = r.blockNumber;
    return r;
  };
  const livePrice = async (): Promise<number> => {
    const { price } = await readRegime(publicClient, deployment);
    // an order must never lose its automatic limit because the RPC had no price to give
    if (!Number.isFinite(price) || price <= 0) throw new DcaParamError("limitPrice", "the pool price could not be read: try again, or set a limit");
    return price;
  };
  // F-3: an order with no limit of its own gets the auto limit around the current price.
  const withAutoLimit = async (input: DcaOrderInput): Promise<DcaOrderInput> =>
    input.limitPrice !== undefined || input.referencePrice !== undefined
      ? input
      : withReferencePrice(input, await livePrice());
  const owner = (): Address => {
    const a = needWallet().account?.address;
    if (!a) throw new Error("the wallet client has no account");
    return a;
  };

  return {
    deployment,
    publicClient,

    /** Sign and send one built transaction (swap, LP or DCA) and wait for it; throws on a revert. */
    send,

    /** The regime the next swap of this block would see. */
    regime: (): Promise<Regime> => readRegime(publicClient, deployment),
    /** Report regime changes (trend started/ended/flipped, evidence building, spread engaged/released). */
    watchRegime: (h: Parameters<typeof watchRegime>[2]): (() => void) => watchRegime(publicClient, deployment, h),
    /** The hook's DetectorSample trace for a block range. */
    history: (fromBlock: bigint, toBlock?: bigint) => regimeHistory(publicClient, deployment, { fromBlock, toBlock }),
    /** Exact-input quote; `amount` in input-token units (USDC to buy, WETH to sell). */
    quote: (side: Side, amount: string | number | bigint) => quoteExactInput(publicClient, deployment, side, parseLeg(deployment, inputLeg(side), amount)),
    /** The pool key, read from the hook. */
    poolKey: () => readPoolKey(publicClient, deployment),

    swap: {
      /** Quote + slippage floor + unsigned transactions (exact approve if needed, then the swap). Sends nothing. */
      plan: (from: Address, side: Side, amount: string | number | bigint, opts?: SwapOptions) =>
        planSwap(publicClient, deployment, from, side, parseLeg(deployment, inputLeg(side), amount), opts),
    },

    lp: {
      /** An address's LP shares and what they redeem for right now. */
      position: (owner: Address) => readPosition(publicClient, deployment, owner),
      /** Unsigned deposit at the pool's ratio: give one side (usdc or weth), the other is sized for you. */
      planAdd: (from: Address, amount: { usdc?: string | number | bigint; weth?: string | number | bigint }, opts?: LpOptions) =>
        planAddLiquidity(publicClient, deployment, from, {
          usdc: amount.usdc === undefined ? undefined : parseLeg(deployment, "usdc", amount.usdc),
          weth: amount.weth === undefined ? undefined : parseLeg(deployment, "weth", amount.weth),
        }, opts),
      /** Unsigned withdrawal: a percentage (1..100) or an exact share count. */
      planRemove: (from: Address, amount: { percent?: number; shares?: bigint }, opts?: LpOptions) =>
        planRemoveLiquidity(publicClient, deployment, from, amount, opts),
    },

    dca: {
      order: (id: bigint) => dca.getOrder(publicClient, deployment, id),
      /** An address's orders, oldest first; `limit` keeps only the newest ones. */
      ordersOf: (address: Address, limit?: number) => dca.getOrdersOf(publicClient, deployment, address, limit),
      orderCountOf: (address: Address) => dca.getOrderIdsOf(publicClient, deployment, address).then((ids) => ids.length),
      openOrderIds: () => dca.getOpenOrderIds(publicClient, deployment),
      preview: (id: bigint) => dca.previewSlice(publicClient, deployment, id),
      /** Pure: no auto limit unless `input` carries `referencePrice` (see withReferencePrice). */
      params: orderParams,

      /** Unsigned transactions, for any signer. */
      build: {
        /** With no `limitPrice` (and no `referencePrice`), the limit is set DEFAULT_LIMIT_TOLERANCE_BPS
         *  from the current price; pass `limitPrice: null` for none. */
        create: async (from: Address, input: DcaOrderInput) =>
          dca.planCreateOrder(publicClient, deployment, from, orderParams(await withAutoLimit(input))),
        execute: (id: bigint) => dca.buildExecuteSliceTx(deployment, id),
        cancel: (id: bigint) => dca.buildCancelTx(deployment, id),
        closeExpired: (id: bigint) => dca.buildCloseExpiredTx(deployment, id),
        pause: (id: bigint) => dca.buildPauseTx(deployment, id),
        resume: (id: bigint) => dca.buildResumeTx(deployment, id),
        /** Reads the order, validates the edit like the contract, builds editOrder. */
        edit: async (id: bigint, input: DcaEditInput) => {
          const o = await dca.getOrder(publicClient, deployment, id);
          if (!o) throw new Error(`no DCA order #${id}`);
          return dca.buildEditTx(deployment, id, editParams(o, input));
        },
      },

      /** Approve (exact amount, if needed) and create; resolves to the new order id. */
      create: async (input: DcaOrderInput): Promise<bigint> => {
        const params = orderParams(await withAutoLimit(input));
        const txs = await dca.planCreateOrder(publicClient, deployment, owner(), params, { atBlock: lastBlock });
        let receipt;
        for (const tx of txs) receipt = await send(tx);
        return dca.orderIdFromReceipt(deployment, receipt!);
      },
      execute: (id: bigint) => send(dca.buildExecuteSliceTx(deployment, id)),
      cancel: (id: bigint) => send(dca.buildCancelTx(deployment, id)),
      closeExpired: (id: bigint) => send(dca.buildCloseExpiredTx(deployment, id)),
      pause: (id: bigint) => send(dca.buildPauseTx(deployment, id)),
      resume: (id: bigint) => send(dca.buildResumeTx(deployment, id)),
      edit: async (id: bigint, input: DcaEditInput) => {
        const o = await dca.getOrder(publicClient, deployment, id);
        if (!o) throw new Error(`no DCA order #${id}`);
        return send(dca.buildEditTx(deployment, id, editParams(o, input)));
      },
    },
  };
}

export type PoincareClient = ReturnType<typeof createPoincareClient>;
export type { RegimeEvent };
