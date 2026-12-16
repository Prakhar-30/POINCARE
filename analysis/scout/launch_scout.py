#!/usr/bin/env python3
"""
Scout recent token launches on Base for Poincaré outreach: tokens whose first pool opened in the
last MAX_AGE_DAYS, trading against ETH, WETH or USDC. Writes launch_scout.json, {rows, meta},
one row per token with a public X, Telegram, website or Discord to reach the team, ranked by how
well it fits a Poincaré launch pool.

Sources:
  - Revert (api.revert.finance/v1/discover-pools): pool TVL, volume, fees and fee APR.
  - GeckoTerminal (api.geckoterminal.com): newest, trending and most-traded Base pools, each
    token's first pool date, the last 7 days of hourly prices, and the team's public links.

Per token, from its deepest ETH or USDC pool:
  - vol_apr       annualised volatility of hourly returns in the quote token
  - lvr_apr       what arbitrage costs a full-range LP a year at that volatility, sigma^2 / 8
                  (Milionis et al. 2022), as a share of pool value
  - lp_gap        lvr_apr minus the pool's fee APR: positive when arbitrage likely takes more
                  than fees pay
  - trend         how much of the price path was one-way, mean of daily efficiency ratios
                  (|net move| / sum of |hourly moves|), 0 to 1
  - fit           0 to 100, weighted percentile ranks of lp_gap, trend, TVL, turnover and reach

No API key needed. GT_CACHE=<dir> caches GeckoTerminal responses (leave unset for fresh data).
"""
import json, math, os, re, statistics as st, sys, time, urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "simulation"))
import fetch_launches as gt  # GeckoTerminal client with rate limiting and caching

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "launch_scout.json")
REVERT = "https://api.revert.finance/v1/discover-pools?networks=base&uniswapv4-pools=true&limit=5000"
QUOTES = {"0x4200000000000000000000000000000000000006": "WETH",
          "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": "USDC",
          "0x0000000000000000000000000000000000000000": "ETH"}
MAX_AGE_DAYS = 90
MIN_TVL, MIN_VOLUME = 10_000, 10_000  # a pool with LPs to protect and real trading
MIN_TRADERS = 30  # daily buyers + sellers: spam pools show inflated TVL with a handful of wallets
MIN_MEDIAN_MOVE_BPS = 30  # price discovery, not a stablecoin or a tokenized stock
MAX_CANDIDATES = 120  # most traded first: the public API allows a few calls a minute
WEIGHTS = {"lp_gap": 0.35, "trend": 0.20, "tvl": 0.20, "turnover": 0.10, "reach": 0.15}
GT_LISTS = [f"networks/base/{kind}?page={p}" for kind in ("new_pools", "trending_pools") for p in range(1, 11)] + \
           [f"networks/base/pools?sort={key}&page={p}" for key in ("h24_tx_count_desc", "h24_volume_usd_desc") for p in range(1, 11)]


def revert_pools():
    req = urllib.request.Request(REVERT, headers={"Accept": "application/json", "User-Agent": "launch-scout"})
    return json.load(urllib.request.urlopen(req, timeout=120))["data"]


