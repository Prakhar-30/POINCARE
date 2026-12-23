import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useSigner, type Signer } from "@/hooks/useSigner";
import { zeroHash } from "viem";
import { CONTRACTS, EXPLORER, HOOK_ABI, HOOK_LP_ABI } from "@/config/contracts";
import { allowanceOf, approveExact } from "@/lib/approve";
import { fromWei, toWei } from "@/lib/units";
import { recordLpEvent } from "@/lib/db";
import { resolveGas, GAS, nextNonce, waitForSuccess } from "@/lib/gas";
import { humanizeError } from "@/lib/errors";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { fmtNum } from "@/lib/format";
import { DEFAULT_SWAP_SLIPPAGE_BPS, depositTaken, minOutFor, toPair, withdrawalOut } from "@/lib/poincare-sdk";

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

  /** Approve exactly what the hook needs for this token, never infinite. */
  async function approveStep(walletClient: Signer, stepKey: string, token: `0x${string}`, need: bigint) {
    if (!address || !publicClient) return;
    stepper.activate(stepKey);
    await approveExact(publicClient, walletClient, address, token, hook, need);
    stepper.complete(stepKey);
  }

  const add = once(runAdd);
  const remove = once(runRemove);
  async function runAdd(params: { usdc: string; weth: string; valueUsdc: number }) {
    if (!address || !publicClient) return;
    const walletClient = await getSigner();
    if (!walletClient) return;
    const usdc = toWei(params.usdc || "0", "USDC");
    const weth = toWei(params.weth || "0", "WETH");
    const [a0, a1] = toPair(CONTRACTS, { usdc, weth });

    let current = "add";
    try {
      const alUsdc = await allowanceOf(publicClient, CONTRACTS.usdc, address, hook);
      const alWeth = await allowanceOf(publicClient, CONTRACTS.weth, address, hook);

      stepper.begin([
        ...(alUsdc < usdc ? [{ key: "approveUsdc", label: "Approve USDC" }] : []),
        ...(alWeth < weth ? [{ key: "approveWeth", label: "Approve WETH" }] : []),
        { key: "add", label: "Add liquidity" },
      ]);
      setStatus("busy");

      current = "approveUsdc";
      await approveStep(walletClient, "approveUsdc", CONTRACTS.usdc, usdc);
      current = "approveWeth";
      await approveStep(walletClient, "approveWeth", CONTRACTS.weth, weth);

      current = "add";
      stepper.activate("add");
      // The deposit's minted LP shares are not in the call's return path here, so read the
      // share balance either side of it; the history then records what was actually minted.
      const sharesOf = async () =>
        (await publicClient.readContract({ address: hook, abi: HOOK_ABI, functionName: "balanceOf", args: [address] })) as bigint;
      const before = await sharesOf().catch(() => null);
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      // Minimums from the live reserves (what the hook will actually take, less 0.5%), never zero:
      // a zero floor lets a sandwich move the ratio against the deposit for free.
      const { r0, r1 } = await readPool();
      const taken = depositTaken(r0, r1, a0, a1);
      if (taken.amount0 === 0n || taken.amount1 === 0n) throw new Error("Amount too small for the pool's ratio.");
      const lpArgs = [{
        amount0Desired: a0, amount1Desired: a1,
        amount0Min: minOutFor(taken.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(taken.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const gas = await resolveGas(publicClient, { address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args: lpArgs, account: address }, GAS.addLiquidity);
      const hash = await walletClient.writeContract({ address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args: lpArgs, gas, nonce: await nextNonce(publicClient, address) });
      await waitForSuccess(publicClient, hash);
      stepper.complete("add");
      stepper.finish(`${EXPLORER}/tx/${hash}`);

      const after = before === null ? null : await sharesOf().catch(() => null);
      const minted = before !== null && after !== null && after > before ? Number(after - before) / 1e18 : 0;
      await recordLpEvent({ tx_hash: hash, wallet: address, kind: "add", shares: minted, amount0: fromWei(usdc, "USDC"), amount1: fromWei(weth, "WETH"), value_usdc: params.valueUsdc });
      setStatus("success");
      toast.success("Liquidity added", `${fmtNum(fromWei(usdc, "USDC"), 2)} USDC and ${fmtNum(fromWei(weth, "WETH"), 4)} WETH`, `${EXPLORER}/tx/${hash}`);
      onDone?.();
      return hash;
    } catch (e) {
      fail(current, e);
    }
  }

  async function runRemove(params: { shares: bigint; valueUsdc: number; usdc: number; weth: number }) {
    if (!address || !publicClient) return;
    const walletClient = await getSigner();
    if (!walletClient) return;
    let current = "remove";
    try {
      stepper.begin([{ key: "remove", label: "Remove liquidity" }]);
      setStatus("busy");
      current = "remove";
      stepper.activate("remove");
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200);
      // Minimums from the live reserves less 0.5%, never zero, so the burn cannot be sandwiched for free.
      const { r0, r1, supply } = await readPool();
      const out = withdrawalOut(params.shares, r0, r1, supply);
      const rmArgs = [{
        liquidity: params.shares,
        amount0Min: minOutFor(out.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(out.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const gas = await resolveGas(publicClient, { address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args: rmArgs, account: address }, GAS.removeLiquidity);
      const hash = await walletClient.writeContract({ address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args: rmArgs, gas, nonce: await nextNonce(publicClient, address) });
      await waitForSuccess(publicClient, hash);
      stepper.complete("remove");
      stepper.finish(`${EXPLORER}/tx/${hash}`);

      await recordLpEvent({ tx_hash: hash, wallet: address, kind: "remove", shares: Number(params.shares) / 1e18, amount0: params.usdc, amount1: params.weth, value_usdc: params.valueUsdc });
      setStatus("success");
      toast.success("Liquidity removed", `${fmtNum(params.usdc, 2)} USDC and ${fmtNum(params.weth, 4)} WETH returned`, `${EXPLORER}/tx/${hash}`);
      onDone?.();
      return hash;
    } catch (e) {
      fail(current, e);
    }
  }

  function fail(stepKey: string, e: unknown) {
    const msg = humanizeError(e);
    stepper.fail(stepKey, msg);
    toast.error("Transaction failed", msg);
    setStatus("error");
  }

  return { add, remove, status, stepper, reset: () => setStatus("idle") };
}
