import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { erc20Abi, isAddressEqual, parseEventLogs } from "viem";
import { useAccount, usePublicClient } from "wagmi";
import { useSigner } from "@/hooks/useSigner";
import { CONTRACTS, EXPLORER, IS_MAINNET, LENS_ABI, POOL_KEY, ROUTER_ABI } from "@/config/contracts";
import { allowanceOf, approveExact } from "@/lib/approve";
import { noteSwap } from "@/lib/db";
import { GAS, sendCall, txDeadline, UnconfirmedTx } from "@/lib/gas";
import { humanizeError } from "@/lib/errors";
import { fromWei, legsOf, toWei } from "@/lib/units";
import { sideToZeroForOne, swapTokens, type Side } from "@/lib/poincare-sdk";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { fmtNum } from "@/lib/format";
import { trackFlow } from "@/lib/telemetry";
import { MAX_OFF_MARKET, belowMarket, independentMarketPrice } from "@/lib/marketCheck";
import type { TradeQuote } from "@/hooks/useQuote";

export type SwapStatus = "idle" | "busy" | "success" | "error";

export function useSwap() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<SwapStatus>("idle");

  // One transaction flow at a time. Status only turns "busy" after the allowance read, so a fast
  // double click (or Enter pressed twice) could otherwise start a second approve-and-send.
  const inFlight = useRef(false);
  const once = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { await fn(...a); } finally { inFlight.current = false; }
  };

  const swap = once(runSwap);
  /** `minOutWei` is what the visitor accepted in the review; nothing later may lower it.
   *  `uncheckedOk`: they were told the market price is unknown and chose to go on. */
  async function runSwap(params: { amountIn: string; side: Side; minOutWei: bigint; slippageBps: bigint; quote: TradeQuote; uncheckedOk: boolean }) {
    if (!address || !publicClient) return;
    const wallet = await getSigner();
    if (!wallet) return;
    const { amountIn, side, minOutWei, slippageBps, quote, uncheckedOk } = params;
    const buy = side === "buy";
    const zeroForOne = sideToZeroForOne(CONTRACTS, side);
    const { inSym, outSym } = legsOf(side);
    const { tokenIn, tokenOut } = swapTokens(CONTRACTS, side);
    // PoincareRouter, where only this wallet can spend its own approval (payer = msg.sender). Never
    // point this at hookmate's V4Router, where anyone could (finding F-2).
    const router = CONTRACTS.router as `0x${string}`;
    const amountInWei = toWei(amountIn, inSym);
    const outDp = outSym === "WETH" ? 5 : 2;

    const flow = trackFlow("swap", { side });
    let current = "swap";
    try {
      const needApprove = (await allowanceOf(publicClient, tokenIn, address, router)) < amountInWei;
      stepper.begin([
        ...(needApprove ? [{ key: "approve", label: `Approve ${fmtNum(Number(amountIn), 2)} ${inSym}` }] : []),
        { key: "swap", label: `Pay ${fmtNum(Number(amountIn), 2)} ${inSym}, get at least ${fmtNum(fromWei(minOutWei, outSym), outDp)} ${outSym}` },
      ]);
      setStatus("busy");

      if (needApprove) {
        current = "approve";
        stepper.activate("approve");
        await approveExact(publicClient, wallet, address, tokenIn, router, amountInWei);
        stepper.complete("approve");
      }

      // The approval took time: quote again, so the minimum tracks the price now, and stop if the
      // pool can no longer give what was accepted.
      current = "swap";
      stepper.activate("swap");
      const fresh = await publicClient.readContract({ address: CONTRACTS.lens as `0x${string}`, abi: LENS_ABI, functionName: "quoteExactInput", args: [zeroForOne, amountInWei] });
      if (fresh < minOutWei) throw new Error("The price moved while you were confirming. Check the new price and try again.");
      const freshMin = (fresh * (10_000n - slippageBps)) / 10_000n;
      const min = freshMin > minOutWei ? freshMin : minOutWei;
      if (min === 0n) throw new Error("This amount is too small to protect with a minimum. Try a larger amount.");
      // checked against Chainlink through a second RPC: a lying RPC cannot set both the quote and the check
      const freshIn = fromWei(amountInWei, inSym), freshOut = fromWei(fresh, outSym);
      const market = await independentMarketPrice();
      if (IS_MAINNET && market === null && !uncheckedOk) throw new Error("The market price could not be checked. Nothing was sent. Review the swap again.");
      const below = belowMarket(buy, buy ? freshIn / freshOut : freshOut / freshIn, market);
      if (below > MAX_OFF_MARKET) throw new Error(`The pool's price is ${(below * 100).toFixed(1)}% worse than the market. Nothing was sent.`);

      const receipt = await sendCall(publicClient, wallet, address, {
        address: router, abi: ROUTER_ABI, functionName: "swapExactTokensForTokens",
        args: [amountInWei, min, zeroForOne, POOL_KEY, "0x", address, await txDeadline(publicClient)],
      }, GAS.swap, tokenOut);
      const hash = receipt.transactionHash;
      const href = `${EXPLORER}/tx/${hash}`;
      stepper.complete("swap");

      // what arrived, from the receipt itself
      const outWei = parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
        .filter((l) => isAddressEqual(l.address, tokenOut) && isAddressEqual(l.args.to, address))
        .reduce((sum, l) => sum + l.args.value, 0n);
      if (outWei < min) throw new UnconfirmedTx(hash, `The transaction went through, but the ${outSym} did not reach your wallet. Check it on the explorer before trying again.`);
      const amtIn = fromWei(amountInWei, inSym);
      const out = fromWei(outWei, outSym);

      noteSwap({
        tx_hash: hash, block_number: Number(receipt.blockNumber), trader: address, zero_for_one: zeroForOne, side: buy ? "buy_weth" : "sell_weth",
        amount_in: amtIn, amount_out: out, price: out > 0 ? (buy ? amtIn / out : out / amtIn) : 0, notional_usdc: buy ? amtIn : out,
        kappa: quote.spread, trend: quote.withTrend ? (buy ? "up" : "down") : "none", spread_frac: quote.spread, with_trend: quote.withTrend, lvr_captured_usdc: quote.lvrToLps,
      });
      void qc.invalidateQueries({ queryKey: ["walletSwaps"] });
      void qc.invalidateQueries({ queryKey: ["tape"] });

      flow.confirmed();
      setStatus("success");
      stepper.finish({ title: "Swap done", detail: `${fmtNum(amtIn, buy ? 2 : 4)} ${inSym} for ${fmtNum(out, outDp)} ${outSym}`, href });
      return hash;
    } catch (e) {
      flow.failed(e);
      stepper.fail(current, humanizeError(e));
      toast.failed("Swap failed", e);
      setStatus("error");
    }
  }

  return { swap, status, stepper, reset: () => setStatus("idle") };
}
