## 5. Monte Carlo attack simulation design (Foundry)

### 5.1 Scenario weights

Weight per category = √(DHL frequency share × combined-USD share) × applicability (1 / 0.75 / 0.5 / 0.25 / 0) × lift among AMM victims (§2), normalised to 100%.

Floors:
- **MEV 10%**: the hack data cannot see it, and it is the documented residual risk.
- **Key/infra 6%**: largest real-world impact.
- **DoS 3%**: invariant 10, "exit never paused", is a headline guarantee.

Script: `scripts/weights.py`. Output: `out/weights.md`.

| Category | Tier | sqrt(freq x impact) | applicability | AMM lift / floor | weight % | family |
|---|---|---:|---:|---:|---:|---|
| Business/accounting logic flaw | 1 | 0.183 | 1.0 | 0.85 | 24.9 | F1 accounting / solvency sequences |
| Price/oracle manipulation | 2 | 0.087 | 1.0 | 1.13 | 15.9 | F2 detector manipulation: multi-block push, spread dodge, pre-arm, sigma blunting |
| Rounding/precision | 3 | 0.033 | 1.0 | 2.01 | 10.6 | F9 rounding drain: tiny swaps, split withdrawals, decimals, extreme ratios |
| Front-running/MEV/sandwich | 4 | 0.001 | 1.0 | floor 10% | 10.0 | F11 MEV: JIT vs LP lock, DCA cross-block sandwich, keeper timing |
| Reentrancy | 2 | 0.048 | 1.0 | 1.0 | 7.7 | F5 native-ETH / callback reentrancy |
| Private key/infra/rug | 2 | 0.080 | 0.5 | floor 6% | 6.0 | F6 compromised Safe / guardian / keeper actor |
| Input validation | 2 | 0.050 | 0.75 | 0.88 | 5.3 | F4 parameter-boundary fuzz (DCA orders, adds, swaps, createPool) |
| Integer overflow/unsafe math | 4 | 0.026 | 1.0 | 1.0 | 4.1 | F10 extreme-magnitude math |
| Access control/missing auth | 2 | 0.053 | 0.75 | 0.57 | 3.6 | F3 privileged-call / callback fuzz |
| Donation/inflation (share price) | 3 | 0.022 | 1.0 | 1.04 | 3.6 | F8 first depositor / donation on fresh launch pools |
| Weird-token mechanics (FoT/reflection/rebase/pair-burn) | 3 | 0.009 | 1.0 | 2.42 | 3.4 | F7 weird tokens in launch pools |
| DoS/griefing | 4 | 0.000 | 0.75 | floor 3% | 3.0 | F12 griefing / liveness (exit never blocked) |
| Governance attack | 4 | 0.008 | 0.5 | 1.56 | 1.0 | F6 (merged) |
| Arbitrary/unsafe external call | 4 | 0.013 | 0.25 | 1.05 | 0.6 | F3 (merged) |
| Read-only reentrancy | 4 | 0.004 | 0.5 | 1.0 | 0.3 | F5 (merged) |
| Uninitialized/initializer | 4 | 0.002 | 0.25 | 1.0 | 0.1 | F3 (merged) |
| Flash-loan only (unspecified) | 4 | 0.007 | 0.0 | 1.0 | 0.0 | capital modifier in F2/F8/F9/F11 (unbounded attacker capital) |
| Signature/replay/permit | 4 | 0.009 | 0.0 | 1.0 | 0.0 | N/A (no signatures in scope) |
| Storage collision/proxy/upgrade | 4 | 0.014 | 0.0 | 1.0 | 0.0 | N/A (no proxies; immutables) |
| Bridge/cross-chain | 3 | 0.053 | 0.0 | 1.0 | 0.0 | N/A (no bridge) |
| Other/unknown | 4 | 0.000 | 0.0 | 1.0 | 0.0 | - |

