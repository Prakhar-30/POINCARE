import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useParam } from "@/hooks/useParam";
import { Seg } from "@/components/ui/Panel";
import { usePoolState } from "@/hooks/usePoolState";
import { useDetectorConfig } from "@/hooks/useDetectorConfig";
import { useDetectorSeries } from "@/hooks/useDetectorSeries";
import { usePoolTotals, useTape, useDailyEarnings } from "@/hooks/useBackend";
import { fmtPct, fmtUsd, fmtNum } from "@/lib/format";
import { Icon } from "@/components/ui/Icon";
import { liveRegimeOf } from "@/lib/regime";
import { Skel } from "@/components/ui/Skeleton";
import { useIsNarrow } from "@/hooks/useMediaQuery";
import { AiNote } from "@/components/ui/AiNote";
import { useExplain } from "@/hooks/useExplain";
import type { ReportFacts } from "@/lib/narrate";
import { analyticsOf } from "@/lib/analytics";
import { RiskMeter } from "@/components/ui/AnalyticsCharts";
import { EarningsChart, type EarningsRange } from "@/components/ui/EarningsChart";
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

const RANGES: { id: EarningsRange; label: string }[] = [
  { id: "30d", label: "30D" },
  { id: "90d", label: "90D" },
  { id: "all", label: "All" },
];
const longDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function Analytics() {
  const s = usePoolState();
  const cfg = useDetectorConfig();
  const totals = usePoolTotals().data;
  const snap = usePoolSnapshot();
  const series = useDetectorSeries();
  const tapeQ = useTape(200);
  const tape = tapeQ.data ?? [];
  const narrow = useIsNarrow();

  const earnings = useDailyEarnings();
  const [range, setRange] = useParam<EarningsRange>("range", RANGES.map((r) => r.id), "all");
  const [view, setView] = useParam("view", ["chart", "table"] as const, "chart");
  const [summaryOpen, setSummaryOpen] = useParam("summary", ["closed", "open"] as const, "closed");

  const a = useMemo(
    () => analyticsOf(series.points, tape, { h: cfg.h, dFloor: cfg.dFloor }),
    [series.points, tape, cfg.h, cfg.dFloor],
  );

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

  const lastTrade = tape.find((t) => t.ts)?.ts;
  const paid = useMemo(() => {
    const d = earnings.data ?? [];
    const vol = d.reduce((x, b) => x + b.volume, 0);
    return vol > 0 ? d.reduce((x, b) => x + b.paidVolume, 0) / vol : null;
  }, [earnings.data]);

  // ------------------------------------------------------------------ status
  // named from the live spreads, as on every other page, so the label never contradicts "no extra spread"
  const live = liveRegimeOf(snap.data?.buy ?? 0, snap.data?.sell ?? 0);
  const trend = live.kind;
  const payer = trend === "up" ? "buyers" : trend === "down" ? "sellers" : null;
  const paying = trend === "up" ? snap.data?.buy ?? 0 : trend === "down" ? snap.data?.sell ?? 0 : 0;
  const status = !snap.data ? null : (
    <span className="inline-flex items-center gap-2 rounded-full" role="status"
      style={{ padding: "5px 12px 5px 10px", fontSize: 13, fontWeight: 500, color: "var(--text-2)", background: "var(--surface)", border: "1px solid var(--border)" }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: trend === "up" ? "var(--up)" : trend === "down" ? "var(--down)" : "var(--faint)" }} />
      <b style={{ fontWeight: 600, color: "var(--text)" }}>{live.label}</b>
      <span>{payer && paying > 0 ? `${payer} pay ${fmtPct(paying)} extra` : "no extra spread"}</span>
    </span>
  );

  const pageHead = (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3" style={{ padding: "4px 4px 0" }}>
      <div className="flex flex-col gap-1.5 min-w-0">
        <h1 id="an-title" style={{ fontSize: 22, fontWeight: 650, letterSpacing: "-0.02em", color: "var(--text)", margin: 0 }}>
          WETH / USDC <span style={{ fontSize: 13, fontWeight: 500, color: "var(--muted)", letterSpacing: 0 }}>Unichain Sepolia testnet</span>
        </h1>
        <span style={{ fontSize: 13, color: "var(--text-3)" }}>
          Pool analytics{lastTrade ? ` · last trade ${timeAgo(lastTrade)}` : ""}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status}
        <Link to="/docs/alerts" className="btn btn-secondary btn-sm">
          <Icon name="bell" size={14} aria-hidden="true" />
          Get alerts<span className="sr-only"> when the pool's trend changes</span>
        </Link>
      </div>
    </header>
  );

  // ------------------------------------------------------------------ chart
  const chart = (
    <div className="min-w-0" style={{ padding: narrow ? "18px 16px 14px" : "22px 24px 18px" }}>
      {earnings.isLoading ? (
        <div style={{ height: 330 }}><Skel /></div>
      ) : earnings.isError ? (
        <p style={{ fontSize: 14, color: "var(--text-3)", margin: 0, minHeight: 200 }}>Could not load the earnings history. It retries every minute.</p>
      ) : (
        <EarningsChart days={earnings.data ?? []} range={range} asTable={view === "table"} height={narrow ? 200 : 280}
          header={({ total, day, dayKept, hovering }) => (
            <div className={narrow ? "flex flex-col items-start gap-3" : "flex items-start justify-between gap-3"}>
              <div className="min-w-0">
                <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text-3)" }}>Extra earned by LPs</div>
                <div style={{ fontSize: narrow ? 28 : 34, fontWeight: 650, letterSpacing: "-0.02em", color: "var(--text)", lineHeight: 1.2, marginTop: 2 }}>
                  {fmtUsd(total)}
                </div>
                <div style={{ fontSize: 13, color: "var(--text-3)", marginTop: 2, minHeight: 20 }}>
                  {hovering && day
                    ? <>{longDay.format(new Date(`${day}T00:00:00Z`))}{dayKept > 0 && <> · <span style={{ color: "var(--up-ink)", fontWeight: 600 }}>+{fmtUsd(dayKept)}</span> that day</>}</>
                    : "All time, on top of the fees a plain pool earns"}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Seg label="Time range" value={range} onChange={setRange} options={RANGES} />
                <button type="button" className="btn btn-secondary btn-sm" aria-pressed={view === "table"}
                  aria-label={view === "table" ? "Show as chart" : "Show as table"} title={view === "table" ? "Show as chart" : "Show as table"}
                  onClick={() => setView(view === "table" ? "chart" : "table")} style={{ paddingInline: 10 }}>
                  <Icon name={view === "table" ? "chart" : "layers"} size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          )} />
      )}
    </div>
  );

  // ------------------------------------------------------------------ stats list
  const rows: { label: string; value: ReactNode; note?: ReactNode }[] = [
    {
      label: "Liquidity",
      value: snap.data ? fmtUsd(snap.data.tvl, { compact: true }) : snap.loading ? <Skel /> : "—",
      note: snap.data ? `${fmtNum(snap.data.weth, 0)} WETH · ${fmtNum(snap.data.usdc / 1e6, 2)}M USDC` : undefined,
    },
    {
      label: "Volume, all time",
      value: totals ? fmtUsd(totals.volume_usdc, { compact: true }) : <Skel />,
      note: totals ? `${fmtNum(totals.swap_count, 0)} swaps` : undefined,
    },
    { label: "Volume, 24h", value: totals ? fmtUsd(totals.volume_24h, { compact: totals.volume_24h > 99_999 }) : <Skel /> },
    {
      label: "Volume that paid extra",
      value: paid === null ? (earnings.isLoading ? <Skel /> : "—") : `${Math.round(paid * 100)}%`,
      note: paid === null ? undefined : (
        <span className="block" role="img" aria-label={`${Math.round(paid * 100)} percent of volume paid the trend spread`}
          style={{ height: 6, borderRadius: 3, background: "var(--track)", marginTop: 8, overflow: "hidden" }}>
          <span className="block" style={{ height: "100%", width: `${Math.max(2, paid * 100)}%`, borderRadius: 3, background: "var(--honey)" }} />
        </span>
      ),
    },
  ];
  const stats = (
    <dl className="min-w-0" style={{ margin: 0, padding: narrow ? "4px 16px 8px" : "10px 24px", borderLeft: narrow ? undefined : "1px solid var(--divider)", borderTop: narrow ? "1px solid var(--divider)" : undefined }}>
      {rows.map((row, k) => (
        <div key={row.label} style={{ padding: "14px 0", borderTop: k ? "1px solid var(--divider)" : undefined }}>
          <div className="flex items-baseline justify-between gap-3">
            <dt style={{ fontSize: 13, color: "var(--text-3)" }}>{row.label}</dt>
            <dd style={{ margin: 0, fontSize: 17, fontWeight: 600, color: "var(--text)", fontVariantNumeric: "tabular-nums" }}>{row.value}</dd>
          </div>
          {row.note && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2, textAlign: typeof row.note === "string" ? "right" : undefined }}>{row.note}</div>}
        </div>
      ))}
      {trend === "none" && a.risk.progress > 0.05 && (
        <div style={{ padding: "14px 0", borderTop: "1px solid var(--divider)" }}><RiskMeter risk={a.risk} /></div>
      )}
    </dl>
  );

  // ------------------------------------------------------------------ summary
  const summary = (
    <section className="card min-w-0" aria-labelledby="an-report" style={{ padding: 0 }}>
      <button type="button" id="an-report" className="w-full flex items-center justify-between gap-3" aria-expanded={summaryOpen === "open"} aria-controls="an-report-body"
        onClick={() => setSummaryOpen(summaryOpen === "open" ? "closed" : "open")}
        style={{ minHeight: 52, padding: narrow ? "0 16px" : "0 24px", fontSize: 14, fontWeight: 600, color: "var(--text)", cursor: "pointer", background: "transparent", textAlign: "left" }}>
        <span className="inline-flex items-center gap-2 min-w-0">
          <span style={{ color: "var(--lav)" }} aria-hidden="true"><Icon name="brain" size={16} /></span>
          Summary
          <span style={{ fontSize: 12, fontWeight: 500, color: "var(--muted)" }}>AI-written from these figures</span>
        </span>
        <Icon name={summaryOpen === "open" ? "minus" : "plus"} size={16} aria-hidden="true" />
      </button>
      {summaryOpen === "open" && (
        <div id="an-report-body" style={{ padding: narrow ? "16px" : "16px 24px 22px", borderTop: "1px solid var(--divider)" }}>
          <AiNote explained={report} title="Pool report" skeletonLines={8} />
        </div>
      )}
    </section>
  );

  return (
    <div className="px-3 sm:px-4 pt-5 pb-8 flex flex-col" style={{ gap: 16 }} aria-labelledby="an-title">
      {pageHead}
      <section className="card overflow-hidden" aria-label="Earnings and pool figures" style={{ padding: 0 }}>
        <div className="grid" style={{ gridTemplateColumns: narrow ? "minmax(0,1fr)" : "minmax(0,1fr) 320px" }}>
          {chart}
          {stats}
        </div>
      </section>
      {summary}
      <p style={{ fontSize: 12, color: "var(--muted)", textAlign: "center", margin: "4px auto 0" }}>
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
