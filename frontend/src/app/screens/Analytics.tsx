import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useParam } from "@/hooks/useParam";
import { usePoolSnapshot } from "@/hooks/usePoolSnapshot";
import { useDailyEarnings, usePoolTotals, useTape } from "@/hooks/useBackend";
import { Disclosure } from "@/components/ui/Disclosure";
import { EarningsChart, type EarningsRange } from "@/components/ui/EarningsChart";
import { Icon } from "@/components/ui/Icon";
import { Seg } from "@/components/ui/Panel";
import { Skel } from "@/components/ui/Skeleton";
import { Tape } from "@/components/ui/Tape";
import { fetchReport } from "@/lib/db";
import { fmtNum, fmtPct, fmtUsd, fmtWhen } from "@/lib/format";
import { queryFailed } from "@/lib/queryFailed";

/** Stats: how big the pool is, how much trades, and what its depositors were paid. A figure that
 *  cannot be read is a dash, never a zero. */

const RANGES: { id: EarningsRange; label: string }[] = [{ id: "30d", label: "30D" }, { id: "90d", label: "90D" }, { id: "all", label: "All" }];
const longDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export function Analytics() {
  const totals = usePoolTotals().data;
  const snap = usePoolSnapshot().data;
  const earnings = useDailyEarnings();
  const tape = useTape();
  const [range, setRange] = useParam<EarningsRange>("range", RANGES.map((r) => r.id), "all");
  const [view, setView] = useParam("view", ["chart", "table"] as const, "chart");
  const [ask, setAsk] = useState(false);
  const report = useQuery({ queryKey: ["report"], queryFn: fetchReport, enabled: ask, staleTime: 300_000, retry: 1 });

  const trendFee = snap ? Math.max(snap.buy, snap.sell) : null;

  return (
    <div className="screen" data-size="wide-single">
      <div className="screen-main">
        <dl className="stats card">
          <div><dt>Pool size</dt><dd>{snap ? fmtUsd(snap.tvl, { compact: true }) : "—"}</dd></div>
          <div><dt>Traded, all time</dt><dd>{totals ? fmtUsd(totals.volume_usdc, { compact: true }) : "—"}</dd></div>
          <div><dt>Swaps</dt><dd>{totals ? fmtNum(totals.swap_count, 0) : "—"}</dd></div>
          <div><dt>Trend fee now</dt><dd>{trendFee === null ? "—" : trendFee > 0 ? fmtPct(trendFee) : "None"}</dd></div>
        </dl>

        <section className="card" aria-label="Trend fees paid to depositors" style={{ padding: "18px 20px" }}>
          {queryFailed(earnings) ? <p className="empty-line">Could not load the earnings. Trying again every minute.</p>
            : earnings.isLoading ? <div style={{ height: 260 }}><Skel /></div>
            : (
              <EarningsChart days={earnings.data ?? []} range={range} asTable={view === "table"} height={230}
                header={({ total, day, dayKept, hovering }) => (
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="stat-label">Trend fees paid to depositors</h2>
                      <b className="screen-figure">{fmtUsd(total)}</b>
                      <p className="stat-sub">{hovering && day ? `${longDay.format(new Date(`${day}T00:00:00Z`))}${dayKept > 0 ? ` · +${fmtUsd(dayKept)}` : ""}` : "On top of the base fee every swap pays"}</p>
                    </div>
                    <div className="flex gap-2">
                      <Seg label="Range" value={range} onChange={setRange} options={RANGES} />
                      <Seg label="Show as" value={view} onChange={setView} options={[{ id: "chart", label: "Chart" }, { id: "table", label: "Table" }]} />
                    </div>
                  </div>
                )} />
            )}
        </section>

        <section className="card overflow-hidden" aria-label="More">
          <Disclosure label="Recent trades">
            <Tape bare title="Recent trades" rows={tape.rows} onLoadMore={tape.loadMore} hasMore={tape.hasMore} loadingMore={tape.loadingMore} maxHeight={360} empty="No trades yet." />
          </Disclosure>
          <Disclosure label="Written summary" onOpen={() => setAsk(true)}>
            {report.data ? <div className="prose-plain">{report.data.body.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}<small>Written by AI from this pool's figures on {fmtWhen(report.data.createdAt)}.</small></div>
              : report.isError ? <p className="empty-line">The summary is not available right now.</p>
              : <p className="empty-line">Writing…</p>}
          </Disclosure>
        </section>

        <Link to="/docs/alerts" className="quiet-toggle"><Icon name="bell" size={15} aria-hidden="true" /> Get an alert when the trend fee turns on</Link>
      </div>
    </div>
  );
}
