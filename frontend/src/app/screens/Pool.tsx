import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { usePoolState } from "@/hooks/usePoolState";
import { usePosition } from "@/hooks/usePosition";
import { useBalances } from "@/hooks/useBalances";
import { useLiquidity } from "@/hooks/useLiquidity";
import { useFaucet } from "@/hooks/useSwap";
import { usePoolTotals, useWalletActivity } from "@/hooks/useBackend";
import { useDetectorConfig } from "@/hooks/useDetectorConfig";
import { useParam } from "@/hooks/useParam";
import { useBox, useFillHeight } from "@/hooks/useViewportFit";
import { fmtNum, fmtUsd, fmtPct, shorten } from "@/lib/format";
import { CONTRACTS, EXPLORER } from "@/config/contracts";
import { Icon } from "@/components/ui/Icon";
import { liveRegimeOf, volumeStatOf } from "@/lib/regime";
import { Skel } from "@/components/ui/Skeleton";
import { LiquidityDepth, DepthLegend } from "@/components/ui/LiquidityDepth";
import { PanelHead, SourceTag, Seg } from "@/components/ui/Panel";
import { TokenIcon } from "@/components/ui/TokenIcon";
import { TxSteps } from "@/components/ui/TxSteps";
import { ReviewSheet } from "@/components/ui/ReviewSheet";
import { LpEarnings } from "@/components/ui/LpEarnings";
import { PausedNotice } from "@/components/ui/PausedNotice";
import { MigrateNotice } from "@/components/ui/MigrateNotice";
import { track } from "@/lib/telemetry";
import { useAccount } from "wagmi";
import { ConnectCta } from "@/components/ui/ConnectCta";
import { InlineSecurityNotice } from "@/components/ui/InlineSecurityNotice";
import { useIsMobile, useIsNarrow } from "@/hooks/useMediaQuery";

/**
 * The Pool screen as an exchange "earn" terminal, built the way the Trade screen is: one row of
 * pool figures, then the book and the deposit / withdraw ticket sized to the viewport so the
 * button is always on screen, then one tabbed panel for everything about your stake and the pool.
 * The panel's tab bar is left showing above the fold, so it reads as "more below" at a glance
 * instead of a wall of cards to discover by scrolling.
 *
 * The depth chart is the primary picture because it shows the mechanism where it lives: the hook
 * charges a spread on one side of the book, which on a price scale is a sideways shift of that
 * side against the plain constant-product book. Window, scenario and the open tab live in
 * the URL so a shared link opens on the same view.
 */

const RANGES = [
  { id: "5", label: "±5%", frac: 0.05 },
  { id: "10", label: "±10%", frac: 0.1 },
  { id: "20", label: "±20%", frac: 0.2 },
] as const;
type RangeId = (typeof RANGES)[number]["id"];
type Scenario = "live" | "up" | "down";
type Tab = "position" | "composition" | "history" | "how";

