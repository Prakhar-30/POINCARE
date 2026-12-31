import { useChainOffline } from "@/hooks/useChainHealth";
import { CHAIN_NAME, IS_LIVE } from "@/config/contracts";
import { Icon } from "@/components/ui/Icon";

export const NO_CHAIN = `Can't reach ${CHAIN_NAME} right now. Your funds are safe; this page will update by itself.`;

/** Said once for the whole app: while the chain cannot be read, no figure below can be trusted. */
export function OfflineBanner() {
  if (!useChainOffline() || !IS_LIVE) return null;
  return (
    <p role="status" className="flex items-center justify-center gap-2 px-4 py-2.5 text-center"
      style={{ margin: 0, background: "color-mix(in srgb, var(--honey) 16%, var(--surface))", borderBottom: "1px solid var(--honey)", fontSize: 13, fontWeight: 600, color: "var(--text-2)" }}>
      <Icon name="wave" size={15} aria-hidden="true" />{NO_CHAIN}
    </p>
  );
}

/** What to show where a figure is not known yet. */
export function Unread() {
  return <p className="empty-line">{useChainOffline() ? NO_CHAIN : "Loading…"}</p>;
}
