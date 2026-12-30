# Poincaré battle test: Monte Carlo attack campaign and research attacks

Run on 2026-12-21 against commit 0345d21 (post-review audit fixes). No contract code was changed.
Toolchain: forge 1.5.1-stable, solc 0.8.30. Design: [DESIGN.md](DESIGN.md) (weights, harness, invariants I1–I12, shapes S1–S15).
Attack research used to add shapes: [ATTACK_RESEARCH_2026-12-21.md](ATTACK_RESEARCH_2026-12-21.md).

## Base timing rerun (2026-12-30)

All 24 families on the Base configuration (0.2 s blocks, 2 s detector interval, 25-block LP
lock): 16,800 fuzz episodes plus 614,400 invariant handler calls, no hard invariant failed. See
[BASE-TIMING.md](BASE-TIMING.md) section 3.

## Round 3: the full campaign on the final code (2026-12-23)

Code: 60cb0c8 (run gate that lasts as long as the evidence). Forge 1.11.0, solc 0.8.30, fuzz seeds 1 to 4, twice the
round-2 budget (four times for S5): **114,000 fuzz episodes in all 22 families (110,000 plus 4,000 S3 flat-price checks) and 1,024 S1
invariant runs (depth 300, 307,200 handler calls). No hard invariant (I1–I12) failed.** Every family gave the same verdict
as in round 2 but one economic target: the S3 dodge premium at p95 is 10.3% of the honest spread (target 10%, round 2: 9.7%).
The code before the fix gives the same 10.3% on these draws, so this is the larger sample, not the change. Economic aggregate: `econ_agg_114k.txt`; the per-episode CSVs here are still round 2's. The same S3 and S4
draws replayed on the first version of the gate, the wider F-1 search, and the audit of the changes are in SECURITY.md,
*F-1 again* and *Audit of the changes since the post-review audit*.

## Round 2: fixes and the 49,500-episode campaign (2026-12-21)

Code: 0345d21 plus the fixes below. Campaign: 22 families (S1–S15 and the new N1, N2, N3, N5, N7, N8, N10), fixed fuzz seeds 1 and 2,
**49,500 fuzz episodes (47,500 in the families, 2,000 in the S3 flat-price diagnostic) plus 512 invariant runs (S1, depth 300, about 153,600 handler calls). No hard invariant (I1–I12) failed.**
Full repo suite and TypeScript tests: see "Tests" below. Per-episode CSVs are in this folder; the economic aggregate is `econ_agg_50k.txt`.

### Fixes

| Finding | Status | What changed | Measured |
|---|---|---|---|
| F-1 detector blunting | Fixed on the main pool (C1), including chop with counter-trades (bypass found and closed 2026-12-23); **open on launch pools (C2)**, bounded by the spread itself | New hook config field `runGate` (0 = off = v3 behaviour), 4 in the Unichain deploy script and the launch config: a side whose CUSUM increment beats the slack in 4 samples while it still has evidence passes the efficiency gate regardless of earlier variation. Hook runtime 22,011 bytes (deploy profile), 2,565 under EIP-170. | C1 replay: the chop now costs the attacker 22,101 USDC (was a 56,977 USDC saving). 50k S4 inflation C1 net saving p95 −0.9 / +12.8 bps of TVL at 1 s / 2 s (was +31.5 / +60.6), measured on the first version of the gate; on identical draws the 2026-12-23 change cut the S4 C1 saving at p95 from 9.6 to 2.2 bps. C2 unchanged: p95 105.6 / 40.9 bps. A second C2 design (slow σ̂ cap on the divisor) was tried and not shipped (`F1_launch_candidate_NOT_APPLIED.patch`), and on 2026-12-23 no change to the detector was found that closes C2 without charging ordinary traders (`f1_designs.cpp`; SECURITY.md, *F-1 again*). Launch-pool LPs never ended more than 1 bp of TVL below a plain 1% pool nobody attacks (`McF1Bound.t.sol`). |
| F-2 router allowance | Fixed for new deployments | `src/periphery/PoincareRouter.sol`: minimal single-pool router with IUniswapV4Router04's two function signatures; payer always `msg.sender`, ABI-only decoding, PoolManager-only callback, no admin, holds nothing. `DeployPoincareRouter.s.sol`; `DeployPoincareDCA.s.sol` refuses any router that is not PoincareRouter bytecode on the hook's PoolManager. Nothing deployed; the Base router address stays empty. | 4,049 bytes. The R6 attack calldata drains 10,000 tokens through hookmate's router and is refused by PoincareRouter. Unichain Sepolia still points at hookmate's router (likely vulnerable, not verified on-chain). |
| F-3 DCA defaults | Fixed in SDK, API, MCP server and app | Default `maxSpreadBps` 100 and a limit price 10% from the current price; opt out explicitly. `maxSlippageBps` natspec corrected. The contract was not changed to require a bound (reasons in DCA.md). | R1: worst cross-block shortfall under the new defaults 41 bps (was 2,165 bps). |
| F-4 blacklisted recipient | Mitigated off-chain | Keeper simulates each slice and skips one that would revert. | |
| F-5 openOrders overflow | Fixed | Page end saturates. | Regression test passes. |
| F-7 spot price | Documented | INTEGRATING.md: `midPriceWad` is a spot price, not an oracle. | N7: holding a 1% shift for one block costs about 0.05 bps of TVL on C1. |

