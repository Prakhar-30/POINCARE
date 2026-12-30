type Read = { status: "success" | "failure" };

/**
 * `structuralSharing` for useReadContracts: a read that fails keeps the value it last had. Without it
 * one dropped RPC reply turns reserves, balances and positions into zeros on screen.
 */
export function keepLastGood(old: unknown, next: unknown): unknown {
  if (!Array.isArray(old) || !Array.isArray(next) || old.length !== next.length) return next;
  return next.map((r: Read, i) => (r?.status === "failure" && (old[i] as Read)?.status === "success" ? old[i] : r));
}
