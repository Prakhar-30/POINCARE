"""Aggregate T1.csv (Base timing sweep): per variant, LP edge vs holding and vs the plain pool on
the same paths, and how much trend flow paid a spread. Run: python3 timing_agg.py [T1.csv]"""
import csv, statistics as st, sys
from collections import defaultdict
rows = list(csv.DictReader(open(sys.argv[1] if len(sys.argv) > 1 else "T1.csv")))
by = defaultdict(dict)
for r in rows:
    by[r["variant"]][int(r["seed"])] = r
plain = by.get("plain", {})
order = ["plain", "every-block", "1s", "2s", "2s-k1.2", "2s-k1.41", "3s", "3s-k1.73", "3s-k2.2", "3s-k2.6", "5s", "5s-k2.24", "5s-k3.2", "5s-k3.8", "10s", "10s-k3.16"]
print("| variant | LP vs hold, mean bps | vs plain pool, mean bps | paths ahead of plain | trend flow that paid a spread | spread on in flat markets | uninformed flow routed away |")
print("|---|---:|---:|---:|---:|---:|---:|")
for v in order:
    if v not in by: continue
    d = by[v]
    lp = [int(r["lpVsHoldBps"]) for r in d.values()]
    diff = [int(d[s]["lpVsHoldBps"]) - int(plain[s]["lpVsHoldBps"]) for s in d if s in plain]
    ahead = sum(1 for x in diff if x > 0)
    tv = [int(r["trendVolChargedPct"]) for r in d.values() if int(r["trendSpreadOnPct"]) or int(r["trendVolChargedPct"])]
    fl = [int(r["flatSpreadOnPct"]) for r in d.values()]
    print(f"| {v} | {st.mean(lp):.2f} | {st.mean(diff):+.2f} | {ahead}/{len(diff)} | {st.mean([int(r['trendVolChargedPct']) for r in d.values()])/100:.1f}% | {st.mean(fl)/100:.2f}% | {st.mean([int(r.get('noiseLostPct') or 0) for r in d.values()])/100:.2f}% |")
