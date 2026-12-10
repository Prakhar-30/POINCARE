import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "@/components/ui/Icon";
import { SECURITY_PATH, STATUS_BAR_KEY, STATUS_BAR_LINK, STATUS_BAR_LINK_SHORT, STATUS_BAR_PARTS, STATUS_BAR_SHORT } from "@/config/security";

// sessionStorage, not localStorage: a dismissal should last this visit only, so the bar returns in
// a new session. The key carries a fingerprint of the text, so new wording shows again at once.
// Storage can throw (private mode, blocked site data); the bar then simply stays visible.
function readDismissed(): boolean {
  try { return window.sessionStorage.getItem(STATUS_BAR_KEY) === "1"; } catch { return false; }
}
function writeDismissed() {
  try { window.sessionStorage.setItem(STATUS_BAR_KEY, "1"); } catch { /* stays dismissed until reload */ }
}

/** One static line on the app tabs where people trade or hold liquidity. Read synchronously on
 *  first render, so it never pops in after paint. */
export function SecurityStatusBar() {
  const [dismissed, setDismissed] = useState(readDismissed);
  if (dismissed) return null;

  return (
    <section aria-label="Security status" className="security-bar">
      <div className="mx-auto flex items-center gap-2 px-4 sm:px-6" style={{ maxWidth: 1600 }}>
        <Icon name="shield" size={16} aria-hidden="true" className="shrink-0 security-bar-icon" />
        {/* phones: one line, the full wording is one tap away */}
        <p className="sm:hidden flex-1 min-w-0" style={{ margin: 0 }}>
          <span className="whitespace-nowrap">{STATUS_BAR_SHORT}</span>
          <span aria-hidden="true" className="security-bar-sep"> · </span>
          <Link to={SECURITY_PATH} className="security-bar-link whitespace-nowrap" aria-label={STATUS_BAR_LINK}>
            {STATUS_BAR_LINK_SHORT}
            <Icon name="arrowRight" size={14} aria-hidden="true" />
          </Link>
        </p>
        <p className="hidden sm:block flex-1 min-w-0" style={{ margin: 0 }}>
          {/* each part stays whole; the line may break only at the separators */}
          {STATUS_BAR_PARTS.map((part) => (
            <Fragment key={part}>
              <span className="whitespace-nowrap">{part}</span>
              <span aria-hidden="true" className="security-bar-sep"> · </span>
            </Fragment>
          ))}
          <Link to={SECURITY_PATH} className="security-bar-link whitespace-nowrap">
            {STATUS_BAR_LINK}
            <Icon name="arrowRight" size={14} aria-hidden="true" />
          </Link>
        </p>
        <button type="button" className="security-bar-close" aria-label="Dismiss security notice"
          onClick={() => { writeDismissed(); setDismissed(true); }}>
          <Icon name="close" size={16} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
