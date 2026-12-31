import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePoolState } from "@/hooks/usePoolState";
import { useWalletActivity } from "@/hooks/useBackend";
import { useBalances } from "@/hooks/useBalances";
import { useWalletRestoring } from "@/hooks/useWalletRestoring";
import { usePosition } from "@/hooks/usePosition";
import { useDcaFills, useDcaOrders } from "@/hooks/useDca";
import { useParam } from "@/hooks/useParam";
import { DcaOrders } from "@/components/ui/DcaOrders";
import { GetTokens } from "@/components/ui/GetTokens";
import { Icon, type IconName } from "@/components/ui/Icon";
import { Unread } from "@/components/ui/OfflineBanner";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxLink } from "@/components/ui/TxLink";
import { fmtBig, fmtNum, fmtPct, fmtUsd, fmtWhen } from "@/lib/format";
import { CHAIN_NAME } from "@/config/contracts";

/**
 * Home: what you have, what you can do, what you did. Signed out, it is the three things the app
 * does, each a link that works without a wallet.
 */

const ACTIONS: { to: string; icon: IconName; label: string; text: string }[] = [
  { to: "?tab=trade", icon: "swap", label: "Swap", text: "Trade WETH and USDC at the live price." },
  { to: "?tab=pool", icon: "pool", label: "Earn", text: "Deposit both tokens and earn a fee on every swap." },
  { to: "?tab=trade&mode=dca", icon: "layers", label: "Swap over time", text: "Buy or sell a little at a time, on a schedule." },
];
const goTop = () => window.scrollTo({ top: 0 });
const PAGE = 8;

export function Dashboard() {
  const me = useWalletActivity();
  const restoring = useWalletRestoring();
  return me.address || restoring ? <Account me={me} /> : <Welcome />;
}

