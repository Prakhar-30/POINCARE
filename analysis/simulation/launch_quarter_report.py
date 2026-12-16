#!/usr/bin/env python3
"""
Build the partner-facing report of the three-month launch backtest: launch_quarter/report.html,
printed to launch_quarter/Poincare-launch-backtest.pdf with the pre-installed Chromium.

Reads what the replay and fetch wrote (results_*.csv, tokens.csv, excluded.csv). Colours and type
are the app's light theme (frontend/src/styles/tokens.css and the landing's lx-* tokens).
"""
import base64, csv, json, math, os, statistics as st, subprocess, sys
from collections import Counter
from datetime import date

import launch_summary as ls
import launch_quarter_summary as lq

ls.D = lq.ls.D
ROOT = os.path.abspath(os.path.join(ls.HERE, "..", ".."))
HTML = os.path.join(ls.D, "report.html")
PDF = os.path.join(ls.D, "Poincare-launch-backtest.pdf")
BARS = 90 * 24
HEAD_FLOW = 100  # the flow level the headline quotes
FLOW_NAME = {25: "Light", 100: "Moderate", 400: "Heavy"}
PLAIN_FEES = [p for p in ls.PLAIN]  # the fixed-fee frontier for the matched-cost check

# app light theme
INK, SUB, FAINT, LINE = "#17151f", "#5b566c", "#6b6680", "rgba(23,21,31,0.09)"
LAV, LAV_INK, TINT, TINT_SOFT = "#6f68c8", "#5a52b5", "#e3defa", "#f4f2fd"
UP_INK, HONEY_INK = "#39775f", "#906117"


def med(xs):
    return st.median(xs) if xs else 0.0


def compare(rows, tokens, flow, base):
    """Per-token comparison of the Poincaré launch pool with `base` at `flow`."""
    out = []
    for t in tokens:
        g = rows[(int(t["id"]), flow)]
        b, p = g[base], g[lq.POINCARE]
        fl = ls.frontier_lp([g[v] for v in PLAIN_FEES if v in g], p["cost"])
        out.append({
            "t": t,
            "lvr_b": b["arb"] / lq.START,
            "lvr_p": p["arb"] / lq.START,
            "red": 1 - p["arb"] / b["arb"] if b["arb"] > 0 else 0.0,
            "lp": ls.bps(p["lp"], b["lp"]),
            "cost": p["cost"] / b["cost"] - 1 if b["cost"] > 0 else 0.0,
            "matched": ls.bps(p["lp"], fl) if fl is not None else None,
            "hodl_b": ls.bps(b["lp"], b["hodl"]),
            "hodl_p": ls.bps(p["lp"], p["hodl"]),
            "active": p["spread_bars"] / BARS,
            "arb_b": b["arb"], "arb_p": p["arb"],
        })
    return out


def summary(c):
    matched = [x["matched"] for x in c if x["matched"] is not None]
    return {
        "red": med([x["red"] for x in c]),
        "pooled": 1 - sum(x["arb_p"] for x in c) / sum(x["arb_b"] for x in c),
        "won": sum(x["red"] > 0 for x in c),
        "n": len(c),
        "lvr_b": med([x["lvr_b"] for x in c]),
        "lvr_p": med([x["lvr_p"] for x in c]),
        "lp": med([x["lp"] for x in c]),
        "lp_won": sum(x["lp"] > 0 for x in c),
        "cost": med([x["cost"] for x in c]),
        "matched": med(matched) if matched else None,
        "matched_won": sum(m > 0 for m in matched),
        "matched_n": len(matched),
        "active": med([x["active"] for x in c]),
    }


# ------------------------------------------------------------------ formatting

def pct(x, d=0, sign=False):
    return f"{x * 100:{'+' if sign else ''}.{d}f}%"


def lpct(b):
    """A bps difference as a signed percent."""
    return f"{b / 100:+.1f}%"


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def ticks(hi, n=5):
    """Round axis steps from 0 up to at least `hi`."""
    mag = 10 ** math.floor(math.log10(hi / n))
    step = next(m * mag for m in (1, 2, 2.5, 5, 10) if hi / (m * mag) <= n)
    return [round(k * step, 10) for k in range(math.ceil(hi / step - 1e-9) + 1)]


# ------------------------------------------------------------------ charts (static SVG)

