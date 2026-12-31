import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, formatUnits, isAddressEqual, parseEventLogs, type Address } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { CONTRACTS, EXPLORER, HOOK_ABI, ROUTER_ABI } from "@/config/contracts";
import type { LaunchPool } from "@/hooks/useLaunchPools";
import { useSigner } from "@/hooks/useSigner";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { allowanceOf, approveExact } from "@/lib/approve";
import { humanizeError } from "@/lib/errors";
import { GAS, sendCall, txDeadline, UnconfirmedTx } from "@/lib/gas";
import { human, NATIVE } from "@/lib/launch";
import { launchTrade, quoteLaunch } from "@/lib/launchQuote";
import { confirmLaunchPool, confirmLaunchQuote } from "@/lib/marketCheck";
import { minOutFor } from "@/lib/poincare-sdk";
import { trackFlow } from "@/lib/telemetry";

/** A quote older than this is not traded on, milliseconds. */
const QUOTE_MAX_AGE = 15_000;

/** The live quote of a launch pool, and the fee and spread in it. */
export function useLaunchQuote(pool: LaunchPool | undefined, buying: boolean, amount: bigint) {
  const client = usePublicClient();
  const enabled = !!pool && pool.rToken > 0n && !pool.paused;
  const quote = useQuery({
    queryKey: ["launch-quote", pool?.hook, buying, amount.toString()],
    queryFn: () => quoteLaunch(client!, pool!, buying, amount),
    enabled: enabled && !!client && amount > 0n,
    refetchInterval: 4000,
    retry: 1,
  });
  const fees = useReadContract({
    address: pool?.hook, abi: HOOK_ABI, functionName: "previewSpread", args: [pool ? launchTrade(pool, buying).zeroForOne : true],
    query: { enabled, refetchInterval: 4000 },
  });
  const [spread, fee] = fees.data ?? [];
  return {
    out: quote.data ?? 0n,
    fresh: quote.data !== undefined && !quote.isError && Date.now() - quote.dataUpdatedAt < QUOTE_MAX_AGE,
    /** The pool cannot fill this amount at all. */
    failed: quote.isError,
    spread: spread === undefined ? undefined : Number(spread) / 1e18,
    fee: fee === undefined ? undefined : Number(fee) / 1e18,
  };
}

/** Buys or sells a launched token in its pool, through PoincareRouter. */
export function useLaunchSwap(onDone?: () => void) {
  const { address } = useAccount();
  const pc = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  /** `min` is what the visitor accepted in the review; nothing later may lower it. */
  async function swap({ pool, buying, amount, min: accepted, slippageBps }: { pool: LaunchPool; buying: boolean; amount: bigint; min: bigint; slippageBps: number }) {
    if (inFlight.current || !address || !pc) return;
    inFlight.current = true;
    let current = "swap";
    const { key, zeroForOne, pay, get, payNative } = launchTrade(pool, buying);
    const router = CONTRACTS.router as Address;
    const paying = `${human(amount, pay.decimals)} ${pay.symbol}`;
    const flow = trackFlow("launch_swap", { side: buying ? "buy" : "sell" });
    try {
      const wallet = await getSigner();
      if (!wallet) return;
      setBusy(true);
      // the pool must be the factory's own answer, from two RPCs, before anything is approved or sent
      await confirmLaunchPool(pool.token.address, pool.quote.address, pool.hook);
      const needApprove = !payNative && (await allowanceOf(pc, pay.address, address, router)) < amount;
      stepper.begin([
        ...(needApprove ? [{ key: "approve", label: `Approve ${paying}` }] : []),
        { key: "swap", label: `Pay ${paying}, get at least ${human(accepted, get.decimals)} ${get.symbol}` },
      ]);
      if (needApprove) {
        current = "approve";
        stepper.activate("approve");
        await approveExact(pc, wallet, address, pay.address, router, amount);
        stepper.complete("approve");
      }

      // the approval took time: quote again, and stop if the pool no longer gives what was accepted
      current = "swap";
      stepper.activate("swap");
      const fresh = await quoteLaunch(pc, pool, buying, amount);
      if (fresh < accepted) throw new Error("The price moved while you were confirming. Check the new price and try again.");
      const freshMin = minOutFor(fresh, slippageBps);
      const min = freshMin > accepted ? freshMin : accepted;
      if (min === 0n) throw new Error("This amount is too small to protect with a minimum. Try a larger amount.");
      await confirmLaunchQuote(pool, buying, amount, min);

      const receipt = await sendCall(pc, wallet, address, {
        address: router, abi: ROUTER_ABI, functionName: "swapExactTokensForTokens",
        args: [amount, min, zeroForOne, key, "0x", address, await txDeadline(pc)],
        value: payNative ? amount : 0n,
      }, GAS.swap, pool.token.address);
      const href = `${EXPLORER}/tx/${receipt.transactionHash}`;
      stepper.complete("swap");

      // what arrived, from the receipt itself; ETH leaves no transfer event, so there it is the quote
      const native = get.address === NATIVE;
      const out = native ? fresh : parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
        .filter((l) => isAddressEqual(l.address, get.address) && isAddressEqual(l.args.to, address))
        .reduce((sum, l) => sum + l.args.value, 0n);
      if (out < min) throw new UnconfirmedTx(receipt.transactionHash, `The transaction went through, but the ${get.symbol} did not reach your wallet. Check it on the explorer before trying again.`);
      flow.confirmed();
      stepper.finish({ title: "Swap done", detail: `${paying} for ${native ? "about " : ""}${human(out, get.decimals)} ${get.symbol}`, href });
      onDone?.();
      return receipt.transactionHash;
    } catch (e) {
      flow.failed(e);
      stepper.fail(current, humanizeError(e));
      toast.failed("Swap failed", e);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  return { swap, busy, stepper };
}

/** A trade's price as quote per token. */
export const tradePrice = (pool: LaunchPool, buying: boolean, amount: bigint, out: bigint) => {
  if (amount === 0n || out === 0n) return 0;
  const [token, quote] = buying ? [out, amount] : [amount, out];
  return Number(formatUnits(quote, pool.quote.decimals)) / Number(formatUnits(token, pool.token.decimals));
};
