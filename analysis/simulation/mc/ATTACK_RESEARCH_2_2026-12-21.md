# Poincaré attack research, round 2: new incidents, audit findings and Monte Carlo families N1–N10 (2026-12-21)

Round 1 ([ATTACK_RESEARCH_2026-12-21.md](ATTACK_RESEARCH_2026-12-21.md)) covered 9 incidents and 22 classes and fed families S1–S15 and research tests R1–R9. This round adds **36 incidents and audit findings that round 1 did not list**, maps each one to Poincaré, and turns every applicable class that no existing family covered into a new Monte Carlo family. Worktree commit: 4915669. No contract code was changed.

Key: **A** = applies to Poincaré (Yes / Partly / No), with the file and function. **Cov** = existing coverage (S1–S15, R1–R9, a regression test) or the new family (N*k*).

## 1. Incidents and audit findings (new in round 2)

| # | Incident or finding | Root cause (one line) | A (where) | Cov |
|---|---|---|---|---|
| 1 | Balancer V2, Nov 2025, ~$128M ([Trail of Bits](https://blog.trailofbits.com/2025/11/07/balancer-hack-analysis-and-guidance-for-the-defi-ecosystem/), [Check Point](https://research.checkpoint.com/2025/how-an-attacker-drained-128m-from-balancer-through-rounding-error-exploitation/)) | Many exact-out steps in one `batchSwap`, with balances held at 8–9 wei, so each step's rounding favoured the attacker | Partly (`AsymmetricCurve.swapExactOutPriced`; v4 flash accounting lets many hops settle once) | S5 ran tiny swaps as separate calls; **N1** batches them inside one unlock |
| 2 | Cetus, May 2025, ~$223M ([Dedaub](https://dedaub.com/blog/the-cetus-amm-200m-hack-how-a-flawed-overflow-check-led-to-catastrophic-loss/), [Cyfrin](https://www.cyfrin.io/blog/inside-the-223m-cetus-exploit-root-cause-and-impact-analysis)) | A hand-written overflow check (`checked_shlw`) was wrong, so a huge liquidity amount cost one token | Partly (`PoincareHook._settleReserves` unchecked block) | S12 (magnitudes, shares 30/0, alphaWad 0); **N2** targets the unchecked branch |
| 3 | Yearn yETH, Nov–Dec 2025, ~$9M ([BlockSec](https://blocksec.com/blog/yearn-finance-incident-unsafe-arithmetic-in-the-invariant-solver-earns-its-name), [Check Point "16 wei"](https://research.checkpoint.com/2025/16-wei/)) | Unsafe arithmetic in the invariant solver; a 16-wei deposit minted an enormous supply | Partly (`_getAmountIn` first deposit, `MINIMUM_LIQUIDITY`) | S13, S5c (tiny adds); **N2** (unchecked arithmetic at extremes) |
| 4 | Resupply, Jun 2025, ~$9.6M ([BlockSec](https://blocksecteam.medium.com/blocksec-in-depth-analysis-and-reflections-on-the-resupply-protocol-attack-incident-932be23e1433)) | Donation to an empty ERC-4626 vault inflated the exchange rate a lender used | Partly (claim and raw donations; shadow reserves) | S1, S13; **N3** adds forced native ETH |
| 5 | zkLend, Feb 2025, ~$9.5M ([BlockSec](https://blocksec.com/blog/zklend-exploit-post-mortem-unraveling-the-details-and-clarifying-misunderstandings-of-the-10m-flash-loan-attack)) | Repeated donations inflated an accumulator, then a rounding loop withdrew more than deposited | Partly (rounding in remove; donations) | S5, S1; **N1** |
| 6 | Impermax V3, Apr 2025 ([Verichains](https://blog.verichains.io/p/inside-the-impermax-v3-hack)) | Uniswap v3 fees and price were manipulated to revalue LP collateral | Partly, integrator (`PoincareLens.midPriceWad`, `hook.lastSampledPriceWad`) | S3 Lo0p; **N7** prices it per view |
| 7 | KiloEx, Apr 2025, ~$7.5M ([Halborn](https://www.halborn.com/blog/post/explained-the-kiloex-hack-april-2025)) | Oracle price setter lacked access control | No (no oracle setter; pricing reads only reserves) | n/a |
| 8 | GMX v1, Jul 2025, ~$42M ([CertiK](https://www.certik.com/blog/gmx-incident-analysis)) | Reentrancy that skewed a global average price | Partly (`lockLiquidity`, `nonReentrant`) | S8 |
| 9 | Solidity transient-storage clearing-helper collision, 0.8.28–0.8.33, via-IR ([Solidity 0.8.34 notes](https://forum.soliditylang.org/t/solidity-v0-8-34-is-out/3669)) | With via-IR, `delete` on a transient variable and a same-type persistent variable could swap `sstore`/`tstore` | Checked: the deploy profile is via-IR on 0.8.30 (in range), but `src/` never uses `delete` on a transient variable (`_swapFeeAmount`, `_liquidityLock` are assigned, not deleted), so the bug's trigger is absent. Recommendation: deploy with ≥ 0.8.34 anyway | Static check only (the mc profile is not via-IR, so no test exercises deploy bytecode) |
| 10 | EIP-7702 delegated EOAs break `tx.origin`/code-size assumptions ([CertiK](https://www.certik.com/blog/pectras-eip-7702-redefining-trust-assumptions-of-externally-owned-accounts), [Halborn](https://www.halborn.com/blog/post/eip-7702-security-considerations)) | An "EOA" can run code: reentry, reverting receive, gas bombs | Partly: `src/` has no `tx.origin` or code-size check; recipients with code are what S8/S15 already model | S8, S15; dedicated N4 **not built** (time) |
| 11 | OZ uniswap-hooks rc-1 C-2, AntiSandwichHook ([OZ](https://www.openzeppelin.com/news/openzeppelin-uniswap-hooks-v1.1.0-rc-1-audit)) | First-in-block state initialised only in one direction, so the marker advanced with stale state | Partly (`_advanceDetector` samples once per block on pre-swap reserves for both sides) | I5/I6 everywhere; **N7** same-block immutability checks |
| 12 | OZ rc-1 H-4/H-6, rc-2 M ([OZ rc-2](https://www.openzeppelin.com/news/openzeppelin-uniswap-hooks-v1.1.0-rc-2-audit)) | `unspecifiedAmount` assumed to be the output; exact-out swaps mispriced | Partly (`_getUnspecifiedAmount` handles both; Olympix L-7 fixed) | I6 on every exact-out swap (S1, S2, S5); **N1** is 70% exact-out |
| 13 | OZ rc-1 M-1, block-number dependency | On Arbitrum `block.number` is the L1 block | Partly: once-per-block sampling and `lpLockBlocks` use `block.number`; fine on Base/Unichain (L2 numbers), wrong on Arbitrum. Doc note, no family | n/a |
| 14 | OZ milestone-1 Critical, multi-pool overwrites `poolKey` ([OZ](https://www.openzeppelin.com/news/uniswap-hooks-library-milestone-1-audit)) | Any pool could register the hook | No (`expectedPoolId`, `initializer`) | S11, R9, `test_L1_*` |
| 15 | OZ milestone-1 High, hooks do not support native tokens | No receive path; native settle broken | Partly (C2/C4 native settle and refund in `BaseCustomAccounting.addLiquidity`) | **N3** |
| 16 | OZ milestone-1 M, `BaseDynamicFee.poke` callable by anyone | Fee recomputed from a flash-manipulable input | No (fee = stored σ̂; no poke) | n/a |
| 17 | OZ milestone-1 High, slippage check on fee-inclusive deltas | Accrued fees flip the delta sign and skip the check | Partly (`BaseCustomCurve` reports a zero fee delta; mins are on principal) | S13 (mins on/off) |
| 18 | OZ rc-1 C-1/H-3, JIT penalty bypass and secondary accounts | Collect-then-remove and a second in-range account dodge the penalty | Partly, accepted (A-4/N-8) | S6 |
| 19 | Angstrom, fee delta without `AFTER_SWAP_RETURNS_DELTA` flag ([Cyfrin](https://www.cyfrin.io/blog/uniswap-v4-hooks-security-deep-dive)) | Permission bits disagree with behaviour; every swap reverts | No (`BaseHook` validates flags; mined salt) | `test_create_saltWithoutFlagsReverts` |
| 20 | Angstrom a·b·x̂·x = 0 math edge | Edge case reverts swaps | Partly (curve edges) | S12 liveness |
| 21 | Bunni C-05, ERC-20 vs ERC-6909 accounting mismatch (Cyfrin) | Two ledgers disagree; LP tokens used as rent to drain | Partly (claims vs shadow) | I1/I2 in S1; **N1** settles in ERC-6909 claims in half the episodes |
| 22 | Bunni H-04 / Gamma H-01 (Cyfrin) | Unsynced dust or donations make settlement revert | Partly (donations stranded as revenue) | S1; **N3** (collect with donations) |
| 23 | Bunni H-05, block number as Permit2 nonce (Cyfrin) | One rebalance per block | No (no Permit2) | n/a |
| 24 | Bunni TOB-BUNNI-11, fee manager moves TWAP (Cyfrin) | Privileged actor manipulates a TWAP lenders read | Partly (no fee manager; sampled price is a 1-block-lagged spot) | **N7** |
| 25 | Bunni on Arbitrum, block-time assumptions (Cyfrin) | Per-block parameters mean different wall time per chain | Partly (Base 2 s vs Unichain 1 s) | every N family draws BT ∈ {1, 2} |
| 26 | Paladin Valkyrie, native-ETH reentrancy in proportional payouts (Cyfrin) | Native transfer to LP reenters a wrapper | Partly (`removeLiquidity` pays native to the remover) | S8 |
| 27 | Gamma L-22, unvalidated `msg.value` locks native (Cyfrin) | Excess value stays in the contract | Partly (refund of `msg.value − amount0`) | **N3** (refund checked to the wei, 1,372 times) |
| 28 | Doppler H-04, missing `receive()` DoS (Cyfrin) | Dust redirected to a contract with no receive | No (refunds go to the caller; hook receives via settle) | **N3** |
| 29 | Sherlock v4 contest M-13, price limit used as range (Cyfrin) | Limit handling inside custom swap steps | Partly, known (limit ignored on a NoOp hook) | **N5** |
| 30 | Sherlock M-19, `beforeSwap` reverts on native swaps (Cyfrin) | Native-currency path untested | Partly | C2/C4 in every family |
| 31 | Licredity, self-triggered `afterSwap` back-run fee farming (Cyfrin) | Hook triggers its own swap | No (no afterSwap) | n/a |
| 32 | Cantina M-1/M-2, JIT front-running custom liquidity (Cyfrin) | JIT ahead of reward logic | Partly, accepted | S6 |
| 33 | Uniswap v4 security framework, "hooks can be invoked multiple times in one tx; multi-hop leakage" ([Uniswap](https://developers.uniswap.org/docs/protocols/v4/security)) | State assumptions fail across hops | Partly | **N1** (2–150 hops per unlock) |
| 34 | Uniswap framework, "autonomous parameter updates need bounded rates" | Unbounded self-updating parameters | Partly (κ, σ̂) | I5 in every family |
| 35 | Base arbitrage spam ~20% of gas; Flashblocks (arXiv [2606.00720](https://arxiv.org/html/2606.00720v1), [Base Flashblocks](https://docs.base.org/specifications/flashblocks.md)) | Priority-fee searchers hold top-of-block repeatedly | Partly (detector samples once per block) | S2 (0–6 blocks); **N10** (7–40 attacker-only blocks) |
| 36 | Forced ETH via `selfdestruct` (Cancun same-tx) and balance-based accounting (SWC-132 class) | Contracts that read `address(this).balance` | Partly (native pools) | **N3** |

Also read but adding nothing new for Poincaré: OZ AntiSandwichHook H-5 (penalty redistribution; Poincaré has none), OZ LimitOrderHook H-1/H-2/H-8/H-9 (no limit orders), Paladin incentive-hook set (no incentives), tick-iteration bugs (no ticks), OZ rc-2 High infinite tick loop (no ticks). Sources beyond the table: [Cyfrin v4 hooks deep dive](https://www.cyfrin.io/blog/uniswap-v4-hooks-security-deep-dive), [Trail of Bits, Building secure v4 hooks](https://blog.trailofbits.com/2026/07/30/building-secure-uniswap-v4-hooks/).

## 2. New Monte Carlo families

Harness: `test/mc/McNBase.sol` (extends `McBase`) adds `McBatchRouter`, an attacker-owned contract that runs many swaps inside one `PoolManager.unlock`, quotes each hop on the Lens mid-unlock and can pick the amount with the best rounding, checks I3/I4/I6 per hop, and settles the net in tokens or ERC-6909 claims; and `ForceSend` (self-destruct ETH). Runs: 400 per seed (forge reports 400 or 401), seeds 1 and 2, configs C1–C4 drawn per episode (N2: fresh deep-base pools), BT ∈ {1 s, 2 s} drawn per episode. Counts below are rows in each CSV (one per episode).

| Family | Attacks | Episodes | Invariants | Result | Key numbers |
|---|---|---:|---|---|---|
| N1 BatchRounding (`McN1BatchRounding.t.sol`) | Balancer/Bunni/zkLend: push one reserve to 1e3 wei – 1e-3 of reserve, then 2–150 greedy-rounded micro hops (70% exact-out) in one unlock, optional unwind, settle in tokens or claims | 802 | I3, I4, I6 per hop; I1, I5; exact I12 (0 wei) | **PASS** | 63,004 hops executed (292 reverted); 459 with a push, 424 claim-settled; max Π = 0, p50 −1,850 bps of TVL (push cost) |
| N2 CutBranch (`McN2CutBranch.t.sol`) | Cetus/yETH: unchecked `_settleReserves` branch, alphaWad {0.5, 2, 10}, shares 2,500/2,500, exact-out to within 1 wei–25% of reserve | 800 | Differential I9 (same trade with shares 0 vs cap: same paid, same received, same claims, LP reserves ≤), I1, I3–I6, exact I12 | **PASS** | 7,739 swaps executed, 4,165 near exhaustion; 0 I9 mismatches |
| N3 ForcedEth (`McN3ForcedEth.t.sol`) | Forced ETH into hook and PoolManager, steal attempts on stranded ETH, adds with random msg.value excess, raw token donations, collect | 800 | Hook ETH balance == forced amount after every op; refund to the wei; steal reverts; donations leave reserves unchanged; I1; I7; exact I12 | **PASS** | 5,006 ETH forced into hooks; 2,362 steal attempts all reverted; 1,372 native refunds exact; 2,246 donations, 2,279 collects; max Π = 0 |
| N5 PriceLimit (`McN5PriceLimit.t.sol`) | sqrtPriceLimitX96 ∈ {1, MIN, MIN+1, MAX−1, MAX, slot0, wrong side, true mid ∓ 0.1–5%} | 800 | I3/I4/I6, I1/I5, exact I12 on round trip | **PASS** (hard checks); measured known behaviour | 800/800 executed, including invalid limits (1, MIN, MAX); careful-integrator limits breached in 32/200, breach p50 371 bps, p95 1,623 bps |
| N7 SpotOracle (`McN7SpotOracle.t.sol`) | Push in block N, sample in N+1, consumer reads, unwind | 800 | Same-block push never moves `lastSampledMid`; later swaps in N+1 never move it; I1/I3–I6; exact I12 (no third-party flow) | **PASS** | sampled-price shift equals the pushed shift in 800/800; cost per 1% shift held one block (bps of TVL): C1 p50 0.048, C3 0.041, C4 0.058, C2 0.50 |
| N8 PauseRace (`McN8PauseRace.t.sol`) | Guardian pause 5–1,494 blocks, stale-price capture at resume; DCA during pause | 802 | I7 exits while paused; no swap or deposit while paused; DCA never Ready and fills revert (I-1 regression); I5 on first sample; I1 | **PASS** | see §3 |
| N10 BlockControl (`McN10BlockControl.t.sol`) | 7–40 attacker-only blocks (random, pump-then-dump, saw-tooth then large trade), optional 1–90% aged LP | 800 | I1, I3–I6 every swap; I7; exact I12 | **PASS** | 19,444 blocks, 39,228 swaps; max Π = 0; p95 −0.02 bps of TVL |

## 3. N8 numbers

802 episodes (seeds 1 and 2; C1 175, C2 243, C3 195, C4 189; BT 1 s 376, 2 s 426); pause length p50 76 blocks, max 1,494. 5,795 exits while paused all succeeded; 5,896 swaps and 5,896 deposits while paused all failed; 2,601 DCA checks never read Ready and every keeper fill reverted. Exits while paused always succeeded; no swap or deposit executed while paused; the DCA never read Ready and every keeper fill reverted. Measured, not a finding (by design LPs can leave at the pre-pause price before resume): the attacker who trades first at resume captures the stale gap (p50 9.5 bps of TVL, p95 2,126 bps, driven by long pauses with jumps; gap at resume p50 1,420 bps); lpA versus continuous arbitrage on the same path: p50 −0.66 bps, p5 −59 bps, worst −571 bps of TVL (C2 launch config, high σ). κ at the first sample after resume moved by at most +0.0583 (rise-rate bound I5 held).

## 4. Not built, and why

- **N4 7702 / gas-bomb / revert-to-block actors**: not built for time. `src/` has no `tx.origin` or code-size checks, and recipients with code are already modelled by S8 (reentrant recipients) and S15 (reverting revenue recipient).
- **N6 JIT-removal sandwich** (aged LP thins the pool before a victim's swap): not built for time. Bounded by the victim's `minOut`; DCA slices already refuse a thinned pool (`test_dominantLpCannotThinThePoolUnderASlice`).
- **N9 standing-allowance drain**: not built for time; S11/R9 already show every forged callback reverts, and R6 covers the router.
- **Time-bandit / reorg**: not simulable in Foundry beyond replaying state; once-per-block sampling and the LP lock are block-number based, so a reorg replays them consistently.
- **Transient-storage compiler bug**: static check only (§1 #9); no test compiles the via-IR deploy bytecode.

## 5. Re-run

```
export PATH=/home/user/foundry-dl:$PATH FOUNDRY_SOLC=/home/user/solc/solc-0.8.30
for f in McN1BatchRounding McN2CutBranch McN3ForcedEth McN5PriceLimit McN7SpotOracle McN8PauseRace McN10BlockControl; do
  for s in 1 2; do FOUNDRY_PROFILE=mc forge test --match-path test/mc/$f.t.sol --fuzz-runs 400 --fuzz-seed $s; done
done
```
Delete `analysis/simulation/mc/N*.csv` first: rows are appended.
