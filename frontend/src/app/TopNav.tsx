import type { MouseEvent } from "react";
import { Link } from "react-router-dom";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { motion } from "framer-motion";
import { CHAIN_NAME } from "@/config/contracts";
import { Mark } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Icon, type IconName } from "@/components/ui/Icon";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { MOD } from "@/lib/platform";

export type Tab = "dashboard" | "trade" | "pool" | "launch" | "analytics";

/** Each section is a real link (/app?tab=…), so Cmd/Ctrl-click and middle-click open it in a new
 *  tab. A plain click still goes through setTab, which also scrolls back to the top. */
const tabHref = (t: Tab) => ({ search: t === "dashboard" ? "" : `?tab=${t}` });
const plainClick = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

export const TABS: { id: Tab; label: string; icon: IconName }[] = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard" },
  { id: "trade", label: "Trade", icon: "swap" },
  { id: "pool", label: "Pool", icon: "pool" },
  { id: "launch", label: "Launch", icon: "spark" },
  { id: "analytics", label: "Analytics", icon: "analytics" },
];

/**
 * Top bar. What it carries depends on the room it has, so nothing is ever pushed off-screen:
 *   phones (<640)      logo · network chip · theme · wallet; the tabs move to the bottom bar (BottomNav)
 *   tablets (640-1023) icon tabs
 *   1024+              labelled tabs
 *   1280+              command-menu trigger and chain chip
 * The wallet button is never allowed to shrink or wrap: it is the one control every screen needs.
 */
export function TopNav({ tab, setTab, openMenu }: { tab: Tab; setTab: (t: Tab) => void; openMenu: () => void }) {
  const mobile = useIsMobile();
  return (
    <header
      className="sticky top-0 z-50 flex items-center gap-2 sm:gap-4 lg:gap-6 px-3 sm:px-6"
      style={{
        height: 64,
        borderBottom: "1px solid var(--nav-border)",
        // phones: solid, like the bottom bar (content showed through the translucent bar while scrolling)
        background: mobile ? "var(--bottom-nav-bg)" : "var(--nav-bg)",
        backdropFilter: mobile ? undefined : "blur(12px)",
      }}
    >
      <Link to="/" className="shrink-0 rounded-xl" aria-label="Poincaré home">
        <div className="flex items-center gap-2.5">
          <Mark size={30} decorative />
          {/* the wordmark as the landing page and docs set it */}
          <span className="hidden lg:block" style={{ fontWeight: 600, fontSize: 18, letterSpacing: "-0.03em", color: "var(--lx-ink)" }}>
            Poincaré
          </span>
        </div>
      </Link>

      {/* phones: the network the app signs on, as the chip desktop shows at 1280+. Not the section
          name: the bottom bar already says where you are. */}
      {mobile && (
        <div className="min-w-0 flex items-center gap-1.5 rounded-full px-2.5"
          style={{ minHeight: 30, fontSize: 12, fontWeight: 600, color: "var(--text-2)", background: "var(--surface)", border: "1px solid var(--nav-border)" }}>
          <span aria-hidden="true" className="shrink-0" style={{ width: 7, height: 7, borderRadius: 99, background: "var(--up)" }} />
          <span className="truncate">{CHAIN_NAME}</span>
        </div>
      )}

      {!mobile && (
        <nav aria-label="App sections" className="shrink-0">
          {/* no tray: the active section is a lavender-tint pill, as in the docs' top bar */}
          <ul className="flex gap-1">
            {TABS.map((t, i) => {
              const active = t.id === tab;
              return (
                <li key={t.id}>
                  <Link
                    to={tabHref(t.id)}
                    onClick={(e) => { if (plainClick(e)) { e.preventDefault(); setTab(t.id); } }}
                    aria-current={active ? "page" : undefined}
                    aria-label={t.label}
                    aria-keyshortcuts={String(i + 1)}
                    title={`${t.label} (${i + 1})`}
                    className="nav-tab relative flex items-center gap-2 rounded-full px-3 lg:px-3.5"
                    style={{ minHeight: 38, fontSize: 14, fontWeight: 550, letterSpacing: "-0.01em", color: active ? "var(--lx-ink)" : "var(--text-3)" }}
                  >
                    {active && (
                      <motion.span
                        layoutId="nav-pill"
                        className="absolute inset-0 rounded-full"
                        style={{ background: "var(--lav-soft)" }}
                        transition={{ type: "spring", stiffness: 420, damping: 34 }}
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2">
                      <Icon name={t.icon} size={16} aria-hidden="true" />
                      <span className="hidden lg:block" aria-hidden="true">{t.label}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      <div className="ml-auto flex items-center gap-2 sm:gap-3 min-w-0">
        <div
          className="hidden xl:flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap"
          style={{ color: "var(--text-3)", background: "var(--surface)", border: "1px solid var(--nav-border)" }}
        >
          <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 99, background: "var(--lav)" }} />
          {CHAIN_NAME}
        </div>
        {/* Wrapped: .btn sets its own display, which would override a `hidden` utility on the button itself. */}
        <div className="hidden xl:block">
          {/* the command menu's trigger doubles as its shortcut hint */}
          <button type="button" onClick={openMenu} aria-label="Open command menu" aria-keyshortcuts="Control+K Meta+K"
            className="btn btn-secondary btn-sm" style={{ gap: 6, color: "var(--text-3)", boxShadow: "none" }}>
            <Icon name="target" size={14} aria-hidden="true" />
            Commands <kbd className="kbd">{MOD} K</kbd>
          </button>
        </div>
        <ThemeToggle />
        <div className="shrink-0 whitespace-nowrap">
          <ConnectButton label={mobile ? "Connect" : "Connect wallet"} showBalance={false} accountStatus="avatar" chainStatus={mobile ? "none" : "icon"} />
        </div>
      </div>
    </header>
  );
}

/** Phones: the sections as a thumb-reach tab bar, fixed above the home indicator. */
export function BottomNav({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  return (
    <nav aria-label="App sections" className="bottom-nav">
      <ul className="grid" style={{ gridTemplateColumns: `repeat(${TABS.length}, minmax(0, 1fr))` }}>
        {TABS.map((t) => {
          const active = t.id === tab;
          return (
            <li key={t.id}>
              <Link
                to={tabHref(t.id)}
                onClick={(e) => { if (plainClick(e)) { e.preventDefault(); setTab(t.id); } }}
                aria-current={active ? "page" : undefined}
                className="bottom-nav-item"
              >
                <span className="bottom-nav-icon">
                  {active && (
                    <motion.span
                      layoutId="bottom-nav-pill"
                      className="absolute inset-0 rounded-full"
                      style={{ background: "var(--lav-soft)" }}
                      transition={{ type: "spring", stiffness: 420, damping: 34 }}
                    />
                  )}
                  <Icon name={t.icon} size={20} aria-hidden="true" className="relative" />
                </span>
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