family weights: {'F1': 24.9, 'F2': 15.9, 'F9': 10.6, 'F11': 10, 'F5': 7.9, 'F6': 7.0, 'F4': 5.3, 'F3': 4.3, 'F10': 4.1, 'F8': 3.6, 'F7': 3.4, 'F12': 3}

Family weights are split into 15 concrete shapes (S1–S15, totalling 100%) in §5.4. The **budget is 200,000 episodes**: one episode is one fuzz run or one invariant run of the stated depth. Runs per shape = weight × 200,000. Each shape is spread over a 4-config matrix, and each config is run with 4 seeds (`--fuzz-seed`), as in the existing launch campaign. For a smoke profile, divide the runs by 10.

### 5.2 Harness architecture

All of this is reuse plus new files under `test/mc/`.

- **`McBase is PoincareTestBase`** (`test/utils/PoincareTestBase.sol`). It deploys one of four configs, selected by an env var or a fuzzed index:
  - **C1 main**: the constants in `script/DeployPoincareUnichain.s.sol:134–166`; USDC 6 dec / WETH 18 dec; seeded at 3,000,000 : 1,000.
  - **C2 launch**: `PoincareLaunchConfig.get()` through the real `PoincareLaunchFactory`, against native ETH; token 18 dec, with a 6-dec variant.
  - **C3 revenue at cap**: C1 with `setProtocolShares(2500, 2500)` through the timelock.
  - **C4 native ETH**: C1 with `currency0 = ETH` (`test/PoincareNativeEth.t.sol` setup).
- **Block time** `BT ∈ {1 s, 2 s}`. Every `roll(n)` also `warp(n·BT)`, so the DCA's seconds-based schedule and the hook's per-block detector advance consistently.
- **External price process** `P_ext`, one step per block. Log-return = μ_regime + σ·ε with ε ~ N(0,1) from `vm.randomUint`, or a fuzzed seed fed into a xorshift.
  - Regimes: flat μ = 0; trend ±(0.05–0.5%)/block; jump ±(2–20%) with probability 0.5% per block.
  - σ is 0.01–0.2%/block for C1 and 0.5–5%/block for C2.
  - Regime durations are geometric with a mean of 20–200 blocks.
- **Background actors** (reuse the `PoincareHandler` swap logic, `test/invariant/PoincareInvariant.t.sol:79–100`):
  - **Arbitrageur**: each block, trades the pool toward `P_ext` while the edge exceeds fee + spread + gas proxy, using a binary search on `PoincareLens.quoteExactInput`.
  - **Noise traders**: Poisson(λ = 0–3) swaps per block, lognormal sizes with median 0.05% of reserves, random side.
  - **Passive LPs**: 1–5 of them, random deposit times.
- **Attacker**: a contract with unbounded flash capital (minted mock tokens; balances tracked so profit is measured net of capital). It may own a contract wallet with `receive()` hooks for reentrancy shapes.
- **Marking.** Attacker P&L Π = (final token0 + token1 holdings, including LP shares at redemption value) − (initial holdings), with everything converted at `P_ext` of the final block, in quote-token units. Report Π both in absolute terms and in bps of pool TVL.
- **LP damage.** ΔLP = LP value with the attacker − LP value in the same seed with the attacker's actions removed. Fork the state with `vm.snapshotState()`/`vm.revertToState()` to run the counterfactual on the identical random path, as `test_sandwichInsideToleranceIsBounded` does (`test/dca/PoincareDCAV2.t.sol:168–192`).
- **Output.** One CSV line per episode via `vm.writeLine("analysis/simulation/mc/<shape>.csv", …)`; `foundry.toml` already grants read-write there (`fs_permissions`). Columns: `seed, config, BT, params…, Π, ΔLP, dcaShortfallBps, invariantFailures`. Aggregate offline: P(Π > 0), mean, p50, p95, p99, max, and seeds to replay.
- **Run settings.** Inline `/// forge-config: default.fuzz.runs = N` and `default.invariant.runs/depth` per test. Run the heavy families under a new `[profile.mc]` with raised gas and memory limits, like `[profile.sweep]`.

