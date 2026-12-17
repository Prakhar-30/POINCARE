#!/usr/bin/env python3
"""
One token's trading since its pool opened, laid out like launch/ so
test/launch/LaunchBacktest.t.sol replays it unchanged (POINCARE_LAUNCH_DIR): what a partner's
own pool would have done as a Poincaré pool.

  python3 fetch_pilot.py <chain> <pool> <out_dir>

Writes <out_dir>/tokens.csv (one row) and <out_dir>/t000.txt (hourly closes in the quote token,
forward-filled over quiet hours, scaled so the first close is 1e18). No API key needed.
"""
import os, sys, time

import fetch_launch_quarter as flq
import fetch_launches as fl


def main(chain, pool, out):
    d = fl.get(f"networks/{chain}/pools/{pool}?include=base_token,quote_token")
    p, inc = d["data"], {x["id"]: x["attributes"] for x in d.get("included", [])}
    token, side = fl.sides(p, inc)
    quote = inc[p["relationships"]["quote_token" if side == "base" else "base_token"]["data"]["id"]]
    created = fl.ts(p["attributes"]["pool_created_at"])
    flq.BARS = int(time.time() - created) // flq.BAR_S - 1  # every full hour since the pool opened
    fl.FETCH_S = flq.BARS * flq.BAR_S + 12 * 3600
    row = {"chain": chain, "pool": pool, "side": side, "created": created}
    series, traded = flq.quarter(row)
    if series is None:
        sys.exit("no trading history")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "t000.txt"), "w") as f:
        f.write("\n".join(str(int(round(c / series[0] * 1e18))) for c in series) + "\n")
    fl.write(os.path.join(out, "tokens.csv"), ["id", "chain", "symbol", "quote", "token", "pool", "dex", "launched",
                                               "bars", "traded_bars", "median_move_bps", "end_vs_start", "max_vs_start"],
             [{"id": 0, "chain": chain, "symbol": token["symbol"], "quote": quote["symbol"], "token": token["address"],
               "pool": pool, "dex": p["relationships"]["dex"]["data"]["id"],
               "launched": time.strftime("%Y-%m-%d %H:%M", time.gmtime(created)), "bars": len(series),
               "traded_bars": traded, "median_move_bps": round(fl.median_move_bps(series), 1),
               "end_vs_start": round(series[-1] / series[0], 6), "max_vs_start": round(max(series) / series[0], 6)}])
    print(f"{token['symbol']}/{quote['symbol']}: {len(series)} hours, {traded} traded", file=sys.stderr)


if __name__ == "__main__":
    main(*sys.argv[1:4])
