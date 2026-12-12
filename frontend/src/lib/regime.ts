/** The pool's state as a trader or LP meets it, read from the live per-side spreads.
 *
 *  The hook's trend flag can stay set while neither side pays anything, so naming the state from
 *  the flag alone put "Up-trend" beside "Buy side: Free". Every page that names the state uses this,
 *  so the name always agrees with the spreads printed next to it. */
export function liveRegimeOf(spreadBuy: number, spreadSell: number) {
  if (spreadBuy > 0) return { kind: "up" as const, label: "Up-trend", ink: "var(--up-ink)", bg: "rgba(107,184,154,.15)" };
  if (spreadSell > 0) return { kind: "down" as const, label: "Down-trend", ink: "var(--down-ink)", bg: "rgba(229,140,160,.15)" };
  return { kind: "none" as const, label: "No spread", ink: "var(--lav-ink)", bg: "rgba(142,136,216,.15)" };
}

/** The volume figure a stats row shows: the last 24 hours when there were trades in them, otherwise
 *  all-time. Most of this pool's history is a replay stamped with its historical dates, so a quiet
 *  day printed "24h volume: $0" and made a working pool look abandoned. */
export function volumeStatOf(totals: { volume_24h: number; volume_usdc: number } | undefined) {
  if (!totals) return null;
  return totals.volume_24h > 0
    ? { label: "24h volume", value: totals.volume_24h }
    : { label: "Volume, all time", value: totals.volume_usdc };
}
