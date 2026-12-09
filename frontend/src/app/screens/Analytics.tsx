import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useParam } from "@/hooks/useParam";
import { PanelHead, StatStrip, StatCell, SourceTag, Seg } from "@/components/ui/Panel";
import { usePoolState } from "@/hooks/usePoolState";
import { useDetectorConfig } from "@/hooks/useDetectorConfig";
import { useDetectorSeries } from "@/hooks/useDetectorSeries";
import { usePoolTotals, useTape } from "@/hooks/useBackend";
import { fmtPct, fmtUsd, fmtNum } from "@/lib/format";
import { Icon } from "@/components/ui/Icon";
import { Skel } from "@/components/ui/Skeleton";
import { useIsNarrow } from "@/hooks/useMediaQuery";
import { AiNote } from "@/components/ui/AiNote";
import { useExplain } from "@/hooks/useExplain";
import type { ReportFacts } from "@/lib/narrate";
import { analyticsOf, dailyActivityOf } from "@/lib/analytics";
import { RiskMeter, ValueTimeline, TimelineLegend } from "@/components/ui/AnalyticsCharts";
import { usePoolSnapshot } from "@/hooks/usePoolSnapshot";

/**
 * The Analytics screen, for a liquidity provider: how big the pool is, what it has earned LPs on
 * top of a plain pool, and what it is doing right now. Nothing about how the engine works.
 *
 * Data is hybrid. Pool size and state are read from the chain in the browser, with Poincaré's API
 * (which reads the chain server-side) as the fallback; volume and earnings come from the recorded
 * swap history. Where a number cannot be computed the card shows a dash, never a made-up zero.
 * The AI summary sits collapsed at the bottom. Range, view and the summary's open state live in
 * the URL so a shared link shows what its sender saw.
 */

const RANGES = [
  { id: "24h", label: "24h", ms: 86_400_000 },
  { id: "7d", label: "7d", ms: 7 * 86_400_000 },
  { id: "all", label: "All", ms: Infinity },
] as const;
type Range = (typeof RANGES)[number]["id"];

