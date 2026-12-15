#!/usr/bin/env python3
"""
Fetch the first day of real token launches from GeckoTerminal and write:
  - launch/tokens.csv      one row per token: id, chain, symbol, launch pool, launch time, moves
  - launch/tNNN.txt        one price per line, 5-minute closes in the quote token, scaled so the
                           first close is 1e18 (the replay only uses returns), consumed by
                           test/launch/LaunchBacktest.t.sol
  - launch/excluded.csv    every candidate left out, and why

Universe: tokens on Base, Ethereum, Unichain, BNB Chain and Arbitrum that GeckoTerminal lists
among the most-traded or trending pools on the day of the fetch, whose FIRST pool (their launch)
opened between MIN_AGE_HOURS and MAX_AGE_DAYS earlier. Each token is replayed from its earliest
pool against ETH, BNB or a dollar stablecoin, over its first 24 hours of trading: the day launch
liquidity is most exposed. Most
listed tokens are days old, picked up while launching; the older ones are there because they
survived, so tokens.csv records each one's age and BACKTESTING.md reports the two groups.

Only tokens whose price was being discovered count as launches: a token new to the chain that
tracks an outside price (a tokenized stock, a bridged or wrapped asset, a stablecoin) moves a few
basis points a bar, a launch moves percent. The cut is MIN_MEDIAN_MOVE_BPS on the median
5-minute move. Tokenized stocks can still move percent on their first day while their pool walks
from a wrong opening price to the stock's, so known issuers of tracking tokens are left out by
address (TRACKERS).

No API key needed. The public endpoint allows a few calls a minute; GT_CACHE=<dir> keeps every
response so a re-run only fetches what it has not seen.
"""
import csv, hashlib, json, math, os, sys, time, urllib.error, urllib.request
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "launch")
API = "https://api.geckoterminal.com/api/v2"
CACHE = os.environ.get("GT_CACHE")
BAR_S = 300  # 5-minute bars
BARS = 24 * 12  # first day of trading
FETCH_S = 36 * 3600  # data read from pool creation; trading must start in the first 12 hours
MIN_AGE_HOURS, MAX_AGE_DAYS = 36, 120
MIN_TRADED_BARS = BARS // 3  # bars with at least one trade
MIN_MEDIAN_MOVE_BPS = 50  # median 5-minute move of a token in price discovery
QUOTES = {"WETH", "ETH", "WBNB", "BNB", "USDC", "USDT"}
TRACKERS = {"0xb2000000000000000000": "Coinbase tokenized stock or wrapped asset"}  # address prefix
DEXES = {
    "base": ["uniswap-v4-base", "uniswap-v3-base", "uniswap-v2-base", "aerodrome-base"],
    "eth": ["uniswap-v4-ethereum", "uniswap_v3", "uniswap_v2"],
    "unichain": ["uniswap-v4-unichain", "uniswap-v3-unichain", "uniswap-v2-unichain"],
    "bsc": [],
    "arbitrum": [],
}


def lists(net):
    yield from (f"networks/{net}/pools?sort=h24_tx_count_desc&page={p}" for p in range(1, 11))
    yield from (f"networks/{net}/pools?sort=h24_volume_usd_desc&page={p}" for p in range(1, 11))
    yield from (f"networks/{net}/trending_pools?page={p}" for p in range(1, 11))
    for dex in DEXES[net]:
        yield from (f"networks/{net}/dexes/{dex}/pools?sort=h24_tx_count_desc&page={p}" for p in range(1, 11))


def get(path):
    url = f"{API}/{path}"
    key = os.path.join(CACHE, hashlib.sha1(url.encode()).hexdigest() + ".json") if CACHE else None
    if key and os.path.exists(key):
        return json.load(open(key))
    for attempt in range(8):
        time.sleep(2.2)
        try:
            req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "launch-backtest"})
            data = json.load(urllib.request.urlopen(req, timeout=40))
            break
        except urllib.error.HTTPError as e:
            if e.code == 404:
                data = {}
                break
            if e.code != 429:
                raise
            time.sleep(15 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError):
            time.sleep(10)
    else:
        raise SystemExit(f"gave up on {url}")
    if key:
        os.makedirs(CACHE, exist_ok=True)
        json.dump(data, open(key, "w"))
    return data


def ts(iso):
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp())


def sides(pool, inc):
    """(token, quote) symbols/addresses of a pool, or None unless exactly one side is a quote."""
    r = pool["relationships"]
    base = inc.get(r["base_token"]["data"]["id"], {})
    quote = inc.get(r["quote_token"]["data"]["id"], {})
    if (base.get("symbol") in QUOTES) == (quote.get("symbol") in QUOTES):
        return None
    return (base, "base") if quote.get("symbol") in QUOTES else (quote, "quote")


def candidates(net, now):
    """Tokens seen in the lists, keyed by address, minus those with a listed pool older than the
    window (their first pool is older still), which saves a lookup per established token."""
    seen, old = {}, set()
    for path in lists(net):
        d = get(f"{path}&include=base_token,quote_token")
        inc = {x["id"]: x["attributes"] for x in d.get("included", [])}
        for p in d.get("data", []):
            s = sides(p, inc)
            if s:
                token = s[0]["address"].lower()
                seen.setdefault(token, s[0]["symbol"])
                if (now - ts(p["attributes"]["pool_created_at"])) / 86400 > MAX_AGE_DAYS:
                    old.add(token)
        print(f"{net} {path.split('/', 2)[2]}: {len(seen)} tokens", file=sys.stderr)
    young = {t: sym for t, sym in seen.items() if t not in old}
    print(f"{net}: {len(young)} of {len(seen)} tokens have no listed pool older than {MAX_AGE_DAYS} days", file=sys.stderr)
    return young


