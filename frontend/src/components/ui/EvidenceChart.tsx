import { useMemo } from "react";
import type { DetectorPoint } from "@/lib/onchain";
import { useIsMobile } from "@/hooks/useMediaQuery";
import { useWidth } from "@/hooks/useWidth";

/**
 * How close the pool is to confirming an up-trend or a down-trend, against the line where a
 * trend is confirmed; stretches where a spread was charged are shaded. Labels stay plain on
 * purpose: the chart shows what happened, not how it is computed. Series are in chart
 * orientation (hook s_pos = chart down, price is inverted). Geometry is in real pixels.
 */
export function EvidenceChart({
  points,
  thresholdH,
  height = 180,
  loading = false,
}: {
  points: DetectorPoint[];
  thresholdH: number; // WAD-fraction units, same scale as s_pos / s_neg
  height?: number;
  loading?: boolean;
}) {
  const [wrapRef, measuredW] = useWidth<HTMLDivElement>();
  const mobile = useIsMobile();
  const W = measuredW || 640;
  const H = mobile ? Math.min(height, 150) : height;
  const PAD = { top: 10, right: 8, bottom: 10, left: 8 };
  const PROJ = 0; // no projection is drawn: the chart shows only what happened

  const model = useMemo(() => {
    const n = points.length;
    if (n < 2 || W <= PAD.left + PAD.right) return null;

    // Projected continuation: recent per-step drift, decaying 12%/step, floored at 0.
    const drift = (get: (p: DetectorPoint) => number) => {
      const tail = points.slice(-6);
      let d = 0;
      for (let i = 1; i < tail.length; i++) d += get(tail[i]) - get(tail[i - 1]);
      return d / Math.max(tail.length - 1, 1);
    };
    const extend = (get: (p: DetectorPoint) => number) => {
      const out: number[] = [];
      let v = get(points[n - 1]);
      let d = drift(get);
      for (let i = 0; i < PROJ; i++) {
        v = Math.max(0, v + d);
        d *= 0.88;
        out.push(v);
      }
      return out;
    };
    const projDown = extend((p) => p.s_pos); // hook s_pos = chart down evidence
    const projUp = extend((p) => p.s_neg); // hook s_neg = chart up evidence

    const total = n + PROJ;
    const top = Math.max(
      thresholdH * 1.6,
      ...points.map((p) => Math.max(p.s_pos, p.s_neg) * 1.15),
      ...projDown,
      ...projUp,
      1e-9,
    );
    const x = (i: number) => PAD.left + (i / (total - 1)) * (W - PAD.left - PAD.right);
    const y = (v: number) => H - PAD.bottom - (Math.min(v, top) / top) * (H - PAD.top - PAD.bottom);
    const path = (vals: number[], startIdx: number) =>
      vals.map((v, i) => `${i === 0 ? "M" : "L"}${x(startIdx + i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");

    // Contiguous kappa > 0 stretches in the real region become shaded lean bands.
    const bands: { x0: number; x1: number }[] = [];
    let start = -1;
    points.forEach((p, i) => {
      if (p.kappa > 0 && start < 0) start = i;
      if ((p.kappa === 0 || i === n - 1) && start >= 0) {
        bands.push({ x0: x(start), x1: x(p.kappa > 0 ? i : Math.max(i - 1, start)) });
        start = -1;
      }
    });

    const last = points[n - 1];
    return {
      downReal: path(points.map((p) => p.s_pos), 0),
      upReal: path(points.map((p) => p.s_neg), 0),
      downProj: path([last.s_pos, ...projDown], n - 1),
      upProj: path([last.s_neg, ...projUp], n - 1),
      leanBands: bands,
      seamX: x(n - 1),
      yOfH: y(thresholdH),
      dotDown: { cx: x(n - 1), cy: y(last.s_pos) },
      dotUp: { cx: x(n - 1), cy: y(last.s_neg) },
      maxY: top,
    };
  }, [points, thresholdH, W, H, PROJ]);

  return (
    <div ref={wrapRef} style={{ minWidth: 0 }}>
      {/* legend in normal flow so it can never collide with the plot on narrow screens */}
      <div className="flex items-center justify-between gap-x-3 gap-y-1 flex-wrap mb-1.5">
        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
          Trend signal · up and down
        </span>
        <span className="flex items-center gap-3 flex-wrap" style={{ fontSize: 12, fontWeight: 600 }}>
          <span style={{ color: "var(--up-ink)" }}>▬ up</span>
          <span style={{ color: "var(--down-ink)" }}>▬ down</span>
          <span style={{ color: "var(--honey-ink)" }}>┅ trend confirmed</span>
        </span>
      </div>

      <div
        className="relative rounded-md overflow-hidden"
        style={{ height: H, background: "var(--scope-bg)", border: "1px solid var(--border)" }}
      >
        {!model ? (
          <div className="flex items-center justify-center gap-2 px-4 text-center" style={{ height: "100%" }}>
            {loading && <span className="anim-pulse-dot" aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 99, background: "var(--lav)", flexShrink: 0 }} />}
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
              {loading ? "Loading pool history…" : "Waiting for the first readings from the pool."}
            </span>
          </div>
        ) : (
          <svg width={W} height={H} style={{ display: "block" }} role="img" aria-label="How close the pool is to confirming an up-trend or a down-trend over time. Shaded bands mark times when the pool was charging a spread.">
            {/* blocks where the curve was actually leaning */}
            {model.leanBands.map((b, i) => (
              <rect key={i} x={b.x0} y={PAD.top} width={Math.max(b.x1 - b.x0, 2)} height={H - PAD.top - PAD.bottom} fill="var(--honey)" opacity={0.1} />
            ))}
            {/* the line a trend is confirmed at */}
            <line x1={PAD.left} x2={W - PAD.right} y1={model.yOfH} y2={model.yOfH} stroke="var(--honey)" strokeWidth={1.4} strokeDasharray="5 4" opacity={0.85} />
            {/* real evidence trajectories */}
            <path d={model.upReal} fill="none" stroke="var(--up)" strokeWidth={1.8} strokeLinejoin="round" />
            <path d={model.downReal} fill="none" stroke="var(--down)" strokeWidth={1.8} strokeLinejoin="round" />
            {/* live-edge markers */}
            <circle {...model.dotUp} r={3} fill="var(--up)">
              <animate attributeName="opacity" values="1;.35;1" dur="1.6s" repeatCount="indefinite" />
            </circle>
            <circle {...model.dotDown} r={3} fill="var(--down)">
              <animate attributeName="opacity" values="1;.35;1" dur="1.6s" repeatCount="indefinite" />
            </circle>
          </svg>
        )}
      </div>

      {model && (
        <div className="flex items-center justify-between gap-x-3 gap-y-0.5 flex-wrap mt-1.5" style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
          <span>
            blocks {points[0].block_number} → {points[points.length - 1].block_number}
          </span>
          <span>shaded: spread active</span>
        </div>
      )}
    </div>
  );
}
