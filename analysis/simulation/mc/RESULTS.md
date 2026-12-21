# Poincaré battle test: Monte Carlo attack campaign and research attacks

Run on 2026-12-21 against commit 0345d21 (post-review audit fixes). No contract code was changed.
Toolchain: forge 1.5.1-stable, solc 0.8.30. Design: [DESIGN.md](DESIGN.md) (weights, harness, invariants I1–I12, shapes S1–S15).
Attack research used to add shapes: [ATTACK_RESEARCH_2026-12-21.md](ATTACK_RESEARCH_2026-12-21.md).

## Headline

- The repo's own suite passes: 388/388 on 0345d21, and 426/426 with the new `test/attack` tests.
- All 15 Monte Carlo families were built and run at their budget with fixed seeds 1 and 2: about 14,000 fuzz episodes plus 256 invariant runs (76,800 handler calls). **No hard invariant (I1–I12) failed in any run.**
- New findings:

| ID | Severity (estimate) | Finding | Repro |
|---|---|---|---|
| F-1 | Medium | Chopping the price before an expected trend blunts the detector. On C1, an 8-block ±3.5% chop leaves the buy-side spread at 0 fourteen blocks into a trend (honest: 3.5%). Net saving 56,977 USDC (95 bps of TVL) on a 29%-of-reserve buy. On C2, 0.477 ETH (48 bps). Needs foresight of the trend; saving scales with trade size. Same class as the fixed A-2 pre-arm; contradicts SECURITY.md "does not blind for long". | `test/mc/repro/McReproS4.t.sol` `test_REPRO_S4_chopBluntsDetector_C1/_C2` |
| F-2 | High for app/SDK users if the deployed router matches (not verified on-chain); out of scope for the hook and DCA | hookmate's `V4Router` init code (lib/hookmate rev 33408fb) checks the payer at a fixed calldata offset (0xa4), the class exploited in a Router04 deployment in March 2026. A non-canonical ABI offset spends a victim's router allowance. The app and SDK approve and swap in two transactions, so an approval left after a failed swap is exposed. PoincareDCA leaves 0 allowance and is not affected. The Base router address is not set yet, so this matters for choosing it. | `test/attack/R6Router.t.sol` `test_REPRO_R6_nonCanonicalOffsetSpendsVictimAllowance` |
| F-3 | Medium (app/SDK defaults) | Cross-block DCA sandwich needs no keeper role, only the public schedule. The mechanism is the documented "bounded by limit price and spread cap", but the SDK defaults (`minPriceWad` 0, `maxSpreadBps` 10000) switch both bounds off, and `maxSlippageBps` gives no protection across a block boundary. Slice shortfall at a 10% push: 2,165 bps; attacker +626 bps of the slice. With a 99% limit or a 1% spread cap the worst is 41 bps. The `maxSlippageBps` natspec ("bounds the fill against the price the block opened at") is misleading. | `test/attack/R1R7CrossBlockDCA.t.sol` `test_REPRO_R1_crossBlockSandwichSdkDefaults` |
| F-4 | Low | A DCA order whose recipient is blacklisted by the token (USDC-like) reads Ready in `canExecute`, but every `executeSlice` reverts (~194–242k gas per try). Other orders still fill with a try/catch keeper; a batching keeper without try/catch would revert as a whole. | `test/attack/R5NonStandardTokens.t.sol` `test_REPRO_R5_blacklistedRecipientReadsReady` |
| F-5 | Info | `PoincareDCA.openOrders(offset, limit)` reverts (Panic 0x11) for `limit = type(uint256).max` with offset in [1, n). View only. | `test/mc/repro/McReproOpenOrders.t.sol` `test_REPRO_openOrdersLimitOverflow` |
| F-6 | Low/Info | Dust clock: 1-wei swaps each block make the pool sample, winding κ down (~0.33%/sample) and the fee to its floor while a gap is held. Saves 0.27/0.55/1.11 WETH at 1/2/4% gaps vs a trader who waits; comparable to the accepted ~1.04 WETH trend tail. Fall-rate bound (I5) holds. | `test/attack/R2DustClock.t.sol`; S3 sub-shape 5 |
| F-7 | Note | The DCA owner is the Safe with no timelock, so a compromised Safe can install a hostile keeper at once (S9: sandwiched-fill shortfall p95 949 bps, bounded by `maxSpreadBps`). `INTEGRATING.md` exposes `midPriceWad` without saying it is a spot price, not an oracle (S3 Lo0p: integrator pays p95 29 bps of TVL extra). | S9, S3 |

Measured but not new (documented, accepted): cross-block keeper timing (R1/S7), trending-market spread-dodge tail (S3), JIT with an aged second-address position (A-4/N-8, S6), rebasing tokens unsupported (S14), read-only reentrancy of views.

## Per family (seeds 1 and 2; counts are episodes executed)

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

## Not covered

- The deployed router bytecode on Base and Unichain was not compared with lib/hookmate (no network access here).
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
