"""Aggregate the S3/S4/S6/S7 Monte Carlo CSVs (analysis/simulation/mc/S{3,4,6,7}.csv).

Run from the repo root:  python3 -I test/mc/econ_agg.py
Values in bps are of pool TVL unless stated. Rows are episodes (S7: slots).
"""
import csv
import collections
import os
import sys

D = "analysis/simulation/mc"


def load(name):
    p = os.path.join(D, name + ".csv")
    if not os.path.exists(p):
        return []
    return list(csv.DictReader(open(p)))


def q(xs, f):
    if not xs:
        return float("nan")
    xs = sorted(xs)
    i = min(len(xs) - 1, max(0, int(round(f * (len(xs) - 1)))))
    return xs[i]


def stats(xs):
    if not xs:
        return "n=0"
    return "n=%d P(>0)=%.3f mean=%.2f p50=%.2f p95=%.2f p99=%.2f max=%.2f" % (
        len(xs), sum(x > 0 for x in xs) / len(xs), sum(xs) / len(xs), q(xs, .5), q(xs, .95), q(xs, .99), max(xs))


def bps(v, tvl):
    return int(v) / max(1, int(tvl)) * 1e4


def by_bt(rows, f, label):
    for bt in ("1", "2"):
        xs = [f(r) for r in rows if r["BT"] == bt]
        xs = [x for x in xs if x is not None]
        print("    %s BT=%ss: %s" % (label, bt, stats(xs)))


def header(rows, name):
    seeds = collections.Counter(r["seed"] for r in rows)
    cfg = collections.Counter((r["config"], r["BT"]) for r in rows)
    print("\n== %s: %d rows, %d distinct episode seeds; by (config, BT): %s" % (
        name, len(rows), len(seeds), dict(sorted(cfg.items()))))


def s3():
    rows = load("S3")
    if not rows:
        return
    header(rows, "S3")
    names = {"0": "spread dodge", "1": "pre-arm", "2": "fake-trend farm", "3": "Lo0p", "4": "dust clock"}
    for sub in "01234":
        rs = [r for r in rows if r["sub"] == sub]
        print("  sub %s %s (%d episodes)" % (sub, names[sub], len(rs)))
        if sub in "014":
            ok = [r for r in rs if r["okH"] == "1" and r["okA"] != "0"]
            by_bt(ok, lambda r: bps(r["premium"], r["tvl"]), "premium bps TVL")
            rat = [int(r["premium"]) / int(r["spreadCostH"]) for r in ok if int(r["spreadCostH"]) > 0]
            print("    premium / honest spread cost: %s" % stats(rat))
            col = [int(r["spreadCostA"]) / int(r["spreadCostH"]) for r in ok if int(r["spreadCostH"]) > 0]
            print("    spread collected (attack/honest): p5=%.3f p50=%.3f share>=0.8: %.3f" % (
                q(col, .05), q(col, .5), sum(c >= .8 for c in col) / max(1, len(col))))
            print("    pass(p95 premium <= 10%% of honest spread): %s; pass(p5 collected >= 80%%): %s" % (
                q(rat, .95) <= .10, q(col, .05) >= .8))
            print("    dLP bps TVL: %s" % stats([bps(r["dLP"], r["tvl"]) for r in ok]))
            if sub == "0":
                tr = [bps(r["premium"], r["tvl"]) for r in ok if int(r["pC"]) > 0]
                print("    trending tail (mu>0): %s" % stats(tr))
            if sub == "4":
                per = [int(r["premium"]) / max(1, int(r["extra"])) / max(1, int(r["tvl"])) * 1e4 for r in ok]
                print("    premium per dust swap, bps TVL: %s" % stats(per))
        elif sub == "2":
            by_bt(rs, lambda r: bps(r["gain"], r["tvl"]), "gain = Pi(attack) - Pi(passive LP), bps TVL")
            print("    Pi(attack) bps TVL: %s" % stats([bps(r["pi"], r["tvl"]) for r in rs]))
            print("    pass(p95 gain <= 0): %s" % (q([bps(r["gain"], r["tvl"]) for r in rs], .95) <= 0))
            print("    dLP bps TVL: %s" % stats([bps(r["dLP"], r["tvl"]) for r in rs]))
        else:
            for kind, lab in (("1", "DCA slice"), ("0", "Lens-quoted integrator")):
                k = [r for r in rs if r["extra"] == kind]
                both = [r for r in k if r["okH"] == "1" and r["okA"] == "1"]
                print("    consumer=%s: %d episodes, both filled %d, attacked stalled %d" % (
                    lab, len(k), len(both), sum(r["okA"] == "0" for r in k)))
                print("      consumer extra cost bps TVL: %s" % stats([-bps(r["premium"], r["tvl"]) for r in both]))
                by_bt(k, lambda r: bps(r["pi"], r["tvl"]), "attacker Pi bps TVL")


