import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { zeroHash, type Address } from "viem";
import { CONTRACTS, EXPLORER, HOOK_ABI, HOOK_LP_ABI, LAUNCH_FACTORY_ABI } from "@/config/contracts";
import { useSigner } from "@/hooks/useSigner";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { approveExact, allowanceOf } from "@/lib/approve";
import { GAS, nextNonce, resolveGas, waitForSuccess } from "@/lib/gas";
import { humanizeError } from "@/lib/errors";
import { mineHookSalt, NATIVE, sortPair } from "@/lib/launch";
import { DEFAULT_SWAP_SLIPPAGE_BPS, depositTaken, minOutFor, withdrawalOut } from "@/lib/poincare-sdk";
import type { LaunchToken } from "@/hooks/useLaunchPools";

const factory = { address: CONTRACTS.launchFactory as Address, abi: LAUNCH_FACTORY_ABI } as const;
const deadline = () => BigInt(Math.floor(Date.now() / 1000) + 1200);

/** Open a launch pool if it is not open yet, deposit into it, or withdraw from it. */
export function useLaunchLiquidity(onDone?: () => void) {
  const { address } = useAccount();
  const pc = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function run(steps: { key: string; label: string }[], body: (step: (key: string) => void) => Promise<`0x${string}`>, done: string) {
    if (inFlight.current || !address || !pc) return;
    inFlight.current = true;
    let current = steps[0].key;
    const step = (key: string) => { current = key; stepper.activate(key); };
    try {
      stepper.begin(steps);
      setBusy(true);
      const hash = await body(step);
      stepper.complete(current);
      stepper.finish(`${EXPLORER}/tx/${hash}`);
      toast.success(done, undefined, `${EXPLORER}/tx/${hash}`);
      onDone?.();
    } catch (e) {
      const msg = humanizeError(e);
      stepper.fail(current, msg);
      toast.error("Transaction failed", msg);
    } finally {
      setBusy(false);
      inFlight.current = false;
    }
  }

  /**
   * Deposit `amountToken` and `amountQuote`, opening the pool first when `hook` is undefined.
   * `firstDeposit` means the caller showed these amounts as the starting price: if someone else
   * deposits first, this stops instead of adding at their price.
   */
  async function deposit(p: { token: LaunchToken; quote: LaunchToken; amountToken: bigint; amountQuote: bigint; hook?: Address; firstDeposit: boolean }) {
    const wallet = await getSigner();
    if (!wallet || !address || !pc) return;
    const [c0] = sortPair(p.token.address, p.quote.address);
    const [a0, a1] = c0 === p.token.address ? [p.amountToken, p.amountQuote] : [p.amountQuote, p.amountToken];
    const legs = [p.token, p.quote].filter((t) => t.address !== NATIVE);
    // a fresh pool's address is unknown until it exists, so its approvals cannot be pre-checked
    const short = p.hook
      ? await Promise.all(legs.map(async (t) => (await allowanceOf(pc, t.address, address, p.hook!)) < (t === p.token ? p.amountToken : p.amountQuote)))
      : legs.map(() => true);

    await run([
      ...(p.hook ? [] : [{ key: "open", label: "Open the pool" }]),
      ...legs.flatMap((t, i) => (short[i] ? [{ key: `approve-${t.address}`, label: `Approve ${t.symbol}` }] : [])),
      { key: "add", label: "Add liquidity" },
    ], async (step) => {
      let hook = p.hook;
      if (!hook) {
        step("open");
        const salt = await mineHookSalt(factory.address, await pc.readContract({ ...factory, functionName: "initCodeHash", args: [p.token.address, p.quote.address] }));
        const call = { ...factory, functionName: "createPool", args: [p.token.address, p.quote.address, salt] } as const;
        const gas = await resolveGas(pc, { ...call, account: address }, GAS.createPool);
        await waitForSuccess(pc, await wallet.writeContract({ ...call, gas, nonce: await nextNonce(pc, address) }));
        hook = await pc.readContract({ ...factory, functionName: "poolOf", args: [p.token.address, p.quote.address] });
        stepper.complete("open");
      }
      for (const t of legs) {
        step(`approve-${t.address}`);
        await approveExact(pc, wallet, address, t.address, hook, t === p.token ? p.amountToken : p.amountQuote);
        stepper.complete(`approve-${t.address}`);
      }

      step("add");
      const [r0, r1] = await pc.readContract({ address: hook, abi: HOOK_ABI, functionName: "reserves" });
      if (p.firstDeposit && (r0 > 0n || r1 > 0n)) throw new Error("Someone added liquidity first and set the price. Review the pool again before depositing.");
      // minimums from the live reserves less 0.5%; on a fresh pool the full amounts
      const taken = depositTaken(r0, r1, a0, a1);
      if (taken.amount0 === 0n || taken.amount1 === 0n) throw new Error("Amount too small for the pool's ratio.");
      const args = [{
        amount0Desired: a0, amount1Desired: a1,
        amount0Min: minOutFor(taken.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(taken.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline: deadline(), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const value = c0 === NATIVE ? a0 : 0n; // the hook refunds what the ratio leaves unused
      const call = { address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args, value } as const;
      const gas = await resolveGas(pc, { ...call, account: address }, GAS.addLiquidity);
      const h = await wallet.writeContract({ ...call, gas, nonce: await nextNonce(pc, address) });
      await waitForSuccess(pc, h);
      return h;
    }, p.hook ? "Liquidity added" : "Pool opened and liquidity added");
  }

  /** Burn `shares` of `hook`, with minimums from the live reserves less 0.5%. */
  async function withdraw(hook: Address, shares: bigint) {
    const wallet = await getSigner();
    if (!wallet || !address || !pc) return;
    await run([{ key: "remove", label: "Withdraw liquidity" }], async (step) => {
      step("remove");
      const [[r0, r1], supply] = await Promise.all([
        pc.readContract({ address: hook, abi: HOOK_ABI, functionName: "reserves" }),
        pc.readContract({ address: hook, abi: HOOK_ABI, functionName: "totalSupply" }),
      ]);
      const out = withdrawalOut(shares, r0, r1, supply);
      const args = [{
        liquidity: shares,
        amount0Min: minOutFor(out.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(out.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
        deadline: deadline(), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
      }] as const;
      const call = { address: hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args } as const;
      const gas = await resolveGas(pc, { ...call, account: address }, GAS.removeLiquidity);
      const h = await wallet.writeContract({ ...call, gas, nonce: await nextNonce(pc, address) });
      await waitForSuccess(pc, h);
      return h;
    }, "Liquidity withdrawn");
  }

  return { deposit, withdraw, busy, stepper };
}
