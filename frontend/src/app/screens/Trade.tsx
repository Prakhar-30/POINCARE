import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAccount } from "wagmi";
import { usePoolState } from "@/hooks/usePoolState";
import { useBalances } from "@/hooks/useBalances";
import { useParam } from "@/hooks/useParam";
import { DcaOrders } from "@/components/ui/DcaOrders";
import { DcaTicket, type DcaPrefill } from "@/components/ui/DcaTicket";
import { MarketView, type MarketPanel } from "@/components/ui/MarketView";
import { Icon } from "@/components/ui/Icon";
import { SwapTicket } from "@/components/ui/SwapTicket";
import { track } from "@/lib/telemetry";
import type { Side } from "@/lib/poincare-sdk";

/**
 * Swap: one card in the middle of the screen. "Swap now" trades at once; "Swap over time" splits it
 * into smaller buys or sells. The chart, price ladder and trades open beside it only when asked for.
 * Side, amount and view live in the URL (`?tab=trade&side=sell&amt=2`), so a link carries a trade.
 */

const AMOUNT_RE = /^\d*\.?\d*$/;

function useTradeParams() {
  const [params, setParams] = useSearchParams();
  const side: Side = params.get("side") === "sell" ? "sell" : "buy";
  const fromUrl = params.get("amt") ?? "";
  const [amt, setAmt] = useState(AMOUNT_RE.test(fromUrl) ? fromUrl : "");
  const write = (key: string, v: string) =>
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(key, v);
      else next.delete(key);
      return next;
    }, { replace: true });

  // after a pause, not per keystroke
  useEffect(() => {
    const t = setTimeout(() => write("amt", amt), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amt]);

  return { side, setSide: (v: Side) => write("side", v === "sell" ? v : ""), amt, setAmt };
}

export function Trade() {
  const s = usePoolState();
  const { isConnected } = useAccount();
  const bal = useBalances();
  const { side, setSide, amt, setAmt } = useTradeParams();
  const [mode, setMode] = useParam("mode", ["market", "dca"] as const, "market");
  const [panel, setPanel] = useParam<MarketPanel | "off">("panel", ["off", "book", "trades"], "off");
  const [prefill, setPrefill] = useState<DcaPrefill | null>(null);
  const open = panel !== "off";
  const overTime = mode === "dca";

  return (
    <div className="screen" data-wide={open || undefined}>
      <div className="screen-main">
        <section className="card" aria-label="Swap">
          <div className="tabs" role="group" aria-label="When to swap">
            <button type="button" aria-pressed={!overTime} onClick={() => setMode("market")}>Swap now</button>
            <button type="button" aria-pressed={overTime} onClick={() => setMode("dca")}>Swap over time</button>
          </div>
          {overTime ? (
            <DcaTicket key={prefill?.total ?? "plan"} s={s} side={side} onSide={setSide} payBal={side === "buy" ? bal.usdc : bal.weth}
              prefill={prefill} onCreated={() => { setPrefill(null); bal.refetch(); }} />
          ) : (
            <SwapTicket s={s} side={side} setSide={setSide} amt={amt} setAmt={setAmt}
              onOverTime={() => { setPrefill({ kind: "twap", total: Number(amt) > 0 ? amt : side === "buy" ? "1000" : "0.5" }); setMode("dca"); }} />
          )}
        </section>
        {overTime && isConnected && (
          <section className="card overflow-hidden" aria-labelledby="plans-title">
            <h2 id="plans-title" className="card-title">Your plans</h2>
            <DcaOrders maxHeight={420} />
          </section>
        )}
        <button type="button" className="quiet-toggle" aria-expanded={open}
          onClick={() => { if (!open) track("market_view_opened"); setPanel(open ? "off" : "book"); }}>
          <Icon name="chart" size={15} aria-hidden="true" /> {open ? "Hide chart and trades" : "Show chart and trades"}
        </button>
      </div>
      {open && <MarketView s={s} panel={panel} setPanel={setPanel} onPick={(sd, pay) => { setMode("market"); setSide(sd); setAmt(String(Math.floor(pay * 1e4) / 1e4)); }} />}
    </div>
  );
}
