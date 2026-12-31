# Security review scope

## In scope

The core: 7 files under `src/`, 1,616 lines (`wc -l`, comments included; the 2026-10 SFS-Labs
independent scoped review counted 1,298 the same way at its pinned commit, and the deployed
build had 1,369), Solidity 0.8.30, Foundry project (`via_ir = true` for the hook build). Four of
the seven changed after both reviews, with the v2 hardening (*Changes after the reviews*) and
v3 (*v3: protocol revenue and emergency pause*), both below:

| Contract | Lines | Role | Changed after the reviews |
|---|---|---|---|
| `src/PoincareHook.sol` | 945 | v4 hook: detector state, pricing, hook-owned liquidity, ERC-20 LP shares, protocol revenue, pause | **yes (v2, v3)** |
| `src/PoincareLens.sol` | 126 | read-only quoter; must match hook execution to the wei | **v3: destructuring only** |
| `src/libraries/AsymmetricCurve.sol` | 192 | curve math: offset constant-product, fee + spread pipeline, detector mid | **v3: also returns the spread amount** |
| `src/libraries/Cusum.sol` | 105 | two-sided CUSUM change detector | no |
| `src/libraries/DirectionalSignal.sol` | 93 | EWMA directional efficiency + volatility estimate | no |
| `src/libraries/ControlLaw.sol` | 104 | evidence to bounded, rate-limited spread intensity | **yes (v2)** |
| `src/libraries/PriceLib.sol` | 51 | log-price math | no |

Also in `src/`, and in scope for any new review, added after the core reviews:
`src/periphery/PoincareDCA.sol` (579 lines), the spread-aware DCA periphery ([`DCA.md`](./DCA.md)).
It holds user escrow, trades through a public swap router like any user (PoincareRouter for new deployments), and has no special
access to the hook. Also added since: `src/periphery/PoincareLaunchFactory.sol` and
`src/periphery/PoincareLaunchConfig.sol`, the launch pools (*Launch pools* below), and
`src/periphery/PoincareRouter.sol`, the swap router for the app, SDK and DCA (*Swap router* below).

## Out of scope

- `lib/` — third-party dependencies. Settlement (ERC-6909 claims, take/settle, unlock) is inherited from OpenZeppelin `uniswap-hooks` `BaseCustomCurve`; this repo implements only pricing and liquidity logic on top.
- `test/`, `script/`, `frontend/`, `analysis/`, `pitch/` — tests, deploy tooling, UI, research.

## Key invariants (violations are findings)

1. **Solvency.** Reserves are shadow-accounted: the hook books every amount it settles rather than reading a live balance. The shadow must never exceed the ERC-6909 claims backing it, so every payout is covered. Absent donations and protocol revenue (v3) the two are exactly equal, which `invariant_shadowReservesBackedByClaims` asserts across randomized sequences; with revenue switched on, `invariant_claimsMatchGhostAccounting` checks the claims against an independent ledger of every flow.
2. **No value creation.** No swap sequence (including round trips) may extract more than it puts in, net of fees. Rounding is always against the trader: fee rounds up, output rounds down, exact-out input rounds up. Output must stay strictly below the real reserve.
3. **Offset anchoring.** Virtual depth offsets are anchored at the first deposit and scale only with LP share supply (homothetically, preserving the mid). They must never be re-anchored to current reserves — a per-swap re-anchoring variant is round-trip drainable and was removed by design.
4. **Once-per-block sampling.** The detector samples at most once per block, on pre-swap reserves, so an atomic push-and-unwind within one block can never feed it.
5. **Bounded asymmetry.** The spread intensity kappa stays within `[kappaMin, kappaMax]`, rises at most `dMax` per block and falls at most `dMaxDown` per block (v2; equal to `dMax` when unset, as in the reviewed build); the vol fee stays within `[feeFloor, feeCap]` (v2; `feeFloor = 0` in the reviewed build).
6. **Quote fidelity.** `PoincareLens` quotes through the same libraries and per-block projection (`previewSpread` / `previewDetector`) as the swap path and must match execution exactly, including in a fresh block before the first swap.
7. **Pool binding.** The hook binds only the PoolKey fixed at construction (`expectedPoolId`); any other key's `initialize` reverts, so nobody can bind a freshly deployed hook to a pool of their choosing before the intended one.
8. **LP lock (v2).** With `lpLockBlocks > 0`, an address's LP shares can be neither burned nor transferred until `lpLockBlocks` blocks after its latest deposit. Mints are never blocked, a transfer never locks its recipient, and no address can set another address's lock. With `lpLockBlocks = 0` (the reviewed build) nothing is ever locked.
9. **Protocol cut (v3).** The protocol's share comes only out of the fee and the spread a swap pays, never out of principal: the LP reserves after a swap are never below the curve the swap was priced on, and the price a swap pays does not depend on the share. Each share is at most `MAX_PROTOCOL_SHARE_BPS = 2,500`.
10. **Exit is never paused (v3).** `removeLiquidity`, LP share transfers and `collectProtocolRevenue` do not check the pause flag.

## Claim donations: closed by shadow accounting

Reserves used to be read live from the hook's ERC-6909 claim balances. Raw ERC20 transfers
were ignored, but claims are themselves transferable, so a donation could move `_reserves()`
outside the add-liquidity path — and therefore move the price the detector samples once per
block, and the divisor share pricing uses, without the donor ever trading.

Reserves are now **shadow-accounted**: `_res0` / `_res1` record every amount the hook itself
settles, applied in `_settleReserves` (swaps) and `_bookLiquidity` (add/remove), each using
the exact amount `BaseCustomCurve` settles in the same call. Anything the hook did not settle
is invisible to pricing, to the detector, and to redemption.

What reviewers should check, since this is the risk the change introduces: the shadow can only
be wrong by drifting from the claims that back it. Three things guard that. The shadow moves in
exactly two private functions and through one checked write path (`_writeReserves`). It can only
ever be **below** the claim balance, which is the safe direction, because the only unbooked
inflow is a donation. And `invariant_shadowReservesBackedByClaims` asserts equality across
128k randomized calls in both invariant flavours, so drift fails a test rather than becoming a
silent solvency gap. `claimReserves()` exposes the live balances for comparison.

Consequence worth stating plainly: donated claims never reach LPs or the donor, because
withdrawals are priced off the shadow. In the reviewed build and v2 they are **stranded**, owned
by nobody. In v3 they count as protocol revenue, payable only to the owner-set recipient. Either
way there is no reason to donate.

## Prior review: Olympix (2026-07)

Poincaré was selected by the **Uniswap Foundation Security Fund**, which sponsored a security
review by **Olympix**, run on the 2026-07 build. The currently deployed build carries one
piece of contract logic added after that review — shadow-accounted reserves — which exists to
close the claim-donation finding below; the 2026-09 parameter recalibration changed no contract
code, only constructor arguments. The review reports only what it can
demonstrate: each finding arrives as a runnable Foundry proof of concept. Nine findings were
reported, none high-severity. Every one was fixed, and each fix carries a regression test that
fails on the pre-fix code and passes now:

| Finding | Fix | Test |
|---|---|---|
| M-1 reentrancy: a native-ETH payout recipient reentering a swap mid-withdrawal | transient `_liquidityLock`; `_beforeSwap` reverts while a liquidity op is settling | `OlympixReentrancyTest::test_M1_reentrantSwapDuringRemove_isBlocked` |
| M-2 LP mint priced off an under-funded side | price shares off the scarcer funded side (`min`), reject zero-counterpart adds | `test_M2_zeroCounterpartAdd_reverts`, `test_M2_balancedAdd_stillWorks` |
| L-1 Lens quoted zero amounts the PoolManager would reject | Lens mirrors the `SwapAmountCannotBeZero` guard | `test_L1_lensZeroAmountQuote_reverts` |
| L-2 / L-4 log-return domain: an extreme move could revert the swap | clamp the ratio into the `lnWad` domain; skip the sample when the mid floors to zero | `PriceLib.t.sol` |
| L-3 / L-6 claim-donation resistance overstated in the docs | corrected the claim and documented the bounded residual (below) | `test_L3_claimDonation_cannotMoveReservesOrDetector` |
| L-5 first-deposit seed flooring a virtual offset to zero | reject seeds where either anchored offset rounds to zero | `test_L5_offsetSeedFloorsToZero_reverts` |
| L-7 exact-out routing dodging part of the spread | exact-out spread made the exact inverse of the exact-in haircut | `test_L7_exactOutSpread_notCheaperThanExactInInverse` |

An independent scoped review followed in 2026-10 (below).

## Independent scoped review by SFS-Labs (2026-10)

