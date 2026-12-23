import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useSigner } from "@/hooks/useSigner";
import { CONTRACTS, ERC20_ABI, EXPLORER, POOL_KEY, ROUTER_ABI } from "@/config/contracts";
import { recordSwap } from "@/lib/db";
import { resolveGas, GAS, nextNonce, waitForSuccess } from "@/lib/gas";
import { humanizeError } from "@/lib/errors";
import { fromWei, legsOf, toWei } from "@/lib/units";
import { sideToZeroForOne, swapTokens, type Side } from "@/lib/poincare-sdk";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { fmtNum } from "@/lib/format";
import type { TradeQuote } from "@/hooks/useQuote";

export type SwapStatus = "idle" | "busy" | "success" | "error";

const erc20 = (address: `0x${string}`) => ({ address, abi: ERC20_ABI } as const);

export function useSwap() {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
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
  async function runSwap(params: { amountIn: string; side: Side; minOutWei: bigint; quote: TradeQuote }) {
    if (!address || !publicClient) return;
    const walletClient = await getSigner();
    if (!walletClient) return;
    const { amountIn, side, minOutWei, quote } = params;
    const buy = side === "buy";
    const zeroForOne = sideToZeroForOne(CONTRACTS, side);
    const { inSym, outSym } = legsOf(side);
    const { tokenIn, tokenOut } = swapTokens(CONTRACTS, side);
    const router = CONTRACTS.router as `0x${string}`;
    const amountInWei = toWei(amountIn, inSym);
    const outDp = outSym === "WETH" ? 5 : 2;

    let current = "swap";
    try {
      const allowance = (await publicClient.readContract({ ...erc20(tokenIn), functionName: "allowance", args: [address, router] })) as bigint;
      const needApprove = allowance < amountInWei;

      // The step labels double as the trade preview (pay / receive amounts): the wallet's
      // own simulation is unreliable on this chain, so the app states the numbers itself.
      stepper.begin([
        ...(needApprove ? [{ key: "approve", label: `Approve ${fmtNum(Number(amountIn), 2)} ${inSym}` }] : []),
        { key: "swap", label: `Pay ${fmtNum(Number(amountIn), 2)} ${inSym} · receive ≥ ${fmtNum(fromWei(minOutWei, outSym), outDp)} ${outSym}` },
      ]);
      setStatus("busy");

      // Approve the exact amount, never infinite. The approve and the swap are two transactions,
      // so a swap that fails or is abandoned leaves this approval behind. CONTRACTS.router is
      // PoincareRouter, where only this wallet can spend its own approval (payer = msg.sender);
      // never point it at hookmate's V4Router, where anyone could (finding F-2).
      if (needApprove) {
        current = "approve";
        stepper.activate("approve");
        const gas = await resolveGas(publicClient, { ...erc20(tokenIn), functionName: "approve", args: [router, amountInWei], account: address }, GAS.approve);
        const aHash = await walletClient.writeContract({ ...erc20(tokenIn), functionName: "approve", args: [router, amountInWei], gas, nonce: await nextNonce(publicClient, address) });
        await waitForSuccess(publicClient, aHash);
        stepper.complete("approve");
      }

      const balBefore = (await publicClient.readContract({ ...erc20(tokenOut), functionName: "balanceOf", args: [address] })) as bigint;

      // minOut is wei-exact from the Lens quote, so slippage protection is real.
      current = "swap";
      stepper.activate("swap");
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      const swapArgs = [amountInWei, minOutWei, zeroForOne, POOL_KEY, "0x", address, deadline] as const;
      const gas = await resolveGas(
        publicClient,
        { address: router, abi: ROUTER_ABI, functionName: "swapExactTokensForTokens", args: swapArgs, account: address },
        GAS.swap,
      );
      const hash = await walletClient.writeContract({ address: router, abi: ROUTER_ABI, functionName: "swapExactTokensForTokens", args: swapArgs, gas, nonce: await nextNonce(publicClient, address) });
      const receipt = await waitForSuccess(publicClient, hash);
      stepper.complete("swap");
      stepper.finish(`${EXPLORER}/tx/${hash}`);

      const balAfter = (await publicClient.readContract({ ...erc20(tokenOut), functionName: "balanceOf", args: [address] })) as bigint;
      const actualOut = fromWei(balAfter - balBefore, outSym);
      const amtIn = fromWei(amountInWei, inSym);
      // Executed price from the legs; fall back to the quote if the balance diff failed.
      const execPrice =
        actualOut > 0
          ? buy
            ? amtIn / actualOut // pay USDC, receive WETH
            : actualOut / amtIn // pay WETH, receive USDC
          : quote.execPrice;

      await recordSwap({
        tx_hash: hash,
        block_number: Number(receipt.blockNumber),
        trader: address,
        zero_for_one: zeroForOne,
        side: buy ? "buy_weth" : "sell_weth",
        amount_in: amtIn,
        amount_out: actualOut > 0 ? actualOut : quote.out,
        price: execPrice,
        notional_usdc: quote.notionalUsdc,
        kappa: quote.spread,
        // UI convention: buying WETH pushes the USDC/WETH chart up -> "up"
        trend: quote.withTrend ? (buy ? "up" : "down") : "none",
        spread_frac: quote.spread,
        with_trend: quote.withTrend,
        lvr_captured_usdc: quote.lvrToLps,
      });

      setStatus("success");
      const outShown = actualOut > 0 ? actualOut : quote.out;
      toast.success("Swap confirmed", `${fmtNum(amtIn, 2)} ${inSym} for ${fmtNum(outShown, outDp)} ${outSym}`, `${EXPLORER}/tx/${hash}`);
      return hash;
    } catch (e) {
      const msg = humanizeError(e);
      stepper.fail(current, msg);
      toast.error("Swap failed", msg);
      setStatus("error");
    }
  }

  return { swap, status, stepper, reset: () => setStatus("idle") };
}