### 5.3 Invariants checked in every episode (hard fail)

| # | Invariant | Source or reuse |
|---|---|---|
| I1 | Shadow reserves ≤ ERC-6909 claims (equal absent donations and revenue) | `invariant_shadowReservesBackedByClaims` |
| I2 | Claims == independent ghost ledger of all flows, including collections | `invariant_claimsMatchGhostAccounting`; `PoincareHandler._settle` |
| I3 | Offset curve `(x+a)(y+b)` never decreases across a swap | handler assertion `PoincareInvariant.t.sol:85, 97` |
| I4 | Reserves > 0; a swap never outputs ≥ reserve | `invariant_reservesStayPositive` |
| I5 | κ ∈ [κmin, κmax]; per-side κ falls ≤ `dMaxDown`/block; fee ∈ [floor, cap] | `invariant_detectorOutputsBounded`, `invariant_feeWithinFloorAndCap` (+ new per-block fall check) |
| I6 | The Lens quote taken just before a swap equals its execution to the wei | `test_lens_matchesExecution_throughFlipGuard` logic, applied to every swap |
| I7 | Exit liveness: `removeLiquidity` of unlocked shares and `collectProtocolRevenue` succeed regardless of pause or attacker state (except a token-level blacklist of that LP) | `invariant_pauseNeverBlocksAnExit` |
| I8 | LP lock: no burn or transfer before `lpUnlockBlock`; a recipient is never locked; no one can set another's lock | V2Hardening lock tests, as an invariant |
| I9 | Protocol cut ≤ 25% of the fee and spread paid, never from principal; the trader's output is identical with shares 0 or at the cap from the same state | `testFuzz_revenue_traderPaysTheSame`, as an invariant |
| I10 | DCA: every fill ≥ `minOut` ≥ the limit price; Σ remaining over open orders ≤ the DCA token balance; ≤ 1 fill per slot; only owner or keeper fills; cancel and expiry always refund | new (`PoincareDCA.sol:274–313, 494–498`) |
| I11 | Factory holds nothing; one pool per sorted pair; no unauthorised admin call succeeds | `LaunchFactoryAttack.t.sol:296–345` |
| I12 | No value creation: with `P_ext` constant and no other actors, any attacker sequence has Π ≤ 0 (strict for same-block sequences) | `test_fakeTrendRoundTrip_isUnprofitable` generalised |

### 5.4 Scenario shapes

Π below is attacker profit marked at the final `P_ext`. Each shape lists randomised parameters, what is measured, pass criteria, and test code to reuse.

**S1 — Accounting chaos (F1) · weight 14.9% · 29,800 runs**
- Run as an invariant test at depth 300, 3–8 actors.
- Randomised operations:
  - `swapExactIn`/`swapExactOut`, size log-uniform over [1 wei, 30% of reserve];
  - `addLiquidity` with ratio-skewed amounts and random mins;
  - `removeLiquidity` of a fraction in [1 share, 100%];
  - LP share `transfer`;
  - `collectProtocolRevenue`;
  - timelocked `setProtocolShares` (0–2,500 each, scheduled then executed after `roll`/`warp` past the delay) and `setProtocolRecipient`;
  - guardian `setPaused(true)`, owner unpause;
  - claim donation (ERC-6909 transfer to the hook) and raw ERC-20 transfer to the hook and to the PoolManager;
  - `roll` of 1–20 blocks.
- Metric: I1–I5, I7–I9, I12.
- Pass: zero invariant failures.
- Reuse: `PoincareHandler` (widen its `bound`s), `collect()`, the `donate`/`hookAdmin`/`pause` handlers from `LaunchFactoryAttack.t.sol:149–238`.

