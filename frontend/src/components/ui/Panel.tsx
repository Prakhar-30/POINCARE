import type { CSSProperties, ReactNode } from "react";

/** One header for every panel, so titles, controls and dividers line up. */
export function PanelHead({ id, title, children, style }: { id: string; title: ReactNode; children?: ReactNode; style?: CSSProperties }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-3" style={{ minHeight: 54, borderBottom: "1px solid var(--divider)", ...style }}>
      <h2 id={id} className="font-display flex items-center gap-2.5" style={{ fontSize: 15, fontWeight: 650, color: "var(--text)" }}>{title}</h2>
      {children}
    </div>
  );
}

/** Small source badge. Live, historical and app-usage figures must never read alike. */
const TAGS = {
  live: { label: "Live", color: "var(--up-ink)", bg: "var(--green-bg)", dot: "var(--up)" },
  backtest: { label: "Backtest", color: "var(--lav-ink)", bg: "var(--lav-soft)", dot: "var(--lav)" },
  usage: { label: "Usage", color: "var(--text-3)", bg: "var(--surface-2)", dot: "var(--faint)" },
  preview: { label: "What-if", color: "var(--honey-ink)", bg: "var(--warn-bg)", dot: "var(--honey)" },
} as const;
export type SourceKind = keyof typeof TAGS;

export function SourceTag({ kind }: { kind: SourceKind }) {
  const t = TAGS[kind];
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5" style={{ fontSize: 12, fontWeight: 600, color: t.color, background: t.bg, fontFamily: "var(--font-sans)" }}>
      <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 3, background: t.dot }} />
      {t.label}
    </span>
  );
}

/** Compact segmented control for panel headers. */
export function Seg<T extends string>({ value, options, onChange, label, className }: { value: T; options: readonly { id: T; label: ReactNode }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div className={`seg seg-sm${className ? ` ${className}` : ""}`} role="group" aria-label={label} style={{ padding: 2 }}>
      {options.map((o) => (
        <button key={o.id} type="button" className="seg-item" style={{ whiteSpace: "nowrap" }} aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