An independent scoped review (manual, pre-launch) by **SFS-Labs** (Mathias Steinbach;
[github.com/SFS-Labs](https://github.com/SFS-Labs), [x.com/sfs_labs](https://x.com/sfs_labs)),
report `POINCARE-MSR-78d75e24` revision 3.0, dated 24 October 2026, pinned to commit `78d75e24`.
Scope: the seven files above. The reviewer also ran the 222-test suite, Slither, Aderyn and
Echidna in a private CI runner, and 50,000 off-chain integer-model trials of the curve
arithmetic. It is an independent scoped review, not a firm audit, certification or guarantee,
and is presented here as exactly that.

**Result: no Critical, High or Medium issue confirmed within the reviewed scope. Two Lows and
eight Notes.** Both Lows, N-4 and N-5 are fixed in code, each with a regression test in
`test/regression/SfsLabsFindings.t.sol` that fails against the pre-fix code, and N-6's stale comment is corrected. The rest are dispositioned
below with the evidence behind each call. None of the changes touches an Olympix
fix: those regression tests pass unchanged, and the log-domain clamp and the zero-mid skip
(Olympix L-2 / L-4) are reused as they were.

| ID | Finding | Disposition | Evidence |
|---|---|---|---|
| L-1 | The inherited initializer binds whichever PoolKey arrives first, and deploy and initialize are separate transactions | **Fixed.** The constructor fixes both the intended key (`expectedPoolId`) and the one address allowed to initialize it (`initializer`); `_beforeInitialize` rejects any other sender or key. Both deploy paths pass their broadcaster and confirm `poolKey()` before publishing | `test_L1_unexpectedPoolKey_cannotBindHook`, `test_L1_outsiderCannotInitializeEvenTheIntendedKey`, `test_L1_constructorRejectsMalformedKey` |
| L-2 | The detector's WAD mid quantizes small raw-unit ratios (near 10, one unit is a ~9.5% log-return) | **Fixed.** The detector samples the mid at `MID_SCALE = 1e36`. Every WAD price field (`lastSampledPriceWad`, `DetectorSample.priceWad`, and `priceWad` in `previewDetector()`'s `DetectorSnap`, at its original position) stays WAD and unchanged to the wei; the 1e36 `mid` is appended as the struct's last field | `test_L2_detectorReturnMatchesTrueMove_atSmallRawRatios`, `test_L2_wadMidWouldHaveAliasedTheSameMove`, `test_L2_zeroMid_skipsThenRecovers`, `test_L2_zeroMidAfterEstablishedBaseline_retainsStateThenRecovers`, `test_L2_previewDetectorKeepsWadPriceInPlace`, `testFuzz_L2_reportedPriceIsUnchanged` |
| N-1 | The trend label can flip before evidence reaches `h`, leaving residual κ on the new side when `dMax < kappaMax` | **Not reachable in the deployed configuration; no code change.** See below. *v2: reachable once the fall rate binds, and closed with the reviewer's suggested fix, the flip guard. Replaced in the 2026-12 security review by one κ per side, which has no label to flip (*Security review rounds*, below)* | `DeployedConfig.t.sol::test_riseRateNeverBinds` (named `test_rateLimitNeverBinds` at the reviewed commit); v2: `test_v2_fallRateBindsWithFlipGuard`, `test_perSide_reversalWindsDownOldSideBuildsNewSide` |
| N-2 | `dMax == kappaMax`, so the rate limit never binds | **Intentional, and re-verified.** See below. *v2: still true for rises; falls are limited on purpose* | `GammaFourYear.t.sol::test_compose_deployedDMaxSweep` (sweep-only: a no-op unless `POINCARE_SWEEP=1`); v2: `test_v2_controls`, `test_v2_byYear` |
| N-3 | `_liquidityLock` is a flag, not a nesting-safe counter | **Acknowledged; no reachable nesting today.** See below | — |
| N-4 | A dust share burn can pay out zero of both tokens | **Fixed.** A burn that would pay nothing on either side reverts. Only reachable with deep virtual offsets (`alphaWad > 0`); at the deployed `alphaWad = 0` one share is always worth at least one unit (20,000 fuzzed sequences found no case) | `test_N4_dustBurnPayingNothing_reverts` |
| N-5 | `rateLimit` could overflow on an extreme `dMax`; a `dFloor` above WAD makes the gate unreachable | **Fixed.** Overflow-free `rateLimit`; the constructor rejects `dFloor > WAD` | `testFuzz_N5_rateLimitNeverOverflows`, `test_N5_unboundedDMax_stillSwaps`, `test_N5_constructorRejectsUnreachableGate` |
| N-6 | Arithmetic edge cases, and a stale NatSpec on reserves | **Comment fixed; arithmetic acknowledged.** See below | — |
| N-7 | Fee-on-transfer and rebasing tokens need an explicit policy | **Documented.** See *Supported tokens* below | — |
| N-8 | JIT liquidity and multi-block MEV economics not established | **Acknowledged residual risk.** See below. *v2: an LP lock removes riskless same-block JIT; the rest stays residual* | v2: `test_lpLock_blocksSameBlockJit` |

The reviewer's five client questions (same-block manipulation, round-trip draining,
first-depositor inflation, Lens-versus-execution divergence, κ or fee beyond caps) all came back
with no exploitable path found, each with the stated caveat that cross-block, multi-party and
economic sequences were not proven safe.

### Remediation follow-up (2026-10-26)

SFS-Labs reviewed the remediation branch at `7699f626` against the original report: a read-only,
source-level follow-up, not a new audit or deployment clearance. It confirmed the L-1, L-2, N-4
and N-5 source changes and their regression cases, and ran 200,000 off-chain arithmetic-model
cases each for the WAD-conversion identity and the overflow-safe rate limit, all passing. The
reviewer could not run Foundry in their environment, so the test-suite and fix-removal results
here are this project's own runs, not independently verified ones.

It raised three points, all addressed:

- **L-1 residual: anyone could still initialize the intended key first.** Pinning the key stopped
  a wrong pool from binding, but the right key could be initialized by an outsider at a price of
  their choosing, making the deployer's own call revert. The pool would still have worked (when
  the hook absorbs the whole swap, v4's `Pool.swap` returns before any slot0 or price-limit
  check), but deployment order was open to interference and integrators would see an arbitrary
  slot0 price. The constructor now also fixes an `initializer`, the only address allowed to
  initialize; it has no power after that. `test_L1_outsiderCannotInitializeEvenTheIntendedKey`.
- **L-2: `previewDetector()` changed shape.** The fix had replaced the WAD `priceWad` field of the
  public `DetectorSnap` with a 1e36 `mid`, so a positional decoder would have read the wrong
  units. `priceWad` is restored in place; `mid` is appended. `test_L2_previewDetectorKeepsWadPriceInPlace`
  checks the raw return word. The earlier claim that every reported price was unchanged was wrong
  for this view until this fix.
- **L-2: recovery after an established baseline.** Now tested: a zero-mid interval leaves every
  persisted detector field untouched, and the first representable sample afterwards reads one
  return spanning the gap against the last good sample, clipped like any other. That is intended
  behaviour. `test_L2_zeroMidAfterEstablishedBaseline_retainsStateThenRecovers`.