**S2 — Sequence or round-trip extraction (F1) · 10.0% · 20,000 runs**
- The attacker runs 2–12 swaps over 0–6 blocks, mixing exact-in and exact-out, with random sides and sizes up to 50% of reserve.
- Optionally, a large LP deposit or withdrawal by the attacker between swaps.
- Background flow is off in half the runs (the pure no-value-creation check) and on in the other half.
- Metric: Π against `P_ext` held constant.
- Pass: Π ≤ 0 in every run with background off.
- Reuse: `Manipulation._sellExactIn/_buyExactOut` (`test/manipulation/Manipulation.t.sol:63–72`).

**S3 — Multi-block detector manipulation (F2) · 10.0% · 20,000 runs.** Four sub-shapes, drawn uniformly:
1. **Spread dodge.** After a real trend has κ at max, counter-push c ∈ [0.1%, 5%] of reserve in block N, then a with-trend trade T ∈ [1%, 30%] in block N+g, g ∈ [1, 24]. `P_ext` keeps trending at μ ∈ [0, 0.5%]/block.
2. **Pre-arm.** k ∈ [1, 3] blocks of counter-push before an external trend of 2–12 blocks at 0.5–3%/block.
3. **Fake trend to farm the spread.** The attacker holds LP share s ∈ [0, 90%], pushes m ∈ [2, 20] blocks with step 0.2–2%, lets noise and arbitrage pay the spread, then unwinds.
4. **Lo0p shape.** Push, wait w ∈ [1, 5] blocks (defeats any same-block guard), then trigger a consumer: a DCA slice (S7) or a Lens-quoted integrator swap.

Metrics:
- Manipulation premium = (honest cost of the same with-trend trade at the same blocks) − (attacker total cost, including the counter-push round trip).
- Π for sub-shape 3.
- ΔLP for everyone else.

Pass:
- p95 premium ≤ 10% of the honest spread cost, and ≥ 80% of the honest spread is still collected (the `LaunchPreArm` criteria).
- Sub-shape 3: Π ≤ 0 at p95.
- Record the trending-market tail; SECURITY.md accepts up to about 1.04 WETH on C1.

Reuse: `V2Hardening._trendBlock/_upTrendAtMax` (`test/V2Hardening.t.sol:109–131`), `test_spreadDodge_oneBlockCounterMove` (428), `LaunchPreArm.t.sol`.

**S4 — σ̂ inflation and detector blunting (F2) · 5.9% · 11,800 runs**
- The attacker oscillates the price for v ∈ [2, 30] blocks at amplitude a ∈ [0.2%, clip], which raises σ̂. That lifts the fee (a cost) and, in adaptive mode, divides the evidence by σ̂.
- Then a real trend starts, and the attacker trades T with the trend during blocks 1–15 of it.
- Metric: spread saved vs the no-inflation counterfactual − cost of inflation.
- Pass: net ≤ 0 at p95; I5 holds.
- Reuse: `test_sigmaInflation_costsMoneyAndDoesNotBlindForLong` (`Manipulation.t.sol:146`).

**S5 — Rounding drain (F9) · 10.6% · 21,200 runs**
1. n ∈ [10, 5,000] tiny swaps of 1 wei to 1e-9 of reserve, exact-in and exact-out, alternating sides, within one block and across blocks.
2. **Bunni split.** Redeem one position as n ∈ [2, 200] partial withdrawals vs one withdrawal, in the same block and across blocks.
3. Tiny adds of 1–1,000 wei per side, then redeem.
4. Decimal pairs (6/18, 8/18, 18/18, 0/18), seed ratios 1e-12 to 1e12, and `alphaWad` ∈ {0, 0.5, 2, 10}e18 (a deep base, which the main config does not use, but the math must hold).
5. Ratios near the zero-mid boundary.

Pass:
- Π ≤ 0 in raw units (strict).
- Sum of split withdrawals ≤ the single withdrawal.
- Minted shares ≤ the pro-rata amount for both tokens.

Reuse: the `PoincareHandler` structure with new bounds; `test_N4_dustBurnPayingNothing_reverts` (SfsLabsFindings).

