import { Link } from "react-router-dom";
import type { Tab } from "@/app/TopNav";
import { CHAIN_NAME } from "@/config/contracts";
import { X_PROFILE } from "@/config/links";
import { Icon } from "./Icon";

export const NOT_LIVE = `Poincaré is not live on ${CHAIN_NAME} yet`;

/** What a visitor sees until the contracts are deployed (`IS_LIVE` in config/contracts.ts): what each
 *  screen will do, and where the opening is announced. No chain reads, nothing to sign. */
const SCREENS: Record<Exclude<Tab, "launch">, { title: string; text: string }> = {
  dashboard: { title: NOT_LIVE, text: "Your balance and activity will show here once the pool opens." },
  trade: { title: "Swaps are not open yet", text: `Once the pool opens on ${CHAIN_NAME}, you can trade WETH and USDC here, all at once or a little at a time.` },
  pool: { title: "Deposits are not open yet", text: `Once the pool opens on ${CHAIN_NAME}, you can deposit WETH and USDC here and earn a fee on every swap.` },
  analytics: { title: "No figures yet", text: `Trading volume and what depositors earned will show here from the first swap on ${CHAIN_NAME}.` },
};

export function NotLiveYet({ tab }: { tab: keyof typeof SCREENS }) {
  const { title, text } = SCREENS[tab];
  return (
    <div className="screen">
      <div className="screen-main">
        <header className="screen-head">
          <h2>{title}</h2>
          <p>{text}</p>
        </header>
        <OpeningNews className="card" />
      </div>
    </div>
  );
}

/** Where the opening is announced. A pool that is not open yet is what impostors copy, so it says so. */
export function OpeningNews({ className, title }: { className: string; title?: string }) {
  return (
    <section aria-label="Opening" className={`opening-news ${className}`}>
      {title && <h2>{title}</h2>}
      <p>We will announce the opening on X. Until then, don't send funds to anyone who says Poincaré is open on {CHAIN_NAME}.</p>
      <div className="flex flex-wrap gap-2">
        <a href={X_PROFILE} target="_blank" rel="noreferrer" className="btn btn-primary btn-sm">
          Follow on X <Icon name="external" size={13} aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
        </a>
        <Link to="/docs" className="btn btn-secondary btn-sm">Read how it works</Link>
      </div>
    </section>
  );
}
