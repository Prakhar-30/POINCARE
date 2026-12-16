import { useMemo, type ReactNode } from "react";
import { useDailyEarnings } from "@/hooks/useBackend";
import { EarningsChart } from "@/components/ui/EarningsChart";
import { Icon } from "@/components/ui/Icon";
import { Skel } from "@/components/ui/Skeleton";
import { fmtPct, fmtUsd } from "@/lib/format";
import type { LpEvent, PoolTotals } from "@/lib/db";

const EXAMPLE_DEPOSIT = 10_000;
const longDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/**
 * What liquidity here has earned, in the terms a depositor decides on. Outcomes only, from recorded
 * swaps and the wallet's own deposits; nothing about how the pool decides when to charge.
 *
 *   left   the pool-wide running total kept for LPs (the trend spread, on top of the base fee)
 *   right  for a wallet with a position: its value against simply holding what it deposited, and
 *          its share of what was kept since its first deposit. Without one: what the pool has kept
 *          per $1M traded, and what a $10,000 deposit's share of that would be at today's size.
 *
 * Every figure says what it is measured against. None is a forecast.
 */
export function LpEarnings({ price, tvl, sharePct, positionValue, totals, lpEvents }: {
  price: number;
  tvl: number;
  sharePct: number;
  positionValue: number;
  totals: PoolTotals | undefined;
  lpEvents: LpEvent[];
}) {
  const earnings = useDailyEarnings();
  const days = earnings.data ?? [];

  // Held instead: the tokens this wallet put in (less what it took out), valued at today's price.
  const mine = useMemo(() => {
    if (!(sharePct > 0) || lpEvents.length === 0) return null;
    let usdc = 0;
    let weth = 0;
    let first: string | null = null;
    for (const e of lpEvents) {
      const sign = e.kind === "add" ? 1 : -1;
      usdc += sign * (Number(e.amount0) || 0);
      weth += sign * (Number(e.amount1) || 0);
      if (e.kind === "add" && e.ts && (!first || e.ts < first)) first = e.ts;
    }
    if (usdc <= 0 && weth <= 0) return null;
    const held = Math.max(0, usdc) + Math.max(0, weth) * price;
    const since = first ? first.slice(0, 10) : null;
    const keptSince = since ? days.filter((d) => d.day >= since).reduce((a, d) => a + d.kept, 0) : 0;
    return { held, since, keptSince };
  }, [sharePct, lpEvents, price, days]);

  const perMillion = totals && totals.volume_usdc > 0 ? (totals.lvr_avoided / totals.volume_usdc) * 1e6 : null;
  const exampleShare = tvl > 0 ? EXAMPLE_DEPOSIT / (tvl + EXAMPLE_DEPOSIT) : 0;

  const diff = mine ? positionValue - mine.held : 0;

  return (
    <section className="card min-w-0" aria-labelledby="lp-earn-title" style={{ padding: 0 }}>
      <div className="flex items-center gap-2 px-5 pt-4 pb-3" style={{ borderBottom: "1px solid var(--divider)" }}>
        <Icon name="spark" size={15} aria-hidden="true" style={{ color: "var(--green-label)" }} />
        <h2 id="lp-earn-title" className="font-display" style={{ fontSize: 16, fontWeight: 650, color: "var(--text)" }}>What LPs earn here</h2>
      </div>

      <div className="grid lg:grid-cols-2">
        {/* pool-wide history */}
        <div className="min-w-0" style={{ padding: "16px 20px 14px" }}>
          {earnings.isLoading ? (
            <div style={{ height: 220 }}><Skel /></div>
          ) : earnings.isError || days.length === 0 ? (
            <p className="lg:min-h-[120px]" style={{ fontSize: 13, color: "var(--text-3)", margin: 0 }}>
              {earnings.isError ? "Could not load the earnings history. It retries every minute." : "No swaps recorded yet."}
            </p>
          ) : (
            <EarningsChart days={days} range="all" asTable={false} height={150}
              header={({ total, day, dayKept, hovering }) => (
                <div className="min-w-0">
                  <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)" }}>Kept for LPs, all time</div>
                  <div className="font-display" style={{ fontSize: 26, fontWeight: 650, color: "var(--green-label)", lineHeight: 1.2 }}>{fmtUsd(total)}</div>
                  <div style={{ fontSize: 12, color: "var(--text-3)", minHeight: 18 }}>
                    {hovering && day
                      ? <>{longDay.format(new Date(`${day}T00:00:00Z`))}{dayKept > 0 && <> · +{fmtUsd(dayKept)} that day</>}</>
                      : "The trend spread, on top of the base fee every swap pays"}
                  </div>
                </div>
              )} />
          )}
        </div>

        {/* the depositor's own view */}
        <div className="lp-earn-side min-w-0 flex flex-col" style={{ padding: "16px 20px 18px", gap: 12 }}>
          {mine ? (
            <>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)" }}>Your liquidity against holding</div>
              <dl className="flex flex-col" style={{ gap: 7 }}>
                <Line label="Your position now" value={fmtUsd(positionValue, { dp: 2 })} strong />
                <Line label="Held instead" value={fmtUsd(mine.held, { dp: 2 })} />
                <Line label="Difference" value={`${diff >= 0 ? "+" : "−"}${fmtUsd(Math.abs(diff), { dp: 2 })}${mine.held > 0 ? ` (${diff >= 0 ? "+" : "−"}${fmtPct(Math.abs(diff) / mine.held, Math.abs(diff) / mine.held < 0.001 ? 3 : 2)})` : ""}`}
                  color={diff >= 0 ? "var(--up-ink)" : "var(--down-ink)"} strong />
              </dl>
              <Box>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--green-label)" }}>Kept for LPs since your first deposit</div>
                <div className="font-display" style={{ fontSize: 20, fontWeight: 650, color: "var(--green-label)", lineHeight: 1.25 }}>
                  {earnings.isLoading ? <Skel w="6ch" /> : fmtUsd(mine.keptSince * sharePct, { dp: 2 })}
                </div>
                <div style={{ fontSize: 12, color: "var(--green-sub)", lineHeight: 1.5 }}>
                  Your {fmtPct(sharePct, sharePct < 0.0001 ? 4 : 2)} share of {fmtUsd(mine.keptSince, { dp: 2 })} kept since {mine.since ? longDay.format(new Date(`${mine.since}T00:00:00Z`)) : "you joined"}, at your current share.
                </div>
              </Box>
              <p style={{ fontSize: 12, lineHeight: 1.5, color: "var(--text-3)", margin: 0 }}>
                Held instead is the USDC and WETH you deposited, less what you withdrew, valued at today's price. The difference includes what your share earned and the effect of price moves on a two-token position. From deposits made in this app.
              </p>
            </>
          ) : (
            <>
              <div style={{ fontSize: 12, fontWeight: 600, color: "var(--text-3)" }}>Per $1M traded</div>
              <div className="font-display" style={{ fontSize: 26, fontWeight: 650, color: "var(--text)", lineHeight: 1.2 }}>
                {perMillion === null ? (totals ? "—" : <Skel w="7ch" />) : fmtUsd(perMillion, { dp: 0 })}
                <span style={{ fontSize: 13, fontWeight: 600, color: "var(--text-3)", fontFamily: "var(--font-sans)" }}> kept for LPs</span>
              </div>
              <Box>
                <div style={{ fontSize: 12, fontWeight: 600, color: "var(--green-label)" }}>A {fmtUsd(EXAMPLE_DEPOSIT, { dp: 0 })} deposit today</div>
                <div className="font-display" style={{ fontSize: 20, fontWeight: 650, color: "var(--green-label)", lineHeight: 1.25 }}>
                  {perMillion === null || !(exampleShare > 0) ? "—" : `≈ ${fmtUsd(perMillion * exampleShare, { dp: 2 })} per $1M traded`}
                </div>
                <div style={{ fontSize: 12, color: "var(--green-sub)", lineHeight: 1.5 }}>
                  {exampleShare > 0 ? `${fmtPct(exampleShare, exampleShare < 0.0001 ? 4 : 3)} of the pool at its current size, plus the same share of the base fee.` : "Waiting for the pool's size."}
                </div>
              </Box>
              <p style={{ fontSize: 12, lineHeight: 1.5, color: "var(--text-3)", margin: 0 }}>
                {totals && totals.volume_usdc > 0 ? `From ${fmtUsd(totals.volume_usdc, { compact: true })} of recorded volume. ` : ""}Past flow, not a forecast: what a deposit earns depends on how much trades and how much of it runs with a trend.
              </p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function Box({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl flex flex-col" style={{ gap: 2, padding: "12px 14px", background: "var(--green-bg)", border: "1px solid var(--green-border)" }}>
      {children}
    </div>
  );
}

function Line({ label, value, color, strong }: { label: string; value: ReactNode; color?: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3" style={{ fontSize: 13 }}>
      <dt style={{ color: "var(--text-3)" }}>{label}</dt>
      <dd style={{ color: color ?? (strong ? "var(--text)" : "var(--text-2)"), fontWeight: strong ? 750 : 650, textAlign: "right" }}>{value}</dd>
    </div>
  );
}