**S6 — JIT vs LP lock (F11) · 5.0% · 10,000 runs**
- A victim swap V ∈ [1%, 40%] of reserve lands in block N. The attacker deposits D ∈ [0.5×, 50×] TVL in block N before it (perfect foresight in 50% of runs).
- The attacker holds for the lock plus k ∈ [0, 20] blocks, then exits.
- After the swap, `P_ext` either reverts (probability q) or persists, q ∈ {0, 0.25, 0.5, 0.75, 1}.
- **A-4 variant**: the attacker also holds an aged position at a second address and burns it in block N+1.
- Metrics: Π; ΔLP for incumbents; ratio to the passive-LP baseline.
- Hard fail: a same-block deposit followed by a withdrawal of the new shares succeeds.
- Report E[Π | q] and P(Π > 0). Expected sign: positive at q = 1 and negative at q = 0, per SECURITY.md. Alert if E[Π] at q = 0.5 exceeds 1 bp of V.
- Reuse: `test_lpLock_blocksSameBlockJit` (`V2Hardening.t.sol:409`).

**S7 — DCA sandwich and keeper timing (F11) · 5.0% · 10,000 runs**

Orders:
- amountIn of 0.1–20% of reserve; slices 1–100; interval 60–3,600 s;
- `maxSlippageBps` ∈ {10, 50, 100, 500, 10000}; `maxSpreadBps` ∈ {50, 200, 1000, 10000};
- `minPriceWad` ∈ {0, market −1% to −10%}; `catchUp` and `pauseOnTrend` ∈ {on, off}.

Attacks:
1. **Same block.** Front-run f, then the slice, then back-run.
2. **Cross block.** Push at the end of block N; the slice is the first swap in N+1; unwind after. Run with the keeper colluding and with a public keeper whose timing is predictable.
3. **Withhold.** A colluding keeper skips k slots, then a catch-up slice follows a push.
4. **Grief.** Push the spread or trend to stall orders (`SpreadTooHigh`/`TrendAgainst`).

Metrics:
- Slice shortfall in bps vs the block-open mid and vs `P_ext`; Π; I10.

Pass:
- Same block: shortfall ≤ `maxSlippageBps` (+ fee + spread).
- Always: output ≥ limit.
- Cross block: report the distribution against `minPriceWad`/`maxSpreadBps`. **Expected finding: bounded only by the limit and spread cap.**
- Reuse: `PoincareDCAV2.t.sol:116–192` (`test_previousBlockMoveIsTheNewOpeningPrice` at 158).

**S8 — Reentrancy (F5) · 7.9% · 15,800 runs**
- Configs C2 and C4 (native ETH), plus a launch pool with an ERC777-style mock token.
- Attacker contracts are made the LP remover, the add-refund receiver, the revenue recipient (set through the timelock) and the DCA recipient (token hooks).
- Each callback picks a re-entry target at random: router swap, add, remove, collect, LP transfer, DCA `executeSlice`/`cancel`/`createOrder`, factory `createPool`, Lens views. Depth 1–3.
- Pass: every state-changing re-entry either reverts (`reentrant swap`, `AlreadyUnlocked`, `ReentrancyGuard`) or leaves I1–I4 and I10 intact; no Π > 0.
- Reuse: `Reenterer`/`Helper`/`Rejecter` (`test/launch/LaunchFactoryAttack.t.sol:499–570`), Olympix M-1 (`test/regression/OlympixFindings.t.sol:244`).

**S9 — Compromised privileged actor (F6) · 7.0% · 14,000 runs**
- One of these roles turns hostile: Safe (timelock proposer and executor), guardian, DCA owner, factory guardian, keeper.
- It takes random sequences of the actions its role allows:
  - schedule and execute after the delay: shares to the cap, recipient changed to the attacker, guardian swap;
  - pause loop: pause again after every owner unpause;
  - `setKeeper(attacker)` combined with S7 attack 2;
  - list a weird token and open a pool (S14);
  - `setRevenue` across pools.