def pairs():
    """(token, quote, pool, dex, tvl, volume, fee APR in % or None, source, daily traders) for every ETH/USDC pool.
    Revert's fee APR where it indexes the pool (zero for dynamic-fee pools, so unknown), else 24h volume at the fee
    tier GeckoTerminal puts in the pool's name."""
    out = []
    for r in revert_pools():
        a, b = r["token0"].lower(), r["token1"].lower()
        if (a in QUOTES) != (b in QUOTES):
            tok, q = (b, a) if a in QUOTES else (a, b)
            out.append(dict(token=tok, quote=QUOTES[q], pool=r["address"].lower(), dex=r["exchange"], tvl=r["pool_tvl"] or 0,
                            volume=r["pool_volume"] or 0, fee_apr=r["pool_fees_apr"] or None, source="Revert", created=r["pool_age"],
                            traders=None))
    for path in GT_LISTS:
        d = gt.get(f"{path}&include=base_token,quote_token")
        for p in d.get("data", []):
            r, a = p["relationships"], p["attributes"]
            base, quote = r["base_token"]["data"]["id"].split("_")[1], r["quote_token"]["data"]["id"].split("_")[1]
            if (base in QUOTES) != (quote in QUOTES):
                tok, q = (quote, base) if base in QUOTES else (base, quote)
                tvl, vol = float(a["reserve_in_usd"] or 0), float(a["volume_usd"]["h24"] or 0)
                fee = re.search(r"(\d+(?:\.\d+)?)%", a["name"])
                tx = a["transactions"]["h24"]
                out.append(dict(token=tok, quote=QUOTES[q], pool=a["address"].lower(), dex=r["dex"]["data"]["id"], tvl=tvl,
                                volume=vol, fee_apr=vol * float(fee[1]) * 365 / tvl if fee and tvl else None,
                                source="GeckoTerminal estimate", created=gt.ts(a["pool_created_at"]),
                                traders=(tx.get("buyers") or 0) + (tx.get("sellers") or 0)))
    return out


def traders_of(pools):
    """Daily buyers + sellers per pool address, 30 pools a call."""
    out = {}
    for i in range(0, len(pools), 30):
        for p in gt.get(f"networks/base/pools/multi/{','.join(pools[i:i + 30])}").get("data", []):
            tx = p["attributes"]["transactions"]["h24"]
            out[p["attributes"]["address"].lower()] = (tx.get("buyers") or 0) + (tx.get("sellers") or 0)
    return out


def first_pool(token):
    """When the token's first Base pool opened, its symbol and name, and its pools by address."""
    d = gt.get(f"networks/base/tokens/{token}/pools?include=base_token,quote_token")
    pools = d.get("data", [])
    if not pools:
        return None
    inc = {x["id"]: x["attributes"] for x in d.get("included", [])}
    me = inc.get(f"base_{token}", {})
    return min(gt.ts(p["attributes"]["pool_created_at"]) for p in pools), me.get("symbol"), me.get("name"), \
        {p["attributes"]["address"].lower(): p for p in pools}


def hourly(pool, side):
    """Last 7 days of hourly closes in the quote token, oldest first."""
    d = gt.get(f"networks/base/pools/{pool}/ohlcv/hour?aggregate=1&limit=168&currency=token&token={side}")
    return [c for _t, _o, _h, _l, c, _v in sorted(d.get("data", {}).get("attributes", {}).get("ohlcv_list", [])) if c > 0]


def links(token):
    a = gt.get(f"networks/base/tokens/{token}/info").get("data", {}).get("attributes", {})
    site = next((w for w in a.get("websites") or [] if w.startswith(("https://", "http://"))), "")
    x = a.get("twitter_handle") or ""
    tg = a.get("telegram_handle") or ""
    return {"x": f"https://x.com/{x}" if x else "", "telegram": f"https://t.me/{tg}" if tg else "",
            "website": site, "discord": a.get("discord_url") or ""}


def price_stats(closes):
    r = [math.log(b / a) for a, b in zip(closes, closes[1:])]
    days = [r[i:i + 24] for i in range(0, len(r) - 23, 24)]
    eff = [abs(sum(d)) / sum(map(abs, d)) for d in days if sum(map(abs, d)) > 0]
    vol = st.pstdev(r) * math.sqrt(24 * 365)
    return {"median_move_bps": st.median(map(abs, r)) * 1e4, "vol_apr": vol, "lvr_apr": vol ** 2 / 8,
            "trend": st.mean(eff) if eff else 0.0, "change_7d": closes[-1] / closes[0] - 1}


def pct_ranks(xs):
    order = sorted(xs)
    return [order.index(x) / max(len(xs) - 1, 1) for x in xs]