def launch_pool(net, token, now):
    """The token's first pool against a quote, if its first pool of any kind is in the window."""
    d = get(f"networks/{net}/tokens/{token}/pools?include=base_token,quote_token")
    inc = {x["id"]: x["attributes"] for x in d.get("included", [])}
    pools = d.get("data", [])
    if not pools:
        return None
    first = min(ts(p["attributes"]["pool_created_at"]) for p in pools)
    if not MIN_AGE_HOURS * 3600 <= now - first <= MAX_AGE_DAYS * 86400:
        return None
    quoted = [(ts(p["attributes"]["pool_created_at"]), p) for p in pools if sides(p, inc)]
    if not quoted:
        return None
    created, p = min(quoted, key=lambda x: x[0])
    if created + FETCH_S > now:
        return None
    tok, side = sides(p, inc)
    return {"chain": net, "symbol": tok["symbol"], "token": token, "pool": p["attributes"]["address"],
            "dex": p["relationships"]["dex"]["data"]["id"], "side": side, "created": created,
            "age_days": round((now - first) / 86400, 1)}


def first_day(row):
    """5-minute closes in the quote token over the first day of trading, forward-filled over quiet
    bars, and how many bars traded. None if trading started too late to fit the fetched span."""
    end = row["created"] + FETCH_S
    ohlcv = get(
        f"networks/{row['chain']}/pools/{row['pool']}/ohlcv/minute?aggregate=5&limit=1000"
        f"&before_timestamp={end}&currency=token&token={row['side']}"
    ).get("data", {}).get("attributes", {}).get("ohlcv_list", [])
    closes = {t: c for t, _o, _h, _l, c, _v in ohlcv if row["created"] - BAR_S <= t < end and c > 0}
    if not closes or min(closes) + BARS * BAR_S > end:
        return None, 0
    start = min(closes)
    series, last = [], None
    for i in range(BARS):
        last = closes.get(start + i * BAR_S, last)
        series.append(last)
    return series, sum(start + i * BAR_S in closes for i in range(BARS))


def median_move_bps(series):
    """Median absolute 5-minute log move over the bars that moved (forward-filled bars do not)."""
    moves = sorted(abs(math.log(b / a)) for a, b in zip(series, series[1:]) if a != b)
    return moves[len(moves) // 2] * 1e4 if moves else 0


def write(path, cols, rows):
    with open(path, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def main():
    os.makedirs(OUT, exist_ok=True)
    now = time.time()
    rows = []
    for net in DEXES:
        for token, sym in candidates(net, now).items():
            row = launch_pool(net, token, now)
            print(f"{net} {sym}: {'launch ' + datetime.fromtimestamp(row['created'], timezone.utc).strftime('%Y-%m-%d') if row else 'not a launch in the window'}", file=sys.stderr)
            if row:
                rows.append(row)
    rows.sort(key=lambda r: r["created"])
    kept, excluded = [], []
    for row in rows:
        tracker = next((why for prefix, why in TRACKERS.items() if row["token"].startswith(prefix)), None)
        series, traded = first_day(row) if not tracker else (None, 0)
        move = median_move_bps(series) if series else 0
        reason = (tracker or "trading started over 12 hours after the pool opened") if series is None else (
            f"{traded} traded bars" if traded < MIN_TRADED_BARS
            else f"median 5-minute move {move:.0f} bps" if move < MIN_MEDIAN_MOVE_BPS else None)
        if reason:
            print(f"skip {row['symbol']}: {reason}", file=sys.stderr)
            excluded.append({**row, "reason": reason})
            continue
        n, p0 = len(kept), series[0]
        with open(os.path.join(OUT, f"t{n:03d}.txt"), "w") as f:
            f.write("\n".join(str(int(round(p / p0 * 1e18))) for p in series) + "\n")
        row.update(id=n, traded_bars=traded, median_move_bps=round(move), launched=datetime.fromtimestamp(row["created"], timezone.utc).strftime("%Y-%m-%d %H:%M"),
                   end_vs_start=round(series[-1] / p0, 6), max_vs_start=round(max(series) / p0, 6), min_vs_start=round(min(series) / p0, 6))
        kept.append(row)
        print(f"t{n:03d} {row['chain']} {row['symbol']}: {traded} traded bars, median move {move:.0f} bps, day end {row['end_vs_start']}x", file=sys.stderr)
    cols = ["id", "chain", "symbol", "token", "pool", "dex", "launched", "age_days", "traded_bars", "median_move_bps",
            "end_vs_start", "max_vs_start", "min_vs_start"]
    write(os.path.join(OUT, "tokens.csv"), cols, kept)
    write(os.path.join(OUT, "excluded.csv"), ["chain", "symbol", "token", "pool", "dex", "age_days", "reason"], excluded)
    print(f"wrote {len(kept)} tokens to {OUT} ({datetime.now(timezone.utc):%Y-%m-%d})", file=sys.stderr)


if __name__ == "__main__":
    main()