/** Height of the details panel's tab bar left visible below the terminal. */
const PEEK = 70;

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const big = (n: number, dp: number) => (Math.abs(n) >= 1e6 ? compact.format(n) : fmtNum(n, dp));
const stampFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function Pool() {
  const s = usePoolState();
  const pos = usePosition();
  const bal = useBalances();
  const cfg = useDetectorConfig();
  const totals = usePoolTotals().data;
  const me = useWalletActivity();
  const lp = useLiquidity(() => { pos.refetch(); bal.refetch(); });
  const narrow = useIsNarrow();
  const mobile = useIsMobile();

  // not in the URL: a shared link should never open straight on Withdraw
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [rangeId, setRangeId] = useParam<RangeId>("window", RANGES.map((r) => r.id), "10");
  const [scenario, setScenario] = useParam<Scenario>("scenario", ["live", "up", "down"] as const, "live");
  const [tab, setTab] = useParam<Tab>("panel", ["position", "composition", "history", "how"] as const, "position");

  const [fillRef, fillH] = useFillHeight(PEEK + 12, 470);
  const [plotRef, plotBox] = useBox<HTMLDivElement>();

  const price = pos.price || s.price;
  const tvl = pos.poolValueUsdc || pos.r0 + pos.r1 * price;
  const regime = liveRegimeOf(s.spreadZeroForOne, s.spreadOneForZero);
  const vol = volumeStatOf(totals);

  // What-if scenarios put the full spread cap on the with-trend side: an up-trend charges buyers
  // of WETH, a down-trend charges sellers. Labelled as a preview wherever it is drawn.
  const spreadBuy = scenario === "live" ? s.spreadZeroForOne : scenario === "up" ? cfg.kappaMax : 0;
  const spreadSell = scenario === "live" ? s.spreadOneForZero : scenario === "down" ? cfg.kappaMax : 0;
  const range = RANGES.find((r) => r.id === rangeId)!.frac;
  const leaning = spreadBuy > 0 || spreadSell > 0;
  const side = (sp: number) => (sp > 0 ? { v: `+${fmtPct(sp)}`, c: "var(--honey-ink)" } : { v: "Free", c: "var(--up-ink)" });

  // ------------------------------------------------------------------ ticker
  const tradeLink = (
    <Link to={{ search: "?tab=trade" }} onClick={() => window.scrollTo({ top: 0 })} className="btn btn-secondary btn-sm">
      <Icon name="swap" size={14} aria-hidden="true" /> Trade
    </Link>
  );
  const ticker = (
    <section className="card" aria-labelledby="pool-head" style={{ padding: "10px 16px" }}>
      <div className="ticker">
        <div className="ticker-lead">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="flex shrink-0" aria-hidden="true">
            <TokenIcon sym="WETH" size={26} />
            <span style={{ marginLeft: -8 }}><TokenIcon sym="USDC" size={26} /></span>
          </span>
          <div>
            <h2 id="pool-head" className="font-display flex flex-wrap items-center gap-x-2 gap-y-1" style={{ fontSize: 16, fontWeight: 650, color: "var(--text)", lineHeight: 1.15, whiteSpace: "nowrap" }}>
              WETH / USDC
              <span className="rounded-full px-2 py-0.5" role="status" style={{ fontSize: 12, fontWeight: 650, color: regime.ink, background: regime.bg, fontFamily: "var(--font-sans)" }}>{regime.label}</span>
            </h2>
            <a href={`${EXPLORER}/address/${CONTRACTS.hook}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex items-center gap-1" translate="no"
              aria-label={`Hook contract ${CONTRACTS.hook} on the block explorer (opens in a new tab)`} style={{ fontSize: 12, fontWeight: 600, fontFamily: "var(--font-mono)" }}>
              Hook {shorten(CONTRACTS.hook)} <Icon name="external" size={11} aria-hidden="true" />
            </a>
          </div>
        </div>
        {/* below 1280 the Trade link leads the stats row's right edge instead of trailing it */}
        <div className="xl:hidden shrink-0">{tradeLink}</div>
        </div>
        <Divider />
        <Cell label="Total value locked"><b className="font-display" style={{ fontSize: 16, color: "var(--text)" }}>{s.loading ? <Skel /> : tvl > 0 ? fmtUsd(tvl, { compact: true }) : "—"}</b></Cell>
        <Cell label={vol?.label ?? "24h volume"}><b style={{ fontSize: 13, color: "var(--text)" }}>{vol ? fmtUsd(vol.value, { compact: true }) : <Skel />}</b></Cell>
        <Cell label="LVR kept for LPs"><b style={{ fontSize: 13, color: "var(--green-label)" }}>{!totals ? <Skel /> : totals.swap_count > 0 ? fmtUsd(totals.lvr_avoided, { compact: true }) : "—"}</b></Cell>
        <Divider />
        <Cell label="Buy side"><b style={{ fontSize: 13, color: side(s.spreadZeroForOne).c }}>{side(s.spreadZeroForOne).v}</b></Cell>
        <Cell label="Sell side"><b style={{ fontSize: 13, color: side(s.spreadOneForZero).c }}>{side(s.spreadOneForZero).v}</b></Cell>
        <Cell label="Base fee"><b style={{ fontSize: 13, color: "var(--text)" }}>{fmtPct(s.fee)}</b></Cell>
        <Divider />
        <Cell label="Your position">
          <b style={{ fontSize: 13, color: "var(--text)" }}>{pos.shares > 0 ? fmtUsd(pos.valueUsdc, { dp: 2, compact: pos.valueUsdc >= 1e6 }) : "—"}</b>
          <span style={{ fontSize: 12, color: "var(--text-3)" }}>{pos.shares > 0 ? ` · ${fmtPct(pos.sharePct, pos.sharePct < 0.01 ? 3 : 2)}` : ""}</span>
        </Cell>
        <div className="hidden xl:block">{tradeLink}</div>
      </div>
    </section>
  );

  // ------------------------------------------------------------------ chart
  const footnote =
    scenario === "live"
      ? leaning
        ? "Trend detected: the with-trend side quotes further out than a plain pool would. The shaded band is that spread, kept for LPs; the other side trades free."
        : "No spread right now: both sides quote at the plain constant-product price, separated only by the base fee. Try a scenario to see a trend."
      : `Preview, not the live quote: the full ${fmtPct(cfg.kappaMax)} spread on the ${scenario === "up" ? "buy" : "sell"} side, as in a confirmed ${scenario}-trend. Counter-trend flow still trades at the plain price.`;

  const chartCard = (
    <section className="card min-w-0 flex flex-col" aria-labelledby="liq-chart" style={{ padding: 0, height: narrow ? undefined : "100%" }}>
      <PanelHead id="liq-chart" title={<>Liquidity {scenario !== "live" && <SourceTag kind="preview" />}</>}>
        <div className="flex flex-wrap items-center gap-2">
          <Seg label="Scenario" value={scenario} onChange={setScenario}
            options={[{ id: "live", label: "Live" }, { id: "up", label: mobile ? "Up-trend" : "Up-trend at cap" }, { id: "down", label: mobile ? "Down-trend" : "Down-trend at cap" }]} />
          <Seg label="Price window" value={rangeId} onChange={setRangeId} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} />
        </div>
      </PanelHead>
      <div className="px-5 pt-3 pb-3 flex flex-col flex-1 min-h-0">
        <div ref={plotRef} className={narrow ? undefined : "flex-1 min-h-0"}>
          <LiquidityDepth x={pos.r0} y={pos.r1} fee={s.fee} spreadBuy={spreadBuy} spreadSell={spreadSell} range={range}
            height={narrow ? 240 : Math.max(200, plotBox.h - 30)} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pt-2.5 mt-1" style={{ borderTop: "1px solid var(--divider)" }}>
          <DepthLegend lean={leaning} />
        </div>
        <p style={{ fontSize: 12, lineHeight: 1.5, color: "var(--text-3)", marginTop: 6, textWrap: "pretty" }}>{footnote}</p>
      </div>
    </section>
  );

  // ------------------------------------------------------------------ ticket
  // Phones show no ticker above the form, so the facts a depositor weighs ride in its summary.
  const liveSpread = Math.max(s.spreadZeroForOne, s.spreadOneForZero);
  const poolFacts = (
    <>
      <Detail label="Base fee" value={fmtPct(s.fee)} />
      <Detail label="Trend spread now" value={
        <span className="rounded-full px-2" style={{ fontWeight: 650, lineHeight: "22px", color: liveSpread > 0 ? "var(--honey-ink)" : "var(--up-ink)", background: liveSpread > 0 ? "var(--warn-bg)" : "var(--green-bg)" }}>
          {liveSpread > 0 ? `+${fmtPct(liveSpread)} on ${s.spreadZeroForOne > 0 ? "buys" : "sells"}` : "None charged"}
        </span>} />
      <Detail label="LVR kept for LPs" value={!totals ? "—" : totals.swap_count > 0 ? <span style={{ color: "var(--green-label)" }}>{fmtUsd(totals.lvr_avoided, { compact: true })}</span> : "—"} />
    </>
  );

  const ticket = (
    <section className="card min-w-0 flex flex-col" aria-labelledby="ticket-title" style={{ padding: 0, height: narrow ? undefined : "100%" }}>
      <h2 id="ticket-title" className="sr-only">Manage liquidity</h2>
      <div className="px-4 pt-4">
        {/* a selector, not an action: it keeps the rectangle, matching the trade ticket's Buy / Sell */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl p-1" role="group" aria-label="Liquidity action" style={{ background: "var(--surface-2)" }}>
          {(["add", "remove"] as const).map((m) => (
            <button key={m} type="button" onClick={() => { setMode(m); lp.reset(); }} aria-pressed={mode === m}
              className={mode === m ? (m === "add" ? "btn btn-positive btn-sm" : "btn btn-negative btn-sm") : "btn btn-sm"}
              style={mode === m ? { minHeight: 36, borderRadius: 8 } : { minHeight: 36, borderRadius: 8, background: "transparent", color: "var(--text-3)", boxShadow: "none", border: "1px solid transparent" }}>
              <Icon name={m === "add" ? "plus" : "minus"} size={14} aria-hidden="true" />
              {m === "add" ? "Deposit" : "Withdraw"}
            </button>
          ))}
        </div>
      </div>
      {mode === "add"
        ? <AddPanel price={price} poolValue={tvl} bal={bal} lp={lp} paused={s.paused} pinned={!narrow} sticky={narrow} facts={mobile ? poolFacts : undefined} />
        : <RemovePanel pos={pos} lp={lp} pinned={!narrow} sticky={narrow} />}
    </section>
  );

  // ------------------------------------------------------------------ details (tabbed)
  const cell = { padding: "9px 14px", fontSize: 12, borderBottom: "1px solid var(--divider-2)", whiteSpace: "nowrap" as const };
  const usdcShare = tvl > 0 ? pos.r0 / tvl : 0.5;

  const positionTab = (
    <div className="grid p-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: 20 }}>
      <div>
        <h3 style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 8 }}>Your stake</h3>
        {pos.shares > 0 ? (
          <dl className="flex flex-col" style={{ gap: 7 }}>
            <Detail label="Position value" value={fmtUsd(pos.valueUsdc, { dp: 2, compact: pos.valueUsdc >= 1e6 })} strong />
            <Detail label="Share of pool" value={fmtPct(pos.sharePct, pos.sharePct < 0.01 ? 3 : 2)} />
            <Detail label="LP shares" value={big(pos.shares, 4)} />
          </dl>
        ) : (
          <p style={{ fontSize: 13, color: "var(--text-3)", lineHeight: 1.6 }}>No liquidity yet. Deposit USDC and WETH at the current ratio to start earning the trend spread.</p>
        )}
      </div>
      <div>
        <h3 style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 8 }}>Redeems for</h3>
        <dl className="flex flex-col" style={{ gap: 7 }}>
          <Detail label="USDC" value={pos.shares > 0 ? big(pos.underlying0, 2) : "—"} />
          <Detail label="WETH" value={pos.shares > 0 ? big(pos.underlying1, 4) : "—"} />
          <Detail label="At pool price" value={`${fmtNum(price, 2)} USDC`} />
        </dl>
      </div>
    </div>
  );

  const compositionTab = (
    <div className="grid p-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 24 }}>
      <div>
        <div className="flex justify-between" style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 6 }}>
          <span>Reserves by value</span><span>{fmtNum(price, 2)} USDC / WETH</span>
        </div>
        <div className="flex overflow-hidden rounded-full" style={{ height: 8, gap: 2 }} role="img"
          aria-label={`Reserves by value: USDC ${Math.round(usdcShare * 100)}%, WETH ${Math.round((1 - usdcShare) * 100)}%`}>
          <span style={{ width: `${usdcShare * 100}%`, background: "var(--lav)" }} />
          <span style={{ flex: 1, background: "var(--honey)" }} />
        </div>
        {[
          { sym: "USDC", amt: big(pos.r0, 2), value: pos.r0, share: usdcShare, color: "var(--lav)" },
          { sym: "WETH", amt: big(pos.r1, 4), value: pos.r1 * price, share: 1 - usdcShare, color: "var(--honey)" },
        ].map((r) => (
          <div key={r.sym} className="flex items-center justify-between gap-3" style={{ padding: "10px 0", borderBottom: "1px solid var(--divider-2)" }}>
            <span className="flex items-center gap-2.5">
              <TokenIcon sym={r.sym} size={22} />
              <span style={{ fontSize: 13, fontWeight: 650, color: "var(--text)" }}>{r.sym}</span>
              <span className="flex items-center gap-1.5" style={{ fontSize: 12, color: "var(--text-3)" }}>
                <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 99, background: r.color }} />{Math.round(r.share * 100)}%
              </span>
            </span>
            <span style={{ fontSize: 13, fontWeight: 650, color: "var(--text)" }}>{r.amt} <span style={{ fontWeight: 600, color: "var(--text-3)" }}>· {fmtUsd(r.value, { compact: true })}</span></span>
          </div>
        ))}
      </div>
      <dl className="flex flex-col" style={{ gap: 7 }}>
        <Detail label="Total value locked" value={s.loading ? <Skel /> : tvl > 0 ? fmtUsd(tvl, { dp: 2, compact: tvl >= 1e6 }) : "—"} strong />
        <Detail label="LP shares outstanding" value={big(pos.supply, 2)} />
        <Detail label="Value per share" value={pos.supply > 0 ? fmtUsd(tvl / pos.supply, { dp: 4 }) : "—"} />
        <Detail label="All-time volume" value={totals ? fmtUsd(totals.volume_usdc, { compact: true }) : <Skel />} />
        <Detail label="Swaps recorded" value={fmtNum(totals?.swap_count ?? 0, 0)} />
        <Detail label="Deposits" value="At the current reserve ratio" />
        {s.protocolShare && <Detail label="Protocol share" value={shareText(s.protocolShare)} />}
      </dl>
    </div>
  );

  const historyTab = (
    <div className="overflow-auto" style={{ maxHeight: 340 }} tabIndex={0} role="region" aria-label="Your liquidity events">
      {me.loading ? (
        <p style={{ padding: 24, fontSize: 13, color: "var(--muted)", textAlign: "center" }}>Loading your history…</p>
      ) : me.lpEvents.length === 0 ? (
        <p style={{ padding: "28px 20px", fontSize: 13, color: "var(--text-3)", textAlign: "center" }}>No deposits or withdrawals from this wallet yet.</p>
      ) : (
        <table className="w-full" style={{ borderCollapse: "collapse" }}>
          <caption className="sr-only">Your liquidity events, newest first</caption>
          <thead style={{ position: "sticky", top: 0, background: "var(--surface)", zIndex: 1 }}>
            <tr>
              {["Time", "Action", "USDC", "WETH", "Shares", "Value", ""].map((h, i) => (
                <th key={h || i} scope="col" style={{ textAlign: i >= 2 && i <= 5 ? "right" : "left", padding: "8px 14px", fontSize: 12, fontWeight: 600, color: "var(--muted)", borderBottom: "1px solid var(--divider)" }}>{h || <span className="sr-only">Transaction</span>}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {me.lpEvents.map((e) => (
              <tr key={e.tx_hash} className="row-hover">
                <td style={{ ...cell, color: "var(--text-3)" }}>{e.ts ? stampFmt.format(new Date(e.ts)) : "—"}</td>
                <td style={{ ...cell, fontWeight: 650, color: e.kind === "add" ? "var(--up-ink)" : "var(--down-ink)" }}>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 99, background: e.kind === "add" ? "var(--up)" : "var(--down)" }} />{e.kind === "add" ? "Deposit" : "Withdraw"}</span>
                </td>
                <td style={{ ...cell, textAlign: "right", color: "var(--text-2)" }}>{big(e.amount0, 2)}</td>
                <td style={{ ...cell, textAlign: "right", color: "var(--text-2)" }}>{big(e.amount1, 4)}</td>
                <td style={{ ...cell, textAlign: "right", color: "var(--text-2)" }} title={e.shares > 0 ? undefined : "Share count not recorded for this deposit"}>{e.shares > 0 ? big(e.shares, 4) : "—"}</td>
                <td style={{ ...cell, textAlign: "right", fontWeight: 600, color: "var(--text)" }}>{fmtUsd(e.value_usdc || 0, { dp: 2, compact: (e.value_usdc || 0) >= 1e6 })}</td>
                <td style={{ ...cell, textAlign: "right" }}>
                  <a href={`${EXPLORER}/tx/${e.tx_hash}`} target="_blank" rel="noreferrer" className="link-quiet inline-flex" aria-label="View transaction on the block explorer (opens in a new tab)" style={{ color: "var(--text-3)" }}>
                    <Icon name="external" size={13} aria-hidden="true" />
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );

  const howTab = (
    <div className="grid p-5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: 20 }}>
      {[
        { t: "The pool watches its own price", d: "No oracle. When its trend logic confirms a real trend, the pool starts charging the side pushing with it." },
        { t: "With-trend flow pays a spread", d: `Once a trend is confirmed, swaps pushing with it pay up to ${fmtPct(cfg.kappaMax)} on top of the base fee. Counter-trend and calm-market swaps pay nothing extra.` },
        { t: "The spread stays in the pool", d: "That is value a plain constant-product pool leaks to arbitrageurs (LVR). Here it accrues to LP shares." },
      ].map((st, i) => (
        <div key={st.t} className="flex gap-3">
          <span className="font-display shrink-0 flex items-center justify-center" aria-hidden="true"
            style={{ width: 24, height: 24, borderRadius: 99, fontSize: 12, fontWeight: 650, color: "var(--lav-ink)", background: "var(--lav-soft)" }}>{i + 1}</span>
          <span>
            <span className="block" style={{ fontSize: 13, fontWeight: 650, color: "var(--text)" }}>{st.t}</span>
            <span className="block" style={{ fontSize: 12, lineHeight: 1.55, color: "var(--text-3)", marginTop: 2 }}>{st.d}</span>
          </span>
        </div>
      ))}
      <dl className="rounded-xl p-3.5 flex flex-col" style={{ gap: 6, background: "var(--surface-2)", border: "1px solid var(--border)" }}>
        <Detail label="Pool now" value={regime.label} />
        <Detail label="Spread now" value={`${fmtPct(s.kappa)} of ${fmtPct(cfg.kappaMax)} cap`} />
      </dl>
    </div>
  );

  // What LPs earn: pool history plus, for a depositor, their position against holding
  const earningsCard = (
    <LpEarnings price={price} tvl={tvl} sharePct={pos.sharePct} positionValue={pos.valueUsdc} totals={totals} lpEvents={me.lpEvents} />
  );

  const tabs: { id: Tab; label: ReactNode }[] = [
    { id: "position", label: "Your position" },
    { id: "composition", label: "Pool composition" },
    { id: "history", label: <>Liquidity history{me.lpEvents.length ? <span style={{ opacity: 0.7 }}> · {me.lpEvents.length}</span> : null}</> },
    { id: "how", label: "How LPs earn" },
  ];
  const details = (
    <section className="card min-w-0" aria-label="Position and pool details" style={{ padding: 0 }}>
      <div className="flex items-center gap-3 px-4 py-2.5" style={{ minHeight: 54, borderBottom: "1px solid var(--divider)" }}>
        <Seg label="Details" value={tab} onChange={setTab} options={tabs} className="seg-grid" />
      </div>
      {tab === "position" ? positionTab : tab === "composition" ? compositionTab : tab === "history" ? historyTab : howTab}
    </section>
  );

  return (
    <>
      <TxSteps stepper={lp.stepper} title={mode === "add" ? "Adding liquidity" : "Removing liquidity"} />
      <div className="px-3 sm:px-4 pt-4 pb-8 flex flex-col" style={{ gap: 12 }}>
        {/* phones: the deposit form first, fitting one screen with its button; the pool stats follow */}
        {!mobile && ticker}
        <MigrateNotice onWithdrawn={() => { bal.refetch(); setMode("add"); }} />
        {narrow ? (
          <>
            {ticket}
            {mobile && ticker}
            {earningsCard}
            {chartCard}
          </>
        ) : (
          <div ref={fillRef} className="grid" style={{ height: fillH || undefined, gridTemplateColumns: "minmax(0,1fr) 360px", gap: 12 }}>
            {chartCard}
            <div className="min-h-0">{ticket}</div>
          </div>
        )}
        {!narrow && earningsCard}
        {details}
      </div>
    </>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col" style={{ gap: 3 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", whiteSpace: "nowrap" }}>{label}</span>
      <span style={{ whiteSpace: "nowrap" }}>{children}</span>
    </div>
  );
}

const Divider = () => <span aria-hidden="true" className="ticker-div" />;

/** Ticket body that scrolls if it must, with the action pinned beneath it on wide layouts. */
function TicketBody({ pinned, sticky, children, footer }: { pinned: boolean; sticky?: boolean; children: ReactNode; footer: ReactNode }) {
  return (
    <div className={pinned ? "flex flex-col flex-1 min-h-0" : "flex flex-col"}>
      <div className={pinned ? "flex-1 min-h-0 overflow-y-auto" : undefined} style={{ padding: "14px 16px 10px" }}>{children}</div>
      {/* stacked layouts: the button rides the screen's bottom edge above the tab bar, as on Trade */}
      <div style={{ padding: "10px 16px 14px", borderTop: "1px solid var(--divider)",
        ...(sticky ? { position: "sticky" as const, bottom: "var(--bottom-nav, 0px)", zIndex: 5, background: "var(--surface)", borderRadius: "0 0 var(--r-card) var(--r-card)", boxShadow: "0 -8px 18px rgba(20,18,45,.07)" } : {}) }}>{footer}</div>
    </div>
  );
}

function AddPanel({ price, poolValue, bal, lp, paused, pinned, sticky, facts }: { price: number; poolValue: number; bal: ReturnType<typeof useBalances>; lp: ReturnType<typeof useLiquidity>; paused: boolean; pinned: boolean; sticky?: boolean; facts?: ReactNode }) {
  const [usdc, setUsdc] = useState("3000");
  const [weth, setWeth] = useState(price > 0 ? (3000 / price).toFixed(4) : "1");

  // Editing one leg auto-fills the other at the pool ratio.
  const onUsdc = (v: string) => {
    setUsdc(v);
    const n = Number(v);
    if (price > 0 && n > 0) setWeth((n / price).toFixed(4));
  };
  const onWeth = (v: string) => {
    setWeth(v);
    const n = Number(v);
    if (price > 0 && n > 0) setUsdc((n * price).toFixed(2));
  };

  const faucet = useFaucet();
  const u = Number(usdc) || 0;
  const w = Number(weth) || 0;
  const valueUsdc = u + w * price;
  // signed out there is no balance to be short of: the amounts and the preview still work
  const { isConnected } = useAccount();
  const shortUsdc = isConnected && u > bal.usdc + 1e-6;
  const shortWeth = isConnected && w > bal.weth + 1e-9;
  const insufficient = shortUsdc || shortWeth;
  const busy = lp.status === "busy";
  const disabled = paused || busy || u <= 0 || w <= 0 || insufficient;
  const [reviewOpen, setReviewOpen] = useState(false);
  const shareAfter = poolValue + valueUsdc > 0 ? valueUsdc / (poolValue + valueUsdc) : 0;

  async function onAdd() {
    track("liquidity_added");
    await lp.add({ usdc, weth, valueUsdc });
    bal.refetch();
    setTimeout(lp.reset, 2500);
  }

  return (
    // a form, so Enter in either amount submits, as on the trade ticket
    <form noValidate className={pinned ? "flex flex-col flex-1 min-h-0" : "flex flex-col"}
      // Submitting opens the review; only Confirm there sends. Signed out it goes straight to the
      // connect prompt (lp.add -> getSigner), as before.
      onSubmit={(e) => { e.preventDefault(); if (disabled) return; if (!isConnected) void onAdd(); else setReviewOpen(true); }}>
    <ReviewSheet
      open={reviewOpen}
      title="Review deposit"
      legs={[{ label: "You deposit", amount: <>{fmtNum(u, 6)} USDC + {fmtNum(w, 6)} WETH</>, sub: `≈ ${fmtUsd(valueUsdc, { dp: 2, compact: valueUsdc >= 1e6 })}` }]}
      rows={[
        { label: "Pool ratio", value: `${fmtUsd(price)} / WETH` },
        { label: "Your share after", value: shareAfter > 0 ? `≈ ${fmtPct(shareAfter, shareAfter < 0.0001 ? 4 : 2)} of the pool` : "—" },
        { label: "Added at", value: "Current reserve ratio" },
        { label: "Withdraw", value: "Any time, from the Withdraw tab" },
      ]}
      note="Numbers update live while this is open. If the pool ratio moves more than 0.5% before the deposit lands, it reverts and only gas is spent. Approvals, if needed, are for these exact amounts."
      confirmLabel="Confirm deposit"
      confirmClass="btn-positive"
      confirmDisabled={disabled}
      onConfirm={() => { if (disabled) return; setReviewOpen(false); void onAdd(); }}
      onClose={() => setReviewOpen(false)}
    />
    <TicketBody
      pinned={pinned}
      sticky={sticky}
      footer={<>
        {paused && <PausedNotice what="Deposits" />}
        {!isConnected ? <>
          <ConnectCta label="Connect wallet to add liquidity" />
          <InlineSecurityNotice />
        </> : <>
          <button type="submit" disabled={disabled} aria-busy={busy} className="btn btn-positive btn-lg btn-block">
            {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
            {lp.status === "success" && <Icon name="check" size={17} aria-hidden="true" />}
            {paused ? "Deposits paused" : busy ? "Confirming…" : lp.status === "success" ? "Added" : insufficient ? "Insufficient balance" : "Add liquidity"}
          </button>
          {insufficient && (
            <button type="button" onClick={() => void faucet.mint().then(() => bal.refetch())} disabled={faucet.minting} aria-busy={faucet.minting}
              className="link-quiet w-full mt-1.5" style={{ fontSize: 12, fontWeight: 600, minHeight: 28 }}>
              {faucet.minting ? "Minting test tokens…" : "Get free test tokens: 50k USDC + 20 WETH"}
            </button>
          )}
          <InlineSecurityNotice />
        </>}
      </>}
    >
      <LiqInput label="USDC" sub={`Avbl ${big(bal.usdc, 2)}`} value={usdc} onInput={onUsdc}
        error={shortUsdc ? `More than your ${big(bal.usdc, 2)} USDC` : null} />
      <div className="flex items-center justify-center" style={{ margin: "6px 0", color: "var(--muted)" }} aria-hidden="true"><Icon name="plus" size={14} /></div>
      <LiqInput label="WETH" sub={`Avbl ${big(bal.weth, 4)}`} value={weth} onInput={onWeth}
        error={shortWeth ? `More than your ${big(bal.weth, 4)} WETH` : null} />
      <dl className="mt-3.5 flex flex-col gap-2 pt-3" style={{ borderTop: "1px solid var(--divider)" }}>
        <Detail label="Deposit value" value={fmtUsd(valueUsdc, { dp: 2, compact: valueUsdc >= 1e6 })} />
        <Detail label="Pool ratio" value={`${fmtUsd(price)} / WETH`} />
        {facts ?? <Detail label="Added at" value="Current reserve ratio" />}
      </dl>
    </TicketBody>
    </form>
  );
}

function RemovePanel({ pos, lp, pinned, sticky }: { pos: ReturnType<typeof usePosition>; lp: ReturnType<typeof useLiquidity>; pinned: boolean; sticky?: boolean }) {
  const [pct, setPct] = useState(50);
  const { isConnected } = useAccount();

  const out0 = pos.underlying0 * (pct / 100);
  const out1 = pos.underlying1 * (pct / 100);
  const valueUsdc = out0 + out1 * pos.price;
  const busy = lp.status === "busy";
  const disabled = busy || pos.shares <= 0 || pct <= 0;

  async function onRemove() {
    // Burn from the exact on-chain balance in integer units. Rebuilding wei from the float
    // (toFixed(18)) can land a few wei ABOVE the balance, which made a 100% removal revert.
    const shares = pct >= 100 ? pos.sharesWei : (pos.sharesWei * BigInt(pct)) / 100n;
    track("liquidity_removed");
    await lp.remove({ shares, valueUsdc, amount0: out0, amount1: out1 });
    pos.refetch();
    setTimeout(lp.reset, 2500);
  }

  if (!isConnected) {
    return (
      <div style={{ padding: "20px 18px" }}>
        <p style={{ fontSize: 14, color: "var(--text-3)", lineHeight: 1.7, marginBottom: 14 }}>Connect a wallet to see and withdraw your liquidity.</p>
        <ConnectCta label="Connect wallet" />
      </div>
    );
  }
  if (pos.shares <= 0) {
    return <p style={{ fontSize: 14, color: "var(--text-3)", lineHeight: 1.7, padding: "20px 18px" }}>No liquidity to withdraw yet. Switch to Deposit to make your first one.</p>;
  }

  return (
    <TicketBody
      pinned={pinned}
      sticky={sticky}
      footer={
        <button type="button" onClick={onRemove} disabled={disabled} aria-busy={busy} className="btn btn-negative btn-lg btn-block">
          {busy && <Icon name="spinner" size={17} className="animate-spin" aria-hidden="true" />}
          {lp.status === "success" && <Icon name="check" size={17} aria-hidden="true" />}
          {busy ? "Confirming…" : lp.status === "success" ? "Removed" : `Remove ${pct}% of liquidity`}
        </button>
      }
    >
      <div className="flex items-baseline justify-between mb-1">
        <label htmlFor="remove-pct" style={{ fontSize: 13, fontWeight: 600, color: "var(--text-3)" }}>Amount to withdraw</label>
        <span className="font-display" aria-hidden="true" style={{ fontSize: 28, fontWeight: 650, color: "var(--text)" }}>{pct}%</span>
      </div>
      <input id="remove-pct" name="remove-pct" type="range" min={1} max={100} value={pct} onChange={(e) => setPct(Number(e.target.value))}
        aria-valuetext={`${pct}% of your position`}
        style={{ width: "100%", accentColor: "var(--lav)", margin: "8px 0 4px", minHeight: 24 }} />
      <div className="seg mt-2" role="group" aria-label="Quick amounts">
        {[25, 50, 75, 100].map((p) => (
          <button key={p} type="button" onClick={() => setPct(p)} aria-pressed={pct === p} className="seg-item">
            {p === 100 ? "Max" : `${p}%`}
          </button>
        ))}
      </div>
      <dl className="mt-4 flex flex-col gap-2 pt-3" style={{ borderTop: "1px solid var(--divider)" }}>
        <Detail label="You receive · USDC" value={big(out0, 2)} />
        <Detail label="You receive · WETH" value={big(out1, 4)} />
        <Detail label="Value" value={fmtUsd(valueUsdc, { dp: 2, compact: valueUsdc >= 1e6 })} />
      </dl>
    </TicketBody>
  );
}

function LiqInput({ label, sub, value, onInput, error }: { label: string; sub: string; value: string; onInput: (v: string) => void; error?: string | null }) {
  const id = `liq-${label.toLowerCase()}`;
  return (
    <div>
    <div className="field" style={{ padding: "10px 14px", borderColor: error ? "var(--negative)" : undefined }}>
      <div className="field-label">
        <label htmlFor={id}>{label} amount</label><span className="truncate">{sub}</span>
      </div>
      <div className="flex items-center gap-2.5">
        <input id={id} name={id} value={value} onChange={(e) => onInput(e.target.value.replace(/[^0-9.]/g, ""))} inputMode="decimal"
          autoComplete="off" spellCheck={false} placeholder={label === "USDC" ? "3000…" : "1.5…"}
          aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined}
          className="num-input" style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", color: "var(--text)", fontSize: 22, fontWeight: 650 }} />
        <div className="flex items-center gap-2 shrink-0" style={{ background: "var(--surface)", border: "1px solid var(--nav-border)", borderRadius: 22, padding: "5px 11px 5px 6px", boxShadow: "var(--shadow-sm)" }}>
          <TokenIcon sym={label} size={18} />
          <span style={{ fontSize: 13, fontWeight: 650, color: "var(--text)" }}>{label}</span>
        </div>
      </div>
    </div>
    {error && <p id={`${id}-error`} style={{ fontSize: 12, fontWeight: 600, color: "var(--down-ink)", marginTop: 4 }}>{error}</p>}
    </div>
  );
}

/** "10% of the fee and the spread", or each nonzero share on its own ("0.3% of the spread"). */
function shareText({ fee, spread }: { fee: number; spread: number }) {
  const pct = (f: number) => `${+(f * 100).toFixed(2)}%`;
  if (fee === spread) return fee === 0 ? "None" : `${pct(fee)} of the fee and the spread`;
  return [fee && `${pct(fee)} of the fee`, spread && `${pct(spread)} of the spread`].filter(Boolean).join(", ");
}

function Detail({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3" style={{ fontSize: 13 }}>
      <dt style={{ color: "var(--text-3)" }}>{label}</dt>
      <dd className="min-w-0 truncate" style={{ color: strong ? "var(--text)" : "var(--text-2)", fontWeight: strong ? 800 : 700, textAlign: "right" }} title={typeof value === "string" ? value : undefined}>{value}</dd>
    </div>
  );
}
