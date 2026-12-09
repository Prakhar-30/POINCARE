import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { EarningsDay } from "@/lib/db";
import { fmtUsd } from "@/lib/format";
import { useWidth } from "@/hooks/useWidth";

/**
 * Cumulative extra earned by LPs, one point per day with swaps, on a time axis.
 *
 * One series, so no legend: the chart's own header carries the name and the value, and the value
 * follows the crosshair (the exchange-chart convention), so a reader aims at a date, not a line.
 * The running total is taken over all history first and the range only crops it, so the line
 * always ends at the all-time figure the header shows.
 */

const dayFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const longFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const DAY = 86_400_000;
const t = (d: string) => Date.parse(`${d}T00:00:00Z`);

export type EarningsRange = "30d" | "90d" | "all";

type Point = EarningsDay & { total: number; ms: number };

/** Clean axis steps: 1, 2 or 5 times a power of ten. */
function niceStep(max: number, ticks: number) {
  const raw = max / ticks;
  const pow = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / pow;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * pow;
}

export function EarningsChart({
  days,
  range,
  asTable,
  height = 260,
  header,
}: {
  /** All days with swaps, oldest first. */
  days: EarningsDay[];
  range: EarningsRange;
  asTable: boolean;
  height?: number;
  /** Renders the header from the value under the crosshair (or the latest), so it can sit outside the plot. */
  header: (p: { total: number; day: string | null; dayKept: number; dayVolume: number; hovering: boolean }) => ReactNode;
}) {
  const [wrapRef, measuredW] = useWidth<HTMLDivElement>();
  const [idx, setIdx] = useState<number | null>(null);
  const readoutId = useId();

  const all: Point[] = useMemo(() => {
    let acc = 0;
    return days.map((d) => ({ ...d, total: (acc += d.kept), ms: t(d.day) }));
  }, [days]);

  const pts = useMemo(() => {
    if (range === "all" || !all.length) return all;
    const span = range === "30d" ? 30 : 90;
    const from = Date.now() - span * DAY;
    const inside = all.filter((p) => p.ms >= from);
    // Start the line at the total carried in from before the range, so the crop reads as a crop.
    const before = all.filter((p) => p.ms < from).at(-1);
    return before ? [{ ...before, ms: from, day: new Date(from).toISOString().slice(0, 10), kept: 0, volume: 0, swaps: 0, paidVolume: 0 }, ...inside] : inside;
  }, [all, range]);

  const last = all.at(-1);
  const sel = idx === null ? null : pts[idx];
  const head = header({
    total: sel?.total ?? last?.total ?? 0,
    day: sel?.day ?? null,
    dayKept: sel?.kept ?? 0,
    dayVolume: sel?.volume ?? 0,
    hovering: sel !== null,
  });

  if (!all.length) {
    return (
      <div ref={wrapRef}>
        {head}
        <div className="grid place-items-center" style={{ height, color: "var(--text-3)", fontSize: 14 }}>No swaps recorded yet</div>
      </div>
    );
  }

  if (asTable) {
    return (
      <div ref={wrapRef}>
        {head}
        <div className="overflow-auto" tabIndex={0} role="region" aria-label="Extra earned per day, scrollable"
          style={{ maxHeight: height, marginTop: 12, borderTop: "1px solid var(--divider)", overscrollBehavior: "contain" }}>
          <table className="w-full" style={{ borderCollapse: "collapse", fontSize: 13, fontVariantNumeric: "tabular-nums" }}>
            <caption className="sr-only">Volume and extra earned by LPs, per day</caption>
            <thead style={{ position: "sticky", top: 0, background: "var(--surface)" }}>
              <tr>
                {["Day", "Volume", "Extra earned", "Running total"].map((h, i) => (
                  <th key={h} scope="col" style={{ textAlign: i ? "right" : "left", padding: "10px 12px", fontSize: 12, fontWeight: 600, color: "var(--muted)", borderBottom: "1px solid var(--divider)" }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...pts].reverse().filter((p) => p.swaps > 0).map((p) => (
                <tr key={p.day} style={{ borderBottom: "1px solid var(--divider-2)" }}>
                  <th scope="row" style={{ textAlign: "left", padding: "9px 12px", fontWeight: 500, color: "var(--text-2)" }}>{longFmt.format(new Date(p.ms))}</th>
                  <td style={{ textAlign: "right", padding: "9px 12px", color: "var(--text-2)" }}>{fmtUsd(p.volume)}</td>
                  <td style={{ textAlign: "right", padding: "9px 12px", color: "var(--text)" }}>{fmtUsd(p.kept)}</td>
                  <td style={{ textAlign: "right", padding: "9px 12px", color: "var(--text)", fontWeight: 600 }}>{fmtUsd(p.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  const W = Math.max(280, measuredW || 720);
  const padL = 4, padR = 4, padT = 22, padB = 26;
  const plotH = height - padT - padB;
  const lo = pts[0].ms, hi = Math.max(pts.at(-1)!.ms, lo + DAY);
  const minTotal = range === "all" ? 0 : pts[0].total;
  const step = niceStep(Math.max(last!.total - minTotal, 1), 3);
  const yMin = Math.floor(minTotal / step) * step;
  const yMax = Math.max(yMin + step, Math.ceil(last!.total / step) * step);
  const x = (ms: number) => padL + ((ms - lo) / (hi - lo)) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * plotH;

  let line = "";
  pts.forEach((p, i) => (line += `${i ? "L" : "M"}${x(p.ms).toFixed(1)},${y(p.total).toFixed(1)}`));
  const area = `${line}L${x(pts.at(-1)!.ms).toFixed(1)},${y(yMin)}L${x(pts[0].ms).toFixed(1)},${y(yMin)}Z`;
  const grid: number[] = [];
  for (let v = yMin; v <= yMax + 1e-9; v += step) grid.push(v);
  const xTicks = [0, 1, 2, 3].map((k) => lo + ((hi - lo) * k) / 3);

  const nearest = (ms: number) => {
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].ms - ms) < Math.abs(pts[best].ms - ms)) best = i;
    return best;
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setIdx(nearest(lo + ((px - padL) / (W - padL - padR)) * (hi - lo)));
  };
  const onKey = (e: KeyboardEvent) => {
    const n = pts.length;
    const next: Record<string, number | null> = {
      ArrowRight: idx === null ? n - 1 : Math.min(n - 1, idx + 1),
      ArrowLeft: idx === null ? n - 1 : Math.max(0, idx - 1),
      Home: 0, End: n - 1, Escape: null,
    };
    if (!(e.key in next)) return;
    e.preventDefault();
    setIdx(next[e.key]);
  };

  return (
    <div ref={wrapRef}>
      <div id={readoutId} aria-live="polite">{head}</div>
      <div tabIndex={0} role="group" onKeyDown={onKey} onBlur={() => setIdx(null)} style={{ marginTop: 12, borderRadius: 8 }}
        aria-label={`Extra earned by LPs over time, ${dayFmt.format(new Date(lo))} to ${dayFmt.format(new Date(hi))}. Use the arrow keys to read each day.`}
        aria-describedby={readoutId}>
        <svg viewBox={`0 0 ${W} ${height}`} style={{ width: "100%", height, display: "block", touchAction: "pan-y" }} aria-hidden="true"
          onPointerDown={onMove} onPointerMove={onMove} onPointerLeave={() => setIdx(null)}
          onPointerUp={(e) => { if (e.pointerType !== "mouse") setIdx(null); }}
          onPointerCancel={() => setIdx(null)}>
          {grid.map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} stroke="var(--divider)" strokeWidth="1" />
              <text x={padL} y={y(v) - 6} fontSize="11" fill="var(--muted)">{fmtUsd(v, { compact: true })}</text>
            </g>
          ))}
          <path d={area} fill="var(--up)" fillOpacity="0.1" />
          <path d={line} fill="none" stroke="var(--up-deep)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {xTicks.map((ms, k) => (
            <text key={k} x={x(ms)} y={height - 6} fontSize="11" fill="var(--muted)"
              textAnchor={k === 0 ? "start" : k === xTicks.length - 1 ? "end" : "middle"}>{(hi - lo > 200 * DAY ? monthFmt : dayFmt).format(new Date(ms))}</text>
          ))}
          {sel && (
            <g pointerEvents="none">
              <line x1={x(sel.ms)} x2={x(sel.ms)} y1={padT} y2={y(yMin)} stroke="var(--text-3)" strokeWidth="1" />
              <circle cx={x(sel.ms)} cy={y(sel.total)} r="4.5" fill="var(--up-deep)" stroke="var(--surface)" strokeWidth="2" />
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
