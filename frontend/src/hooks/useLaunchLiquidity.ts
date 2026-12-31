import { useRef, useState } from "react";
import { useAccount, usePublicClient } from "wagmi";
import { zeroHash, type Address } from "viem";
import { CONTRACTS, EXPLORER, HOOK_ABI, HOOK_LP_ABI, LAUNCH_FACTORY_ABI } from "@/config/contracts";
import { useSigner } from "@/hooks/useSigner";
import { useStepper } from "@/hooks/useStepper";
import { useToast } from "@/components/ui/Toast";
import { approveExact, allowanceOf } from "@/lib/approve";
import { GAS, sendCall, txDeadline } from "@/lib/gas";
import { trackFlow } from "@/lib/telemetry";
import { humanizeError } from "@/lib/errors";
import { mineHookSalt, NATIVE, sortPair } from "@/lib/launch";
import { confirmLaunchPool } from "@/lib/marketCheck";
import { DEFAULT_SWAP_SLIPPAGE_BPS, depositTaken, minOutFor } from "@/lib/poincare-sdk";
import type { LaunchToken } from "@/hooks/useLaunchPools";

const factory = { address: CONTRACTS.launchFactory as Address, abi: LAUNCH_FACTORY_ABI } as const;

/** Open a launch pool if it is not open yet, deposit into it, or withdraw from it. */
export function useLaunchLiquidity(onDone?: () => void) {
  const { address } = useAccount();
  const pc = usePublicClient();
  const { getSigner } = useSigner();
  const stepper = useStepper();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  type Plan = { steps: { key: string; label: string }[]; body: (step: (key: string) => void) => Promise<`0x${string}`> };
  async function run(prepare: () => Promise<Plan>, done: string, flowName: "launch_deposit" | "launch_withdrawal") {
    if (inFlight.current || !address || !pc) return;
    inFlight.current = true;
    setBusy(true);
    const flow = trackFlow(flowName);
    let current: string | undefined;
    try {
      const { steps, body } = await prepare();
      stepper.begin(steps);
      const hash = await body((key) => { current = key; stepper.activate(key); });
      flow.confirmed();
      if (current) stepper.complete(current);
      stepper.finish({ title: done, href: `${EXPLORER}/tx/${hash}` });
      onDone?.();
    } catch (e) {
      flow.failed(e);
      if (current) stepper.fail(current, humanizeError(e));
      toast.failed("Transaction failed", e);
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
  async function deposit(p: { token: LaunchToken; quote: LaunchToken; amountToken: bigint; amountQuote: bigint; hook?: Address; firstDeposit: boolean; reviewed?: { token: bigint; quote: bigint } }) {
    const wallet = await getSigner();
    if (!wallet || !address || !pc) return;
    await run(async () => {
      const [c0] = sortPair(p.token.address, p.quote.address);
      const [a0, a1] = c0 === p.token.address ? [p.amountToken, p.amountQuote] : [p.amountQuote, p.amountToken];
      const legs = [p.token, p.quote].filter((t) => t.address !== NATIVE);
      if (p.hook) await confirmLaunchPool(p.token.address, p.quote.address, p.hook);
      // a fresh pool's address is unknown until it exists, so its approvals cannot be pre-checked
      const short = p.hook
        ? await Promise.all(legs.map(async (t) => (await allowanceOf(pc, t.address, address, p.hook!)) < (t === p.token ? p.amountToken : p.amountQuote)))
        : legs.map(() => true);

      // The pool as it was when the visitor confirmed. Approvals take time; if the ratio moves meanwhile
      // the minimums below make the deposit revert instead of following it.
      const atConfirm = p.hook ? await pc.readContract({ address: p.hook, abi: HOOK_ABI, functionName: "reserves" }) : ([0n, 0n] as const);
      // and it must still be where the visitor reviewed it: a pool pushed before the click would
      // otherwise move the minimums with it (thin launch pools are cheap to push)
      if (p.hook) {
        if (!p.reviewed) throw new Error("No reviewed price for this pool. Review the deposit again.");
        const [v0, v1] = c0 === p.token.address ? [p.reviewed.token, p.reviewed.quote] : [p.reviewed.quote, p.reviewed.token];
        const [r0, r1] = atConfirm;
        const gap = r0 * v1 > r1 * v0 ? r0 * v1 - r1 * v0 : r1 * v0 - r0 * v1;
        if (gap * 10_000n > BigInt(DEFAULT_SWAP_SLIPPAGE_BPS) * r1 * v0) throw new Error("The pool's price moved since you reviewed this deposit. Check the new amounts and try again.");
      }

      const steps = [
        ...(p.hook ? [] : [{ key: "open", label: "Open the pool" }]),
        ...legs.flatMap((t, i) => (short[i] ? [{ key: `approve-${t.address}`, label: `Approve ${t.symbol}` }] : [])),
        { key: "add", label: "Add liquidity" },
      ];
      return {
        steps,
        body: async (step) => {
          let hook = p.hook;
          if (!hook) {
            step("open");
            const salt = await mineHookSalt(factory.address, await pc.readContract({ ...factory, functionName: "initCodeHash", args: [p.token.address, p.quote.address] }));
            await sendCall(pc, wallet, address, { ...factory, functionName: "createPool", args: [p.token.address, p.quote.address, salt] }, GAS.createPool);
            hook = await pc.readContract({ ...factory, functionName: "poolOf", args: [p.token.address, p.quote.address] });
            await confirmLaunchPool(p.token.address, p.quote.address, hook);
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
          // minimums from those reserves less 0.5%; on a fresh pool the full amounts
          const taken = depositTaken(atConfirm[0], atConfirm[1], a0, a1);
          if (taken.amount0 === 0n || taken.amount1 === 0n) throw new Error("Amount too small for the pool's ratio.");
          const args = [{
            amount0Desired: a0, amount1Desired: a1,
            amount0Min: minOutFor(taken.amount0, DEFAULT_SWAP_SLIPPAGE_BPS), amount1Min: minOutFor(taken.amount1, DEFAULT_SWAP_SLIPPAGE_BPS),
            deadline: await txDeadline(pc), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash,
          }] as const;
          const value = c0 === NATIVE ? a0 : 0n; // the hook refunds what the ratio leaves unused
          return (await sendCall(pc, wallet, address, { address: hook, abi: HOOK_LP_ABI, functionName: "addLiquidity", args, value }, GAS.addLiquidity)).transactionHash;
        },
      };
    }, p.hook ? "Liquidity added" : "Pool opened and liquidity added", "launch_deposit");
  }

  /** Burn `shares`, with minimums 0.5% under the amounts shown when the visitor confirmed. */
  async function withdraw(p: { hook: Address; token: Address; quote: Address; shares: bigint; outToken: bigint; outQuote: bigint }) {
    const wallet = await getSigner();
    if (!wallet || !address || !pc) return;
    await run(async () => ({ steps: [{ key: "remove", label: "Withdraw liquidity" }], body: async (step) => {
      step("remove");
      await confirmLaunchPool(p.token, p.quote, p.hook);
      const [c0] = sortPair(p.token, p.quote);
      const [min0, min1] = (c0 === p.token ? [p.outToken, p.outQuote] : [p.outQuote, p.outToken]).map((x) => minOutFor(x, DEFAULT_SWAP_SLIPPAGE_BPS));
      if (min0 === 0n || min1 === 0n) throw new Error("This amount is too small to protect with a minimum. Withdraw more at once.");
      const args = [{ liquidity: p.shares, amount0Min: min0, amount1Min: min1, deadline: await txDeadline(pc), tickLower: 0, tickUpper: 0, userInputSalt: zeroHash }] as const;
      return (await sendCall(pc, wallet, address, { address: p.hook, abi: HOOK_LP_ABI, functionName: "removeLiquidity", args }, GAS.removeLiquidity)).transactionHash;
    } }), "Liquidity withdrawn", "launch_withdrawal");
  }

  return { deposit, withdraw, busy, stepper };
}
