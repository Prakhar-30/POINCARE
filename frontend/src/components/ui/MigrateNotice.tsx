import { CONTRACTS } from "@/config/contracts";
import { useLiquidity } from "@/hooks/useLiquidity";
import { usePosition } from "@/hooks/usePosition";
import { TxSteps } from "@/components/ui/TxSteps";
import { fmtNum } from "@/lib/format";

/** The recovery path after an emergency migration: an LP still in the replaced hook withdraws
 *  from it here, then deposits with the form beside it. Renders nothing until a migration. */
export function MigrateNotice({ onWithdrawn }: { onWithdrawn: () => void }) {
  return CONTRACTS.previousHook ? <Migrate hook={CONTRACTS.previousHook} onWithdrawn={onWithdrawn} /> : null;
}

function Migrate({ hook, onWithdrawn }: { hook: string; onWithdrawn: () => void }) {
  const old = usePosition(hook);
  const lp = useLiquidity(() => { old.refetch(); onWithdrawn(); }, hook);
  if (old.sharesWei === 0n) return null;
  const busy = lp.status === "busy";
  return (
    <>
      <TxSteps stepper={lp.stepper} title="Withdrawing from the previous pool" />
      <section role="status" className="card flex flex-wrap items-center justify-between gap-3" style={{ padding: "12px 16px" }}>
        <p style={{ margin: 0, maxWidth: "65ch", fontSize: 13, lineHeight: 1.5, color: "var(--text-2)" }}>
          <b style={{ color: "var(--text)" }}>Your liquidity is still in the previous pool.</b> Withdraw{" "}
          {fmtNum(old.underlying0, 2)} USDC and {fmtNum(old.underlying1, 4)} WETH, then deposit them here.
        </p>
        <button type="button" className="btn btn-secondary" disabled={busy} aria-busy={busy}
          onClick={() => void lp.remove({ shares: old.sharesWei, valueUsdc: old.valueUsdc, amount0: old.underlying0, amount1: old.underlying1 })}>
          {busy ? "Confirming…" : "Withdraw from previous pool"}
        </button>
      </section>
    </>
  );
}
