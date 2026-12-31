import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Icon, type IconName } from "@/components/ui/Icon";
import { EXPLORER } from "@/config/contracts";
import { humanizeError } from "@/lib/errors";
import { UnconfirmedTx } from "@/lib/gas";

type ToastKind = "success" | "error" | "info";
type Toast = { id: number; kind: ToastKind; title: string; message?: string; href?: string };

type ToastApi = {
  success: (title: string, message?: string, href?: string) => void;
  error: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
  /** A failed transaction, or one that may still go through, which is not called a failure. */
  failed: (title: string, e: unknown) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within <ToastProvider>");
  return ctx;
}

const META: Record<ToastKind, { icon: IconName; color: string; bg: string; border: string }> = {
  success: { icon: "check", color: "var(--green-label)", bg: "var(--green-bg)", border: "var(--green-border)" },
  error: { icon: "shield", color: "var(--down-ink)", bg: "var(--warn-bg)", border: "var(--warn-border)" },
  info: { icon: "spark", color: "var(--lav-ink)", bg: "var(--lav-soft)", border: "var(--nav-border)" },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const push = useCallback(
    (kind: ToastKind, title: string, message?: string, href?: string) => {
      const id = ++idRef.current;
      setToasts((t) => [...t, { id, kind, title, message, href }]);
      window.setTimeout(() => dismiss(id), kind === "error" ? 8000 : 5500);
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (title, message, href) => push("success", title, message, href),
      error: (title, message) => push("error", title, message),
      info: (title, message) => push("info", title, message),
      failed: (title, e) => (e instanceof UnconfirmedTx
        ? push("info", "Check before trying again", humanizeError(e), e.hash && `${EXPLORER}/tx/${e.hash}`)
        : push("error", title, humanizeError(e))),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="fixed z-[100] flex flex-col gap-2.5"
        role="region"
        aria-label="Notifications"
        style={{ right: 20, bottom: "calc(max(20px, env(safe-area-inset-bottom)) + var(--bottom-nav, 0px))", width: 360, maxWidth: "calc(100vw - 40px)", pointerEvents: "none" }}
      >
        <AnimatePresence initial={false}>
          {toasts.map((t) => {
            const m = META[t.kind];
            return (
              <motion.div
                key={t.id}
                layout
                role={t.kind === "error" ? "alert" : "status"}
                aria-live={t.kind === "error" ? "assertive" : "polite"}
                initial={{ opacity: 0, x: 24, scale: 0.96 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 24, scale: 0.96, transition: { duration: 0.18 } }}
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
                style={{
                  pointerEvents: "auto",
                  background: "var(--surface)",
                  border: `1px solid ${m.border}`,
                  borderRadius: 16,
                  boxShadow: "var(--shadow-lg)",
                  padding: "14px 14px",
                  display: "flex",
                  gap: 11,
                  alignItems: "flex-start",
                }}
              >
                <span
                  className="flex items-center justify-center shrink-0"
                  style={{ width: 28, height: 28, borderRadius: 9, background: m.bg, color: m.color }}
                  aria-hidden="true"
                >
                  <Icon name={m.icon} size={16} />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 650, color: "var(--text)" }}>{t.title}</div>
                  {t.message && (
                    <div style={{ fontSize: 12, color: "var(--text-3)", lineHeight: 1.5, marginTop: 2 }}>{t.message}</div>
                  )}
                  {t.href && (
                    <a
                      href={t.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 mt-2"
                      style={{ fontSize: 12, fontWeight: 600, color: m.color }}
                    >
                      View on explorer <Icon name="external" size={12} aria-hidden="true" />
                    </a>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => dismiss(t.id)}
                  className="icon-btn icon-btn-plain shrink-0"
                  style={{ marginTop: -4, marginRight: -4 }}
                  aria-label="Dismiss notification"
                >
                  <Icon name="close" size={15} aria-hidden="true" />
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
