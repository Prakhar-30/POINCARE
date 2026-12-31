import { fmtPct } from "@/lib/format";

/** A price change; its direction is also a mark and a word, never colour alone. */
export function Change({ value }: { value: number | undefined }) {
  if (value === undefined) return <span style={{ color: "var(--text-3)" }}>—</span>;
  const flat = Math.abs(value) < 0.00005;
  const up = value > 0;
  return (
    <span className="tabular-nums" style={{ fontWeight: 650, color: flat ? "var(--text-3)" : up ? "var(--up-ink)" : "var(--down-ink)" }}>
      {!flat && <><span aria-hidden="true">{up ? "▲ " : "▼ "}</span><span className="sr-only">{up ? "Up " : "Down "}</span></>}
      {fmtPct(Math.abs(value))}
    </span>
  );
}