- Honest LPs try to exit at random times.
- Metrics:
  - LP principal loss (must be 0);
  - revenue diverted (≤ 25% of fee and spread over the window);
  - time from scheduling to effect (≥ delay);
  - I7 and I11.
- Reuse: the `hookAdmin`/`pause`/`setRevenue` handlers, `test/GovernanceSetup.t.sol`.

**S10 — Parameter boundaries (F4) · 5.3% · 10,600 runs**
- Every external parameter is drawn at its edges. Examples: DCA slices 1 and `MAX_SLICES`, interval = `MIN_INTERVAL`, deadline exactly at the last slot ±1 s, `minPriceWad` = 2^128−1, edits mid-slot; add/remove at 0, 1 or uint128 max, with a past deadline; swaps of 1 or `int128.max`, exact-out ≥ reserve; `createPool` with a bad salt, token == quote, or an unlisted token.
- Pass: no unexpected success; `canExecute` never reverts; `openOrders` pagination is consistent.

**S11 — Access control and v4 callbacks (F3) · 4.3% · 8,600 runs**
- **Cork shape**: call hook `beforeSwap`/`beforeInitialize`/`beforeAddLiquidity`/`unlockCallback("")` directly from EOAs and contracts with fuzzed calldata.
- **GoldPesa shape**: inside its own `PoolManager.unlock`, the attacker calls hook `addLiquidity`, `removeLiquidity` or `collectProtocolRevenue`, or swaps and leaves deltas unsettled.
- Initialise attempts by non-initialisers. Stranger calls to every admin setter on the hook, factory and DCA.
- Pass: all revert; I11.

**S12 — Extreme-magnitude math (F10) · 4.1% · 8,200 runs**
- Reserves up to 2^127; raw supply up to 1e33 (A-3); ratios 1e±30.
- κ and CUSUM saturated (`sMax`) for 1,000+ blocks; `sigmaFloor` at its boundary; 6-dec tokens at the 1-unit mid.
- Pass: no swap reverts for any representable state (liveness); I3, I4 and I12 hold.

**S13 — First depositor and donation on launch pools (F8) · 3.6% · 7,200 runs**
- Fresh pool from `createPool`. The attacker seeds dust at `p_seed/P_ext` ∈ [1e-6, 1e6] (or makes no seed).
- Donations of claims and raw tokens before and after seeding.
- The honest team deposits 1–1,000× the seed, with mins on (±1%) or off; then arbitrage.
- Metrics: honest LP loss vs hold at `P_ext`; Π.
- Pass: with mins on, the team's deposit reverts or loses ≤ fee + 1%; donations never reach the attacker (I1); Π ≤ cost of the dust when mins are on.
- Reuse: `LaunchFactoryAttack` handlers `deposit`/`donate`, `test_attack_frontRunCreateGivesTheSamePool`.

**S14 — Weird tokens in launch pools (F7) · 3.4% · 6,800 runs**
- Token mocks:
  - fee-on-transfer at 0.1–10%; rebasing ±0.01–5% per block;
  - ERC777 hooks; blacklist/pause toggles; return-false; revert-on-zero;
  - decimals 0, 2, 6, 8, 18, 24; supply up to 1e33;
  - an "upgrade" that switches behaviour mid-run.
- The guardian lists them (a bad listing).
- Metrics: per-pool solvency (PoolManager token balance ≥ claims, plus I1); exits for non-blacklisted LPs (I7); other pools unaffected.
- Pass: fee-on-transfer always reverts; a rebasing deficit is reported as an expected, documented failure (measure its size); no cross-pool contagion.

**S15 — Griefing and liveness (F12) · 3.0% · 6,000 runs**
- Dust LP deposits, which relock only the depositor; open-order spam at the minimum slice.
- Spread pushed to κmax to stall DCA orders.
- A revenue recipient that reverts on native ETH (owner-set).
- Guardian pause loops.
- Metrics: cost-to-grief vs damage; keeper scan gas versus open orders; I7.
- Pass: exits always succeed; the griefer's cost ≥ the victim's damage.

