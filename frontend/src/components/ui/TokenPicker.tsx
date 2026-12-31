import { useState } from "react";
import type { Address } from "viem";
import { Sheet } from "@/components/ui/Sheet";
import { Skel } from "@/components/ui/Skeleton";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { useLaunchPools } from "@/hooks/useLaunchPools";
import { sameAddress } from "@/lib/launch";
import { shorten } from "@/lib/format";
import { CONTRACTS } from "@/config/contracts";

/** What Swap trades: WETH in the main pool, or a launched token with what it is paired with. */
export type TradePair = { token: Address; quote: Address } | null;

/** Pick what to trade. Only listed tokens whose pool holds liquidity are offered. */
export function TokenPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (pair: TradePair) => void }) {
  return (
    <Sheet open={open} title="Choose a token" closeLabel="Close" onClose={onClose}>
      <Tokens onPick={(p) => { onPick(p); onClose(); }} />
    </Sheet>
  );
}

function Tokens({ onPick }: { onPick: (pair: TradePair) => void }) {
  const { pools, tokens, loading, error } = useLaunchPools();
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const hit = (symbol: string, address: string) => !q || symbol.toLowerCase().includes(q) || address.toLowerCase() === q;
  const launched = pools.filter((p) => p.rToken > 0n && tokens.some((t) => sameAddress(t.address, p.token.address)) && hit(p.token.symbol, p.token.address));
  const weth = hit("WETH", CONTRACTS.weth);

  return (
    <div style={{ padding: "0 14px 18px" }}>
      <input type="search" name="token-search" value={query} onChange={(e) => setQuery(e.target.value)} className="field w-full" placeholder="Name or address" aria-label="Search by name or address"
        autoComplete="off" spellCheck={false} style={{ padding: "11px 14px", fontSize: 16 }} />
      {weth && <ul className="mt-2"><TokenRow symbol="WETH" address={CONTRACTS.weth} pairedWith="USDC" onClick={() => onPick(null)} /></ul>}
      {launched.length > 0 && (
        <>
          <h3 style={{ fontSize: 13, fontWeight: 650, color: "var(--text-3)", margin: "12px 8px 4px" }}>Launched here</h3>
          <ul>
            {launched.map((p) => (
              <TokenRow key={p.hook} symbol={p.token.symbol} address={p.token.address} pairedWith={p.quote.symbol} onClick={() => onPick({ token: p.token.address, quote: p.quote.address })} />
            ))}
          </ul>
        </>
      )}
      {loading && <div className="flex flex-col gap-3 px-2 py-3"><Skel /><Skel /></div>}
      {error && <p className="px-2 py-3" style={{ fontSize: 14, color: "var(--text-2)" }}>Could not read the launched tokens. They reload on their own.</p>}
      {!loading && !error && !weth && launched.length === 0 && (
        <p className="px-2 py-3" style={{ fontSize: 14, lineHeight: 1.5, color: "var(--text-2)" }}>No listed token matches. Only tokens listed on Poincaré can be traded here.</p>
      )}
    </div>
  );
}

function TokenRow({ symbol, address, pairedWith, onClick }: { symbol: string; address: string; pairedWith: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="w-full flex items-center gap-3 text-left launch-row" style={{ minHeight: 56, padding: "8px", borderRadius: 12 }}>
        <TokenIcon sym={symbol} address={address} size={34} />
        <span className="flex-1 min-w-0">
          <span className="block truncate" style={{ fontSize: 15, fontWeight: 650, color: "var(--text)" }}>{symbol}</span>
          <span className="block truncate" translate="no" style={{ fontSize: 13, color: "var(--text-3)" }}>{shorten(address)}</span>
        </span>
        <span style={{ fontSize: 13, color: "var(--text-2)" }}>with {pairedWith}</span>
      </button>
    </li>
  );
}