def s4():
    rows = load("S4")
    if not rows:
        return
    header(rows, "S4")
    for v, lab in (("0", "inflation"), ("1", "suppression (dust)")):
        rs = [r for r in rows if r["variant"] == v and r["okH"] == "1" and r["okA"] == "1"]
        print("  variant %s %s (%d episodes, both trades filled)" % (v, lab, len(rs)))
        for c in sorted(set(r["config"] for r in rs)):
            by_bt([r for r in rs if r["config"] == c], lambda r: bps(r["netSaving"], r["tvl"]), "%s net saving bps TVL" % c)
        xs = [bps(r["netSaving"], r["tvl"]) for r in rs]
        print("    all: %s; pass(p95 <= 0): %s" % (stats(xs), q(xs, .95) <= 0))
        for bg in "01":
            print("    bg=%s: %s" % (bg, stats([bps(r["netSaving"], r["tvl"]) for r in rs if r["bg"] == bg])))


def s6():
    rows = load("S6")
    if not rows:
        return
    header(rows, "S6")
    print("  same-block JIT blocked in every attempt: %s (attempts with new shares %d)" % (
        all(r["jitBlocked"] == "1" for r in rows if int(r["dVal"]) > 0), sum(int(r["dVal"]) > 0 for r in rows)))
    for qv in ("0", "25", "50", "75", "100"):
        rs = [r for r in rows if r["q"] == qv]
        xs = [int(r["piTotal"]) / max(1, int(r["vVal"])) * 1e4 for r in rs]
        print("  q=%s: Pi(total) in bps of V: %s" % (qv, stats(xs)))
        for bt in "12":
            ys = [int(r["piTotal"]) / max(1, int(r["vVal"])) * 1e4 for r in rs if r["BT"] == bt]
            print("     BT=%s E[Pi]/V bps=%.2f n=%d" % (bt, sum(ys) / max(1, len(ys)), len(ys)))
        if qv == "50":
            e = sum(xs) / max(1, len(xs))
            print("     ALERT(E[Pi|q=.5] > 1 bp of V): %s (E=%.2f bps of V)" % (e > 1, e))
    print("  Pi(total) bps TVL: %s" % stats([bps(r["piTotal"], r["tvl"]) for r in rows]))
    a4 = [r for r in rows if r["a4"] == "1"]
    print("  A-4 component Pi_A4 bps TVL (a4 episodes): %s" % stats([bps(r["piA4"], r["tvl"]) for r in a4]))
    print("  dLP incumbents bps TVL: %s" % stats([bps(r["dLP"], r["tvl"]) for r in rows]))
    ex = [(int(r["atkRetBpsE4"]) - int(r["incRetBpsE4"])) / 1e4 for r in rows if int(r["dVal"]) > 0]
    print("  attacker return - passive incumbent return, bps of capital: %s" % stats(ex))


def s7():
    rows = load("S7")
    if not rows:
        return
    header(rows, "S7")
    names = {"0": "same block", "1": "cross block, colluding keeper", "2": "cross block, public schedule",
             "3": "withhold/catch-up", "4": "grief"}
    for a in "01234":
        rs = [r for r in rows if r["attack"] == a]
        st = collections.Counter((r["hStatus"], r["aStatus"]) for r in rs)
        both = [r for r in rs if r["aOk"] == "1" and r["hOk"] == "1"]
        print("  attack %s %s: %d slots, both filled %d; (honest,attacked) status counts %s" % (
            a, names[a], len(rs), len(both), dict(st.most_common(8))))
        by_bt(both, lambda r: int(r["shortBpsE4"]) / 1e4, "shortfall vs honest fill, bps of slice")
        if a == "0":
            rat = [int(r["shortBpsE4"]) / 1e4 / int(r["slip"]) for r in both if int(r["slip"]) < 10000]
            print("    shortfall / maxSlippageBps (slip<10000): %s" % stats(rat))
        for slip in ("10", "50", "100", "500", "10000"):
            xs = [int(r["shortBpsE4"]) / 1e4 for r in both if r["slip"] == slip]
            if xs:
                print("    slip=%s: %s" % (slip, stats(xs)))
        sdk = [int(r["shortBpsE4"]) / 1e4 for r in both if r["sdk"] == "1"]
        print("    SDK defaults: %s" % stats(sdk))
        lim = [int(r["headroomBpsE4"]) / 1e4 for r in rs if r["aOk"] == "1" and r["discBps"] != "0"]
        print("    fill headroom above the limit, bps (orders with a limit): %s" % stats(lim))
        ext = [int(r["shortExtBpsE4"]) / 1e4 for r in rs if r["aOk"] == "1"]
        print("    shortfall vs p_ext, bps: %s" % stats(ext))
        print("    attacker Pi per slot, quote raw (C1/C3 USDC 6dec): %s" % stats([int(r["pi"]) / 1e6 for r in rs]))
        if a == "4":
            stalled = sum(r["hOk"] == "1" and r["aOk"] == "0" for r in rs)
            cost = [-int(r["pi"]) / 1e6 for r in rs if r["hOk"] == "1" and r["aOk"] == "0"]
            print("    grief: stalled %d of %d honest-fillable slots; attacker cost per stall (USDC): %s" % (
                stalled, sum(r["hOk"] == "1" for r in rs), stats(cost)))


if __name__ == "__main__":
    if len(sys.argv) > 1:
        D = sys.argv[1]
    s3()
    s4()
    s6()
    s7()
