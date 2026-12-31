import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useQueryClient } from "@tanstack/react-query";
import { useSigner } from "@/hooks/useSigner";
import { erc20Abi, isAddressEqual, parseEventLogs, zeroHash, type TransactionReceipt } from "viem";
import { CONTRACTS, EXPLORER, HOOK_ABI, HOOK_LP_ABI, IS_MAINNET } from "@/config/contracts";
import { allowanceOf, approveExact } from "@/lib/approve";
import { fromWei, toWei } from "@/lib/units";
import { noteLp } from "@/lib/db";
import { GAS, sendCall, txDeadline } from "@/lib/gas";
import { trackFlow } from "@/lib/telemetry";
import { humanizeError } from "@/lib/errors";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { fmtNum } from "@/lib/format";
import { MAX_OFF_MARKET, independentMarketPrice } from "@/lib/marketCheck";
import { DEFAULT_SWAP_SLIPPAGE_BPS, depositTaken, fromPair, minOutFor, toPair, usdcPerWeth, withdrawalOut } from "@/lib/poincare-sdk";

export type LiquidityStatus = "idle" | "busy" | "success" | "error";

/** Hook-owned add/remove liquidity. The hook executes the `transferFrom` inside its
 *  unlock callback (it pays the PoolManager itself), so the HOOK, not the PoolManager,
 *  is the approval target. Approving the manager leaves allowance[user][hook] at zero
 *  and the add reverts with an allowance underflow (verified on a live failed tx). */