The reviewer's attribution and wording notes are applied: the reviewer is SFS-Labs, and public
wording (README, the app's security bar and security page) describes an independent scoped review, not an audit or
certification.

### N-1 and N-2: the rate limit, and why it stays non-binding

`ControlLaw.step` moves κ toward the target for the current evidence by at most `dMax` a block.
The deployed configuration sets `dMax = kappaMax = 0.05` with `kappaMin = 0`, so any two values in
the band are at most `dMax` apart and κ always lands exactly on its target. κ carries no memory
from one sample to the next.

That settles N-1. A residual can only exist when κ lags its target. Here it never does: when
the label flips on evidence below `h`, the target is `kappaMin = 0` and κ is 0; when the evidence
is above `h`, κ is the target built from the new direction's evidence, so it lands on the
correct side.

For N-2, the question was whether a binding limit would serve LPs better, so it was measured.
Four years of real ETH/USDC (7,776 four-hour bars, $2M seeded, LP value marked at the external
price; method in [`BACKTESTING.md`](./BACKTESTING.md)), at the deployed gate, changing only `dMax`:

| `dMax` | LP value | vs deployed |
|---|---:|---:|
| 0.01 | 3,039,815 | −58 bps |
| 0.02 | 3,047,668 | −32 bps |
| 0.03 | 3,051,860 | −19 bps |
| 0.04 | 3,055,551 | −7 bps |
| **0.05 (deployed)** | **3,057,581** | — |

LP value falls with every step of tightening. The earlier one-at-a-time sweep had shown that
`dMax = 0.01` helps under the old gate but hurts once the gate is lowered: the two are
sub-additive. A one-off variant of the harness (not committed) that also applied either N-1
fix (relabel only past `h`, or reset κ on a direction flip) moved the binding rows by under
7 bps and changed nothing at `dMax = 0.05`, as the argument above predicts.

So the limit stays non-binding, and `test_rateLimitNeverBinds` pins it. Anyone who later makes
it bind has to deal with N-1 first. Caveat: the study runs on 4-hour bars while the hook samples
every block, so the ordering is the evidence here, not the exact basis points.

**v2 update (after the review, not covered by it).** The attack simulation found that a
non-binding limit has a cost the study above could not see on 4-hour bars: κ can fall from
`kappaMax` to 0 in one block, so one small counter-trade switches the spread off for the next
block (*spread dodge*, below). v2 therefore limits the **fall** only, with a separate
`dMaxDown = 0.005` per block, and keeps the rise unlimited in practice (`dMax = kappaMax`). It
deals with N-1 first, as the paragraph above requires: the flip guard (the reviewer's suggested
fix) keeps the label until κ is back at `kappaMin`, and the constructor rejects a binding fall
rate without it. The rise half of the old pin survives as `test_riseRateNeverBinds` (same
assertion, renamed). Measured on the same four years, this asymmetric limit moves LP value by
+71 bps, where every symmetric tightening above lost value; see *Changes after the reviews*.
The 2026-12 security review found the guard itself could be gamed (a short counter-push arms the
wrong label, which the guard then holds), so the guarded mode now keeps one κ per side; with
it the same limit moves LP value by +115 bps.

### N-3: the liquidity lock

`lockLiquidity` sets the transient flag to 1 and clears it to 0, so a nested liquidity call would
clear it early for the outer one. That nesting is not reachable. Inside `removeLiquidity` the
payout happens within `PoolManager.unlock`, and any nested `addLiquidity` or `removeLiquidity`
must unlock again and reverts. The only external call outside an unlock is the native-ETH
refund at the end of `addLiquidity`, after shares are minted and reserves booked, so nothing is
left half-settled for a nested call to exploit. Saving and restoring the previous value would be
more robust under future edits; any change to the liquidity call order should revisit this.
*2026-12:* done. The 2026-12 security review showed the native refund at the end of `addLiquidity` can
reach `removeLiquidity`, which would clear the flag for the rest of the deposit, so the modifier
now restores the outer value (`test_attack_nestedRemoveCannotReleaseTheLock`).

### N-6: arithmetic edge cases

- `Math.sqrt(amount0 * amount1)` on the first deposit can only overflow if both amounts are near
  2^128, and an amount that large already fails the uint128 reserve check, so the deposit reverts
  either way.
- `PoincareLens.effectivePriceWad` multiplies `WAD * amountIn`, which overflows only for
  `amountIn` above about 2^196. No swap can carry that (amounts are int128), so the view reverting
  there costs nothing. Returning 0 for a zero amount is intentional: there is no price to report.
- The stale header that described reserves as live claim balances is corrected.

### Supported tokens (N-7)

Supported: standard ERC-20s that transfer exactly the amount requested, and native ETH.

Not supported:

- **Fee-on-transfer tokens.** They fail safely. The PoolManager's `settle` credits what actually
  arrived, the hook's delta is left unsettled, and the transaction reverts.
- **Rebasing tokens.** A rebase changes the PoolManager's real balance but not the fixed claims
  the hook holds, so a positive rebase accrues to nobody in the pool and a negative one leaves
  those claims under-backed at the PoolManager.
- **Tokens with transfer hooks** (ERC-777 style). They were not considered in this review.

Claims donated to the hook never reach LPs (see above).

### N-8: residual economic risk

LP shares accrue fees and the retained spread, so liquidity added just before order flow and
removed after captures part of it, as on any v4 pool. Bounding κ and the fee bounds what any
single swap pays. It does not prove that every multi-block or sequencer-ordered strategy is
unprofitable. The manipulation suite shows fake trends cost more than the spread they earn back,
under the scenarios it models. Fully adversarial MEV, adversarial JIT, and Unichain/Base
sequencer ordering remain open economic questions. They are listed as residual risk, not closed.

**v2 update (after the review, not covered by it).** An LP lock (`lpLockBlocks = 10`) now keeps
a depositor's shares from being burned or transferred for ten blocks, so liquidity can no longer
enter in front of a swap and leave in the same block. That narrows N-8; it does not close it. In
the attack simulation a JIT position held through the lock still earned +0.54 WETH on one large
swap when arbitrage reverted the price (unlocked: +1.16) and lost 0.63 WETH when the move was
real. Multi-block and sequencer-ordered strategies stay residual risk.

## Changes after the reviews (v2 hardening)

> Everything in this section was written after the Olympix pre-audit scan (2026-07) and after
> the SFS-Labs scoped review and its follow-up (`78d75e24`, `7699f626`), and ships with its own
> tests (*Existing coverage*). The contract code it adds is exactly `git diff 6a12b9e -- src/`
> (6a12b9e is the commit before v2).

### Why

In December 2026 the hook, the Lens and the DCA were put through an in-house attack simulation:
55 scenarios, including fork tests against the live contracts. Solvency, no value creation and
quote fidelity held in every one. Four economic weaknesses showed up that no review had claimed
to cover. None touches LP principal; each lets someone take value meant for LPs or DCA users:

| | Weakness | Where | On the reviewed build |
|---|---|---|---|
| A | **Spread dodge.** κ could fall from `kappaMax` to 0 in one block, so one small counter-trade in block N bought a spread-free with-trend fill in block N+1 | hook | a ~100 WETH with-trend trade paid no spread and saved 6.07 WETH net of the counter-trade (5.98 WETH against the live contracts on a fork); in a market still trending, up to 3.87 WETH |
| B | **Same-block JIT.** Liquidity added in front of a swap and removed in the same block takes part of its fee and spread with no price risk (SFS-Labs N-8) | hook | +1.16 WETH on one large swap |
| C | **DCA sandwich.** A slice bounded slippage only by a Lens quote taken inside its own transaction, which comes after any front-run | DCA | at `maxSlippageBps = 50` a sandwich took 4,878 bps of a slice (+3.17 WETH); +3.68 WETH against the live contracts on a fork |
| D | **DCA dust, poison and double fills.** 1-wei slices kept the keeper paying gas every minute; a limit price near 2^256 made that order's `canExecute` revert; an edit restarted the slot count, so an owner could fill twice in one minute | DCA | — |

The simulation itself is not committed (scratch harness); every v2 behaviour it relies on is
pinned by committed tests, listed below.

### What changed in the reviewed files

Only two of the seven reviewed files change: `PoincareHook.sol` and `ControlLaw.sol`. Every new
control is a constructor immutable that is off at zero, and with all four off the hook behaves
exactly like the reviewed build: `V2Hardening.t.sol` fuzzes the new library code against a
verbatim copy of the reviewed `rateLimit`, `step` and `volFee`, and every pre-existing hook and
library test, both regression suites included, still passes (one config pin renamed, same
assertion).

| Change | Code | v2 deploy value | Off (reviewed build) | Fixes |
|---|---|---|---|---|
| Fall-rate limit | `ControlLaw.rateLimit` / `step` 4-argument overloads (the 3-argument ones delegate); `PoincareHook._projectDetector`; immutable `dMaxDown` | 0.005 per block; the rise stays 0.05, so κ needs at least 10 blocks to fall from its maximum to 0 | `dMaxDown = 0` means `dMax` (symmetric) | A |
| Flip guard, now one κ per side | `PoincareHook._projectDetector`; immutable `flipGuard`. Each side steps its own κ on its own CUSUM statistic (`kappaUp`, `kappaDown`, appended to `DetectorSnap`); `kappa()` and `trend()` report the larger side | on | `false` | N-1 under a binding fall rate; the pre-arm (*Security review rounds*) |
| Fee floor | `ControlLaw.volFee` 4-argument overload; `PoincareHook._volFee`, now the only fee path (the swap, the `DetectorSample` event, `_storedFeeWad`, `previewSpread`) | 5 bps; the cap stays 30 bps | `0` | prices sandwiches in quiet markets |
| LP lock | `PoincareHook._mint` (sets `lpUnlockBlock`), new `_update` override; immutable `lpLockBlocks` | 10 blocks (about 10 s on Unichain); 25 blocks (5 s) on Base, see analysis/simulation/mc/BASE-TIMING.md | `0` | B |

New constructor checks: `feeFloor <= feeCap` (`fee cfg`), `lpLockBlocks <= MAX_LP_LOCK_BLOCKS
= 7,200` (`lock cfg`), and a fall rate that can bind (`dMaxDown < kappaMax - kappaMin`) requires
the flip guard (`control cfg`). `PoincareLens`, `AsymmetricCurve`, `Cusum`, `DirectionalSignal`
and `PriceLib` are unchanged. The new fields are appended to `PoincareConfig` and the new views
(`dMaxDown`, `feeFloor`, `lpLockBlocks`, `flipGuard`, `lpUnlockBlock`) are additions, so no
existing view or event changes shape. The live hook cannot be switched over: its controls are
immutables, so v2 ships as a new hook, pool and Lens.

### What it means for the Olympix pre-audit scan

The scan covered the July 2026 build. The hook's v2 lines are outside it. Finding by finding:

| Finding | Touched by v2? | Regression test |
|---|---|---|
| M-1 reentrant swap during a withdrawal | The LP lock adds one check to the share burn and transfer path (`_update`), with no external call; `_liquidityLock` is untouched | passes unchanged |
| M-2 mint priced off an under-funded side | Mint pricing untouched; the lock is written after the shares are minted | passes unchanged |
| L-1, L-2 / L-4, L-3 / L-6, L-5 | No: Lens, PriceLib, the donation path and the offset seed are untouched | pass unchanged |
| L-7 exact-out spread | No: the spread pipeline is untouched; the fee floor only raises the fee it is given | passes unchanged |

### What it means for the SFS-Labs scoped review

The review was pinned to `78d75e24` and covered the seven files. Two of them change, so its
conclusions hold for the deployed build and for the unchanged files, not for the v2 lines:

| Item | Effect of v2 |
|---|---|
| N-1 label flip with residual κ | **Becomes reachable, and is closed with the reviewer's suggested fix.** The reviewed build made N-1 unreachable by keeping the rate limit non-binding. v2 makes the fall bind on purpose, so κ can lag its target; the guarded mode keeps one κ per side, so no κ is ever relabelled onto the other side (it first held the label until κ was back at `kappaMin`; the 2026-12 audit replaced that), and the constructor rejects a binding fall rate without it. `test_v2_fallRateBindsWithFlipGuard`, `test_fallRate_counterMoveTakesAtMostDMaxDown`, `test_perSide_reversalWindsDownOldSideBuildsNewSide`, `test_config_bindingFallRateNeedsFlipGuard` |
| N-2 the limit never binds | **True for rises, deliberately false for falls.** `test_riseRateNeverBinds` (renamed from `test_rateLimitNeverBinds`, same assertion); measured below |
| N-3 `_liquidityLock` flag | The LP lock is a separate persistent mapping with no external call, so it adds no nesting; the N-3 argument is unchanged |
| N-4 dust burn | Unchanged; the lock can only add a revert before a burn |
| N-5 `rateLimit` overflow | The 4-argument `rateLimit` keeps the overflow-free form; `testFuzz_N5_rateLimitNeverOverflows` and `testFuzz_rateLimit_twoRatesBounded` |
| N-8 JIT and MEV residual | **Narrowed, not closed** (see N-8 above). `test_lpLock_sameBlockWithdrawReverts`, `test_lpLock_blocksSameBlockJit`, `test_lpLock_recipientsAreNeverLocked`, `test_lpLock_newDepositExtendsTheLock` |
| L-1, L-2, N-6, N-7 | Untouched |
| Invariant 5, bounded asymmetry | Restated above; `invariant_feeWithinFloorAndCap` (a v2 invariant flavour, 128k calls) and `test_feeFloor_neverAboveCap` |
| Invariant 6, quote fidelity | The Lens is unchanged and quotes through `previewSpread`, which runs the same `_projectDetector` and `_volFee` as the swap: `test_lens_matchesExecution_throughFlipGuard` |
| Invariant 8, LP lock | New; listed above |

The reviewer's client questions should be re-asked of the v2 lines, in particular whether the
flip guard or the lock opens a griefing path. Our reading: the lock is only ever set on the
depositor's own address, a transfer never locks its recipient, and `MAX_LP_LOCK_BLOCKS` bounds
how long a misconfigured hook could hold deposits.

### The DCA

The v2 changes to `PoincareDCA`:

- **Opening-price guard (C).** A slice will not fill after a swap earlier in the same block moved
  the pool's mid against it by more than its `maxSlippageBps`; it reports the new status
  `PriceMoved` (code 11, appended so earlier codes keep their numbers). The reference is the
  hook's once-per-block sample, taken on the reserves the block's first swap saw, which nothing
  inside the block can move. `maxSlippageBps = 10000` turns the guard off.
- **Minimum slice (D).** Constructor immutables `minSlice0` / `minSlice1` (deploy script: 1 USDC
  and 0.0005 WETH); `createOrder` and `editOrder` revert `slice size` below them.
- **Limit cap (D).** `minPriceWad` above 2^128 − 1 reverts `minPrice` on create and edit.
- **Edit spacing (D).** After `editOrder`, the new schedule's first fill waits `MIN_INTERVAL`
  after the old schedule's last fill (`lastFillAt`).

Tests: `test/dca/PoincareDCAV2.t.sol` (12). The 32 existing DCA tests pass; one edit test now
asserts the spacing.

### Measured

| Scenario | Reviewed build | v2 |
|---|---:|---:|
| Spread dodge, one block (~100 WETH with-trend trade after a counter-trade) | no spread at the trade; saves 6.07 WETH | spread still 4.17%; the dodge costs 0.70 WETH **more** than trading honestly |
| Spread dodge in a market still trending (external price +0.25% a block), held up to 24 blocks | saves up to 3.87 WETH | up to 1.04 WETH (−73%) |
| Same-block JIT | +1.16 WETH, riskless | not possible; held 10 blocks: +0.54 if the price reverts, −0.63 if it does not |
| DCA sandwich at `maxSlippageBps = 50` | user loses 4,878 bps of the slice; attacker +3.17 WETH | 6 of 10 front-runs refused; worst case user loses 26 bps; attacker +0.019 WETH |
| DCA dust, poison and double-fill orders | accepted | refused |
| Four years of ETH/USDC, LP value (4-hour bars, as in N-2) | 3,057,581 | 3,079,221 (+71 bps); 3,092,970 (+115 bps) with one κ per side |
| Share of benign flow the pool keeps, same run | 31.2% | 28.8%; 27.4% with one κ per side |

The four-year run is `GammaFourYear.t.sol::test_v2_controls` and `test_v2_byYear`
(sweep-only). Year by year, each as a fresh pool, v2 is ahead by +36, +9, +50 and +50 bps
(+33, +48, +58 and +57 with one κ per side, which the replay now models). The dodge figures
were measured with the flip guard. With one κ per side, the side being dodged still falls at
most `dMaxDown` a block, the bound `test_spreadDodge_oneBlockCounterMove` asserts.
Choosing the fall rate: of 0.0025, 0.005 and 0.01 per block, 0.005 leaves the trending-market
dodge the least (1.04 WETH, against 1.60 and 2.31); 0.01 keeps more benign flow (30.1%) but
trails the reviewed build by 13 bps over the four years and leaves twice the dodge. The flip guard alone, with no fall limit, leaves
the dodge at 3.87 WETH and costs 39 bps. The LP-value gain comes with less benign flow (28.8%
against 31.2% of the modelled maximum), so it is not free, and the caveat from N-2 applies:
4-hour bars rank configurations, they do not price them. The fee floor cannot show on 4-hour
bars (the fee sits at its cap there); the per-block tests cover it. In a flat market, a dodge
held for several blocks still saves most of what it did, because there the spread winds down by
itself within 10 to 15 blocks and a patient honest trader gets much the same; v2 accepts that.

### Deploying v2

v2 needs a new hook, Lens, pool and DCA: the hook's controls are immutables, and the deploy
script seeds a new pool (it creates new demo tokens). The deploy scripts already carry the v2
values (`script/DeployPoincareUnichain.s.sol`, `script/DeployPoincareDCA.s.sol`). The current
deployment (*Deployment*) carries v2.

## v3: protocol revenue and emergency pause

> Written after v2. The contract code for v3 alone is `git diff 21baa5f -- src/`.

### What it adds

**Protocol revenue (a fee switch).** The owner sets two shares, each at most
`MAX_PROTOCOL_SHARE_BPS = 2,500` (25%, the largest protocol cut Uniswap v3 allows):
`protocolFeeShareBps` of the vol fee, taken in the input token, and `protocolSpreadShareBps` of
the trend spread, taken in the output token. Both are 0 until set. The main pool's deploy scripts
set 30 on the spread (0.3%) and, since 2026-12-31, 1,667 on the fee: the platform fee, one sixth of
the trading fee, as Uniswap v2 and its v3 pools from 0.30% charge. The live testnet pool was deployed
before that with 0 on the fee, and launch pools still take 0 of it. Changing either share is a call
through the timelock, prepared by `script/SafeSetPlatformFee.s.sol`. What was run at the shipped rate:
[`BASE-TIMING.md`](./analysis/simulation/mc/BASE-TIMING.md#5-the-platform-fee-and-the-dca-fill-fee-2026-12-31).

The cut is booked in `_settleReserves`. Pricing runs exactly as before and now also returns the
spread amount it charged (`AsymmetricCurve.swapExactInPriced` / `swapExactOutPriced`). The LP
reserves then take the swap's flow minus the cut: the input side receives the input less the
protocol's share of the fee, and the output side gives up the output plus the protocol's share
of the spread, never more than leaves one unit behind. The cut is a share of what the trader paid
above the curve, so the LP reserves stay on or above the curve the swap was priced on, and the
trader's price for that swap does not change. The cut stays in the hook's ERC-6909 claims,
outside the shadow; no per-swap storage is written for it. `protocolRevenue()` reports
claims minus shadow, and `collectProtocolRevenue()` (anyone may call it) pays exactly that to
`protocolRecipient`, which only the owner sets. The payout runs inside its own
`PoolManager.unlock` under the same liquidity lock as add and remove, so a native-ETH recipient
cannot reenter a swap mid-payout.

**Emergency pause.** `setPaused` stops swaps (`_beforeSwap`) and `addLiquidity`. It never
stops `removeLiquidity`, LP share transfers or revenue collection. The owner or the `guardian`
can pause; only the owner can resume (since the 2026-12 security review), so a resume is public
for the timelock's delay: the guardian cannot reopen a stale pool and trade first in the same
transaction, and LPs can leave at the pre-pause price before trading reopens. The
DCA gets its own owner-only `setPaused`: no new orders and no fills; cancels and refunds as usual.

**Ownership.** `Ownable2Step`, with `renounceOwnership` disabled (a renounced owner would freeze
the recipient and guardian). The owner can set the two shares within the cap, the recipient and
the guardian, and pause. It cannot change pricing, the detector, any constructor parameter, or
LP funds, and it cannot stop a withdrawal.

**Multisig setup.** `script/SetupPoincareGovernance.s.sol` does the handover in one run: it
deploys an OpenZeppelin `TimelockController` (2-day delay by default, as in Uniswap governance)
whose only proposer, canceller and executor is a Safe, gives it the hook, makes the Safe the
guardian and the revenue recipient, offers the DCA to the Safe directly (its pause and keeper
list have to act at once), and leaves the deployer with no role anywhere. So a pause takes effect
immediately, and a resume or a change to the split, recipient or guardian is public for two days
before it applies, which is time for an LP to leave. `test/GovernanceSetup.t.sol` checks the end state and
both paths. The script was also rehearsed on an Unichain Sepolia fork against a real 1-of-1 Safe
v1.4.1: deploy, handover, the Safe accepting the DCA, pausing and unpausing both contracts, a
split change refused before the delay and applied after it, and a collection.

**No upgrade path, by design.** Nothing in the hook or the DCA is upgradeable. The recovery plan
for a live issue is pause, fix, migrate: the guardian pauses the hook, a fixed hook is deployed
at a new address, and LPs withdraw from the old pool (never paused) and deposit into the new one.

### Security pass (2026-12)

Method: Slither 0.11.6 over `src/` (dependencies and
tests excluded), a line-by-line read of the v3 diff and of the DCA's state-changing paths, and a
Foundry test for anything that changed behaviour.

| # | Severity | Finding | Status |
|---|---|---|---|
| I-1 | Low | `PoincareDCA.canExecute` reported `Ready` while the hook was paused, so a keeper would send fills that revert inside the swap | Fixed: the view reports `Paused`; the write path is unchanged (the hook refuses the swap itself). `test_v3_hookPause_reportedAsPaused` fails without the fix |
| I-2 | Info | Between the deploy script and `SetupPoincareGovernance`, the deployer key is the hook's owner | Operational: run the handover right after deploying; the end state is checked on chain by the script's last `require` |

Slither's 31 results, triaged against the code; none is a vulnerability:

| Detector | Where | Why it is not a finding |
|---|---|---|
| reentrancy-balance (High) | `PoincareDCA.createOrder` | The balance check around `safeTransferFrom` is the fee-on-transfer guard; the call is `nonReentrant` and the token is one of the pool's two, fixed at construction |
| reentrancy-no-eth (Medium) | `PoincareDCA.executeSlice` writes `amountOut` after the router call | Every effect that gates a fill is written before the call; `amountOut` is a statistic, the function is `nonReentrant`, and the recipient cannot be edited |
| incorrect-equality (Medium) | `block.number == _lastSampledBlock`, `remaining == 0` | Both are exact by design |
| unused-return (Medium, 8) | tuple reads, `poolManager.unlock` in collection | The ignored values are not needed; the unlock callback returns nothing |
| missing-zero-check (Low) | `setGuardian` | Zero is how the guardian is removed |
| reentrancy-benign (Low) | `PoincareDCA.createOrder` writes the order after the transfer in | Same call as above: `nonReentrant`, fixed token, exact-amount check |
| timestamp (Low, 5) | DCA schedule | Slots and deadlines are meant to be wall-clock |
| cyclomatic-complexity (Info) | `PoincareHook._projectDetector` | One detector step with its documented branches; covered by the unit, fuzz and invariant suites |
| dead-code (Info, 11) | hook internals | Called through `BaseCustomCurve`, which the run filtered out |

### What it means for the reviews

| Item | Effect of v3 |
|---|---|
| Olympix M-1 reentrant swap during a withdrawal | `collectProtocolRevenue` holds the same `lockLiquidity`, so a native-ETH revenue recipient cannot reenter a swap mid-payout: `test_collect_reentrantSwapIsBlocked` |
| Olympix L-3 / L-6 claim donations | A donation still moves neither the reserves, the detector nor any LP's redemption; it is now counted as protocol revenue instead of stranded. `test_L3_claimDonation_cannotMoveReservesOrDetector` (one assertion added) |
| Olympix L-7 exact-out spread | The spread pipeline is unchanged; it now also reports the spread amount. `testFuzz_pricedIn_spreadAmountIsTheHaircut`, `testFuzz_pricedOut_spreadAmountIsGrossMinusNet` |
| SFS-Labs N-3 `_liquidityLock` flag | Collection sets the flag too, but only from outside an unlock, so it cannot nest with add or remove: each would need a second `unlock`, which reverts |
| SFS-Labs N-8 JIT and MEV | Unchanged |
| Invariant 1, solvency | `invariant_claimsMatchGhostAccounting` and `invariant_shadowReservesBackedByClaims` in every flavour, plus `PoincareInvariantRevenueTest`, which runs the full flavour with both shares at the 25% cap and collections mixed in |
| Invariant 6, quote fidelity | The Lens prices exactly as before (only tuple destructuring changed): `testFuzz_revenue_traderPaysTheSame` swaps the same amount on a pool with the cut and one without, from the same state |

### Measured

Deploy profile (`via_ir`, 200 optimizer runs), `test/Gas.t.sol`:

| | v2 | v3 |
|---|---:|---:|
| Swap, first in its block (detector update) | 180,034 gas | 180,799 (+765); 181,185 with one κ per side |
| Swap, later in the same block | 56,638 gas | 57,403 (+765); 57,360 with one κ per side |
| `PoincareHook` runtime size | 18,868 bytes | 21,169 (3,407 under EIP-170); 21,441 with one κ per side |
| `PoincareDCA` runtime size | 12,919 bytes | 13,359 |

A swap costs the same with revenue on or off: the cut is computed either way, and no per-swap
storage is written for it. The pause flag and both shares sit in the detector slot every swap
already reads, so they add no cold storage read. In the DCA the flag shares `nextOrderId`'s
slot, so `createOrder` reads no new slot; a fill reads one more.

## Launch pools: `PoincareLaunchFactory`

New tokens get their own Poincaré pools, opened by the token's team or anyone else once the
token is listed. Every pool is an unmodified `PoincareHook` running the launch setting
(`src/periphery/PoincareLaunchConfig.sol`, chosen in [`BACKTESTING.md`](./BACKTESTING.md)).

### Flow

1. The guardian lists a token (`setListed`) after checking it: a standard ERC-20, no
   fee-on-transfer or rebasing (*Supported tokens*), no owner who can pause transfers or
   blacklist holders (a withdrawal pays both tokens in one call, so a blocked token leg would
   also hold the LP's quote), and the real contract, not an impostor.
2. Anyone calls `createPool(token, quote, salt)` for a listed token and an allowed quote (native
   ETH plus the quotes set at deploy). One pool per pair. The factory deploys the hook with
   `create2` (the salt must give an address carrying the hook's permission flags, mined off chain
   against `initCodeHash`), initializes the pool, and applies the default protocol cut.
3. Liquidity is added to the hook directly, as on any Poincaré pool. The first deposit sets the
   price.

`tokens()`, `quotes()` and `pools()` let the app list everything without reading event logs.
The app's Launch screen does steps 2 and 3 in one flow and mines the salt in the browser.
The Swap screen then trades the token through `PoincareRouter`, quoted by Uniswap's V4Quoter. It takes
the pool only from the factory's `poolOf`, read from two RPCs, and sends nothing when the two disagree on
the pool or the price. A delisted token can still be sold there, not bought. A token's icon is a file
we add by address when listing it (`frontend/src/assets/tokens/README.md`); its name and symbol come from the
token itself and are treated as untrusted text.

### Roles

| Role | Holder after `script/DeployPoincareLaunchFactory.s.sol` | Can | Cannot |
|---|---|---|---|
| Owner | `TimelockController`, 2-day delay, Safe as sole proposer and executor | allowed quotes, guardian, default and per-pool protocol cut (the hook caps each share at 25%) and recipient | pricing, the launch setting, LP funds, withdrawals; renouncing ownership |
| Guardian | the Safe | list or delist tokens, pause a pool | resume a pool (the owner does, through the timelock); anything else |
| Anyone | | open a pool for a listed pair, add and remove liquidity, trade | |

The factory owns every pool's hook and is the initializer of each, so no externally owned
account holds a role on any pool, and the deployer keeps none after the script. The factory
holds no funds: LP assets stay in each hook, under the same accounting as the reviewed build.
Delisting stops new pools only; live pools keep running.

### Hook size

The hook's creation code (24,995 bytes) exceeds the EIP-170 contract size limit, so the factory
cannot embed it. The constructor writes it once into contracts of at most 24,576 bytes, each
starting with a STOP byte so a call to one does nothing, and `createPool` reassembles them.
`test_blueprints_underSizeLimitAndInert` checks the sizes, the STOP byte and that the pieces add
up to the hook's creation code.

### Residual risks

| Risk | Note |
|---|---|
| First-deposit price | Anyone can make the first deposit into a fresh pool and so set its starting price, as on any new pool, even with dust. Arbitrage moves it to market, at the first depositor's cost; a team's own deposit is protected by its minimum amounts. The correcting trade reads as a trend on a cold pool, so one side pays a spread for a few blocks. The app opens the pool and deposits back to back, and warns when a pool already has liquidity. |
| Token checks | Listing is a manual check by the guardian. A wrong listing exposes only the pool of that token; delisting stops further pools but cannot close a live one (LPs can always withdraw). |
| Pool creation cost | About 4.6M gas (deploy profile), paid by whoever opens the pool. |
| Front-run `createPool` | Someone else opening the pool first yields the same pool: same code, setting and owner. |

### Static analysis

Slither, run over `src/` (dependencies, tests and scripts filtered): nothing above
informational for the factory beyond these, each by design.

| Detector | Location | Disposition |
|---|---|---|
| reentrancy (events after call) | `createPool` emits after `poolManager.initialize` and the hook setters | Storage is written before the calls; the callees are the canonical PoolManager and the hook just deployed |
| unused-return | `poolManager.initialize` | The returned tick is not needed |
| missing-zero-check | `setGuardian`, `setDefaultRevenue` | Zero removes the guardian, or leaves new pools without a cut |
| calls-loop | `setRevenue` | Owner-only, over pools the owner chooses |
| assembly | `_store`, `_initCode`, `createPool` | `create`, `create2`, `mcopy` and `extcodecopy`, each covered by the tests |

### Security review rounds (2026-12)

Method: two rounds of line-by-line security review, each finding checked against the code
and reproduced in a Foundry test before it was fixed, then a randomized attack campaign
(`test/launch/LaunchFactoryAttack.t.sol`). Scope: the factory, the launch setting, both deploy
scripts and `PoincareHook`; round 2 adds `PriceLib`.

**Round 1.** Four findings, all fixed but the last, which is a documented limit:

| # | Finding | Fix | Test |
|---|---|---|---|
| A-1 | When two assets are each a listed token and an allowed quote, `createPool(A, B)` and `createPool(B, A)` opened two pools for one pair, splitting its liquidity | Pools are keyed by the sorted pair; `poolOf(token, quote)` answers in either order | `test_attack_reversedPairCannotOpenASecondPool` |
| A-2 | **Pre-arm.** Pushing the price against a coming trend for a block or two armed the opposite label, and the flip guard then held it while κ wound down, so the trend's own buyers paid no spread for about ten blocks | One κ per side (*Changes after the reviews*): evidence for one side never waits on the other side's κ | `LaunchPreArm.t.sol::test_preArmedLabelDoesNotPay` |
| A-3 | `PriceLib.logReturnWad` ran `mulDiv` before its clamp, so a mid ratio above about 1.16e59 between two samples reverted every later swap (needs a token with a very large raw supply) | Clamp first | `testFuzz_logReturn_neverRevertsForPositivePrices` |
| A-4 | The LP lock is per address: an LP can deposit from a new address and burn older, unlocked shares from another, which earns same-block fees up to the size of its aged position | Documented, not changed. A pool-wide lock would let anyone block every withdrawal with a dust deposit, and exit is never blocked (invariant 10). The lock still stops a JIT position made in the same block; N-8 stays residual | |

A-2, measured as the P&L of an arbitrageur who follows an outside price rising 2% a block for
12 blocks, marked at that price, on a 1,000,000 : 1,000,000 launch pool (token units):

| Counter-pushes before the trend | Flip guard | One κ per side |
|---|---:|---:|
| none (honest) | −11,405 | −11,405 |
| one block | −8,195 | −10,819 |
| two blocks | −1,783 | −10,373 |

The test asserts a push gains under 10% of the honest cost and leaves over 80% of the spread
the honest arbitrageur pays. What remains comes from the efficiency gate, which both sides share.

Leads fixed in the same round: `setDefaultRevenue` now enforces the hook's 2,500 bps cap (an
owner error above it made every `createPool` revert until a timelocked correction;
`test_attack_defaultCutAboveCapRefused`); `setRevenue` pays the old recipient before switching
(`test_attack_recipientChangePaysOldRecipientFirst`); the liquidity lock restores its outer
value (N-3 above); a zero payout skips the transfer, so a token that rejects zero transfers
cannot block collection. Leads kept as they are, each by design or inherited: delisting leaves
a live pool trading (the guardian pauses it separately); views read mid-payout during a native
withdrawal are inconsistent (no state-changing path reads them); the inherited deposit always
sends the native refund, even 0; a new pool's early samples count at full strength until σ̂
grows; an LP owning most of a pool can raise the spread for others at its own cost; a zero mid
returns before the block is marked; the protocol's spread cut leaves the next sample a slightly
larger with-trend return; one deposit relocks the depositor's whole balance.

**Attack campaign.** A handler drives three actors (owner, guardian, attacker) through every
factory and hook entry point, including the attacker calling hook admin functions directly,
across a launched token, two assets that are both tokens and quotes, and native ETH. Four
invariants: no unauthorized call succeeds, the pause never blocks an exit, every pool is sound
and unique per pair, the factory holds nothing. After round 1, four seeds × 1,500 runs × depth
200, with `LaunchPreArm`, `PriceLib`, the manipulation suite, `V2Hardening` and the core
invariants at 10,000 fuzz runs: 40 suite runs, 272 tests, every invariant at 300,000 calls
per seed with 0 reverts, no failure.

**Round 2.** The same twelve reviewers on the fixed code, with round 1's findings in the
ledger so that a repeat is marked as known. Four findings:

| # | Finding | Disposition | Test |
|---|---|---|---|
| B-1 | With one κ per side the trend label stayed on the last side after both κ wound down to 0, so a DCA order set to pause on a trend stayed paused in a calm market | Fixed: the label names the side paying more, and None once the two are level | `test_perSide_calmEndClearsTheLabel` |
| B-2 | An up move followed by a down move arms a spread on both sides at once | Kept. Charging only the larger side reopens the spread dodge (V2-1): with that rule `test_spreadDodge_oneBlockCounterMove` read a spread of 0 and both fall-rate tests failed. Each side still falls at `dMaxDown`, and an LP with most of a pool could already arm one side at its own cost | `test_spreadDodge_oneBlockCounterMove`, `test_fallRate_counterMoveTakesAtMostDMaxDown` |
| B-3 | With a deep base (`alphaWad > 0`) the spread is measured on the virtual curve, so the protocol's cut of it could exceed its share of what the real reserve kept | Fixed: the cut is taken of the smaller of the two | `test_revenue_deepBaseCutNeverExceedsShareOfRealRemainder` |
| B-4 | The per-address LP lock can be stepped around with a second address | Known (A-4) | |

Leads fixed or hardened in the same round: a zero-value share transfer no longer hits the LP
lock, since some ERC-20 integrations send one (`test_lpLock_zeroTransferPasses`); the guardian
can pause but only the owner resumes, so trading never reopens without two days' public notice
(`test_lock_guardianCannotResume`; a reviewer flagged the guardian's resume, which falls under
admin trust, and we narrowed it anyway); the deploy script now states that the `deploy` profile
is required, as the default build's init code is over the EIP-3860 limit. Leads kept, each by
design or covered by the listing rules: a token that reverts on transfer to an LP blocks only
that LP's own withdrawal; tokens that can pause transfers or blacklist holders are not listed;
the first deposit can be front-run with a dust seed that sets the price, so the app checks
the reserves are still empty and stops if they are not; the hook ignores `sqrtPriceLimitX96`,
so a caller bounds a swap by its minimum output, as the app's swap (from the Lens quote) and
the DCA contract both do; delisting a quote leaves its live
pools trading; a later `setProtocolRecipient` redirects only future revenue; several swaps in
one block share the block's κ; a run of volatile blocks raises σ̂ and blunts the detector for a
while, which the manipulation suite prices.

**Attack after round 2.** The same campaign on the fixed code, with the round-2 tests added:
four seeds × 1,500 runs × depth 200, fuzz tests at 10,000 runs. 48 suite runs, 368 tests, all
84 invariant runs at 300,000 calls with 0 reverts, no failure. The full default suite then
passed (379 tests) before the contracts above were deployed from this code.

### Tests

`test/launch/LaunchFactory.t.sol` (12): the blueprints, a launch pool's setting, owner and
initializer, native ETH, listed-only and one pool per pair, salts without the flags, no
re-initialization, default and per-pool revenue, the guardian's pause (swaps and deposits stop,
withdrawals go through, only the owner resumes), a stranger can call no admin function, delisting leaves live pools
alone, the token and quote lists, and the deploy script handing every role to the Safe and
timelock. The app's path (salt mined in the browser, `createPool`, approvals, a deposit with native
ETH and one against a token) was also run against a fork of Unichain Sepolia: about 4.6M gas to
open a pool, reserves exactly as deposited.

