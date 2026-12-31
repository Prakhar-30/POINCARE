import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { isAddress } from "viem";
import { useAccount } from "wagmi";
import { usePoolState } from "@/hooks/usePoolState";
import { useBalances } from "@/hooks/useBalances";
import { useParam, useUrlParams } from "@/hooks/useParam";
import { DcaOrders } from "@/components/ui/DcaOrders";
import { DcaTicket, type DcaPrefill } from "@/components/ui/DcaTicket";
import { MarketView, type MarketPanel } from "@/components/ui/MarketView";
import { Icon } from "@/components/ui/Icon";
import { tokenPath } from "@/lib/launch";
import { LaunchSwap } from "@/components/ui/LaunchSwapTicket";
import { SwapTicket } from "@/components/ui/SwapTicket";
import { TokenPicker, type TradePair } from "@/components/ui/TokenPicker";
import { CONTRACTS, hasLaunchFactory } from "@/config/contracts";
import { track } from "@/lib/telemetry";
import type { Side } from "@/lib/poincare-sdk";

/**
 * Swap: one card in the middle of the screen. "Swap now" trades at once; "Swap over time" splits it
 * into smaller buys or sells. The chart, price ladder and trades open beside it only when asked for.
 * Side, amount and view live in the URL (`?tab=trade&side=sell&amt=2`), so a link carries a trade.
 * A launched token is traded in the same card (`&token=0x…&quote=0x…`), against its own pool.
 */

const AMOUNT_RE = /^\d*\.?\d*$/;

function useTradeParams() {
  const [params, write] = useUrlParams();
  const side: Side = params.get("side") === "sell" ? "sell" : "buy";
  const fromUrl = params.get("amt") ?? "";
  const [amt, setAmt] = useState(AMOUNT_RE.test(fromUrl) ? fromUrl : "");

  // after a pause, not per keystroke
  useEffect(() => {
    const t = setTimeout(() => write({ amt }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amt]);

  const token = params.get("token") ?? "";
  const quote = params.get("quote") ?? CONTRACTS.weth;
  const pair: TradePair = hasLaunchFactory && isAddress(token, { strict: false }) && isAddress(quote, { strict: false }) ? { token, quote } : null;
  const setPair = (p: TradePair) => { setAmt(""); write({ token: p?.token ?? "", quote: p?.quote ?? "", side: "", amt: "", mode: "", panel: "" }); };

  return { side, setSide: (v: Side) => write({ side: v === "sell" ? v : "" }), amt, setAmt, pair, setPair };
}

export function Trade() {
  const s = usePoolState();
  const { isConnected } = useAccount();
  const bal = useBalances();
  const { side, setSide, amt, setAmt, pair, setPair } = useTradeParams();
  const [picking, setPicking] = useState(false);
  const pickToken = () => setPicking(true);
  const picker = <TokenPicker open={picking} onClose={() => setPicking(false)} onPick={setPair} />;
  const [mode, setMode] = useParam("mode", ["market", "dca"] as const, "market");
  const [panel, setPanel] = useParam<MarketPanel | "off">("panel", ["off", "book", "trades"], "off");
  const [prefill, setPrefill] = useState<DcaPrefill | null>(null);
  const open = panel !== "off";
  const overTime = mode === "dca";

  if (pair) {
    return (
      <div className="screen"><div className="screen-main">
        <section className="card" aria-label="Swap">
          <LaunchSwap key={pair.token + pair.quote} pair={pair} side={side} setSide={setSide} amt={amt} setAmt={setAmt} onToken={pickToken} />
        </section>
        {picker}
        <Link className="quiet-toggle" to={tokenPath({ token: { address: pair.token }, quote: { address: pair.quote } })}><Icon name="chart" size={15} aria-hidden="true" /> Chart and pool details</Link>
      </div></div>
    );
  }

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
            <SwapTicket s={s} side={side} setSide={setSide} amt={amt} setAmt={setAmt} onToken={hasLaunchFactory ? pickToken : undefined}
              onOverTime={() => { setPrefill({ kind: "twap", total: Number(amt) > 0 ? amt : side === "buy" ? "1000" : "0.5" }); setMode("dca"); }} />
          )}
        </section>
        {overTime && isConnected && (
          <section className="card overflow-hidden" aria-labelledby="plans-title">
            <h2 id="plans-title" className="card-title">Your plans</h2>
            <DcaOrders maxHeight={420} />
          </section>
        )}
        {picker}
        <button type="button" className="quiet-toggle" aria-expanded={open}
          onClick={() => { if (!open) track("market_view_opened"); setPanel(open ? "off" : "book"); }}>
          <Icon name="chart" size={15} aria-hidden="true" /> {open ? "Hide chart and trades" : "Show chart and trades"}
        </button>
      </div>
      {open && <MarketView s={s} panel={panel} setPanel={setPanel} onPick={(sd, pay) => { setMode("market"); setSide(sd); setAmt(String(Math.floor(pay * 1e4) / 1e4)); }} />}
    </div>
  );
}