### 49,500-episode campaign (episodes = seeds 1 + 2; "50k" elsewhere rounds this)

| Family | Episodes | Result | Notes |
|---|---:|---|---|
| S1 Accounting chaos | 512 invariant runs | PASS | C1–C4, depth 300 |
| S2 Round-trip extraction | 2,000 | PASS | |
| S3 Detector manipulation | 2,000 (+2,000 flat-price diagnostic) | mixed, as round 1 | dodge pass (premium p95 0.10 of honest spread; 97.2% collect ≥ 80%); pre-arm collects ≥ 80% in 79.6% (target: all); farm tail is the price-path artifact; dust clock = F-6 (premium p95 ~165 bps of TVL vs a waiting trader who sees no other flow) |
| S4 σ̂ inflation / suppression | 1,500 | C1 fixed; C2 open | inflation C1 p95 −0.9 / 12.8, C2 105.6 / 40.9 bps (1 s / 2 s); suppression C1 p95 ~3 bps, C2 ~28 / 23 bps |
| S5 Rounding drain (a–e) | 7,500 | PASS | |
| S6 JIT vs LP lock | 1,500 | PASS | same-block JIT always blocked; A-4 part p95 35 bps (accepted) |
| S7 DCA sandwich / keeper | 1,500 (8,744 slots) | PASS | I10 everywhere; same-block shortfall ≤ 0.99× slippage; cross-block p95 671–904 bps of slice with no bounds (old defaults), bounded by limit and cap |
| S8 Reentrancy | 2,500 | PASS | |
| S9 Compromised privileged actor | 2,000 | PASS | |
| S10 Parameter boundaries | 2,500 | PASS | |
| S11 Access control / callbacks | 2,500 | PASS | |
| S12 Extreme magnitudes | 1,500 | PASS | |
| S13 First depositor / donation | 2,000 | PASS | |
| S14 Weird tokens | 2,000 | PASS | |
| S15 Griefing / liveness | 2,500 | PASS | |
| N1 Batch rounding in one unlock | 2,000 | PASS | |
| N2 Protocol-cut math near exhaustion | 2,000 | PASS | |
| N3 Forced ETH and donations | 2,000 | PASS | |
| N5 Price-limit edge values | 2,000 | PASS (measures known behaviour) | swaps ignore sqrtPriceLimitX96 |
| N7 Spot price read as oracle | 2,000 | PASS | |
| N8 Pause and resume race | 2,000 | PASS (measures documented design) | first trader at resume captures the stale gap |
| N10 Builder controls several blocks | 2,000 | PASS | |

Round-2 research (36 more incidents and audit findings): `ATTACK_RESEARCH_2_2026-12-21.md`. Note: the deploy profile compiles with solc 0.8.30, inside the
range of the transient-storage clearing compiler bug (0.8.28–0.8.33, via-IR); `src/` never deletes a transient variable, so the trigger is absent
(static check only). Compiling mainnet deploys with 0.8.34 or later removes the question.

### Tests

- `forge test` (default profile: repo suite, `test/attack`, `test/periphery`): 521 passed, 0 failed (was 426 before the fixes).
- TypeScript, installed from the lockfiles: SDK 101 passed (3 live-chain tests skipped), API 37, MCP server 31; `tsc` typecheck clean for SDK, API, MCP server and app.
- Regression tests: `test/mc/repro/McReproS4.t.sol` (C1 replays now lose money for the attacker; the C2 replay still asserts the open saving), `test/periphery/PoincareRouter.t.sol`, `test/periphery/PoincareDCAOnPoincareRouter.t.sol`, `test/attack/R6Router.t.sol` `test_R6_fix_*`, `test/attack/R1R7CrossBlockDCA.t.sol` `test_R1_sdkDefaults_cap100_limit10pct`, `test_openOrders_unboundedLimitSaturates`.
- Open: the committed launch backtest results (`analysis/simulation/launch/`) predate the v4 hook and need regenerating.