export function useLiquidity(onDone?: () => void, hookAddress: string = CONTRACTS.hook) {
  const { address } = useAccount();
  const publicClient = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiquidityStatus>("idle");

  // One transaction flow at a time. Status only turns "busy" after the allowance read, so a fast
  // double click (or Enter pressed twice) could otherwise start a second approve-and-send.
  const inFlight = useRef(false);
  const once = <A extends unknown[]>(fn: (...a: A) => Promise<unknown>) => async (...a: A) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try { await fn(...a); } finally { inFlight.current = false; }
  };

  const hook = hookAddress as `0x${string}`;

  /** Reserves and share supply right now, for minimums that mirror the hook's own math. */
  async function readPool() {
    const [reserves, supply] = await Promise.all([
      publicClient!.readContract({ address: hook, abi: HOOK_ABI, functionName: "reserves" }) as Promise<readonly [bigint, bigint]>,
      publicClient!.readContract({ address: hook, abi: HOOK_ABI, functionName: "totalSupply" }) as Promise<bigint>,
    ]);
    return { r0: reserves[0], r1: reserves[1], supply };
  }

  const add = once(runAdd);
  const remove = once(runRemove);
  /** `offMarketOk`: the visitor was told the pool is off the market, or that the market is unknown, and chose to go on. */
  async function runAdd(params: { usdc: string; weth: string; valueUsdc: number; reviewedPrice: number; offMarketOk: boolean }) {
    if (!address || !publicClient) return;
    const wallet = await getSigner();
    if (!wallet) return;
    const usdc = toWei(params.usdc || "0", "USDC");
    const weth = toWei(params.weth || "0", "WETH");
    const [a0, a1] = toPair(CONTRACTS, { usdc, weth });

    const flow = trackFlow("deposit");
    let current = "add";
    try {
      // Minimums come from the pool as it was when the visitor confirmed (what the hook will take, less
      // 0.5%), never zero and never from a later read: approvals take time, and a pool pushed off its
      // price meanwhile must make the deposit revert, not move the minimums with it.
      const { r0, r1 } = await readPool();
      // minimums are 0.5% under what the pool takes now, so the pool must also still be where the
      // visitor reviewed it: a pool pushed before the click would otherwise move the minimums with it
      const now = usdcPerWeth(CONTRACTS, fromPair(CONTRACTS, [r0, r1]));
      if (!(params.reviewedPrice > 0) || Math.abs(now / params.reviewedPrice - 1) > DEFAULT_SWAP_SLIPPAGE_BPS / 10_000) {
        throw new Error("The pool's price moved since you reviewed this deposit. Check the new amounts and try again.");
      }
      const market = IS_MAINNET && !params.offMarketOk ? await independentMarketPrice() : now;
      if (market === null || Math.abs(now / market - 1) > MAX_OFF_MARKET) throw new Error("The pool's price could not be matched with the market. Nothing was sent. Review the deposit again.");
      const taken = depositTaken(r0, r1, a0, a1);
      if (taken.amount0 === 0n || taken.amount1 === 0n) throw new Error("Amount too small for the pool's ratio.");
      const legs = [{ sym: "USDC", token: CONTRACTS.usdc, need: usdc }, { sym: "WETH", token: CONTRACTS.weth, need: weth }] as const;
      const short = await Promise.all(legs.map(async (l) => (await allowanceOf(publicClient, l.token, address, hook)) < l.need));
      const approvals = legs.filter((_, i) => short[i]);
      stepper.begin([...approvals.map((l) => ({ key: l.sym, label: `Approve ${l.sym}` })), { key: "add", label: "Deposit" }]);
      setStatus("busy");

      for (const l of approvals) {
        current = l.sym;
        stepper.activate(l.sym);
        await approveExact(publicClient, wallet, address, l.token, hook, l.need);
        stepper.complete(l.sym);
      }

      current = "add";
      stepper.activate("add");
      const receipt = await sendCall(publicClient, wallet, address, {
        address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity",
        args: [{
          amount0Desired: a0, amount1Desired: a1,
          amount0Min: minOutFor(taken.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(taken.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
          deadline: await txDeadline(publicClient), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
        }],
      }, GAS.addLiquidity);
      flow.confirmed();
      done("add", receipt, "Deposit done", { usdc: moved(receipt, CONTRACTS.usdc, "from"), weth: moved(receipt, CONTRACTS.weth, "from"), shares: moved(receipt, hook, "to"), valueUsdc: params.valueUsdc });
    } catch (e) {
      flow.failed(e);
      fail(current, e);
    }
  }

  /** `usdc` and `weth` are the amounts shown when the visitor confirmed: the minimums follow them, not a later read. */
  async function runRemove(params: { shares: bigint; usdc: number; weth: number; valueUsdc: number }) {
    if (!address || !publicClient) return;
    const wallet = await getSigner();
    if (!wallet) return;
    const flow = trackFlow("withdrawal");
    try {
      stepper.begin([{ key: "remove", label: "Withdraw" }]);
      setStatus("busy");
      stepper.activate("remove");
      // 0.5% under what was shown, never zero, so the burn cannot be sandwiched for free
      const [min0, min1] = toPair(CONTRACTS, { usdc: toWei(params.usdc, "USDC"), weth: toWei(params.weth, "WETH") }).map((x) => minOutFor(x, DEFAULT_SWAP_SLIPPAGE_BPS));
      if (min0 === 0n || min1 === 0n) throw new Error("This amount is too small to protect with a minimum. Withdraw more at once.");
      const { r0, r1, supply } = await readPool();
      const out = withdrawalOut(params.shares, r0, r1, supply);
      if (out.amount0 < min0 || out.amount1 < min1) throw new Error("The pool's price moved since you reviewed this withdrawal. Check the new amounts and try again.");
      const receipt = await sendCall(publicClient, wallet, address, {
        address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity",
        args: [{
          liquidity: params.shares,
          amount0Min: min0, amount1Min: min1,
          deadline: await txDeadline(publicClient), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
        }],
      }, GAS.removeLiquidity);
      flow.confirmed();
      done("remove", receipt, "Withdrawal done", { usdc: moved(receipt, CONTRACTS.usdc, "to"), weth: moved(receipt, CONTRACTS.weth, "to"), shares: params.shares, valueUsdc: params.valueUsdc });
    } catch (e) {
      flow.failed(e);
      fail("remove", e);
    }
  }

  /** How much of `token` left or reached the wallet, from the receipt. LP shares are the hook's own token. */
  function moved(receipt: TransactionReceipt, token: `0x${string}`, side: "from" | "to") {
    return parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs })
      .filter((l) => isAddressEqual(l.address, token) && isAddressEqual(l.args[side], address!))
      .reduce((sum, l) => sum + l.args.value, 0n);
  }

  function done(kind: "add" | "remove", receipt: TransactionReceipt, title: string, x: { usdc: bigint; weth: bigint; shares: bigint; valueUsdc: number }) {
    const href = `${EXPLORER}/tx/${receipt.transactionHash}`;
    const [usdc, weth] = [fromWei(x.usdc, "USDC"), fromWei(x.weth, "WETH")];
    stepper.complete(kind);
    noteLp({ tx_hash: receipt.transactionHash, wallet: address!, kind, shares: Number(x.shares) / 1e18, amount0: usdc, amount1: weth, value_usdc: x.valueUsdc });
    void qc.invalidateQueries({ queryKey: ["walletLp"] });
    setStatus("success");
    stepper.finish({ title, detail: `${fmtNum(usdc, 2)} USDC and ${fmtNum(weth, 4)} WETH`, href });
    onDone?.();
  }

  function fail(stepKey: string, e: unknown) {
    stepper.fail(stepKey, humanizeError(e));
    toast.failed("Transaction failed", e);
    setStatus("error");
  }

  return { add, remove, status, stepper, reset: () => setStatus("idle") };
}