function Welcome() {
  return (
    <div className="screen">
      <div className="screen-main">
        <header className="screen-head">
          <h2>What would you like to do?</h2>
          <p>Look around freely. You only need a wallet to trade or deposit.</p>
        </header>
        <nav className="card overflow-hidden" aria-label="Start here">
          {ACTIONS.map((a) => (
            <Link key={a.to} to={{ search: a.to }} onClick={goTop} className="choice">
              <Icon name={a.icon} size={22} aria-hidden="true" />
              <span><b>{a.label}</b>{a.text}</span>
              <Icon name="arrowRight" size={16} aria-hidden="true" />
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );
}

const HIDE_KEY = "poincare-hide-balances";
/** Remembered per browser; private windows can refuse storage, and then it is not. */
function useHiddenBalances() {
  const [hide, setHide] = useState(() => { try { return localStorage.getItem(HIDE_KEY) === "1"; } catch { return false; } });
  const toggle = () => {
    setHide(!hide);
    try { localStorage.setItem(HIDE_KEY, hide ? "0" : "1"); } catch { /* not remembered */ }
  };
  return [hide, toggle] as const;
}

function Account({ me }: { me: ReturnType<typeof useWalletActivity> }) {
  const s = usePoolState();
  const bal = useBalances();
  const pos = usePosition();
  const [hide, toggleHide] = useHiddenBalances();
  const show = (v: string) => (hide ? "••••" : v);
  const usd = (n: number) => show(fmtUsd(n, { dp: 2, compact: n >= 1e6 }));
  const total = bal.usdc + bal.weth * s.price + pos.valueUsdc;
  const known = s.known && bal.known && pos.known;
  const empty = total < 0.01;

  return (
    <div className="screen">
      <div className="screen-main">
        <header className="screen-head">
          <h2 className="flex items-center gap-1">
            Your balance
            <button type="button" className="icon-btn icon-btn-plain" onClick={toggleHide} aria-pressed={hide} aria-label={hide ? "Show balances" : "Hide balances"}>
              <Icon name={hide ? "eye-off" : "eye"} size={16} aria-hidden="true" />
            </button>
          </h2>
          <p><b className="screen-figure">{known ? usd(total) : "—"}</b></p>
        </header>
        <nav className="actions" aria-label="Actions">
          {ACTIONS.map((a) => (
            <Link key={a.to} to={{ search: a.to }} onClick={goTop} className="btn btn-secondary"><Icon name={a.icon} size={16} aria-hidden="true" />{a.label}</Link>
          ))}
        </nav>

        <section className="card overflow-hidden" aria-labelledby="assets-title">
          <h2 id="assets-title" className="card-title">What you have</h2>
          {!known ? <div style={{ padding: "0 20px 20px" }}><Unread /></div> : empty ? (
            <div className="get-tokens" style={{ padding: "0 20px 20px" }}>
              <p>Your wallet has no WETH or USDC on {CHAIN_NAME} yet.</p>
              <GetTokens className="btn btn-secondary btn-sm" />
            </div>
          ) : (
            <ul className="rows">
              <Asset icon={<TokenIcon sym="WETH" size={28} />} name="WETH" amount={show(fmtBig(bal.weth, 5))} value={usd(bal.weth * s.price)} />
              <Asset icon={<TokenIcon sym="USDC" size={28} />} name="USDC" amount={show(fmtBig(bal.usdc, 2))} value={usd(bal.usdc)} />
              {pos.sharesWei > 0n && (
                <Asset icon={<Icon name="pool" size={24} aria-hidden="true" />} name="Pool deposit"
                  amount={hide ? "••••" : `${fmtBig(pos.redeemsWeth, 4)} WETH + ${fmtBig(pos.redeemsUsdc, 2)} USDC`} value={usd(pos.valueUsdc)} />
              )}
            </ul>
          )}
        </section>
        <Activity me={me} />
      </div>
    </div>
  );
}

function Asset({ icon, name, amount, value }: { icon: ReactNode; name: string; amount: string; value: string }) {
  return (
    <li>
      <span className="row-icon">{icon}</span>
      <span><b>{name}</b><small>{amount}</small></span>
      <span><b>{value}</b></span>
    </li>
  );
}

type Entry = { key: string; ts: number; title: string; detail: string; value: string; fee: string; hash: string };
const swapEntry = (buy: boolean, weth: number, usdc: number) => ({
  title: `${buy ? "Bought" : "Sold"} ${fmtNum(weth, 4)} WETH`,
  value: `${fmtNum(usdc, 2)} USDC`,
});
const feeText = (frac: number) => (frac > 0 ? `${fmtPct(frac)} trend fee` : "No trend fee");

/** Swaps, fills of your plans and deposits, newest first, in one list. */
function Activity({ me }: { me: ReturnType<typeof useWalletActivity> }) {
  const [view, setView] = useParam("activity", ["trades", "dca"] as const, "trades");
  const [shown, setShown] = useState(PAGE);
  const plans = useDcaOrders();
  const fills = useDcaFills(plans.data).data ?? [];
  const fillTxs = new Set(fills.map((f) => f.txHash.toLowerCase())); // a fill is also a pool trade: list it once, with its plan
  const time = (ts?: string) => (ts ? Date.parse(ts) : Date.now());

  const entries: Entry[] = [
    ...me.swaps.filter((t) => !fillTxs.has(t.tx_hash.toLowerCase())).map((t) => {
      const buy = t.side === "buy_weth";
      return { key: t.tx_hash, ts: time(t.ts), hash: t.tx_hash, detail: "", fee: feeText(t.with_trend ? t.spread_frac : 0), ...swapEntry(buy, buy ? t.amount_out : t.amount_in, t.notional_usdc) };
    }),
    ...fills.map((f) => {
      const buy = f.side === "buy";
      return { key: `${f.txHash}:${f.logIndex}`, ts: f.ts, hash: f.txHash, detail: `Plan #${f.orderId} · `, fee: feeText(f.spreadBps / 10_000), ...swapEntry(buy, buy ? f.amountOut : f.amountIn, buy ? f.amountIn : f.amountOut) };
    }),
    ...me.lpEvents.map((e) => ({
      key: `lp-${e.tx_hash}`, ts: time(e.ts), hash: e.tx_hash, detail: "", fee: `${fmtNum(e.amount1, 4)} WETH + ${fmtNum(e.amount0, 2)} USDC`,
      title: e.kind === "add" ? "Deposited" : "Withdrew", value: fmtUsd(e.value_usdc || 0, { dp: 2 }),
    })),
  ].sort((a, b) => b.ts - a.ts);

  return (
    <section className="card overflow-hidden" aria-labelledby="activity-title">
      <div className="card-title flex items-center justify-between gap-3">
        <h2 id="activity-title">Activity</h2>
        {(plans.data?.length ?? 0) > 0 && (
          <span className="seg seg-sm" role="group" aria-label="Show">
            <button type="button" className="seg-item" aria-pressed={view === "trades"} onClick={() => setView("trades")}>History</button>
            <button type="button" className="seg-item" aria-pressed={view === "dca"} onClick={() => setView("dca")}>Plans</button>
          </span>
        )}
      </div>
      {view === "dca" ? <DcaOrders startLink /> : entries.length === 0 ? (
        <p className="empty-line" style={{ padding: "0 20px 20px" }}>{me.failed ? "Your history could not be loaded. Your funds are not affected." : me.loading || !me.address ? "Loading…" : "Your swaps and deposits will show here."}</p>
      ) : (
        <>
          <ul className="rows">
            {entries.slice(0, shown).map((e) => (
              <li key={e.key}>
                <span><b>{e.title}</b><small>{e.detail}{fmtWhen(e.ts)}</small></span>
                <span><b>{e.value}</b><small>{e.fee}</small></span>
                <TxLink hash={e.hash} />
              </li>
            ))}
          </ul>
          {entries.length > shown && <button type="button" className="rows-more" onClick={() => setShown(shown + 25)}>Show more</button>}
        </>
      )}
    </section>
  );
}