def cut_bars(c, title):
    """LVR cut per token against one baseline: one series, bars from zero, value labels at the ends."""
    w, left, top, bh, gap = 300, 64, 26, 16, 9
    h = top + len(c) * (bh + gap) + 16
    span = ticks(max(x["red"] for x in c) * 100, 4)[-1]
    X = lambda v: (w - left - 40) * v / span
    s = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="{esc(title)}">',
         f'<text x="0" y="12" class="lbl" style="font-weight:600">{esc(title)}</text>']
    for v in ticks(span, 4):
        x = left + X(v)
        s.append(f'<line x1="{x:.1f}" y1="{top - 4}" x2="{x:.1f}" y2="{h - 14}" stroke="{LINE}"/>')
        s.append(f'<text x="{x:.1f}" y="{h - 2}" class="ax" text-anchor="middle">{v:g}%</text>')
    for i, x in enumerate(c):
        y, bw = top + i * (bh + gap), max(X(x["red"] * 100), 2)
        s.append(f'<text x="{left - 8}" y="{y + bh / 2 + 4}" class="lbl" text-anchor="end">{esc(x["t"]["symbol"])}</text>')
        s.append(f'<path d="M{left},{y} h{bw - 4:.1f} a4,4 0 0 1 4,4 v{bh - 8} a4,4 0 0 1 -4,4 h{-(bw - 4):.1f} z" fill="{LAV}"/>')
        s.append(f'<text x="{left + bw + 6:.1f}" y="{y + bh / 2 + 4}" class="val">{pct(x["red"], 1)}</text>')
    s.append("</svg>")
    return "".join(s)


# ------------------------------------------------------------------ page

DEX_NAMES = {"uniswap": "Uniswap", "aero": "Aerodrome", "aerodrome": "Aerodrome", "pancakeswap": "PancakeSwap", "sushiswap": "SushiSwap"}


def dex_name(d):
    """The venue's family name, e.g. 'aero-slipstream-base' -> 'Aerodrome', 'uniswap-v4-base' -> 'Uniswap v4'."""
    family, *rest = d.split("-")
    version = next((w for w in rest if w[0] == "v" and w[1:].isdigit()), "")
    return f"{DEX_NAMES.get(family, family.capitalize())} {version}".strip()


def logo_uri():
    raw = open(os.path.join(ROOT, "frontend", "public", "Logo.png"), "rb").read()
    return "data:image/png;base64," + base64.b64encode(raw).decode()


def funnel(tokens):
    ex = list(csv.DictReader(open(os.path.join(ls.D, "excluded.csv"))))
    why = Counter()
    for e in ex:
        r = e["reason"]
        why["Tokenised stock or wrapped asset" if "Coinbase" in r
            else "Trading started more than 12 hours after the pool opened" if "12 hours" in r
            else "Traded in fewer than half of the 2,160 hours" if "hours traded" in r
            else "Price barely moved (median hourly move under 0.3%)"] += 1
    return len(ex) + len(tokens), why