## Post-review audit (2026-12)

**Scope.** Everything written after the Olympix scan and the SFS-Labs review, and nothing they
covered: the v2 controls, v3 revenue (the spread share and the platform fee), the guardian and
the pause, the timelock handover, the lock that blocks reentrant swaps, the DCA, the launch
factory and its setting, and the deploy and governance scripts (`git diff 7699f626..1bd96a5`
over `src/` and `script/`). OpenZeppelin's Safe and `TimelockController` are out of scope.

**Method.** A differential review of that diff (every state-changing entry point, its callers
and its tests, and the token-integration checklist against WETH, native ETH and 6-decimal USDC),
then two full passes of a twelve-angle review: arithmetic precision, access control, economics,
execution order, invariants, periphery, first principles, asymmetry, boundaries, numerical gaps,
trust gaps and flow gaps. The second pass was given the first pass's results and told to search
new ground. Each finding was checked against the source. Each fixed finding has a test that
fails on the old code and passes on the new.

| # | Severity | Finding | Status |
|---|---|---|---|
| A-1 | Medium | The hook's constructor required the flip guard only for a non-zero `dMaxDown`. With `dMaxDown = 0` the fall rate is `dMax`, which can bind just the same, so a config could ship the SFS-Labs N-1 condition | Fixed: the check reads the effective fall rate. `test_config_bindingFallRateNeedsFlipGuard` |
| A-2 | Medium | An LP holding most of a pool could withdraw at the current ratio before a DCA slice, which leaves the mid unchanged, and fill the slice on the thin pool | Fixed: a slice is held when its quote is worse than the mid, net of the fee and the spread, by more than its slippage. `test_dominantLpCannotThinThePoolUnderASlice`, `test_ordinarySliceStillFills` |
| A-3 | Medium | The DCA's same-block guard compared mids floored to WAD. On a low-price pair the mid is a few units, so a front-run of several percent read as no move | Fixed: the guard compares at `MID_SCALE`, the detector's own resolution (`lastSampledMid()`). `test_frontRunOnLowPricePairIsCaught`, `test_tinyMoveOnLowPricePairDoesNotBlock` |
| A-4 | Low | `pauseOnTrend` read the trend label. With one spread per side the label names only the larger side, so an order could fill while its own side paid a high spread | Fixed: it reads the spread on the order's own side. `test_pauseOnTrendHoldsWheneverItsOwnSideIsCharged`, `test_pauseOnTrendDoesNotHoldAnUnchargedSide` |
| A-5 | Low | The DCA deploy script set minimum slices for 18-decimal tokens and read only the testnet deployment file | Fixed: minimums come from each token's `decimals()`, the network from `NETWORK` |
| A-6 | Low | The seed deposit in the deploy script passed zero minimums, so a deposit between pool creation and seeding could set the price | Fixed: the seed passes its own amounts as minimums |
| A-7 | Low | The DCA owner could renounce ownership, which would freeze the keeper list and the pause | Fixed: `renounceOwnership` reverts. `test_renounceOwnershipIsDisabled` |
| A-8 | Info | In v1 mode (no flip guard) the trend label stays on its last side after the spread has fallen to zero | Acknowledged: both shipped settings run the flip guard, which recomputes the label every block, and the DCA no longer reads the label |
| A-9 | Info | The LP lock is per address, so an LP who already holds unlocked shares can deposit from a second address and withdraw the old shares in the same block | Acknowledged: the extra depth during the swap is the LP's own unlocked stake, so this is the JIT case of SFS-Labs N-8, not a way around the lock for new capital |
| A-10 | Low | A slice's slippage is measured from its own block's opening price, so a push in the block before the fill moved the reference too, between the keeper's read and its fill | Fixed: `executeSliceMin(id, minOut)` reverts below the output the keeper read; the API keeper uses it. `test/dca/PoincareDCAV2.t.sol` |
| A-11 | Low | The Base deployment opened the pool and deposited the seed in separate transactions, so a dust deposit between them could set the price | Fixed: `PoolOpener` does both in one transaction, only for the deployer, at a price within 3% of Chainlink; it can only send its LP shares to the Safe. `test/BaseDeploy.t.sol` |