## Round 1 (2026-12-21, on 0345d21 before fixes)

### Headline

- The repo's own suite passes: 388/388 on 0345d21, and 426/426 with the new `test/attack` tests.
- All 15 Monte Carlo families were built and run at their budget with fixed seeds 1 and 2: about 14,000 fuzz episodes plus 256 invariant runs (76,800 handler calls). **No hard invariant (I1–I12) failed in any run.**
- New findings:

| ID | Severity (estimate) | Finding | Repro |
|---|---|---|---|
| F-1 | Medium | Chopping the price before an expected trend blunts the detector. On C1, an 8-block ±3.5% chop leaves the buy-side spread at 0 fourteen blocks into a trend (honest: 3.5%). Net saving 56,977 USDC (95 bps of TVL) on a 29%-of-reserve buy. On C2, 0.477 ETH (48 bps). Needs foresight of the trend; saving scales with trade size. Same class as the fixed A-2 pre-arm; contradicts SECURITY.md "does not blind for long". | `test/mc/repro/McReproS4.t.sol` `test_REPRO_S4_chopBluntsDetector_C1/_C2` |
| F-2 | High for app/SDK users if the deployed router matches (not verified on-chain); out of scope for the hook and DCA | hookmate's `V4Router` init code (lib/hookmate rev 33408fb) checks the payer at a fixed calldata offset (0xa4), the class exploited in a Router04 deployment in March 2026. A non-canonical ABI offset spends a victim's router allowance. The app and SDK approve and swap in two transactions, so an approval left after a failed swap is exposed. PoincareDCA leaves 0 allowance and is not affected. The Base router address is not set yet, so this matters for choosing it. | `test/attack/R6Router.t.sol` `test_REPRO_R6_nonCanonicalOffsetSpendsVictimAllowance` |
| F-3 | Medium (app/SDK defaults) | Cross-block DCA sandwich needs no keeper role, only the public schedule. The mechanism is the documented "bounded by limit price and spread cap", but the SDK defaults (`minPriceWad` 0, `maxSpreadBps` 10000) switch both bounds off, and `maxSlippageBps` gives no protection across a block boundary. Slice shortfall at a 10% push: 2,165 bps; attacker +626 bps of the slice. With a 99% limit or a 1% spread cap the worst is 41 bps. The `maxSlippageBps` natspec ("bounds the fill against the price the block opened at") is misleading. | `test/attack/R1R7CrossBlockDCA.t.sol` `test_REPRO_R1_crossBlockSandwichSdkDefaults` |
| F-4 | Low | A DCA order whose recipient is blacklisted by the token (USDC-like) reads Ready in `canExecute`, but every `executeSlice` reverts (~194–242k gas per try). Other orders still fill with a try/catch keeper; a batching keeper without try/catch would revert as a whole. | `test/attack/R5NonStandardTokens.t.sol` `test_REPRO_R5_blacklistedRecipientReadsReady` |
| F-5 | Info | `PoincareDCA.openOrders(offset, limit)` reverts (Panic 0x11) for `limit = type(uint256).max` with offset in [1, n). View only. | `test/mc/repro/McReproOpenOrders.t.sol` `test_REPRO_openOrdersLimitOverflow` (fixed: the page end saturates; now the regression test `test_openOrdersLimitSaturates`) |
| F-6 | Low/Info | Dust clock: 1-wei swaps each block make the pool sample, winding κ down (~0.33%/sample) and the fee to its floor while a gap is held. Saves 0.27/0.55/1.11 WETH at 1/2/4% gaps vs a trader who waits; comparable to the accepted ~1.04 WETH trend tail. Fall-rate bound (I5) holds. | `test/attack/R2DustClock.t.sol`; S3 sub-shape 5 |
| F-7 | Note | The DCA owner is the Safe with no timelock, so a compromised Safe can install a hostile keeper at once (S9: sandwiched-fill shortfall p95 949 bps, bounded by `maxSpreadBps`). `INTEGRATING.md` exposes `midPriceWad` without saying it is a spot price, not an oracle (S3 Lo0p: integrator pays p95 29 bps of TVL extra). | S9, S3 |

Measured but not new (documented, accepted): cross-block keeper timing (R1/S7), trending-market spread-dodge tail (S3), JIT with an aged second-address position (A-4/N-8, S6), rebasing tokens unsupported (S14), read-only reentrancy of views.

### Per family (seeds 1 and 2; counts are episodes executed)

