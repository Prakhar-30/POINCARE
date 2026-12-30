import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Icon } from "@/components/ui/Icon";
import { CHAIN_NAME, CONTRACTS, EXPLORER } from "@/config/contracts";
import { X_PROFILE } from "@/config/links";
import { SECURITY_PATH } from "@/config/security";

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1">
    {children} <Icon name="external" size={12} aria-hidden="true" /><span className="sr-only">(opens in a new tab)</span>
  </a>
);

export function AppFooter() {
  return (
    <footer className="app-footer">
      <span>Poincaré on {CHAIN_NAME}</span>
      <nav aria-label="Links">
        <Link to="/docs" className="link-quiet">Docs</Link>
        <Link to={SECURITY_PATH} className="link-quiet">Security</Link>
        {CONTRACTS.hook && <Out href={`${EXPLORER}/address/${CONTRACTS.hook}`}>Contract</Out>}
        <Out href={X_PROFILE}>X</Out>
      </nav>
    </footer>
  );
}
