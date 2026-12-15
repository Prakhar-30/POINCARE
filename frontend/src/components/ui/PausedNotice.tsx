/** Above a confirm button while the pool is paused: what stopped, and that exits still work. */
export function PausedNotice({ what }: { what: "Swaps" | "Deposits" }) {
  return (
    <p role="status" className="rounded-lg" style={{ margin: "0 0 8px", padding: "8px 10px", fontSize: 12, lineHeight: 1.45, color: "var(--text-2)", background: "var(--warn-bg)", border: "1px solid var(--warn-border)" }}>
      <b style={{ color: "var(--warn-label)" }}>{what} are paused</b> while an issue is checked. Withdrawing liquidity still works.
    </p>
  );
}