| Shape | Weight | Episodes | Pass | Key numbers |
|---|---:|---:|---|---|
| S1 Accounting chaos (invariant, C1–C4) | 14.9% | 256 runs × depth 300 = 76,800 calls | PASS | 12,654 swaps, 2,793 removes (874 while paused), 7,385 timelock/factory admin executions, 4,694 claim donations; I1–I9 after every call, ghost ledger exact |
| S2 Round-trip extraction | 10.0% | 200 | PASS | bg off: P(Π>0)=0, max Π −17 raw; bg on: p95 +0.98 bps (noise capture, expected) |
| S3 Detector manipulation (5 sub-shapes) | 10.0% | 800 + 300 diagnostic | mixed | dodge pass (premium p95 0.08 of honest spread); pre-arm premium pass, spread collected ≥80% in only 75.7% (Base 2 s worse); farm tail is a price-path artifact (flat-price p95 −0.17 bps); Lo0p integrator p95 29 bps; dust clock = F-6 |
| S4 σ̂ inflation / suppression | 5.9% | 602 | **FAIL (F-1)** | inflation net saving p95 +60.6, max 254 bps of TVL; suppression C1 p95 ~3 bps |
| S5 Rounding drain (a–e) | 10.6% | 3,000 | PASS | 462,280 tiny swaps, exact I12 held everywhere; split ≤ single always (595/600 strictly less) |
| S6 JIT vs LP lock (+A-4) | 5.0% | 600 | PASS | same-block JIT blocked 600/600; E[Π] at q=0.5 negative (no alert); A-4 part p95 36 bps (accepted) |
| S7 DCA sandwich / keeper timing | 5.0% | 600 (3,514 slots) | PASS | I10 everywhere; same-block shortfall ≤ 0.99× slip; cross-block p95 617–874 bps of slice (F-3 / documented) |
| S8 Reentrancy (C2, C4, ERC-777 launch pool) | 7.9% | 1,000 | PASS | no Π>0; exact ledger; router swap, remove, setPaused, executeSlice re-entries never succeed |
| S9 Compromised privileged actor | 7.0% | 800 | PASS | LP principal loss 0; every timelock change ≥ 2 days; diversion max 2,489 bps < 2,500 cap |
| S10 Parameter boundaries | 5.3% | 1,000 | PASS | 0 reference-model mismatches; found F-5 |
| S11 Access control / v4 callbacks | 4.3% | 1,000 | PASS | 16,000 direct callbacks, 6,620 in-unlock ops, 39,556 admin calls: all reverted, state hash unchanged |
| S12 Extreme magnitudes | 4.1% | 800 | PASS | reserves to ~2^126, ratios 1e±30, 90,604 trend blocks; 152,396 liveness checks pass |
| S13 First depositor / donation | 3.6% | 800 | PASS | mins on: team loss 0; mins off: user error (SDK sets mins) |
| S14 Weird tokens | 3.4% | 800 | PASS | FoT never accepted (9,112 refusals); no cross-pool contagion; negative rebase deficit p50 1,511 bps (documented unsupported) |
| S15 Griefing / liveness | 3.0% | 1,002 | PASS | exits always succeed; keeper scan ~47k gas per open order (30M gas at ~640 orders); griefer cost ≥ damage |

Research tests R1–R9 (`test/attack/`): 38 tests, fuzz at 200 and 1,000 runs with seeds 1 and 2, all pass. R3 (attacker never gains), R4 (extreme decimals and supply through the factory), R7 (A-2 fix covers the cross-block LP withdrawal), R8 (first deposit), R9 (Cork-style direct callbacks) found nothing.

### Not covered

- The deployed router bytecode was compared after the campaign (2026-12-22): hookmate's routers on Base and Unichain Sepolia are both identical to the vulnerable lib/hookmate build. Use PoincareRouter on Base.
- The full 200,000-episode budget from DESIGN was not run; this campaign is about 14,000 episodes.
- S8: I3 is not asserted on swaps inside re-entries. S9: no ΔLP counterfactual. S14: no DCA on weird-token pools.
- S7 same-block bound is asserted at (1 − slip)²; measured shortfall stayed within 1× slip.

## Re-run

```
export PATH=<foundry>:$PATH FOUNDRY_SOLC=<solc-0.8.30>
forge test                                                    # repo suite + test/attack (test/mc is skipped by default)
for s in 1 2; do FOUNDRY_PROFILE=mc forge test --match-path 'test/mc/**' --fuzz-seed $s --fuzz-runs 300; done
FOUNDRY_PROFILE=mc forge test --match-path 'test/mc/repro/*' --match-test test_REPRO -vv
forge test --match-path 'test/attack/*' --mt REPRO -vv
```
Per-family budgets and commands are in each test file's header and in the CSVs here (one line per episode).
