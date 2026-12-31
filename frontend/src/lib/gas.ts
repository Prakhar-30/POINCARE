import {
  BaseError, ContractFunctionRevertedError, isAddressEqual,
  type Abi, type Chain, type ContractFunctionArgs, type ContractFunctionName, type EstimateContractGasParameters, type Hash, type PublicClient, type TransactionReceipt, type WriteContractParameters,
} from "viem";
import { wasRefused } from "@/lib/errors";
import type { Signer } from "@/hooks/useSigner";

/** Sent, or maybe sent (no hash), with no proof of the result. Never shown as a failure: sending again could do it twice. */
export class UnconfirmedTx extends Error {
  readonly hash?: Hash;
  constructor(hash?: Hash, message = hash
    ? "Sent, but not confirmed yet. Check it on the explorer before trying again."
    : "Your wallet may have sent this. Check its activity before trying again, or it could happen twice.") {
    super(message);
    this.hash = hash;
    this.name = "UnconfirmedTx";
  }
}

/**
 * Wait for a transaction and reject it if it reverted, or if the wallet cancelled or replaced it with
 * a different one (a sped-up copy counts as the same transaction). `waitForTransactionReceipt` alone
 * resolves for all of those, and would report them as done.
 */
export async function waitForSuccess(publicClient: PublicClient, hash: Hash): Promise<TransactionReceipt> {
  let replaced: string | undefined;
  const receipt = await publicClient
    .waitForTransactionReceipt({ hash, timeout: 90_000, retryCount: 10, onReplaced: (r) => { if (r.reason !== "repriced") replaced = r.reason; } })
    .catch(() => { throw new UnconfirmedTx(hash); });
  if (replaced) throw new Error("This transaction was cancelled or replaced in your wallet.");
  if (receipt.status !== "success") {
    throw new Error("Transaction reverted on chain. Nothing was executed; you were only charged gas.");
  }
  return receipt;
}

/** Ask the wallet to send. It can broadcast and still answer with an error, so only a clear refusal counts as one. */
export async function submit(send: () => Promise<Hash>): Promise<Hash> {
  try {
    return await send();
  } catch (e) {
    throw wasRefused(e) ? e : new UnconfirmedTx();
  }
}

/** A receipt can say "success" while the call inside a smart wallet's bundle failed, so ask for a trace of it. */
export function requireTrace(receipt: TransactionReceipt, contract: `0x${string}`): TransactionReceipt {
  if (!receipt.logs.some((l) => isAddressEqual(l.address, contract))) throw new UnconfirmedTx(receipt.transactionHash, "The transaction went through, but nothing seems to have changed. Check it on the explorer before trying again.");
  return receipt;
}

const isRevert = (e: unknown) => e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError) !== null;

/**
 * A gas limit we resolve ourselves, because some public RPCs fail `eth_estimateGas` for hook calls
 * that are valid. When the estimate fails, the call itself is simulated: a real revert is shown now,
 * before the wallet opens, and anything else falls back to a known-safe limit (only a ceiling: unused
 * gas is not charged).
 */
export async function resolveGas<
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
>(
  publicClient: PublicClient,
  params: EstimateContractGasParameters<abi, functionName, args, Chain>,
  fallback: bigint,
): Promise<bigint> {
  try {
    const est = await publicClient.estimateContractGas(params as Parameters<PublicClient["estimateContractGas"]>[0]);
    const buffered = est + est / 4n; // +25% headroom
    return buffered > fallback ? buffered : fallback;
  } catch {
    try {
      await publicClient.simulateContract(params as Parameters<PublicClient["simulateContract"]>[0]);
    } catch (e) {
      if (isRevert(e)) throw e;
    }
    return fallback;
  }
}

/** Safe fallback gas ceilings, sized from the manual values that worked on-chain. */
export const GAS = {
  approve: 150_000n,
  swap: 3_000_000n,
  addLiquidity: 3_000_000n,
  removeLiquidity: 2_500_000n,
  createPool: 6_000_000n, // ~4.6M measured: the hook is deployed fresh
} as const;

/** Unix time after which a transaction must no longer execute: ten minutes after the chain's latest block.
 *  Not the device clock, which can be hours off, but never more than a day past it, whatever the RPC says. */
export async function txDeadline(pc: PublicClient): Promise<bigint> {
  const { timestamp } = await pc.getBlock({ blockTag: "latest" });
  const cap = BigInt(Math.floor(Date.now() / 1000) + 86_400);
  return (timestamp < cap ? timestamp : cap) + 600n;
}

/**
 * The account's next nonce from the node, passed explicitly to every write: MetaMask's own nonce
 * cache goes stale when transactions follow each other quickly (approve, then swap).
 */
export async function nextNonce(publicClient: PublicClient, address: `0x${string}`): Promise<number> {
  return publicClient.getTransactionCount({ address, blockTag: "pending" });
}

/** The one path every contract call takes: checked gas, fresh nonce, the right chain, and a receipt that succeeded
 *  and holds an event of `trace` (by default the called contract). */
export async function sendCall<
  const abi extends Abi | readonly unknown[],
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
  args extends ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>,
>(
  publicClient: PublicClient,
  wallet: Signer,
  account: `0x${string}`,
  call: { address: `0x${string}`; abi: abi; functionName: functionName; args: args; value?: bigint },
  fallbackGas: bigint,
  trace = call.address,
): Promise<TransactionReceipt> {
  const gas = await resolveGas(publicClient, { ...call, account } as unknown as EstimateContractGasParameters<abi, functionName, args, Chain>, fallbackGas);
  const nonce = await nextNonce(publicClient, account);
  // `chain` makes viem refuse if the wallet is on any other network
  const hash = await submit(() => wallet.writeContract({ ...call, gas, nonce, chain: publicClient.chain } as unknown as WriteContractParameters));
  return requireTrace(await waitForSuccess(publicClient, hash), trace);
}