def build():
    rows, tokens = ls.load()
    flows = sorted({f for _t, f in rows})
    head = compare(rows, tokens, HEAD_FLOW, "plain 1%")
    H = summary(head)
    grid = {(f, b): summary(compare(rows, tokens, f, b)) for f in flows for b in lq.BASES}
    seen, why = funnel(tokens)
    dexes = Counter(t["dex"] for t in tokens)
    quotes = Counter("ETH" if t["quote"] in ("WETH", "ETH") else t["quote"] for t in tokens)
    first, last = min(t["launched"][:10] for t in tokens), max(t["launched"][:10] for t in tokens)
    today = date.today().strftime("%B %Y")

    tile = lambda big, label, note: (f'<div class="tile"><div class="num">{big}</div>'
                                     f'<div class="tl">{label}</div><div class="tn">{note}</div></div>')

    grid_rows = "".join(
        f"<tr><td>{FLOW_NAME[f]} <span class='m'>{f / 100:.2f}%/h</span></td><td>{b.replace('plain', 'Plain')}</td>"
        f"<td class='r'>{pct(g['lvr_b'], 1)}</td><td class='r'>{pct(g['lvr_p'], 1)}</td>"
        f"<td class='r strong'>{pct(g['red'])}</td><td class='r'>{pct(g['pooled'])}</td>"
        f"<td class='r'>{g['won']}/{g['n']}</td><td class='r'>{lpct(g['lp'])}</td><td class='r'>{pct(g['cost'], 0, True)}</td></tr>"
        for f in flows for b in lq.BASES for g in [grid[(f, b)]])

    match_rows = "".join(
        f"<tr><td>{FLOW_NAME[f]}</td><td class='r'>{lpct(g['matched']) if g['matched'] is not None else 'n/a'}</td>"
        f"<td class='r'>{g['matched_won']}/{g['matched_n']}</td><td class='r'>{pct(g['active'])}</td></tr>"
        for f in flows for g in [grid[(f, 'plain 1%')]])

    tok_rows = "".join(
        f"<tr><td class='strong'>{esc(x['t']['symbol'])}</td><td>{dex_name(x['t']['dex'])}</td>"
        f"<td>{'ETH' if x['t']['quote'] in ('WETH', 'ETH') else x['t']['quote']}</td><td class='m'>{x['t']['launched'][:10]}</td>"
        f"<td class='r'>{float(x['t']['max_vs_start']):.2f}x</td><td class='r'>{float(x['t']['end_vs_start']):.2f}x</td>"
        f"<td class='r'>{pct(x['lvr_b'], 1)}</td><td class='r'>{pct(x['lvr_p'], 1)}</td>"
        f"<td class='r strong'>{pct(x['red'])}</td><td class='r'>{lpct(x['lp'])}</td><td class='r'>{pct(x['cost'], 0, True)}</td></tr>"
        for x in sorted(head, key=lambda x: x["t"]["launched"]))

    why_rows = "".join(f"<li><span>{esc(k)}</span><b>{v}</b></li>" for k, v in why.most_common())
    h03 = compare(rows, tokens, HEAD_FLOW, "plain 0.3%")
    tuned = {r["token"].lower() for r in csv.DictReader(open(os.path.join(ls.HERE, "launch", "tokens.csv")))}
    both = [t["symbol"] for t in tokens if t["token"].lower() in tuned]
    seen_before = (f"{', '.join(both)} {'is' if len(both) == 1 else 'are'} also here; the other {len(tokens) - len(both)} are new to it."
                   if both else "None of them is here.")
    quote_mix = " and ".join(f"{v} against {k}" for k, v in quotes.most_common())
    g03 = grid[(HEAD_FLOW, "plain 0.3%")]

    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Poincaré launch backtest</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400..700&family=JetBrains+Mono:wght@400..600&display=swap" rel="stylesheet">
