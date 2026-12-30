// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {PoincareConfig} from "../../src/PoincareHook.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {McBase} from "./McBase.sol";

/// @title Base timing sweep: the detector's statistics interval on 0.2 s blocks
/// @notice Base makes a block every 0.2 s (Denim, Nov 2026); the detector was calibrated on 1 s
///         blocks. Each test runs the SAME N market paths (seeded 0..N-1) on a fresh C1 pool built
///         with one candidate `sampleInterval`, and one plain-fee control (the spread gate never
///         opens). World, per second: flat or trending regimes (|mu| 0.005-0.1%/s, sigma
///         0.005-0.03%/sqrt s, geometric durations with a mean of 30-180 s), stepped per 200 ms
///         block; an arbitrageur every block, 0-2 small noise swaps per block (log-uniform
///         0.002-0.2% of the input reserve). Per path: LP value against holding the seed (bps,
///         marked at the final external price), the share of with-trend volume that paid a spread
///         in trends, and the share of blocks with a spread on in flat regimes.
/// @dev Run: FOUNDRY_PROFILE=mc MC_BLOCK_MS=200 forge test --match-path test/mc/McBaseTiming.t.sol
///      Writes analysis/simulation/mc/T1.csv; analysis/simulation/mc/timing_agg.py aggregates.
contract McBaseTimingTest is McBase {
    uint256 internal constant PATHS = 150;
    uint256 internal constant BLOCKS = 3000; // 600 s at 200 ms

    struct M {
        int256 lpVsHold; // bps
        uint256 trendVol; // with-trend volume in trend regimes (quote raw)
        uint256 trendVolCharged; // of which paid a spread
        uint256 flatBlocks;
        uint256 flatSpreadOn;
        uint256 trendBlocks;
        uint256 trendSpreadOn;
        uint256 noiseTried; // uninformed swaps that came to the pool
        uint256 noiseLost; // of which went elsewhere because their side carried a spread
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader("T1", "seed,variant,lpVsHoldBps,trendVolChargedPct,flatSpreadOnPct,trendSpreadOnPct,noiseLostPct");
    }

    function test_T1_plain() public { _sweep(type(uint256).max, 1000, "plain"); }
    function test_T1_everyBlock() public { _sweep(0, 1000, "every-block"); }
    function test_T1_interval1s() public { _sweep(1, 1000, "1s"); }
    function test_T1_interval2s() public { _sweep(2, 1000, "2s"); }
    function test_T1_interval3s() public { _sweep(3, 1000, "3s"); }
    function test_T1_interval5s() public { _sweep(5, 1000, "5s"); }
    function test_T1_interval10s() public { _sweep(10, 1000, "10s"); }
    // the slack k scaled with the square root of the interval, so it stays the same multiple of
    // the noise in one sample
    function test_T1_interval2sScaledK() public { _sweep(2, 1414, "2s-k1.41"); }
    function test_T1_interval3sScaledK() public { _sweep(3, 1732, "3s-k1.73"); }
    function test_T1_interval5sScaledK() public { _sweep(5, 2236, "5s-k2.24"); }
    function test_T1_interval10sScaledK() public { _sweep(10, 3162, "10s-k3.16"); }
    // second pass: holding false alarms near the 2s-k1.41 level, does a longer interval do better?
    function test_T1b_2sK12() public { _sweep(2, 1200, "2s-k1.2"); }
    function test_T1b_3sK22() public { _sweep(3, 2200, "3s-k2.2"); }
    function test_T1b_3sK26() public { _sweep(3, 2600, "3s-k2.6"); }
    function test_T1b_5sK32() public { _sweep(5, 3200, "5s-k3.2"); }
    function test_T1b_5sK38() public { _sweep(5, 3800, "5s-k3.8"); }

    /// @param kScale k multiplier in thousandths (1000 = the deployed k)
    function _sweep(uint256 interval, uint256 kScale, string memory tag) internal {
        PoincareConfig memory c = new DeployPoincareUnichain().exposedConfig();
        c.k = c.k * int256(kScale) / 1000;
        if (interval == type(uint256).max) {
            c.dFloor = 1e18; // the efficiency gate never opens on a noisy path
            c.runGate = 0;
        } else {
            c.sampleInterval = interval;
        }
        c.lpLockBlocks = 0;
        for (uint256 i; i < PATHS; ++i) {
            uint256 snap = vm.snapshotState();
            M memory m = _path(i, c);
            _csv(
                "T1",
                string.concat(
                    vm.toString(i), ",", tag, ",", vm.toString(m.lpVsHold), ",",
                    vm.toString(m.trendVol == 0 ? 0 : m.trendVolCharged * 10_000 / m.trendVol), ",",
                    vm.toString(m.flatBlocks == 0 ? 0 : m.flatSpreadOn * 10_000 / m.flatBlocks), ",",
                    vm.toString(m.trendBlocks == 0 ? 0 : m.trendSpreadOn * 10_000 / m.trendBlocks), ",",
                    vm.toString(m.noiseTried == 0 ? 0 : m.noiseLost * 10_000 / m.noiseTried)
                )
            );
            vm.revertToState(snap);
        }
    }

    function _path(uint256 seed, PoincareConfig memory c) internal returns (M memory m) {
        epSeed = seed;
        nonce = 0;
        BMS = 200;
        msFrac = 0;
        // 3,000,000 USDC-like : 1,000 WETH-like, 6 / 18 decimals
        require(_fresh(c, 0x5100, 6, 18, 3_000_000e6, 1_000e18), "seed");
        uint256 s0 = 3_000_000e6;
        uint256 s1 = 1_000e18;
        regimeLeft = 0;
        for (uint256 b; b < BLOCKS; ++b) {
            _next(1);
            _stepBase();
            bool trend = muWad != 0;
            bool upTrend = muWad > 0;
            // the spread the with-trend side pays right now (token0 is the base: up = buy token0)
            uint256 sp = hook.effectiveSpread(!upTrend);
            if (trend) {
                ++m.trendBlocks;
                if (sp > 0) ++m.trendSpreadOn;
            } else {
                ++m.flatBlocks;
                if (hook.effectiveSpread(true) > 0 || hook.effectiveSpread(false) > 0) ++m.flatSpreadOn;
            }
            (uint256 r0a, uint256 r1a) = hook.reserves();
            _arb(arb);
            (uint256 r0b, uint256 r1b) = hook.reserves();
            if (trend) {
                // with-trend flow buys token0 in an up trend (r0 falls) and sells it in a down trend
                uint256 q = upTrend ? (r1b > r1a ? r1b - r1a : 0) : (r1a > r1b ? r1a - r1b : 0);
                m.trendVol += q;
                if (sp > 0) m.trendVolCharged += q;
            }
            r0a;
            r0b;
            _noiseSmall(m);
        }
        int256 hold = _val(int256(s0), int256(s1), p36);
        m.lpVsHold = (_lpVal(address(this)) - hold) * 10_000 / hold;
    }

    /// @dev One 200 ms block of the external price, from per-second regime rates.
    function _stepBase() internal {
        if (regimeLeft == 0) {
            uint256 kind = _u(0, 2);
            muWad = kind == 0 ? int256(0) : (kind == 1 ? int256(1) : int256(-1)) * int256(_u(5e13, 1e15)); // 0.005-0.1%/s
            sigmaW = _u(5e13, 3e14); // 0.005-0.03%/sqrt(s)
            uint256 mean = _u(150, 900); // blocks: 30-180 s
            int256 ln = FixedPointMathLib.lnWad(int256(_u(1, 1e18)));
            regimeLeft = 1 + uint256(-ln) * mean / 1e18;
        }
        --regimeLeft;
        // per block: mu * 0.2 + sigma * sqrt(0.2) * z
        int256 ret = muWad / 5 + _normal() * int256(sigmaW) / 1e18 * 447_213 / 1_000_000;
        p36 = FullMath.mulDiv(p36, uint256(FixedPointMathLib.expWad(ret)), 1e18);
        if (p36 == 0) p36 = 1;
    }

    /// @dev Uninformed flow arrives through aggregators, which route around a pool whose side
    ///      carries a spread: such a swap is counted as lost (its fee goes elsewhere).
    function _noiseSmall(M memory m) internal {
        uint256 n = _u(0, 2);
        for (uint256 i; i < n; ++i) {
            bool zf1 = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rin = zf1 ? r0 : r1;
            uint256 amt = _lu(rin / 50_000 + 1, rin / 500 + 2); // drawn either way: same RNG stream
            ++m.noiseTried;
            if (hook.effectiveSpread(zf1) > 0) {
                ++m.noiseLost;
                continue;
            }
            _swap(noise, zf1, true, amt);
        }
    }
}