def main():
    now = time.time()
    best, oldest, traders = {}, {}, {}
    for p in pairs():
        oldest[p["token"]] = min(oldest.get(p["token"], now), p["created"])
        if p["traders"] is not None:
            traders[p["token"]] = max(traders.get(p["token"], 0), p["traders"])
        if p["tvl"] >= MIN_TVL and p["volume"] >= MIN_VOLUME and (p["token"] not in best or p["tvl"] > best[p["token"]]["tvl"]):
            best[p["token"]] = p
    print(f"{len(best)} tokens with a pool against ETH or USDC of ${MIN_TVL:,}+ TVL and ${MIN_VOLUME:,}+ volume", file=sys.stderr)
    young = [p for t, p in best.items() if (now - oldest[t]) / 86400 <= MAX_AGE_DAYS  # any older pool rules it out
             and not t.startswith(tuple(gt.TRACKERS))]
    for pool, n in traders_of([p["pool"] for p in young if p["token"] not in traders]).items():
        for p in young:
            if p["pool"] == pool:
                traders[p["token"]] = n
    young = sorted((p for p in young if traders.get(p["token"], 0) >= MIN_TRADERS), key=lambda p: -traders[p["token"]])
    print(f"{len(young)} have no known pool older than {MAX_AGE_DAYS} days; checking the {MAX_CANDIDATES} most traded", file=sys.stderr)
    best = {p["token"]: p for p in young[:MAX_CANDIDATES]}
    rows = []
    for i, (tok, p) in enumerate(best.items()):
        print(f"[{i + 1}/{len(best)}]", file=sys.stderr)
        fp = first_pool(tok)
        if not fp or (now - fp[0]) / 86400 > MAX_AGE_DAYS:
            continue
        launched, symbol, name, pools = fp
        gp = pools.get(p["pool"])
        side = "base" if gp is None or gp["relationships"]["base_token"]["data"]["id"].endswith(tok) else "quote"
        closes = hourly(p["pool"], side)
        if len(closes) < 48:
            continue
        s = price_stats(closes)
        if s["median_move_bps"] < MIN_MEDIAN_MOVE_BPS:
            continue
        reach = links(tok)
        if not any(reach.values()):  # no way to reach the team
            continue
        fee_apr = p["fee_apr"] / 100 if p["fee_apr"] is not None else None
        rows.append({"token": tok, "symbol": symbol, "name": name, "quote": p["quote"], "pool": p["pool"], "dex": p["dex"],
                     "launched": time.strftime("%Y-%m-%d", time.gmtime(launched)), "age_days": round((now - launched) / 86400, 1),
                     "tvl": round(p["tvl"]), "volume": round(p["volume"]), "fee_apr": fee_apr, "fee_source": p["source"],
                     **{k: round(v, 4) for k, v in s.items()}, **reach})
        print(f"{symbol}: {rows[-1]['age_days']}d, tvl {p['tvl']:,.0f}, lvr {s['lvr_apr']:.0%}", file=sys.stderr)
    for r in rows:  # with no known fee APR the gap is unknown, and ranks last
        r["lp_gap"] = round(r["lvr_apr"] - r["fee_apr"], 4) if r["fee_apr"] is not None else None
        r["turnover"] = r["volume"] / r["tvl"]
        r["reach"] = 0.4 * bool(r["x"]) + 0.25 * bool(r["telegram"]) + 0.2 * bool(r["website"]) + 0.15 * bool(r["discord"])
    ranks = {k: pct_ranks([math.log(r[k]) if k == "tvl" else -math.inf if r[k] is None else r[k] for r in rows]) for k in WEIGHTS}
    for i, r in enumerate(rows):
        r["fit"] = round(100 * sum(w * ranks[k][i] for k, w in WEIGHTS.items()))
        r["turnover"] = round(r["turnover"], 3)
    rows.sort(key=lambda r: -r["fit"])
    for i, r in enumerate(rows):
        r["rank"] = i + 1
    meta = [{"label": "launch_scout.py", "value": open(__file__).read(), "type": "code", "lang": "python"},
            {"label": "Fetched", "value": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(now))},
            {"label": "Input", "value": "Revert discover-pools (Base) and GeckoTerminal Base pool lists"}]
    json.dump({"rows": rows, "meta": meta}, open(OUT, "w"), indent=0)
    print(f"wrote {len(rows)} launches to {OUT}", file=sys.stderr)


if __name__ == "__main__":
    main()
