import { useEffect, useId, useRef, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Icon } from "@/components/ui/Icon";
import { useNetwork } from "@/hooks/useNetwork";
import { CHAIN_NAME } from "@/config/contracts";
import { useIsMobile } from "@/hooks/useMediaQuery";

export type ReviewRow = { label: string; value: ReactNode; tone?: "good" | "warn" | "bad" };

/**
 * The last look before the wallet opens: what goes in, what comes out, and every cost, in one
 * place. The wallet's own preview is unreliable on this chain, so this is the summary a trader
 * or LP can trust. A bottom sheet on phones (thumb reach), a centred dialog elsewhere.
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
  const mobile = useIsMobile();
  const { elsewhere } = useNetwork();
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  // Held in a ref so a parent re-render (a new quote every block) does not re-run the focus effect.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Focus moves in on open and back to the button that opened it on close; Esc closes.
  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("keydown", onKey);
      returnFocus.current?.focus?.();
    };
  }, [open]);

  const ink = (tone?: ReviewRow["tone"]) =>
    tone === "good" ? "var(--up-ink)" : tone === "warn" ? "var(--honey-ink)" : tone === "bad" ? "var(--down-ink)" : "var(--text)";

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className={`fixed inset-0 z-[85] flex justify-center ${mobile ? "items-end" : "items-center px-5"}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          style={{ background: "var(--scrim)", backdropFilter: "blur(4px)", overscrollBehavior: "contain" }}
          onClick={onClose}
        >
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={mobile ? { y: "100%" } : { opacity: 0, y: 16, scale: 0.97 }}
            animate={mobile ? { y: 0 } : { opacity: 1, y: 0, scale: 1 }}
            exit={mobile ? { y: "100%" } : { opacity: 0, y: 16, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 360, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: mobile ? "100%" : 420, maxWidth: "100%", maxHeight: "92dvh", overflowY: "auto",
              background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "var(--shadow-lg)", outline: "none",
              borderRadius: mobile ? "22px 22px 0 0" : 22,
              paddingBottom: mobile ? "env(safe-area-inset-bottom)" : undefined,
            }}
          >
            {mobile && <div aria-hidden="true" className="mx-auto" style={{ width: 36, height: 4, borderRadius: 99, background: "var(--border-strong)", marginTop: 8 }} />}
            <div className="flex items-center justify-between px-5" style={{ paddingTop: mobile ? 10 : 16, paddingBottom: 12 }}>
              <h2 id={titleId} className="font-display" style={{ fontSize: 17, fontWeight: 650, color: "var(--text)" }}>{title}</h2>
              <button type="button" onClick={onClose} className="icon-btn icon-btn-plain" aria-label="Close review">
                <Icon name="close" size={16} aria-hidden="true" />
              </button>
            </div>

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
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
