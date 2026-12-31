import { useEffect, useId, useRef, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Icon } from "@/components/ui/Icon";
import { useIsMobile } from "@/hooks/useMediaQuery";

/** A titled dialog: a bottom sheet on phones (thumb reach), centred elsewhere. */
export function Sheet({ open, title, closeLabel, onClose, children }: { open: boolean; title: string; closeLabel: string; onClose: () => void; children: ReactNode }) {
  const mobile = useIsMobile();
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
              <button type="button" onClick={onClose} className="icon-btn icon-btn-plain" aria-label={closeLabel}>
                <Icon name="close" size={16} aria-hidden="true" />
              </button>
            </div>

            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