export function Analytics() {
  const s = usePoolState();
  const cfg = useDetectorConfig();
  const totals = usePoolTotals().data;
  const snap = usePoolSnapshot();
  const series = useDetectorSeries();
  const tapeQ = useTape(200);
  const tape = tapeQ.data ?? [];
  const narrow = useIsNarrow();

  const [range, setRange] = useParam<Range>("range", RANGES.map((r) => r.id), "all");
  const [view, setView] = useParam("view", ["chart", "table"] as const, "chart");
  const [summaryOpen, setSummaryOpen] = useParam("summary", ["closed", "open"] as const, "closed");

  const a = useMemo(
    () => analyticsOf(series.points, tape, { h: cfg.h, dFloor: cfg.dFloor }),
    [series.points, tape, cfg.h, cfg.dFloor],
  );

  // The timeline's slice of the tape: oldest first, cut to the chosen range.
  const inRange = useMemo(() => {
    const ms = RANGES.find((r) => r.id === range)!.ms;
    const cutoff = Date.now() - ms;
    const asc = [...tape].reverse();
    return ms === Infinity ? asc : asc.filter((t) => t.ts && Date.parse(t.ts) >= cutoff);
  }, [tape, range]);
  const days = useMemo(() => dailyActivityOf(inRange, 400), [inRange]);

  const volume = a.flow.withTrend + a.flow.free;

  // Ask for the report only once every input has loaded: a report written while the swap tape
  // or the totals were still in flight reads their zeros as "nobody paid a spread".
  const ready = series.points.length > 0 && tapeQ.data !== undefined && totals !== undefined && snap.data !== null && !cfg.loading;
  const facts: ReportFacts | null = useMemo(() => {
    if (!ready) return null;
    const vol = a.flow.withTrend + a.flow.free;
    // Rounded here (and again on the server) so the report never quotes "42.083333 percent".
    const pct = (x: number) => Math.round(x * 10) / 10;
    const usd = (x: number) => (Math.abs(x) >= 10 ? Math.round(x) : Math.round(x * 100) / 100);
    return {
      trend: snap.data?.trend ?? s.trend,
      riskLevel: a.risk.level,
      progressToTrendPct: pct(Math.min(100, a.risk.progress * 100)),
      choppy: a.risk.gated,
      // the spread charged this block (the same figure "Pool right now" shows), not the stored one
      spreadNowPct: Math.round(Math.max(snap.data?.buy ?? 0, snap.data?.sell ?? 0) * 10000) / 100,
      spreadCapPct: pct(cfg.kappaMax * 100),
      samples: a.samples,
      engagedPct: pct(a.engagedFrac * 100),
      calmPct: a.regime.total ? pct((a.regime.calm / a.regime.total) * 100) : 0,
      upPct: a.regime.total ? pct((a.regime.up / a.regime.total) * 100) : 0,
      downPct: a.regime.total ? pct((a.regime.down / a.regime.total) * 100) : 0,
      longestTrendRun: a.longestRun,
      avgSpreadWhenChargedPct: Math.round(a.meanKappaWhenEngaged * 10000) / 100,
      swaps: totals?.swap_count ?? tape.length,
      volumeUsdc: usd(totals?.volume_usdc ?? vol),
      withTrendVolumeUsdc: usd(a.flow.withTrend),
      freeVolumeUsdc: usd(a.flow.free),
      paidSpreadPct: vol > 0 ? pct((a.flow.withTrend / vol) * 100) : 0,
      keptByLpUsdc: usd(a.flow.captured),
    };
  }, [ready, a, s, snap.data, cfg, totals, tape.length]);

  // Keyed on the latest sampled block AND the swap count: the report covers both, so either
  // changing is a genuinely different question and deserves its own cached answer.
  const report = useExplain({
    kind: "report",
    cacheKey: facts
      ? `${series.points[series.points.length - 1]?.block_number ?? 0}-${facts.swaps}`
      : null,
    facts,
    // The fallback stays as the last resort for a pool with no samples at all; with samples the
    // panel waits on the model rather than substituting a local reading, because the report IS
    // the model's reading and a blunter stand-in would be passing one off as the other.
    fallback: "Waiting for the first readings from the pool. They start with the first trade.",
    auto: true,
    retry: Boolean(facts),
  });

  // The tape is a window, not the whole history: say how many swaps a tape-derived figure covers.
  const tapeScope = `over the latest ${fmtNum(tape.length, 0)} swaps`;


  const lastTrade = tape.find((t) => t.ts)?.ts;
  const chargedPct = volume > 0 ? (a.flow.withTrend / volume) * 100 : 0;

  const header = (
    <section className="card overflow-hidden" aria-labelledby="an-title" style={{ padding: 0 }}>
      <PanelHead id="an-title" title={<>Pool analytics <SourceTag kind="live" /></>} style={{ borderBottom: 0 }}>
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
          WETH / USDC · Unichain Sepolia testnet{lastTrade ? ` · last trade ${timeAgo(lastTrade)}` : ""}
        </span>
      </PanelHead>
      <StatStrip cols="repeat(4, minmax(0, 1fr))" label="Headline figures">
        <StatCell label="Liquidity"
          value={snap.data ? fmtUsd(snap.data.tvl, { compact: true }) : snap.loading ? <Skel /> : "—"}
          sub={snap.data ? `${fmtNum(snap.data.weth, 1)} WETH + ${fmtUsd(snap.data.usdc, { compact: true }).replace("$", "")} USDC` : "Pool value at the pool price"} />
        <StatCell label="Volume"
          value={totals ? fmtUsd(totals.volume_usdc, { compact: true }) : <Skel />}
          sub={totals ? `All time · ${fmtUsd(totals.volume_24h, { compact: true })} in 24h` : <Skel />} />
        <StatCell label="Extra earned by LPs" tone="good" ink="var(--green-label)"
          value={!totals ? <Skel /> : totals.swap_count > 0 ? fmtUsd(totals.lvr_avoided, { compact: totals.lvr_avoided > 99_999 }) : "—"}
          sub="All time, from the trend spread: on top of what a plain pool earns" />
        <StatCell label="Volume that paid extra" ink="var(--honey-ink)"
          value={volume > 0 ? `${Math.round(chargedPct)}%` : "—"}
          sub={`Swaps pushing with a trend, ${tapeScope}`} />
      </StatStrip>
    </section>
  );

  const nowTrend = snap.data?.trend ?? "none";
  const payer = nowTrend === "up" ? "Buyers" : nowTrend === "down" ? "Sellers" : null;
  const paying = nowTrend === "up" ? snap.data?.buy ?? 0 : nowTrend === "down" ? snap.data?.sell ?? 0 : 0;
  const now = (
    <section className="card min-w-0" aria-labelledby="an-now" style={{ padding: 0 }}>
      <PanelHead id="an-now" title="Pool right now">
        <Link to="/docs/alerts" className="btn btn-secondary btn-sm">
          <Icon name="bell" size={14} aria-hidden="true" />
          Get alerts<span className="sr-only"> when the regime changes</span>
        </Link>
      </PanelHead>
      <div className="px-5 pt-4 pb-5">
        {!snap.data ? (
          snap.loading ? <Skel /> : <p style={{ fontSize: 14, color: "var(--text-3)", margin: 0 }}>Could not read the pool right now.</p>
        ) : (
          <>
            <div className="font-display" style={{ fontSize: 18, fontWeight: 650, color: nowTrend === "up" ? "var(--up-ink)" : nowTrend === "down" ? "var(--down-ink)" : "var(--text)" }}>
              {nowTrend === "none" ? "Calm" : `${nowTrend === "up" ? "Up" : "Down"}-trend confirmed`}
            </div>
            <p style={{ fontSize: 14, color: "var(--text-2)", margin: "4px 0 0", lineHeight: 1.5 }}>
              {payer && paying > 0
                ? <>{payer} pay <b style={{ color: "var(--honey-ink)" }}>{fmtPct(paying)}</b> extra · {payer === "Buyers" ? "sellers" : "buyers"} trade at the pool price</>
                : "Both sides trade at the pool price"}
            </p>
            {nowTrend === "none" && a.risk.progress > 0.05 && (
              <div className="mt-4"><RiskMeter risk={a.risk} /></div>
            )}
          </>
        )}
      </div>
    </section>
  );

  const timeline = (
    <section className="card min-w-0" aria-labelledby="an-time" style={{ padding: 0 }}>
      <PanelHead id="an-time" title="Extra earned over time">
        <div className="flex items-center gap-2 flex-wrap">
          <Seg label="Time range" value={range} onChange={setRange} options={RANGES.map((r) => ({ id: r.id, label: r.label }))} />
          <button type="button" className="btn btn-secondary btn-sm" aria-pressed={view === "table"}
            onClick={() => setView(view === "table" ? "chart" : "table")}>
            <Icon name={view === "table" ? "chart" : "layers"} size={14} aria-hidden="true" />
            {view === "table" ? "View as chart" : "View as table"}
          </button>
        </div>
      </PanelHead>
      <div className="px-5 pt-3.5 pb-4">
        {view === "chart" && <div className="mb-3"><TimelineLegend /></div>}
        <ValueTimeline
          rows={inRange}
          days={days}
          asTable={view === "table"}
          emptyLabel={range === "all" ? "No swaps recorded yet" : `No swaps in the last ${range}`}
        />
      </div>
    </section>
  );

  const reportPanel = (
    <section className="card min-w-0" aria-labelledby="an-report" style={{ padding: 0 }}>
      <button type="button" id="an-report" className="w-full flex items-center justify-between gap-3 px-5" aria-expanded={summaryOpen === "open"} aria-controls="an-report-body"
        onClick={() => setSummaryOpen(summaryOpen === "open" ? "closed" : "open")}
        style={{ minHeight: 52, fontSize: 15, fontWeight: 600, color: "var(--text)", cursor: "pointer", background: "transparent" }}>
        <span className="inline-flex items-center gap-2">
          <span style={{ color: "var(--lav)" }} aria-hidden="true"><Icon name="brain" size={16} /></span>
          Summary
          <span style={{ fontSize: 12, fontWeight: 500, color: "var(--muted)" }}>AI-written from the figures on this page</span>
        </span>
        <Icon name={summaryOpen === "open" ? "minus" : "plus"} size={16} aria-hidden="true" />
      </button>
      {summaryOpen === "open" && (
        <div id="an-report-body" className="px-5 pb-5" style={{ borderTop: "1px solid var(--divider)", paddingTop: 16 }}>
          <AiNote explained={report} title="Pool report" skeletonLines={8} />
        </div>
      )}
    </section>
  );

  return (
    <div className="px-3 sm:px-4 pt-4 pb-8 flex flex-col" style={{ gap: 12 }}>
      {header}
      {narrow ? (
        <div className="flex flex-col" style={{ gap: 12 }}>
          {now}
          {timeline}
        </div>
      ) : (
        <div className="grid items-start" style={{ gridTemplateColumns: "minmax(0,1fr) 340px", gap: 12 }}>
          {timeline}
          {now}
        </div>
      )}
      {reportPanel}
      <p style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.6, textAlign: "center", maxWidth: 760, margin: "4px auto 0" }}>
        Testnet figures from test tokens. Not investment advice.
      </p>
    </div>
  );
}

/** "5 min ago", "3 h ago", "2 days ago". */
function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400 * 2) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} days ago`;
}
