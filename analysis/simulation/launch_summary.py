#!/usr/bin/env python3
"""
Summarise test/launch/LaunchBacktest.t.sol (launch/results_*.csv) into launch/summary.md.

Two comparisons per variant and flow level, as medians across tokens and win counts:
  - against the plain 1% pool, the fee most launch pools charge;
  - at matched trader cost: the plain-fee frontier (0.3% to 5%) interpolated to the cost the
    variant charged uninformed orders on the same token, so a variant cannot win simply by
    charging more.
Tokens are split by launch date: the earlier half calibrated the launch variants, the later
half is reported separately as out-of-sample.
"""
import csv, glob, os, statistics as st
from collections import defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(HERE, "launch")
PLAIN = ["plain 0.3%", "plain 1%", "plain 2%", "plain 3%", "plain 5%"]


def load():
    rows = defaultdict(dict)  # (token, flow) -> variant -> row
    for path in sorted(glob.glob(os.path.join(D, "results_*.csv"))):
        for r in csv.DictReader(open(path)):
            for k in ("lp", "hodl", "arb", "cost", "revenue"):
                r[k] = int(r[k]) / 1e18
            r["spread_bars"] = int(r["spread_bars"])
            rows[(int(r["token"]), int(r["flow_bps"]))][r["variant"]] = r
    tokens = list(csv.DictReader(open(os.path.join(D, "tokens.csv"))))
    return rows, tokens


def frontier_lp(plain, cost):
    """Plain-pool LP value at `cost`, linear between the two fee levels around it."""
    pts = sorted((p["cost"], p["lp"]) for p in plain)
    if cost <= pts[0][0]:
        return None  # cheaper than the cheapest plain pool: no fair comparison
    for (c0, l0), (c1, l1) in zip(pts, pts[1:]):
        if c0 <= cost <= c1:
            return l0 + (l1 - l0) * (cost - c0) / (c1 - c0) if c1 > c0 else max(l0, l1)
    return None  # dearer than the dearest plain pool


def bps(a, b):
    return (a - b) / b * 1e4


def stats(rows, ids, v, f):
    """Per-token comparisons of variant v at flow f: bps vs plain 1%, relative arb and trader
    cost vs plain 1%, bps vs the fixed-fee frontier at the same cost, bps vs holding."""
    lp, arb, cost, matched, hodl = [], [], [], [], []
    for t in ids:
        g = rows.get((t, f))
        if not g or v not in g or "plain 1%" not in g:
            continue
        r, p1 = g[v], g["plain 1%"]
        lp.append(bps(r["lp"], p1["lp"]))
        arb.append(r["arb"] / p1["arb"] - 1 if p1["arb"] else 0)
        cost.append(r["cost"] / p1["cost"] - 1 if p1["cost"] else 0)
        hodl.append(bps(r["lp"], r["hodl"]))
        fl = frontier_lp([g[p] for p in PLAIN if p in g], r["cost"])
        if fl is not None:
            matched.append(bps(r["lp"], fl))
    return lp, arb, cost, matched, hodl


def table(rows, ids, variants, flows):
    out = ["| Variant | Flow | LP vs plain 1% (median bps) | Beats plain 1% | Arb vs plain 1% (median) | Trader cost vs plain 1% (median) | LP vs fixed fee at the same cost (median bps) | Beats it | LP vs holding (median bps) |",
           "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for v in variants:
        for f in flows:
            lp, arb, cost, matched, hodl = stats(rows, ids, v, f)
            if not lp:
                continue
            m = f"{st.median(matched):+.0f}" if matched else "n/a"
            w = f"{sum(x > 0 for x in matched)}/{len(matched)}" if matched else "n/a"
            out.append(f"| {v} | {f / 100:.2f}% | {st.median(lp):+.0f} | {sum(x > 0 for x in lp)}/{len(lp)} | "
                       f"{st.median(arb):+.1%} | {st.median(cost):+.1%} | {m} | {w} | {st.median(hodl):+.0f} |")
    return "\n".join(out)


def choose(rows, ids, variants, flows):
    """The launch candidate with the best matched-cost LP result, averaged over the flow levels:
    the rule fixed before the replay, applied to the calibration half only."""
    def score(v):
        meds = [st.median(m) for f in flows if (m := stats(rows, ids, v, f)[3])]
        return sum(meds) / len(meds) if meds else float("-inf")
    candidates = [v for v in variants if not v.startswith("plain") and v != "deployed" and "cut" not in v]
    return max(candidates, key=score)


def main():
    rows, tokens = load()
    variants = sorted({v for g in rows.values() for v in g}, key=lambda v: (v.startswith("plain"), v))
    flows = sorted({f for (_t, f) in rows})
    ids = sorted({t for (t, _f) in rows})
    half = len(tokens) // 2  # tokens.csv is in launch order
    cal = [t for t in ids if t < half]
    hold = [t for t in ids if t >= half]
    moves = [float(t["end_vs_start"]) for t in tokens]
    md = [
        "# Launch backtest summary",
        "",
        f"{len(ids)} tokens, first day of trading at 5-minute bars. Day-end price vs launch: median "
        f"{st.median(moves):.2f}x, {sum(m < 1 for m in moves)} of {len(moves)} below their launch price.",
        "",
        "## All tokens",
        "",
        table(rows, ids, variants, flows),
        "",
        f"## Calibration half (first {len(cal)} launches)",
        "",
        table(rows, cal, variants, flows),
        "",
        f"Chosen on this half: **{choose(rows, cal, variants, flows)}**.",
        "",
        f"## Out-of-sample half (last {len(hold)} launches)",
        "",
        table(rows, hold, variants, flows),
        "",
    ]
    cut = [v for v in variants if "cut" in v]
    for v in cut:
        rev = [g[v]["revenue"] / (g[v]["lp"] + g[v]["revenue"]) * 1e4 for g in rows.values() if v in g]
        md += [f"Protocol revenue, {v}: median {st.median(rev):.0f} bps of pool value over the day.", ""]
    open(os.path.join(D, "summary.md"), "w").write("\n".join(md))
    print("\n".join(md))


if __name__ == "__main__":
    main()
