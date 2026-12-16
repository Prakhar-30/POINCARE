#!/usr/bin/env python3
"""
Fetch the first three months of real token launches from GeckoTerminal, laid out like
launch/ so test/launch/LaunchBacktest.t.sol replays them unchanged (POINCARE_LAUNCH_DIR):
  - launch_quarter/tokens.csv     one row per token
  - launch_quarter/tNNN.txt       hourly closes in the quote token over the first 90 days,
                                  scaled so the first close is 1e18
  - launch_quarter/excluded.csv   every candidate left out, and why

Same launch rule as fetch_launches.py (which this reuses), with four changes: Base only, the
busiest chain for token launches, across all its main DEXes; the token must have launched far
enough back to have 90 days of history; it must be quoted in USDC or ETH; and it must still
have been trading through those 90 days. Every token that passes is
kept, so the set is fixed by the rule, not picked by result. Tokens that died early are left out
by the last condition; excluded.csv lists them.

No API key needed. GT_CACHE=<dir> keeps every response, so a re-run only fetches what is new.
"""
import math, os, sys, time
from datetime import datetime, timezone

import fetch_launches as fl

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "launch_quarter")
BAR_S = 3600  # hourly bars
BARS = 90 * 24  # first 90 days of trading
MIN_TRADED_SHARE = 0.5  # at least half the hours saw a trade
MIN_MEDIAN_MOVE_BPS = 30  # median hourly move of a token in price discovery

# the launch rule, widened to tokens old enough for a full quarter of history; the free API serves
# about six months of OHLCV (older requests return 401), which caps the window
fl.MIN_AGE_HOURS, fl.MAX_AGE_DAYS = 92 * 24, 175
fl.FETCH_S = BARS * BAR_S + 12 * 3600  # trading must start within 12 hours of the pool opening
fl.QUOTES = {"WETH", "ETH", "USDC"}
fl.DEXES = {"base": ["uniswap-v4-base", "uniswap-v3-base", "uniswap-v2-base", "aerodrome-base", "aero-slipstream-base",
                     "aero-volatile-base", "pancakeswap-v3-base", "pancakeswap-infinity-clmm-base", "sushiswap-v3-base"]}


def quarter(row):
    """Hourly closes over the first 90 days, forward-filled over quiet hours, and how many hours
    traded. None if trading started too late to fit the fetched span."""
    end = row["created"] + fl.FETCH_S
    closes, before = {}, end
    while before > row["created"]:
        ohlcv = fl.get(
            f"networks/{row['chain']}/pools/{row['pool']}/ohlcv/hour?aggregate=1&limit=1000"
            f"&before_timestamp={before}&currency=token&token={row['side']}"
        ).get("data", {}).get("attributes", {}).get("ohlcv_list", [])
        if not ohlcv:
            break
        closes.update({t: c for t, _o, _h, _l, c, _v in ohlcv if row["created"] - BAR_S <= t < end and c > 0})
        if min(t for t, *_ in ohlcv) >= before:
            break  # no older bars: the API repeats its earliest page
        before = min(t for t, *_ in ohlcv)
    if not closes or min(closes) + BARS * BAR_S > end:
        return None, 0
    start = min(closes)
    series, last = [], None
    for i in range(BARS):
        last = closes.get(start + i * BAR_S, last)
        series.append(last)
    return series, sum(start + i * BAR_S in closes for i in range(BARS))


def quote_of(row):
    """The launch pool's quote symbol (USDC, WETH or ETH), from the pool listing launch_pool read."""
    d = fl.get(f"networks/{row['chain']}/tokens/{row['token']}/pools?include=base_token,quote_token")
    inc = {x["id"]: x["attributes"] for x in d.get("included", [])}
    p = next(p for p in d["data"] if p["attributes"]["address"] == row["pool"])
    r = p["relationships"]
    other = r["quote_token" if row["side"] == "base" else "base_token"]["data"]["id"]
    return inc[other]["symbol"]


def main():
    os.makedirs(OUT, exist_ok=True)
    now = time.time()
    rows = []
    for net in fl.DEXES:
        for token, sym in fl.candidates(net, now).items():
            row = fl.launch_pool(net, token, now)
            if row:
                rows.append(row)
    rows.sort(key=lambda r: r["created"])
    kept, excluded = [], []
    for row in rows:
        tracker = next((why for prefix, why in fl.TRACKERS.items() if row["token"].startswith(prefix)), None)
        series, traded = quarter(row) if not tracker else (None, 0)
        move = fl.median_move_bps(series) if series else 0
        reason = (tracker or "trading started over 12 hours after the pool opened") if series is None else (
            f"{traded} of {BARS} hours traded" if traded < MIN_TRADED_SHARE * BARS
            else f"median hourly move {move:.0f} bps" if move < MIN_MEDIAN_MOVE_BPS else None)
        if reason:
            print(f"skip {row['symbol']}: {reason}", file=sys.stderr)
            excluded.append({**row, "reason": reason})
            continue
        n, p0 = len(kept), series[0]
        with open(os.path.join(OUT, f"t{n:03d}.txt"), "w") as f:
            f.write("\n".join(str(int(round(p / p0 * 1e18))) for p in series) + "\n")
        row.update(id=n, quote=quote_of(row), traded_bars=traded, median_move_bps=round(move),
                   launched=datetime.fromtimestamp(row["created"], timezone.utc).strftime("%Y-%m-%d %H:%M"),
                   end_vs_start=round(series[-1] / p0, 6), max_vs_start=round(max(series) / p0, 6),
                   min_vs_start=round(min(series) / p0, 6))
        kept.append(row)
        print(f"t{n:03d} {row['chain']} {row['symbol']}: {traded} traded hours, end {row['end_vs_start']}x", file=sys.stderr)
    cols = ["id", "chain", "symbol", "quote", "token", "pool", "dex", "launched", "age_days", "traded_bars", "median_move_bps",
            "end_vs_start", "max_vs_start", "min_vs_start"]
    fl.write(os.path.join(OUT, "tokens.csv"), cols, kept)
    fl.write(os.path.join(OUT, "excluded.csv"), ["chain", "symbol", "token", "pool", "dex", "age_days", "reason"], excluded)
    print(f"wrote {len(kept)} tokens to {OUT} ({datetime.now(timezone.utc):%Y-%m-%d})", file=sys.stderr)


if __name__ == "__main__":
    main()
