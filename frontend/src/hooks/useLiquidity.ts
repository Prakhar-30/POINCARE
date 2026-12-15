import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { useSigner, type Signer } from "@/hooks/useSigner";
import { zeroHash } from "viem";
import { CONTRACTS, ERC20_ABI, EXPLORER, HOOK_ABI, HOOK_LP_ABI } from "@/config/contracts";
import { fromWei, toWei } from "@/lib/units";
import { recordLpEvent } from "@/lib/db";
import { resolveGas, GAS, nextNonce, waitForSuccess } from "@/lib/gas";
import { humanizeError } from "@/lib/errors";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { fmtNum } from "@/lib/format";
import { DEFAULT_SWAP_SLIPPAGE_BPS, depositTaken, minOutFor, withdrawalOut } from "@/lib/poincare-sdk";

export type LiquidityStatus = "idle" | "busy" | "success" | "error";

const erc20 = (address: `0x${string}`) => ({ address, abi: ERC20_ABI } as const);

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
  async function approveExact(walletClient: Signer, stepKey: string, token: `0x${string}`, need: bigint) {
    if (!address || !publicClient) return;
    const allowance = (await publicClient.readContract({ ...erc20(token), functionName: "allowance", args: [address, hook] })) as bigint;
    if (allowance >= need) {
      stepper.complete(stepKey);
      return;
    }
    stepper.activate(stepKey);
    const gas = await resolveGas(publicClient, { ...erc20(token), functionName: "approve", args: [hook, need], account: address }, GAS.approve);
    const h = await walletClient.writeContract({ ...erc20(token), functionName: "approve", args: [hook, need], gas, nonce: await nextNonce(publicClient, address) });
    await waitForSuccess(publicClient, h);
    stepper.complete(stepKey);
  }

  const add = once(runAdd);
  const remove = once(runRemove);
  async function runAdd(params: { usdc: string; weth: string; valueUsdc: number }) {
    if (!address || !publicClient) return;
    const walletClient = await getSigner();
    if (!walletClient) return;
    const a0 = toWei(params.usdc || "0", "USDC"); // currency0
    const a1 = toWei(params.weth || "0", "WETH"); // currency1

    let current = "add";
    try {
      const al0 = (await publicClient.readContract({ ...erc20(CONTRACTS.usdc as `0x${string}`), functionName: "allowance", args: [address, hook] })) as bigint;
      const al1 = (await publicClient.readContract({ ...erc20(CONTRACTS.weth as `0x${string}`), functionName: "allowance", args: [address, hook] })) as bigint;

      stepper.begin([
        ...(al0 < a0 ? [{ key: "approve0", label: "Approve USDC" }] : []),
        ...(al1 < a1 ? [{ key: "approve1", label: "Approve WETH" }] : []),
        { key: "add", label: "Add liquidity" },
      ]);
      setStatus("busy");

      current = "approve0";
      await approveExact(walletClient, "approve0", CONTRACTS.usdc as `0x${string}`, a0);
      current = "approve1";
      await approveExact(walletClient, "approve1", CONTRACTS.weth as `0x${string}`, a1);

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
      if (taken.usdc === 0n || taken.weth === 0n) throw new Error("Amount too small for the pool's ratio.");
      const lpArgs = [{
        amount0Desired: a0, amount1Desired: a1,
        amount0Min: minOutFor(taken.usdc, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(taken.weth, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const gas = await resolveGas(publicClient, { address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args: lpArgs, account: address }, GAS.addLiquidity);
      const hash = await walletClient.writeContract({ address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args: lpArgs, gas, nonce: await nextNonce(publicClient, address) });
      await waitForSuccess(publicClient, hash);
      stepper.complete("add");
      stepper.finish(`${EXPLORER}/tx/${hash}`);

      const after = before === null ? null : await sharesOf().catch(() => null);
      const minted = before !== null && after !== null && after > before ? Number(after - before) / 1e18 : 0;
      await recordLpEvent({ tx_hash: hash, wallet: address, kind: "add", shares: minted, amount0: fromWei(a0, "USDC"), amount1: fromWei(a1, "WETH"), value_usdc: params.valueUsdc });
      setStatus("success");
      toast.success("Liquidity added", `${fmtNum(fromWei(a0, "USDC"), 2)} USDC and ${fmtNum(fromWei(a1, "WETH"), 4)} WETH`, `${EXPLORER}/tx/${hash}`);
      onDone?.();
      return hash;
    } catch (e) {
      fail(current, e);
    }
  }

  async function runRemove(params: { shares: bigint; valueUsdc: number; amount0: number; amount1: number }) {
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
        amount0Min: minOutFor(out.usdc, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(out.weth, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const gas = await resolveGas(publicClient, { address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args: rmArgs, account: address }, GAS.removeLiquidity);
      const hash = await walletClient.writeContract({ address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args: rmArgs, gas, nonce: await nextNonce(publicClient, address) });
      await waitForSuccess(publicClient, hash);
      stepper.complete("remove");
      stepper.finish(`${EXPLORER}/tx/${hash}`);

      await recordLpEvent({ tx_hash: hash, wallet: address, kind: "remove", shares: Number(params.shares) / 1e18, amount0: params.amount0, amount1: params.amount1, value_usdc: params.valueUsdc });
      setStatus("success");
      toast.success("Liquidity removed", `${fmtNum(params.amount0, 2)} USDC and ${fmtNum(params.amount1, 4)} WETH returned`, `${EXPLORER}/tx/${hash}`);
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