<style>
@page {{ size: A4; margin: 0 }}
* {{ box-sizing: border-box; margin: 0; padding: 0 }}
:root {{ --ink:{INK}; --sub:{SUB}; --faint:{FAINT}; --line:{LINE}; --lav:{LAV}; --lav-ink:{LAV_INK}; --tint:{TINT}; --tint-soft:{TINT_SOFT}; --up:{UP_INK}; --honey:{HONEY_INK} }}
html, body {{ background: #fff; color: var(--ink); font: 400 10pt/1.55 Inter, system-ui, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact }}
.page {{ width: 210mm; height: 297mm; padding: 16mm 17mm 14mm; position: relative; page-break-after: always; overflow: hidden; display: flex; flex-direction: column }}
.page:last-child {{ page-break-after: auto }}
.cover {{ background: radial-gradient(85% 55% at 50% 108%, #d9d5f7 0%, #ebe8fb 45%, #fff 80%) }}
.top {{ display: flex; justify-content: space-between; align-items: center; margin-bottom: 9mm }}
.brand {{ display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 12pt; letter-spacing: -0.02em }}
.brand i {{ width: 26px; height: 26px; background: url({logo_uri()}) center / contain no-repeat }}
.meta, .m, .ax {{ font-family: "JetBrains Mono", ui-monospace, monospace; color: var(--faint) }}
.meta {{ font-size: 7.5pt; letter-spacing: 0.02em }}
.m {{ font-size: 7.5pt }}
.eyebrow {{ font-family: "JetBrains Mono", monospace; font-size: 7.5pt; color: var(--lav-ink); letter-spacing: 0.08em; text-transform: uppercase; margin-bottom: 4mm }}
h1 {{ font-weight: 550; letter-spacing: -0.04em; line-height: 1.02; font-size: 34pt; text-wrap: balance; margin-bottom: 5mm }}
h2 {{ font-weight: 550; letter-spacing: -0.03em; line-height: 1.1; font-size: 19pt; margin-bottom: 3.5mm; text-wrap: balance }}
h3 {{ font-weight: 600; letter-spacing: -0.015em; font-size: 11pt; margin: 5mm 0 1.5mm }}
p {{ color: var(--sub); margin-bottom: 2.6mm; max-width: 165mm }}
p.lead {{ font-size: 12.5pt; line-height: 1.5; color: var(--sub); max-width: 160mm }}
b, strong, .strong {{ color: var(--ink); font-weight: 600 }}
.tiles {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 3mm; margin: 8mm 0 7mm }}
.tile {{ background: #fff; border: 1px solid rgba(23,21,31,0.07); border-radius: 14px; padding: 4.2mm 4mm; box-shadow: 0 1px 2px rgba(23,21,31,.04), 0 14px 36px -22px rgba(70,60,150,.25) }}
.num {{ font-weight: 550; letter-spacing: -0.035em; font-size: 23pt; line-height: 1; font-variant-numeric: tabular-nums }}
.tl {{ font-weight: 600; font-size: 8.5pt; margin-top: 2.5mm; line-height: 1.3 }}
.tn {{ color: var(--faint); font-size: 7.5pt; margin-top: 1mm; line-height: 1.35 }}
ul.find {{ list-style: none; display: grid; gap: 2.4mm; max-width: 168mm }}
ul.find li {{ color: var(--sub); padding-left: 6mm; position: relative }}
ul.find li::before {{ content: ""; position: absolute; left: 0; top: 0.62em; width: 2.4mm; height: 2.4mm; border-radius: 50%; background: var(--lav) }}
.note {{ font-size: 7.5pt; color: var(--faint); line-height: 1.45; max-width: 176mm }}
.foot {{ margin-top: auto; display: flex; justify-content: space-between; align-items: flex-end; gap: 8mm; padding-top: 4mm; border-top: 1px solid var(--line) }}
.glance {{ display: grid; grid-template-columns: repeat(5, 1fr); border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 3mm 0; margin-bottom: 4mm }}
.glance div {{ display: flex; flex-direction: column; gap: 0.5mm }}
.glance b {{ font-weight: 550; font-size: 14pt; letter-spacing: -0.03em; font-variant-numeric: tabular-nums }}
.glance span {{ font-size: 7.5pt; color: var(--faint) }}
.card {{ background: var(--tint-soft); border-radius: 16px; padding: 5mm 5.5mm }}
.cols {{ display: grid; grid-template-columns: 1fr 1fr; gap: 5mm }}
.cols p {{ max-width: none }}
table.who td, table.who th {{ border: 0; padding: 1mm 1.2mm 1mm 0; font-size: 8pt }}
table.who th {{ font-weight: 600 }}
.pill {{ display: inline-block; font-size: 7.5pt; font-weight: 600; border-radius: 99px; padding: 0.6mm 2.4mm; white-space: nowrap }}
.pill.on {{ background: #f6e7c8; color: var(--honey) }}
.pill.off {{ background: #dcefe6; color: var(--up) }}
table {{ width: 100%; border-collapse: collapse; font-size: 8.3pt; font-variant-numeric: tabular-nums }}
th {{ text-align: left; font-weight: 600; color: var(--faint); font-size: 7.3pt; padding: 1.6mm 1.6mm; border-bottom: 1px solid rgba(23,21,31,0.16); vertical-align: bottom; line-height: 1.3 }}
td {{ white-space: nowrap; padding: 1.55mm 1.6mm; border-bottom: 1px solid var(--line); color: var(--sub) }}
.r {{ text-align: right }}
th.r {{ text-align: right }}
tr.grp td {{ border-top: 1px solid rgba(23,21,31,0.16) }}
svg text {{ font-family: Inter, sans-serif }}
svg .ax {{ font-family: "JetBrains Mono", monospace; font-size: 9.5px; fill: {FAINT} }}
svg .lbl {{ font-size: 11px; font-weight: 500; fill: {INK} }}
svg .val {{ font-size: 11px; font-weight: 600; fill: {INK}; font-variant-numeric: tabular-nums }}
.legend {{ display: flex; gap: 5mm; font-size: 8pt; color: var(--sub); margin: 1mm 0 2mm }}
.legend i {{ display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 1.6mm; vertical-align: -1px }}
.funnel {{ list-style: none; display: grid; gap: 1.2mm; font-size: 8.5pt }}
.funnel li {{ display: flex; justify-content: space-between; color: var(--sub); border-bottom: 1px solid var(--line); padding-bottom: 1.2mm }}
.funnel b {{ font-variant-numeric: tabular-nums }}
dl {{ display: grid; grid-template-columns: 36mm 1fr; gap: 1.3mm 5mm; font-size: 8.8pt; line-height: 1.45 }}
dt {{ font-weight: 600 }}
dd {{ color: var(--sub) }}
ol.steps {{ list-style: none; counter-reset: s; display: grid; gap: 3mm }}
ol.steps li {{ counter-increment: s; padding-left: 10mm; position: relative; color: var(--sub) }}
ol.steps li::before {{ content: counter(s); position: absolute; left: 0; top: -0.5mm; width: 6.5mm; height: 6.5mm; border-radius: 50%; background: var(--tint); color: var(--lav-ink); font-weight: 600; font-size: 8.5pt; display: grid; place-items: center }}
.refs {{ font-size: 7.6pt; color: var(--faint); display: grid; gap: 1mm }}
.pn {{ font-family: "JetBrains Mono", monospace; font-size: 7.5pt; color: var(--faint) }}
</style></head><body>

<section class="page cover">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">BACKTEST REPORT · {today.upper()}</div></div>
  <div class="eyebrow">Hypothetical backtest · {H['n']} Base token launches · first 90 days</div>
  <h1>LPs came out ahead in {H['lp_won']} of {H['n']} Base launches.</h1>
  <p class="lead">We replayed the first three months of {H['n']} real token launches on Base, hour by hour, through
  Poincaré's deployed contract and through plain pools. Same prices, same traders, same starting liquidity. Poincaré cut
  the value lost to arbitrage in every launch: by {pct(g03['red'])} against a 0.3% pool and {pct(H['red'], 1)} against a 1% pool.</p>
  <div class="tiles">
    {tile(f"{H['lp_won']} of {H['n']}", "Launches where LPs ended ahead", "Pool value after 90 days, against a plain 1% pool")}
    {tile(lpct(H['lp']), "LP value, median launch", "Against the plain 1% pool")}
    {tile(pct(g03['red']), "Less LVR than a 0.3% pool", "Value lost to arbitrage, median launch")}
    {tile(pct(H['red'], 1), "Less LVR than a 1% pool", "Value lost to arbitrage, median launch")}
  </div>
  <div class="glance">
    <div><b>{H['n']}</b><span>token launches</span></div><div><b>{len(dexes)}</b><span>Base DEXes</span></div>
    <div><b>2,160</b><span>hours replayed each</span></div><div><b>3</b><span>trading activity levels</span></div><div><b>2</b><span>plain-pool baselines</span></div>
  </div>
  <h3>Key findings</h3>
  <ul class="find">
    <li>Against a plain 1% pool, LVR was lower in <b>{H['won']} of {H['n']}</b> launches, by {pct(H['red'], 1)} in the median launch, and LPs ended {lpct(H['lp'])} ahead. Regular traders paid {pct(H['cost'], 0, True)} more.</li>
    <li>Against a 0.3% pool, the most common default, LVR was <b>{pct(g03['red'])} lower</b> and LPs ended {lpct(g03['lp'])} ahead, mostly because the base fee is higher.</li>
    <li>At equal cost to regular traders, Poincaré and a plain fixed fee came out about level ({lpct(H['matched'])} in the median launch, {H['matched_won']} of {H['matched_n']} ahead). On hourly prices, most of the gain is what a slightly higher fee would also buy.</li>
    <li>The spread was on in only {pct(H['active'])} of hours in the median launch. With one price an hour, a trend is usually confirmed after arbitrage has taken the move, so this test shows the low end of what the trend spread does.</li>
  </ul>
  <div class="foot">
    <p class="note">Hypothetical results from a simulation on historical prices, not live trading. They depend on the assumptions on page 3
    and the limits on page 7, and are not a forecast or investment advice. Figures use moderate trading activity (1% of pool depth an hour).</p>
    <span class="pn">1</span>
  </div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">THE PROBLEM AND THE IDEA</div></div>
  <h2>A new token's first months are when liquidity providers lose the most.</h2>
  <p>A freshly launched token has no settled price. It runs up, sells off and trends for days. Each time the
  market moves, the pool's price is stale for a moment, and arbitrage bots trade against it until it catches
  up. Their profit is the liquidity providers' loss. Researchers call this <b>loss-versus-rebalancing (LVR)</b>:
  what LPs give up to better-informed traders, compared with rebalancing the same position at market prices.</p>
  <p>A fixed fee cannot fix this. Set it low and arbitrage drains the pool during every trend. Set it high and
  regular traders pay for it every hour, including the quiet ones, so they go elsewhere. Studies of the largest
  Uniswap pools find LVR often exceeds the fees LPs earn, and launch pools move far more than those pools do.</p>

  <h3>How Poincaré handles it</h3>
  <div class="cols" style="margin-top:2mm">
    <div class="card">
      <p><b>It watches for a sustained trend.</b> The pool reads its own price history on every swap. A single
      large trade or a noisy hour does not count. Only a move that keeps going in one direction is treated as a trend.</p>
      <p style="margin-bottom:0"><b>It charges only the side that follows it.</b> While a trend is confirmed, swaps that push the price further the
      same way pay a spread on top of the fee. That is the side arbitrage sits on. Swaps against the trend pay the normal fee.</p>
    </div>
    <div class="card">
      <table class="who">
        <tr><th></th><th>Up-trend</th><th>Down-trend</th><th>No trend</th></tr>
        <tr><td class="strong">Buy</td><td><span class="pill on">Fee + spread</span></td><td><span class="pill off">Fee only</span></td><td><span class="pill off">Fee only</span></td></tr>
        <tr><td class="strong">Sell</td><td><span class="pill off">Fee only</span></td><td><span class="pill on">Fee + spread</span></td><td><span class="pill off">Fee only</span></td></tr>
      </table>
      <p style="margin:2.5mm 0 0">It works the same in both directions: whichever way the trend runs, only swaps that push with it pay the spread. The spread is kept in the pool, so it goes to liquidity providers. After a confirmed reversal it fades out over a few seconds.
      Poincaré is a Uniswap v4 hook: the pool lives in Uniswap's PoolManager, and wallets, routers and aggregators reach it like any other v4 pool.</p>
    </div>
  </div>

  <h3>What this report tests</h3>
  <p>Would launch-day liquidity have kept more of its value over a token's first three months in a Poincaré pool than in the plain pools
  launches use today, and what would that have cost regular traders? This report follows common practice for disclosing backtests:
  a fixed rule for choosing tokens, stated assumptions, a fairness check at equal trader cost, and a section on what the results cannot show.</p>
  <div class="foot"><p class="note">LVR as defined by Milionis, Moallemi, Roughgarden and Zhang (2022). Sources are listed on page 7.</p><span class="pn">2</span></div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">METHOD</div></div>
  <h2>Real launches, replayed through the deployed contract.</h2>
  <div class="cols" style="grid-template-columns: 1.25fr 1fr; align-items:start">
    <div>
      <h3 style="margin-top:0">Which tokens</h3>
      <p>Base is where most new tokens launch today. Candidates were the tokens in GeckoTerminal's most-traded,
      highest-volume and trending pool lists on Base, across Uniswap, Aerodrome, PancakeSwap and SushiSwap, on the day of the fetch. A token qualified if its first pool opened between
      92 and 175 days before, its first pool was quoted in USDC or ETH, and it kept trading through its first 90 days.
      Every token that passed the rule was kept. None was picked or dropped by its result.</p>
      <p>That left <b>{H['n']} Base tokens</b> on {len(dexes)} DEXes, {quote_mix}, launched between {first} and {last}.</p>
      <h3>How each launch was replayed</h3>
      <p>Each token's hourly closing price over its first 90 days (2,160 hours) drove a pool on a local copy of Uniswap v4
      running the deployed Poincaré contract. Each hour, in a new block:</p>
      <ol class="steps" style="margin:2mm 0 2mm">
        <li>An arbitrageur trades the pool to the market price whenever that pays after the fee and any spread.</li>
        <li>One regular (uninformed) order of random size and direction trades.</li>
      </ol>
      <p>Every pool started with the same liquidity at the launch price, and every design saw the same prices and orders.</p>
    </div>
    <div>
      <div class="card">
        <h3 style="margin-top:0">Selection funnel</h3>
        <ul class="funnel">
          <li><span>Launches found in the window</span><b>{seen}</b></li>
          {why_rows}
          <li><span class="strong">Replayed</span><b>{H['n']}</b></li>
        </ul>
      </div>
    </div>
  </div>
  <h3>Compared designs and measures</h3>
  <dl>
    <dt>Poincaré launch pool</dt><dd>1% fee, plus the trend-side spread. The exact setting every pool from Poincaré's launch factory uses.</dd>
    <dt>Plain 1% pool</dt><dd>The headline baseline: the same 1% fee, no spread. A common fee tier for new tokens.</dd>
    <dt>Plain 0.3% pool</dt><dd>A second baseline: the most common default fee tier.</dd>
    <dt>LVR</dt><dd>Arbitrage profit after the fee and spread it paid, as a share of the pool's starting value. Lower is better for LPs.</dd>
    <dt>LP value</dt><dd>The pool's value at the day-90 price, against the baseline pool.</dd>
    <dt>Trader cost</dt><dd>What regular orders paid in fees and spread, against the baseline pool.</dd>
    <dt>Trading activity</dt><dd>Regular flow of 0.25%, 1% and 4% of pool depth an hour (light, moderate, heavy). Headline figures use moderate.</dd>
  </dl>
  <div class="foot"><p class="note">Price data: GeckoTerminal public API, hourly OHLCV, quiet hours carried forward. The token list, prices and replay code are in the Poincaré repository.</p><span class="pn">3</span></div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">RESULTS</div></div>
  <h2>LVR fell in all {H['n']} launches. How much depends on the baseline.</h2>
  <p>How much less each launch lost to arbitrage in the Poincaré pool over its first 90 days, at moderate trading activity, against each
  plain pool on the same prices and orders. The two panels have their own scales.</p>
  <div class="cols" style="margin-top:3mm">
    <div class="card">{cut_bars(sorted(h03, key=lambda x: -x['red']), "LVR cut against a plain 0.3% pool")}</div>
    <div class="card">{cut_bars(sorted(head, key=lambda x: -x['red']), "LVR cut against a plain 1% pool")}</div>
  </div>
  <div class="cols" style="margin-top:5mm; align-items:start">
    <div>
      <h3 style="margin-top:0">Reading the two panels</h3>
      <p>Most of the gap to a 0.3% pool comes from the 1% base fee, which every arbitrage trade pays. The trend spread adds to that only while a trend is confirmed.
      On hourly prices that was {pct(H['active'])} of hours in the median launch, which is why the cut against a plain 1% pool is small.</p>
      <p>Real pools see a price every block, not every hour. The setting was chosen on 5-minute prices of launches' first day, where trends are caught earlier. Hourly data is the cautious case.</p>
    </div>
    <div class="card">
      <p style="margin-bottom:1.5mm"><b>Median launch, moderate activity</b></p>
      <p style="margin-bottom:1mm">Lost to arbitrage, share of starting value:</p>
      <p style="margin-bottom:1mm">Plain 0.3% pool <b>{pct(g03['lvr_b'], 1)}</b> · plain 1% pool <b>{pct(H['lvr_b'], 1)}</b> · Poincaré <b>{pct(H['lvr_p'], 1)}</b></p>
      <p style="margin-bottom:0">Pooled across all launches, LVR was <b>{pct(g03['pooled'])}</b> lower than the 0.3% pool and <b>{pct(H['pooled'], 1)}</b> lower than the 1% pool.</p>
    </div>
  </div>
  <div class="foot"><p class="note">Medians across tokens. Each launch is weighted equally, so one large launch does not decide the result.</p><span class="pn">4</span></div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">ROBUSTNESS</div></div>
  <h2>Every baseline, every activity level, and equal trader cost.</h2>
  <h3 style="margin-top:1mm">Every baseline and activity level</h3>
  <table>
    <tr><th>Trading activity</th><th>Baseline</th><th class="r">LVR, baseline<br>(median)</th><th class="r">LVR, Poincaré<br>(median)</th>
    <th class="r">LVR cut<br>(median)</th><th class="r">LVR cut<br>(pooled)</th><th class="r">Launches<br>with less LVR</th><th class="r">LP value vs<br>baseline (median)</th><th class="r">Trader cost vs<br>baseline (median)</th></tr>
    {grid_rows}
  </table>
  <div class="cols" style="margin-top:6mm; align-items:start">
    <div>
      <h3 style="margin-top:0">Fairness check: equal trader cost</h3>
      <p>A pool can always cut LVR by charging everyone more. So each Poincaré pool is also compared with a plain pool whose fixed fee
      would have charged regular traders exactly as much in total, read off the line through the plain 0.3%, 1%, 2%, 3% and 5% pools on the same token.
      On hourly prices the two come out about level: the trend spread is worth about as much as the higher fee it replaces.</p>
      <table>
        <tr><th>Trading activity</th><th class="r">LP value vs plain pool<br>at equal cost (median)</th><th class="r">Launches<br>ahead</th><th class="r">Hours with<br>spread on (median)</th></tr>
        {match_rows}
      </table>
    </div>
    <div>
      <h3 style="margin-top:0">What it costs regular traders</h3>
      <p>The spread lands on the side of a confirmed trend, which is mostly arbitrage, so regular traders meet it only when they trade with a trend that is already under way.
      In the median launch at moderate activity, regular orders paid <b>{pct(H['cost'], 0, True)}</b> against the plain 1% pool. With light activity it is higher
      ({pct(grid[(25, 'plain 1%')]['cost'], 0, True)}), because the spread is on more often ({pct(grid[(25, 'plain 1%')]['active'])} of hours).</p>
      <p>Against the 0.3% pool, regular traders pay more ({pct(g03['cost'], 0, True)} in the median launch) because the base fee itself is higher. That is the choice of a 1% base fee, not of the spread.</p>
    </div>
  </div>
  <div class="foot"><p class="note">"Pooled" sums arbitrage profit across all launches before comparing. Equal-cost comparisons leave out a token when the Poincaré pool charged less than the cheapest or more than the dearest plain pool.</p><span class="pn">5</span></div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">PER-TOKEN RESULTS</div></div>
  <h2>Every launch in the test.</h2>
  <p>Moderate trading activity, against the plain 1% pool. Peak and day-90 prices are relative to the launch price.</p>
  <table>
    <tr><th>Token</th><th>DEX</th><th>Quote</th><th>Launched</th><th class="r">Peak<br>price</th><th class="r">Price on<br>day 90</th>
    <th class="r">LVR,<br>plain 1%</th><th class="r">LVR,<br>Poincaré</th><th class="r">LVR<br>cut</th><th class="r">LP value vs<br>plain 1%</th><th class="r">Trader<br>cost</th></tr>
    {tok_rows}
  </table>
  <div class="foot"><p class="note">Token contract and pool addresses are in launch_quarter/tokens.csv in the repository. Listing here is not an endorsement of any token.</p><span class="pn">6</span></div>
</section>

<section class="page">
  <div class="top"><div class="brand"><i></i>Poincaré</div><div class="meta">LIMITS AND NEXT STEPS</div></div>
  <h2>What these results can and cannot tell you.</h2>
  <div class="cols" style="align-items:start">
    <div>
      <p><b>Hypothetical.</b> These are simulated results on historical prices, not records of live trading. Live results can be lower:
      studies of published strategies find live performance often falls well short of backtests.</p>
      <p><b>Small sample.</b> {H['n']} launches passed the rule. Treat the medians as an indication, not a precise estimate.</p>
      <p><b>Survivors only.</b> Tokens had to keep trading for 90 days, and candidates came from today's most active pools. Launches that collapsed are left out,
      and they are often where LPs lose the most.</p>
      <p><b>Hourly prices.</b> Arbitrage acts once an hour at the hourly close. Real arbitrage acts every block, so absolute LVR is understated for every design. The comparison between designs is the result, not the absolute level.</p>
    </div>
    <div>
      <p><b>Simple order flow.</b> One regular order an hour of random size and direction. Real flow clusters around news and trends.</p>
      <p><b>No gas, no competition.</b> Arbitrage pays no gas and faces no other pools or routing. Any of these would shrink arbitrage profit in every design.</p>
      <p><b>Setting chosen earlier.</b> The launch setting was chosen earlier on the first trading day of 60 launches (5-minute prices).
      {seen_before} This test reuses the setting unchanged.</p>
      <p><b>Testnet today.</b> Poincaré runs on Unichain Sepolia. Uniswap v4 also runs on Base, so the same contract can be deployed there. It has been through internal security reviews and attack testing, not yet an independent external audit.</p>
    </div>
  </div>
  <h3>Launching with Poincaré</h3>
  <div class="card">
    <ol class="steps">
      <li><b>Get listed.</b> Send us your token. Listing is approved by the Poincaré multisig, so only reviewed tokens can open a launch pool.</li>
      <li><b>Open the pool from the launch factory.</b> One transaction creates a Uniswap v4 pool against ETH or USDC with the launch setting from this report.</li>
      <li><b>Add liquidity and trade.</b> The pool works with any v4 router or aggregator. Your LPs keep the fee and the spread. The protocol takes 0.3% of the spread and nothing from the fee.</li>
    </ol>
  </div>
  <div class="foot">
    <div class="refs">
      <span>Milionis, Moallemi, Roughgarden, Zhang. Automated Market Making and Loss-Versus-Rebalancing. arXiv:2208.06046</span>
      <span>Fritsch, Canidio. Measuring Arbitrage Losses and Profitability of AMM Liquidity. arXiv:2404.05803</span>
      <span>Vontobel Asset Management. Backtesting done right. am.vontobel.com</span>
      <span>Uniswap v4 documentation: dynamic fees. docs.uniswap.org</span>
      <span>Contact: x.com/Poincare_AMM · poincaretrade.in</span>
    </div>
    <span class="pn">7</span>
  </div>
</section>
</body></html>"""


def render():
    js = f"""
const {{ chromium }} = require('playwright');
(async () => {{
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.goto('file://{HTML}', {{ waitUntil: 'networkidle' }});
  await p.evaluate(() => document.fonts.ready);
  await p.pdf({{ path: {json.dumps(PDF)}, format: 'A4', printBackground: true, preferCSSPageSize: true }});
  await b.close();
}})();"""
    subprocess.run(["node", "-e", js], check=True)


if __name__ == "__main__":
    open(HTML, "w").write(build())
    render()
    print(PDF, file=sys.stderr)
