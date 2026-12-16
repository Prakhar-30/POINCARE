#!/usr/bin/env python3
"""
Summarise the three-month replay (LaunchBacktest.t.sol with POINCARE_LAUNCH_DIR set to
launch_quarter/) into launch_quarter/summary.md, around one question: how much less does
arbitrage take from LPs (loss-versus-rebalancing, LVR) in a Poincaré launch pool than in a plain
pool, and what does it cost traders.

LVR here is the arbitrageurs' profit after the pool's fee and spread: what LPs lose to informed
flow. Every pool starts at 1,000 + 1,000 at the launch price, so amounts are shown as a share of
that starting value and are comparable across tokens.
"""
import csv, os, statistics as st

import launch_summary as ls

ls.D = os.path.join(ls.HERE, "launch_quarter")
START = 2_000.0  # starting pool value, in the quote token at the launch price
POINCARE = "1% + adaptive 10% at 2 sigma"  # what every launch pool runs (PoincareLaunchConfig)
BASES = ["plain 1%", "plain 0.3%"]


def pct(x):
    return f"{x * 100:+.1f}%"


def main():
    rows, tokens = ls.load()
    flows = sorted({f for _t, f in rows})
    out = ["# Three-month launch backtest", ""]
    out.append(f"{len(tokens)} tokens, first 90 days of trading at hourly bars, replayed through the hook. "
               "LVR is arbitrage profit taken from LPs, as a share of the starting pool value.")
    out += ["", "## LVR reduction, Poincaré launch pool against plain pools", "",
            "| Flow | Baseline | LVR baseline (median) | LVR Poincaré (median) | LVR reduced (median) | Tokens reduced | LP value vs baseline (median bps) | Trader cost vs baseline (median) |",
            "|---:|---|---:|---:|---:|---:|---:|---:|"]
    for f in flows:
        for base in BASES:
            red, lpb, cost, lb, lp_ = [], [], [], [], []
            for t in tokens:
                v = rows[(int(t["id"]), f)]
                b, p = v[base], v[POINCARE]
                lb.append(b["arb"] / START)
                lp_.append(p["arb"] / START)
                red.append(1 - p["arb"] / b["arb"] if b["arb"] > 0 else 0)
                lpb.append(ls.bps(p["lp"], b["lp"]))
                cost.append(p["cost"] / b["cost"] - 1 if b["cost"] > 0 else 0)
            out.append(f"| {f / 100:.2f}% | {base} | {st.median(lb) * 100:.1f}% | {st.median(lp_) * 100:.1f}% | "
                       f"{st.median(red) * 100:.1f}% | {sum(r > 0 for r in red)}/{len(red)} | {st.median(lpb):+.0f} | {pct(st.median(cost))} |")
    out += ["", "## Per token, 1% flow, against plain 1%", "",
            "| Token | Chain | Quote | Launched | Price after 90 days | LVR plain 1% | LVR Poincaré | Reduced | LP value vs plain 1% (bps) |",
            "|---|---|---|---|---:|---:|---:|---:|---:|"]
    f = 100 if 100 in flows else flows[len(flows) // 2]
    for t in tokens:
        v = rows[(int(t["id"]), f)]
        b, p = v["plain 1%"], v[POINCARE]
        red = 1 - p["arb"] / b["arb"] if b["arb"] > 0 else 0
        out.append(f"| {t['symbol']} | {t['chain']} | {t['quote']} | {t['launched'][:10]} | {float(t['end_vs_start']):.2f}x | "
                   f"{b['arb'] / START * 100:.1f}% | {p['arb'] / START * 100:.1f}% | {red * 100:.1f}% | {ls.bps(p['lp'], b['lp']):+.0f} |")
    path = os.path.join(ls.D, "summary.md")
    open(path, "w").write("\n".join(out) + "\n")
    print("\n".join(out))


if __name__ == "__main__":
    main()