| Shape | Family | Weight % | Runs (200k budget) | Primary metric |
|---|---|---:|---:|---|
| S1 Accounting chaos | F1 | 14.9 | 29,800 | invariants I1–I5, I7–I9 |
| S5 Rounding drain | F9 | 10.6 | 21,200 | Π ≤ 0 raw; split ≤ single |
| S2 Sequence extraction | F1 | 10.0 | 20,000 | Π ≤ 0 (I12) |
| S3 Multi-block detector manipulation | F2 | 10.0 | 20,000 | manipulation premium, ΔLP |
| S8 Native-ETH / callback reentrancy | F5 | 7.9 | 15,800 | no successful re-entry; I1/I2 |
| S9 Compromised Safe/guardian/keeper | F6 | 7.0 | 14,000 | principal loss = 0; diversion ≤ cap |
| S4 σ̂ inflation / blunting | F2 | 5.9 | 11,800 | net saving ≤ 0 |
| S10 Parameter boundaries | F4 | 5.3 | 10,600 | no unexpected success |
| S6 JIT vs LP lock | F11 | 5.0 | 10,000 | E[Π \| q], ΔLP |
| S7 DCA sandwich / keeper timing | F11 | 5.0 | 10,000 | shortfall bps vs limit; I10 |
| S11 Access control / v4 callbacks | F3 | 4.3 | 8,600 | all revert |
| S12 Extreme-magnitude math | F10 | 4.1 | 8,200 | liveness, I3/I4 |
| S13 First depositor / donation | F8 | 3.6 | 7,200 | honest LP loss vs hold |
| S14 Weird tokens | F7 | 3.4 | 6,800 | per-pool solvency, contagion |
| S15 Griefing / liveness | F12 | 3.0 | 6,000 | I7; cost-to-grief |

### 5.5 Execution notes

- **Order of work.** Hard-fail families first (S1, S2, S5, S8, S10, S11, S12), because they decide pass or fail. Then the economic distributions (S3, S4, S6, S7, S13), which produce reported risk numbers that go into SECURITY.md as N-8 data.
- **Distribution width.** Use `vm.randomUint` with a fixed `--fuzz-seed` per config, so a failure replays from (seed, run index). Write the full parameter vector to the CSV for every run, failing or not, so the distributions (p95/p99 Π, ΔLP) can be plotted without re-running.
- **Compute time.** At ≈180k gas for the first swap in a block and ≈57k for later ones (SECURITY.md, "Measured"), a depth-300 invariant run is about 30–50M gas. The full 200k-episode budget is a multi-hour CI job; run the 1/10 smoke profile on each PR.
- **Base vs Unichain.** Every economic shape runs at BT = 1 s and BT = 2 s; report both. If Base results are materially worse (dodge savings, JIT Π), recalibrate `lpLockBlocks`/`dMaxDown` for Base before mainnet.
- **What must not be simulated here.** Signer phishing and front-end compromise cannot be tested in Foundry. They are handled by S9's hostile-actor abstraction plus an off-chain ops checklist (threshold, hardware wallets, transaction decoding, timelock monitoring, a pre-written guardian-replacement batch).

## 6. Files

- `data/dhl/` contains the raw DeFiHackLabs READMEs (main, `past/2021` to `past/2025`) as fetched on 2026-12-20.
- `data/curated/major_incidents.csv` holds the 99 curated major incidents.
- The scripts in `scripts/`, all run with `python3 -I`, are:
  - `parse_dhl.py`, which parses, normalises USD and classifies;
  - `aggregate.py`, which merges the two datasets, ranks and tiers;
  - `amm_slice.py`, which computes the lift for AMM victims;
  - `weights.py`, which computes the scenario weights.
