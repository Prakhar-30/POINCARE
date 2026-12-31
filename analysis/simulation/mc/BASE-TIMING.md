# Base timing: detector sample interval and LP lock (2026-12-30)

Base has made a block every 0.2 s since the Denim upgrade (5 Nov 2026). The hook's detector was
calibrated on 1 s blocks, one sample per block, and its LP lock is counted in blocks. On Base,
unchanged, that means:

- a steady trend is read as five samples of a fifth of the move each, so the evidence rarely
  passes the slack and the pool almost never charges the with-trend side;
- the 10-block LP lock lasts 2 s instead of 10 s;
- the spread's fall rate per block makes it fade five times faster.

v5 adds `sampleInterval` to `PoincareConfig`: the detector's statistics advance at most once per
that many seconds, from the mid of the last statistics update, and the spread steps only on those
updates. The block-open mid is still recorded every block, so the DCA "price moved against you in
this block" guard is unchanged. `sampleInterval = 0` is the v4 behaviour, and every existing
suite runs at 0.

## What ships

| Pool | sampleInterval | k (slack) | LP lock | Fee floor | Where |
|---|---|---|---|---|---|
| Base ETH/USDC | 2 s | 1.4e-3 (was 1e-3) | 25 blocks = 5 s | 9 bps (section 4) | `script/DeployPoincareBase.s.sol` `_config()` |
| Base launch pools | 1 s | unchanged (in units of the pool's own volatility) | 25 blocks = 5 s | flat 1% | `PoincareLaunchConfig.forChain(8453)`, used by the factory |
| Unichain (testnet) | 0 (every block) | 1e-3 | 10 blocks | 5 bps | unchanged |

## 1. Sample interval and slack (`test/mc/McBaseTiming.t.sol`, `T1.csv`)

150 paths of 3,000 blocks (600 s) at 0.2 s blocks. Regimes are per second: drift 0.005% to
0.1% a second, volatility 0.005% to 0.03% a root-second, mean regime length 30 to 180 s. An
arbitrageur trades every block; 0 to 2 noise swaps a block route away from a side with a spread.
"Plain" is the same pool with the spread off.

| Variant | LP vs plain, bps | Trend flow charged | Flat-market flow charged (false alarm) | Uninformed flow routed away |
|---|---|---|---|---|
| every block (as Unichain) | −0.03 | 0.1% | 0.70% | 0.50% |
| 1 s | +1.20 | 4.9% | 0.69% | 1.61% |
| 2 s | +25.5 | 57.3% | 24.8% | 25.4% |
| 2 s, k ×1.2 | +16.4 | 46.4% | 14.3% | 17.1% |
| **2 s, k ×1.41 (chosen)** | **+9.73** | **34.2%** | **6.87%** | **9.64%** |
| 3 s, k ×1.73 | +20.2 | 48.5% | 16.1% | 17.3% |
| 3 s, k ×2.2 | +9.95 | 30.7% | 6.95% | 9.02% |
| 3 s, k ×2.6 | +5.71 | 18.2% | 4.25% | 5.57% |
| 5 s, k ×3.2 | +16.3 | 39.7% | 13.8% | 16.6% |
| 5 s, k ×3.8 | +10.25 | 26.7% | 7.49% | 9.42% |
| 10 s, k ×3.16 | +49 | 64.8% | 39% | 32% |

The chosen variant was ahead of plain on 149 of 150 paths. Raw "LP vs plain" rises with longer
intervals, but only by charging flat-market flow: at equal false-alarm rates (about 7%), 2 s
captures the most trend flow (34% against 31% at 3 s and 27% at 5 s). Uninformed flow that is
charged by mistake mostly routes elsewhere, so a high false-alarm rate costs volume that this
model does not price; the choice holds false alarms near 7%
(10% in the larger check of section 4).

## 2. LP lock length (S6 JIT, `base200ms/lock*/S6.csv`)

1,000 runs per lock at 0.2 s blocks with the chosen detector timing, configs C1/C3/C4 with a
victim trade (550 JIT episodes each). Same-block JIT was refused in every episode at every lock.

| Lock | Attacker profitable | Mean, bps | p95, bps | Incumbent LPs mean, bps | p5 |
|---|---|---|---|---|---|
| 10 blocks (2 s) | 46.7% | −2,429 | +149 | −10.97 | −58.8 |
| **25 blocks (5 s)** | **37.3%** | **−2,432** | **+471** | **−15.4** | **−63.3** |
| 50 blocks (10 s) | 42.9% | −2,521 | +934 | −22.8 | −97.6 |
| 100 blocks (20 s) | 40.5% | −3,494 | +2,018 | −24.9 | −90.6 |
| 150 blocks (30 s) | 44.5% | −4,139 | +2,227 | −26.0 | −94.0 |

An attacker who knows the next price (q = 100) was profitable in 86% of episodes at 10 blocks
and 61% at 25; at q = 50 (no foresight) 31% at 25. Longer locks did not lower the profitable
share; they widened the tail (p95) both ways. 25 blocks had the lowest profitable share.

**The length is still open.** The five sweeps use the same 550 episodes, so 10 and 25 blocks compare
episode by episode, and both effects are larger than chance:

| | 10 blocks (2 s) | 25 blocks (5 s) |
|---|---|---|
| Attacks that pay (95% interval) | 46.7% (42.5 to 50.7) | 37.3% (33.3 to 41.3) |
| Cost to the other LPs per attack, bps (95% interval) | 11.0 (9.3 to 12.7) | 15.4 (13.4 to 17.3) |

25 blocks lets fewer attacks pay; 10 blocks costs the other LPs 4.5 bps less when one happens
(paired, 3.4 to 5.6). The average attack loses money at both. Longer than 25 is worse for LPs.
The lock cannot be changed after deployment, so settle it in the outside review.

## 3. Attack families on the Base configuration

All 24 Monte Carlo families (S1–S15, N1–N10) on the Base timing with the old 5 bps floor: 0.2 s blocks,
C1/C3/C4 with the 2 s interval, slack 1.4e-3 and 25-block lock, C2 built by the launch factory
as on Base (1 s interval, 25-block lock). Fuzz seeds 1 and 2, 300 runs each: **16,800 fuzz
episodes plus 8 invariant suites of 256 runs at depth 300 (614,400 handler calls). No hard
invariant (I1–I12) failed.** CSVs in `base200ms/final/seed{1,2}/`, aggregate in
`base200ms/final/econ_agg.txt` (`python3 -I test/mc/econ_agg.py <dir>`).

Run with:

```sh
MC_BLOCK_MS=200 MC_SAMPLE_INTERVAL=2 MC_K=1400000000000000 MC_LP_LOCK=25 \
MC_CSV_DIR=analysis/simulation/mc/base200ms/final/seed1/ FOUNDRY_PROFILE=mc \
  forge test --match-path 'test/mc/Mc[NS]*.t.sol' --fuzz-seed 1 --fuzz-runs 300
```

The harness moves the world per block, so at 0.2 s blocks it is five times harsher per second
than the 1 s runs it is compared with; differences are an upper bound on what Base adds.

Three harness fixes were needed, none in the contracts: seconds-to-blocks conversions assumed
1 s blocks (S1, S7, S8, S9, S15), N8 tried a paused withdrawal inside the new 25-block lock,
and the smoke test's 12% bound was below its own fee-plus-spread arithmetic (12.23%).

Economic results at 5 bps against the Unichain campaign (Round 3, 1 s and 2 s blocks):

| Family | Base (0.2 s, 5 bps floor) | Unichain campaign |
|---|---|---|
| S3 spread dodge, premium bps TVL | mean −34.3, p95 +4.3, 13% positive | mean −32 / −28, p95 +7.1 / +7.5 |
| S3 pre-arm | both checks pass | collected-share check failed |
| S3 fake-trend farm, gain vs passive LP | mean −2.1, p95 +55, 43% positive (n=106) | mean −14.6 / −8.6, p95 +30 / +62, 29–31% |
| S3 dust clock, premium bps TVL | mean 12.3, p95 59; spread collected p50 0.90 | mean 65 / 56, p95 170 / 161; p50 0.19 |
| S4 inflation, C1 net saving | mean −75.9, p95 +2.8, 9% positive | mean −49 / −47, p95 −0.9 / +12.8 |
| S4 inflation, C2 net saving | mean −10.2, p95 +93 | mean +12.0 / +0.4, p95 +106 / +41 |
| S4 suppression, C1 / C2 | 26% / 35% positive, p95 0.5 / 15.9 | 93–95% / 55–70%, p95 3 / 23–28 |
| S6 JIT | same-block JIT blocked in all 600; E[Π given q=0.5] −20,332 bps of V | blocked in all 1,500; −14,289 |
| S6 incumbent LPs, bps TVL | mean −17.7, p95 +0.05 | mean −8.8, p95 +42.8 |
| S7 DCA, SDK defaults, cross-block shortfall | 197 / 199 bps mean | 306 / 265 bps mean |
| S7 DCA grief | 25% of slots stalled; attacker pays 2,567 USDC a stall (mean) | 43%; 8,815 USDC |

The fake-trend farm on launch pools (C2) looked worse at n=31 (mean +14 bps). A focused rerun of
S3 at 4,000 runs (seeds 11–14, `base200ms/launch-farm/`) put it back in line: C2 attacker gain
mean −21.7 bps, 31% positive, p95 +84, LPs +20.2 bps (Unichain: −20.8, 26%, p95 +62). Without
the 1 s interval (every 0.2 s block) it was −24.5, 29%, p95 +56, LPs +18.8, so the interval is
kept for its detection, not for this family.

### The same campaign with the 9 bps floor (2026-12-31)

Same command with `MC_FEE_FLOOR=900000000000000`, same seeds and runs: **66 tests (33 per seed), none
failed, no hard invariant broken.** CSVs and aggregate in `base200ms/fee9/`. A higher fee shifts which
random episodes are valid, so compare the distributions, not single episodes:

| Family | 9 bps (ships) | 5 bps |
|---|---|---|
| S3 spread dodge, premium bps TVL | mean −30.7, p95 +4.3, 14% positive | mean −34.3, p95 +4.3, 13% |
| S3 fake-trend farm, gain vs passive LP | mean −7.1, p95 +54, 38% positive | mean −2.1, p95 +55, 43% |
| S3 dust clock, premium bps TVL | mean 14.2, p95 73; spread collected p50 0.90 | mean 12.3, p95 59; p50 0.90 |
| S4 inflation, C1 net saving | mean −78.4, p95 +1.1, 7% positive | mean −75.9, p95 +2.8, 9% |
| S6 JIT | same-block JIT blocked in all 600 | blocked in all 600 |
| S6 incumbent LPs, bps TVL | mean −17.9, p95 +0.02 | mean −17.7, p95 +0.05 |
| S7 DCA, SDK defaults, cross-block shortfall | 226 / 163 bps mean | 197 / 199 bps mean |
| S7 DCA grief | 27% of slots stalled; attacker pays 3,118 USDC a stall (mean) | 25%; 2,567 USDC |

The fee does not close or open any family: it makes each push dearer. S7 fills through the contract
alone, without the keeper's own price check, which refuses these cross-block pushes.

## 4. The same settings on real ETH prices (2026-12-31)

Sections 1 to 3 use made-up markets. This check replays the shipped Base settings on real one-second
ETH/USDT prices (Binance), with the hook's detector, fee and spread rules rewritten in C for speed.
About 800 combinations of settings were searched on three months; the best few were then judged on
245 days in eight other months.

- **Made-up markets, 4,000 paths:** the shipped settings charge 37.9% of trend flow and 10.1% of
  flat-market flow. The 7% of section 1 came from 150 paths.
- **Real prices:** a real two-second move is usually 1.5 to 2 bps and the slack is 14 bps, so in calm
  months the spread is on well under 1% of the time, often never. It comes on in turbulent months: 4.7%
  of October 2025 and 3.0% of September 2026.

**Decision (2026-12-31): Base ships with a fee floor of 9 bps** (`BASE_FEE_FLOOR`), the detector as in
section 1. LP result in bps of the deposit per day, by how much trades (turnover a day) and how much extra
cost ordinary traders accept before they go elsewhere:

| Pool | 0.1, 10 bps | 0.5, 10 bps | 0.5, 3 bps | 2, 5 bps |
|---|---|---|---|---|
| Plain 5 bps | 0.09 | 3.07 | 2.24 | 13.32 |
| Floor 5 bps (the testnet's) | 0.12 | 3.07 | 2.24 | 13.16 |
| **Floor 9 bps (Base)** | **0.34** | **4.02** | **2.36** | **16.24** |
| Floor 10 bps | 0.36 | 4.11 | 2.28 | 16.70 |
| Best detector found (floor and slack both changed) | 0.38 | 4.21 | 2.36 | 16.73 |
| Floor 9 bps, months ahead of plain 5 bps | 8/8 | 8/8 | 7/8 | 8/8 |
| Ordinary trades lost, floor 5 / 9 bps | 15% / 33% | 16% / 34% | 33% / 56% | 27% / 48% |

9 bps rather than 10: at 10 the gain with the most price-sensitive traders is no longer clear (5 of 8
months). A tuned detector adds little to a well-chosen floor, so the detector stays as tested. The price
of the floor is volume, in the last row.

Limits: how traders react is a model, not a measurement, and the prices are Binance's, not Base's. The
fee floor and the detector cannot be changed after deployment.

## 5. The platform fee and the DCA fill fee (2026-12-31)

The main pool now keeps one sixth of the trading fee (`PROTOCOL_FEE_SHARE_BPS = 1667`), as Uniswap's own
pools from 0.30% do, and PoincareDCA keeps 0.10% of each fill. Traders pay the same with the platform fee
on or off; it comes out of what LPs earn.

**On real prices:** the replay of section 4, same 245 days, with the share taken out of the pool. LP
result in bps of the deposit per day:

| Pool | 0.1, 10 bps | 0.5, 10 bps | 0.5, 3 bps | 2, 5 bps |
|---|---|---|---|---|
| Floor 9 bps, nothing taken | 0.34 | 4.02 | 2.36 | 16.24 |
| Floor 9 bps, 10% taken | 0.18 | 3.50 | 2.00 | 14.51 |
| **Floor 9 bps, one sixth taken (ships)** | **0.08** | **3.15** | **1.77** | **13.26** |
| Floor 9 bps, 25% taken (the cap) | −0.05 | 2.73 | 1.49 | 12.03 |
| Plain 5 bps, nothing taken | 0.09 | 3.07 | 2.24 | 13.32 |
| Plain 5 bps with Uniswap's quarter taken | −0.24 | 1.99 | 1.37 | 9.67 |

LPs stay ahead of a 5 bps Uniswap pool as it runs today, in every column. They are level with one that
took nothing, and behind it (1.77 against 2.24) when ordinary traders are the most price-sensitive.

**Under attack:** the campaign of section 3 with both fees on, same seeds: **66 tests, none failed.** The
main pool runs at the shipped one sixth, a second one at the 25% cap. Attackers gain no more than before:

| Main pool | No fees taken | Both fees on |
|---|---|---|
| Trading loops, attacker's result, bps TVL | mean −142.1, best 17.5 | mean −142.5, best 16.8 |
| JIT, attacker's result in all, bps TVL | mean −1,768, best 697 | mean −1,774, best 687 |
| Fee and spread dodging, net saving | mean −39.3, best 127.1 | mean −39.3, best 127.0 |
| DCA fills against the quote, unprotected orders included, bps | mean 95.6, p95 477 | mean 95.4, p95 477 |
| The same against the outside price | mean 129.0 | mean 132.9: the 0.10% fill fee |