**One behaviour change.** `maxSlippageBps` now also bounds the slice's own price impact. Set it
above the expected impact of one slice: an order with `maxSlippageBps = 0` would not fill. The
app's smallest choice is 0.1%. On a pool of real depth a slice's impact is far below that.

**Acknowledged and documented, not changed.**
- With catch-up, slots that an outside trade holds back make the later slices larger. The
  extra trades cost the trader the spread, and no profit path was shown.
- A keeper chooses when a slice runs, so it can trade in one block and fill in the next, which
  the same-block guard does not see. Keepers are allowlisted, and the mid bound (A-2) and the
  limit price still apply. The battle test (F-3) showed the same shape needs no keeper role:
  slot times are public, so anyone can push at the end of the block before a slot. Across blocks
  `maxSlippageBps` bounds nothing; only the limit price and the spread cap do (a push of 10% of
  the reserve with neither set: 2,165 bps of the slice lost; 2% cap: 234 bps; 1% cap: 41 bps
  worst). The SDK, API, MCP server and app now default to a 1% spread cap and a limit 10% from the current price ([`DCA.md`](./DCA.md#cross-block-pushes-and-the-defaults-battle-test-2026-12-21));
  the contract does not refuse an order with neither, since it has no price to judge a limit by.
- An order whose recipient the token blacklists reads `Ready` but every fill reverts (F-4). The
  API keeper simulates each slice first and skips it; it stays open until cancelled or expired.
- `openOrders(offset, type(uint256).max)` reverted for an offset in [1, n) (F-5, view only);
  fixed, the page end saturates.
- The DCA handover is two-step. The deployer stays owner until the Safe calls
  `acceptOwnership`, so the Safe accepts right after the setup script runs and then reviews
  the keeper list.
- `collectProtocolRevenue` pays both tokens in one call, so a recipient that refuses one
  refuses both. The recipient is a Safe.
- The constructor does not bound `feeGamma`. The deploy settings are fixed and tested.

## Battle test (2026-12): F-1, chop before a trend

The Monte Carlo campaign (`analysis/simulation/mc/RESULTS.md`) found that the earlier claim here,
that a run of volatile blocks "blunts the detector for a while", understated it. An attacker who
expects a trend can chop the price first and settle it back. On the main pool (C1) the chop fills
the total variation the efficiency gate divides by, so the gate stays shut into the trend: 8 blocks
of ±3.5% left the buyers' spread at 0 fourteen blocks into a 0.22%/s trend (honest: 3.5%) and
saved 56,977 USDC (95 bps of TVL) on a 29%-of-reserve buy. On the launch setting (C2) the chop
lifts σ̂, which shrinks the trend's evidence in σ units: 0.477 ETH. The chop itself is cheap when
nobody arbitrages it.

v4 adds one constructor immutable, `runGate`, off at 0 (exactly v3). It is 4 in the deploy script
and in the launch setting. A side whose CUSUM increment beat the slack in 4 samples passes
the gate whatever came before (first counted strictly in a row; see *F-1 again* for why not now) (`PoincareHook._nextRun`, `_live`; two `uint8` counters in slot 3's
free 16 bits; the constructor refuses a gate above 255). The gate adds no evidence, and a
monotone push from a calm pool already passed on D, so this only matters where earlier variation
would have kept the gate shut.

Measured (S4 inflation variant, 300 runs × seeds 1 and 2, net saving in bps of TVL, p95, 1 s /
2 s blocks): C1 31.5 / 60.6 → −1.9 / −0.04; share of episodes with a saving 12.5% / 22.1% → 1.4% /
5.2%. What remains on C1 is a trade inside the first four samples of a trend, before a run can
form, while the honest pool already passes on D (largest: one 2 s episode, trade 3 blocks in,
115.8 bps, unchanged). The C1 replays in `test/mc/repro/McReproS4.t.sol` now lose money for the
attacker.

**F-1 is still open on the launch setting.** The gate was not what shut there, so its numbers are
unchanged (p95 118.3 / 49.8 bps; the replay still saves 0.477 ETH). Damping σ̂'s rise was tried and
not shipped: any asymmetric update biases σ̂ low in ordinary noise (in the replay the honest σ̂ at
the trade fell to about a quarter), which moves every σ-scaled threshold the launch backtest chose.
See *F-1 again* below for why no change to the detector closes it, and for what bounds it.

A second attempt (2026-12-21) was also not shipped: a slow σ̂ (EW mean of the same clipped |r|,
decay 0.99) capping only the divisor at 2x its value, leaving σ̂, the fee, the clip and D as they
are. It turned the C2 replay into a loss for the attacker (−0.029 ETH, spread 10% in both) and cut
the S4 C2 inflation p95 at 1 s blocks from 118.3 to 37.1 bps of TVL, but at 2 s it barely moved
(49.8 → 47.4), a 100-block chop still saved 0.470 ETH in the replay (the slow window refills), and
on a new pool the slow σ̂ starts at 0, so for about the first 170 samples the divisor is lower and
the launch replay charged uninformed orders more (median +5% to +9% against the chosen variant;
equal or better LP value at matched cost). In steady i.i.d. noise through a 1% fee pool the
divisor moved −0.5% (a 1.5x cap: −15%; a 3x cap no longer closed the replay).

Cost: S3 fake-trend farming on the launch setting got one episode of 57 better for the attacker
(+46.8 → +53.6 bps); its p95 is unchanged and the other changed episodes moved against the
attacker. The pre-arm spread-collected share is unchanged (75.8%, no episode changed). Honest
market: the four-year backtest model keeps the gate off, so every published number stands; with it
on (`test_v4_runGate`, sweep profile) the deployed v2 pool's LP value is +14 bps over four years
(by year +1, −4, +8, 0), the spread is on in 6,891 bars instead of 6,870 of 7,776, and flow
retained is 27.4% instead of 27.5%. Four-hour bars make a run of four far more common than
1-2 s blocks do, so this overstates the on-chain change. The launch replay
(`test/launch/LaunchBacktest.t.sol`, `POINCARE_LAUNCH=1`) was not re-run with the gate.

Tests: the three C1 replays in `test/mc/repro/McReproS4.t.sol` (`FOUNDRY_PROFILE=mc`) fail with
the gate off and pass with it on; the C2 replay still asserts the open saving. `V2Hardening`
adds the constructor bound, and its "every v2 control off" config also turns the gate off. The
numbers in this section are for the first version of the gate.

### F-1 again (2026-12-23): what cannot be closed, and what bounds it

**Launch setting.** Its detector reads a move in units of the pool's own recent volatility. Chop
raises that volatility, and from the pool's own prices alone chop looks the same as a pool that
really is that volatile. Every change tried therefore either leaves the attack or charges ordinary
traders for ordinary volatility (`analysis/simulation/mc/f1_designs.cpp`, a model that reproduces
the on-chain replay; trader cost is on the 60 real launches against the shipped setting, the saving
is the S4 draw's p95 at 1 s / 2 s blocks, in bps of TVL):

| Change | Trader cost at 0.25% / 1% / 4% flow | Attacker's saving, p95 |
|---|---|---|
| As shipped | 0 | 111 / 70 |
| Slow σ̂ caps the divisor (window 2,000, 1.5x) | +3.2% / +2.2% / +1.1% | 107 / 69 |
| A one-way run of 8 samples opens the full spread | +0.3% / 0 / 0 | 104 / 70 |
| A one-way run counts from 4 samples | +15% / +16% / +10% | 98 / 70 |
| Always read the market as calm | +167% / +281% / +445% | 43 / 37 |

The slow σ̂ has a second problem: dust swaps pull it down, and once they stop ordinary traders pay
more (141 → 376 bps in the model) until it recovers. None of these was shipped.

What bounds F-1 is the spread itself: the most a chop can do is switch it off. In 14,500 random
attacks on the contract the LPs of a launch pool never ended more than 1 bp of TVL below a plain 1%
pool that nobody attacks (`test/mc/repro/McF1Bound.t.sol`: chop of up to 120 blocks and ±4%, trades
up to 30% of the reserve, trends both ways, 1 s and 2 s blocks, with and without other flow, and
counter-trades of up to 3% as often as every block). A plain pool under the *same* attack can end
slightly higher, 9.8 bps in the worst case seen, because it collects more of what that attacker
loses; an earlier version of this section, tested on a narrower search, said it could not. The
attack also needs a trader who expects the trend, and that trader does better without chop: in the
replay the chop saves 0.49 ETH, buying at the trend's first block saves 1.05 ETH. There is no
trade-size limit in the contracts; an earlier version of this section said there was.

**Main setting: a bypass, found and fixed.** The first run gate counted samples strictly in a row,
so one small counter-trade every fourth block of the trend restarted the count, and after a chop the
gate stayed shut: 24 blocks of ±3.5%, then a 29%-of-reserve buy 16 blocks into a 0.22%/s trend,
saved 82 bps of TVL (final positions equal, counter-trades included). The count now lasts as long as
that side's evidence: it is cleared only when the CUSUM is back at zero. The same attack loses
70 bps. On this setting the LPs never ended more than 1 bp below the same pool with no spread under
the same attack (13,000 attacks, chop up to ±15%).

**What still pays on the main setting.** A counter-trade in the first blocks of a trend, just before
a large buy, hides that block's move from the detector. It needs no chop, and the gate change does
not affect it. In 3,000 random plans aimed at this shape 6.6% saved more than 1 bp of TVL (p95 4.6,
p99 35, best 104: a 28%-of-reserve buy three blocks into a 0.62%/s trend). In every one of the 199
that paid, buying at the trend's first block was cheaper still. This is the spread dodge of family
S3, accepted. Chop-only plans that looked profitable next to random background flow (best 159 bps)
lost or broke even on average when the 11 best were replayed against about 200 other backgrounds
each, except one: a 3-block chop with the buy 3 blocks into the trend (7 bps on average).

Checked before and after on identical draws (3,528 S3 and 2,654 S4 episodes): the main setting's
chop saving fell from 9.6 to 2.2 bps of TVL at p95, and on
launch pools the mean rose from 9.0 to 9.8 with p95, p99 and maximum unchanged. Fake-trend farming is
unchanged at p95; its single best case on the non-launch configs rose from 134 to 140 bps.

Cost against the first version of the gate: over four years LP value +1 bp (+15 bps against the gate
off; by year +2, 0, +10, −13), flow retained 27.0% instead of 27.4%, spread on in 6,986 bars instead
of 6,891. In a model of 1 s blocks ordinary traders on the main setting pay 6 to 8 bps more. The
launch replay moved by +0.15% to +0.33% in trader cost and +2 to +7 bps in LP value (means over 60
launches). Runtime size: 22,011 bytes, 2,565 under EIP-170.

Tests: `test_runGate_counterTradesDoNotRestartTheRun` (`V2Hardening`, default suite) and
`test_F1_mainChopWithCounterTradesDoesNotPay` (`McF1Bound`, mc profile) fail on the first version and
pass now. `testFuzz_runGate_matchesModel` checks the count, the evidence and both spreads against an
independent model that replays the whole price history each block, and three more tests cover the
gate switched off, the one-kappa mode and the count's saturation at 255. Nine deliberate bugs in the
new lines are each caught by at least one of these.

### Audit of the changes since the post-review audit (2026-12-23)

Scope: every contract and deploy-script change since 0345d21, which is the run gate, the new
`PoincareRouter`, `PoincareDCA.openOrders`, and the router and DCA deploy scripts. Method: line
review with attacker models, Slither (57 contracts, 102 detectors), proofs of concept, and the full
attack campaign again. No critical, high, medium or low finding.

| ID | Severity | Finding | Status |
|---|---|---|---|
| R-1 | Info | `PoincareRouter._settle` paid native ETH without calling `poolManager.sync` first, as v4's own periphery does. If an earlier step of the same transaction synced a token and never settled it, a native-ETH swap reverted with `NonzeroNativeValue`. Nothing could be lost and ERC-20 swaps were not affected; the router is not deployed. | Fixed (2026-12-24): it syncs before every payment. `test_native_ethIn_afterUnsettledSync` fails on the old code |
| R-2 | Info | The SDK's hook ABI predates `runGate`. `previewDetector` still decodes, as its two new fields come last. | Regenerate with the Base deployment |

Checked and found sound: the router's payer is always the caller, a forged `unlockCallback` is
refused both outside and inside someone else's unlock, and the two new counters fill the last 16 bits
of slot 13 with no overlap. Slither's two High results are false positives: `transferFrom` uses the
decoded caller, and `createOrder` is `nonReentrant` and checks the exact amount received.

Campaign: all 22 families on the final code, seeds 1 to 4: 114,000 random attacks and 1,024
invariant runs of 300 steps (307,200 calls). No hard invariant (I1 to I12) failed.

## Swap router (F-2, 2026-12-21)

The battle test (`analysis/simulation/mc/RESULTS.md`, F-2) found that hookmate's `V4Router`
(lib/hookmate rev 33408fb, init code only) checks the payer of `swap(bytes,uint256)` at a fixed
calldata offset while decoding the payload through the ABI offset word, so a non-canonical
encoding spends any wallet's router allowance (`test/attack/R6Router.t.sol`
`test_REPRO_R6_nonCanonicalOffsetSpendsVictimAllowance`). The app and the SDK approve exact
amounts but approve and swap in two transactions, so an approval left by a failed or abandoned
swap is exposed. PoincareDCA resets its allowance to 0 after every fill and is not exposed.

`src/periphery/PoincareRouter.sol` replaces it for new deployments. It implements only the two
single-pool functions, with `IUniswapV4Router04`'s signatures, so PoincareDCA, the SDK and the
app call it unchanged. The payer is always `msg.sender` (no payer argument, no `bytes` entry
point, no assembly); the unlock callback accepts only the PoolManager; deadline, minimum out and
maximum in are enforced; output goes to the receiver; native ETH input is paid from `msg.value`
and the excess refunded in the same call; it has no owner, no storage but the reentrancy flag,
no `receive`, and calls only the PoolManager, the input token and the caller (refund). Runtime
size 4,049 bytes under the deploy profile.

A swap that would fill only part of the specified amount (a pool that runs out of liquidity
before the price limit) reverts `PartialFill` rather than charging for less.

Deploying: `script/DeployPoincareRouter.s.sol` deploys it and writes
`deployments/<NETWORK>-router.json`; `script/DeployPoincareDCA.s.sol` takes its router only from
`ROUTER` or that file (`PoincareRouterLookup`) and refuses anything that is not PoincareRouter
bytecode on the hook's PoolManager, hookmate's router included. It no longer deploys or looks up
a router itself. Nothing has been deployed: the Base `router` in the app and the SDK note is empty.

Tests: `test/periphery/PoincareRouter.t.sol` (28: every path including native ETH in and out
with refunds, partial fills, the R6 calldata and non-canonical offsets of its own functions, a
fuzz over arbitrary calldata, a fuzz that it never holds tokens, ETH or ERC-6909 claims, its
selectors pinned to hookmate's bytecode, PoincareDCA unchanged on it),
`test/periphery/PoincareDCAOnPoincareRouter.t.sol` (the three DCA suites, 54 tests, re-run on
it), `test/periphery/DeployRouterScripts.t.sol` (5: the deploy wiring run locally), and
`test_R6_fix_*` (2) beside the REPRO. The Unichain Sepolia SDK entry and DCA stay on
`0x9cD2b0a7…8Dba`, hookmate's `AddressConstants` router for chain 1301 (the DCA's router is
immutable). It is the same vulnerable router: its deployed runtime was compared with the build from
`V4RouterDeployer.initcode()` on 2026-12-22 and is identical, as is hookmate's router on Base
(`0x15c40591096E938FE2A62515A7f4B8f4349D1DEE`), so neither may be used for mainnet. The testnet DCA
itself is not exposed (allowance reset to 0); a wallet's leftover approval to that router is, and
should be revoked. Move the testnet to a PoincareRouter on the next redeploy.

## DCA fill fee (v4, 2026-12-31)

Written after both reviews. `src/periphery/PoincareDCA.sol` now keeps `fillFeeBps` of each fill's
input for the protocol: 0.10%, which is also the constant ceiling `MAX_FILL_FEE_BPS`. The hook, the
Lens and the router are unchanged. The rules and how each is kept: [`DCA.md`](./DCA.md#the-fill-fee-v4).

What was attacked, all in `test/dca/PoincareDCAFee.t.sol` unless noted:

| Attack | Result |
|---|---|
| Raise the fee above 0.10%, or change it without being the owner | Reverts, for a stranger, a keeper and the revenue recipient alike |
| Collect more than was charged, twice, or in a token with only escrow or a mistaken transfer in it | Pays exactly `feesOwed`, then 0; escrow and donations stay put |
| Send the fees elsewhere | The only destination is the hook's `protocolRecipient`, behind its timelock |
| Block fills or refunds through the fee (blacklisted, missing or changed recipient; paused DCA or hook) | Only the payout waits; fills, cancels and the other token's payout go on |
| Re-enter `collectFees`, `executeSlice`, `cancel` or `closeExpired` from a token callback, the token itself being a keeper | Every nested call is refused and the accounting is exact (also Monte Carlo family S8, with collection added to its targets) |
| Fill below the user's limit once the fee is taken | Held as `BelowLimit`: the limit counts the whole slice |
| Change the fee between a keeper's read and its fill | `executeSliceMin` reverts below what was read |
| Avoid the fee by splitting or by dust | Rounding saves under one base unit per fill |
| Any random sequence of creates, fills, refunds, fee changes and collections | After each step the balance equals open budgets plus fees owed, to the unit, in both tokens |

Slither 0.11.6 over `src/` and `script/` with both fees in (2026-12-31): the fill fee adds no new
kind of result; the DCA's hits are the ones triaged above. `feesOwed` is written before any external call.

A change by the owner applies to open orders at once and has no timelock, since the DCA's owner is
the Safe itself; the constant ceiling is what bounds it.

## Existing coverage

511 passing Foundry tests in the default suite (2026-12-24). The breakdown below was written at 388: unit, fuzz, invariant (solvency, no value creation; 4 invariants x 128k randomized calls in each of two flavours, 0 reverts), adversarial manipulation simulations (fake-trend attacks must cost more than the spread advantage returns), both regression suites above, the DCA suite, and the v2 suites: `test/V2Hardening.t.sol` (20), `test/dca/PoincareDCAV2.t.sol` (12), three v2 pins in `DeployedConfig.t.sol`, and a v2 invariant flavour (5 invariants x 128k calls, 0 reverts). The 275 tests that existed before v2 all still pass; three were adjusted for it: one config pin renamed (`test_riseRateNeverBinds`), the DCA constructor's two new minimums (passed as 0), and one DCA edit test that now asserts the post-edit spacing. v3 adds 23: `test/V3RevenueAndPause.t.sol` (9), `test/GovernanceSetup.t.sol` (4), three DCA lock tests, two curve fuzz tests for the spread amount, a revenue-on gas measurement, and a revenue invariant flavour (4 invariants x 128k calls with both shares at the 25% cap and collections mixed in, 0 reverts). The launch setting (`src/periphery/PoincareLaunchConfig.sol`) adds 8: the manipulation suite re-run on it (3), its pin to the backtest variant, and the four launch-replay parts, which pass without running unless `POINCARE_LAUNCH=1`. The launch factory adds 12 (*Launch pools*), and the 2026-12 security review 19 more: the attack campaign, the pre-arm P&L, and a regression test for each fixed finding and lead. The post-review audit adds 7 in `test/dca/PoincareDCAV3Audit.t.sol` and a fall-rate case in `test/V2Hardening.t.sol`; the DCA suite's pool is seeded at 1,000 : 1,000 so its slices are a realistic share of the pool. Every earlier test still passes; the edits they needed are mechanical: the hook's constructor takes an owner, the priced curve functions return one more value, and the invariant suite now checks claims against a ledger that includes collections. The fork simulations (including quote-versus-execution through the canonical router, `FOUNDRY_PROFILE=fork`) need a Sepolia RPC and run separately.

## Deployment

Current deployment: Unichain Sepolia (chain id 1301), from block 70529644 (16 December 2026),
carrying v2, v3 and every fix from the 2026-12 security review rounds. Hook `0x50060b3dCcDD222767aAdeAAB324343f7C746A88`, Lens
`0x58D20C4deC23498A369109BccbeE2D2559B7D4bd`, PoincareDCA
`0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1`, launch factory
`0x571426c6DE5231931FddC39388748842Ade8BaD9`. On chain: the hook is bound to the USDC/WETH
dynamic-fee pool (tick spacing 60), seeded at 3,000,000 USDC : 1,000 WETH, and takes 0.3% of
the spread and none of the fee. Governance, read back from the chain after the deploy: the Safe
`0x2f27C36B07577c7d3cA1AD15829F82eC8a805F9F` is guardian and revenue recipient for the hook and
the factory; the hook is owned by timelock `0xF51Bb4FE7E56eC0384633904db2Abea7dCB1dF21` and the
factory by timelock `0xbA28C344ea69164a2fb8Df6bAeCE7C2340B3e44b`, each with a two-day delay and
the Safe as its only proposer and executor; the DCA is offered to the Safe (pending
`acceptOwnership`); the deployer holds no role.

The reviewed build (every fix from the 2026-10 independent scoped review, merged to `main` in
PR #1) ran from block 66190311 (26 October 2026) at hook
`0x89A520e7faEd35CB6F89b0040F5Bc5ADe035Aa88`, a separate pool this deployment does not link to.
Earlier builds ran from 3 July, 19 July and 18 September 2026
(block 62883477, hook `0xa5ABa524…AAa88`).

## Contact

Report privately through [GitHub](https://github.com/Prakhar-30/POINCARE/security/advisories/new) or Telegram @prakhar_3010.
