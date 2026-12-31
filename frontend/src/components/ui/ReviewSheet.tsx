import type { ReactNode } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { useNetwork } from "@/hooks/useNetwork";
import { CHAIN_NAME } from "@/config/contracts";

export type ReviewRow = { label: string; value: ReactNode; tone?: "good" | "warn" | "bad" };

/**
 * The last look before the wallet opens: what goes in, what comes out, and every cost, in one
 * place. The wallet's own preview is unreliable on this chain, so this is the summary a trader
 * or LP can trust.
 *
 * Callers freeze the values while it is open (`useFrozen`), so Confirm sends exactly what was read;
 * if the pool has moved past the limit by then, the transaction is not sent.
 */
export function ReviewSheet({
  open, title, legs, rows, note, confirmLabel, confirmClass = "btn-primary", confirmDisabled, onConfirm, onClose,
}: {
  open: boolean;
  title: string;
  /** The headline amounts, e.g. You pay / You receive. */
  legs: { label: string; amount: ReactNode; sub?: ReactNode }[];
  rows: ReviewRow[];
  note?: ReactNode;
  confirmLabel: string;
  confirmClass?: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { elsewhere } = useNetwork();
  const ink = (tone?: ReviewRow["tone"]) =>
    tone === "good" ? "var(--up-ink)" : tone === "warn" ? "var(--honey-ink)" : tone === "bad" ? "var(--down-ink)" : "var(--text)";

  return (
    <Sheet open={open} title={title} closeLabel="Close review" onClose={onClose}>
      <div className="px-5 flex flex-col" style={{ gap: 8 }}>
        {legs.map((l) => (
          <div key={l.label} className="rounded-xl" style={{ padding: "12px 14px", background: "var(--surface-2)", border: "1px solid var(--border)" }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)" }}>{l.label}</div>
            <div className="font-display" style={{ fontSize: 22, fontWeight: 650, color: "var(--text)", lineHeight: 1.25, overflowWrap: "anywhere" }}>{l.amount}</div>
            {l.sub && <div style={{ fontSize: 12, color: "var(--text-3)", marginTop: 1 }}>{l.sub}</div>}
          </div>
        ))}

        <dl className="flex flex-col" style={{ gap: 7, padding: "8px 2px 2px" }}>
          {rows.map((r) => (
            <div key={r.label} className="flex justify-between items-baseline gap-3" style={{ fontSize: 13 }}>
              <dt style={{ color: "var(--text-3)" }}>{r.label}</dt>
              <dd style={{ color: ink(r.tone), fontWeight: 650, textAlign: "right" }}>{r.value}</dd>
            </div>
          ))}
        </dl>

        {note && <p style={{ fontSize: 12, lineHeight: 1.5, color: "var(--text-3)", margin: "4px 2px 0" }}>{note}</p>}
        {elsewhere && <p style={{ fontSize: 13, lineHeight: 1.5, fontWeight: 600, color: "var(--honey-ink)", margin: "4px 2px 0" }}>Your wallet will first ask to switch to {CHAIN_NAME}.</p>}
      </div>

      <div className="px-5 flex flex-col" style={{ gap: 6, padding: "14px 20px 18px" }}>
        <button type="button" className={`btn btn-lg btn-block ${confirmClass}`} disabled={confirmDisabled} onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" className="btn btn-block btn-sm" onClick={onClose}
          style={{ background: "transparent", boxShadow: "none", color: "var(--text-3)", minHeight: 40 }}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}
