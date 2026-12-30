"""Aggregate the Base LP-lock sweep (base200ms/lock*/S6.csv): JIT attacker profit and incumbent LP
damage per lock length, configs with a configurable lock only (C1, C3, C4). Run: python3 lock_agg.py"""
import csv, glob, re, statistics as st
print("| lock (blocks) | lock at 0.2 s | episodes | same-block JIT blocked | attacker profitable | attacker mean, bps of TVL | attacker p95, bps | incumbent LP mean change, bps | incumbent LP p5, bps |")
print("|---:|---:|---:|---:|---:|---:|---:|---:|---:|")
for path in sorted(glob.glob("base200ms/lock*/S6.csv"), key=lambda p: int(re.search(r"lock(\d+)", p).group(1))):
    L = int(re.search(r"lock(\d+)", path).group(1))
    rows = [r for r in csv.DictReader(open(path)) if r["config"] in ("C1", "C3", "C4") and r["victimComes"] == "1"]
    if not rows: continue
    tvl = lambda r: max(int(r["tvl"]), 1)
    pi = sorted(int(r["piTotal"]) * 10_000 / tvl(r) for r in rows)
    dlp = sorted(int(r["dLP"]) * 10_000 / tvl(r) for r in rows)
    blocked = sum(r["jitBlocked"] == "1" for r in rows)
    print(f"| {L} | {L*0.2:.0f} s | {len(rows)} | {blocked}/{len(rows)} | {sum(p > 0 for p in pi)/len(pi)*100:.1f}% | {st.mean(pi):+.2f} | {pi[int(len(pi)*.95)]:+.2f} | {st.mean(dlp):+.2f} | {dlp[int(len(dlp)*.05)]:+.2f} |")
