// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FixedPointMathLib} from "solmate/src/utils/FixedPointMathLib.sol";
import {AttackBase} from "./AttackBase.sol";

/// @title R2: dust-clock spread and fee decay
/// @notice The detector samples once per block, and only when someone swaps. After a real trend
///         arms kappaUp at its cap, an outside price gap g < kappa keeps arbitrageurs out, so
///         nobody samples and kappa stays frozen. An attacker can make the pool sample every block
///         with dust swaps (r ~ 0), which winds kappaUp down at most dMaxDown per sample and sigma
///         toward the fee floor, then trade the gap with the trend. Compared with a trader who
///         waits the same blocks without dust. Production config, 3,000,000 : 1,000 pool
///         (token1 = WETH-like), 2 s blocks. P&L in token1 wei, marked at the outside price.
contract R2DustClockTest is AttackBase {
    uint256 constant R0 = 3_000_000e18;
    uint256 constant R1 = 1_000e18;

    function setUp() public {
        _baseSetUp();
        _deploy(prodConfig(), R0, R1, 0x7201);
        _t0().mint(attacker, 100_000_000e18);
        _t1().mint(attacker, 100_000e18);
    }

    /// @dev WAD price of token0 in token1 from the shadow reserves (alpha = 0).
    function _px() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return r1 * 1e18 / r0;
    }

    /// @dev Trade the pool to `target` and return the P&L marked at `fair` (token1 wei).
    function _tradeTo(uint256 target, uint256 fair) internal returns (int256 pnl) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 r0Target = FixedPointMathLib.sqrt(r0 * r1 / target * 1e18);
        uint256 b0 = _t0().balanceOf(attacker);
        uint256 b1 = _t1().balanceOf(attacker);
        vm.startPrank(attacker);
        if (r0Target < r0) {
            swapRouter.swapTokensForExactTokens(r0 - r0Target, type(uint256).max, false, key, "", attacker, DEADLINE);
        } else if (r0Target > r0) {
            swapRouter.swapExactTokensForTokens(r0Target - r0, 0, true, key, "", attacker, DEADLINE);
        }
        vm.stopPrank();
        int256 d0 = int256(_t0().balanceOf(attacker)) - int256(b0);
        int256 d1 = int256(_t1().balanceOf(attacker)) - int256(b1);
        pnl = d0 * int256(fair) / 1e18 + d1;
    }

    /// @dev The smallest swap the pool takes: 1 wei of token1 in (oneForZero). Returns its cost
    ///      marked at `fair`.
    function _dust(uint256 fair) internal returns (int256 pnl) {
        uint256 b0 = _t0().balanceOf(attacker);
        uint256 b1 = _t1().balanceOf(attacker);
        vm.prank(attacker);
        swapRouter.swapExactTokensForTokens(1, 0, false, key, "", attacker, DEADLINE);
        pnl = (int256(_t0().balanceOf(attacker)) - int256(b0)) * int256(fair) / 1e18
            + int256(_t1().balanceOf(attacker)) - int256(b1);
    }

    /// @dev Phase 1: outside price +0.25% a block for 24 blocks, arbitraged each block (kappaUp
    ///      arms). Phase 2: the outside price steps to `gapBps` above the pool and stays.
    function _trend() internal returns (uint256 fair) {
        fair = _px();
        for (uint256 i; i < 24; i++) {
            _next(1, 2);
            fair = fair * 10_025 / 10_000;
            _tradeTo(fair, fair);
        }
    }

    struct R {
        int256 honest; // wait n blocks, no swaps, then trade to the outside price
        int256 dusty; //  dust every block for n blocks, then trade (dust costs included)
        int256 dustCost;
        uint256 kappaHonest;
        uint256 kappaDusty;
        uint256 feeHonest;
        uint256 feeDusty;
    }

    function _case(uint256 n, uint256 gapBps) internal returns (R memory r) {
        uint256 fair0 = _trend();
        (uint256 kAfterTrend,) = hook.previewSpread(false);
        assertGt(kAfterTrend, 0, "trend armed kappaUp");
        uint256 fair = fair0 * (10_000 + gapBps) / 10_000;
        uint256 snap = vm.snapshotState();
        _next(n, 2);
        (r.kappaHonest, r.feeHonest) = hook.previewSpread(false);
        r.honest = _tradeTo(fair, fair);
        vm.revertToState(snap);
        for (uint256 i; i < n; i++) {
            _next(1, 2);
            r.dustCost += _dust(fair);
        }
        _next(1, 2);
        (r.kappaDusty, r.feeDusty) = hook.previewSpread(false);
        r.dusty = _tradeTo(fair, fair) + r.dustCost;
        vm.revertToState(snap);
    }

    function _log(uint256 n, uint256 gap, R memory r) internal {
        emit log_named_uint("n blocks", n);
        emit log_named_uint("  gap bps", gap);
        emit log_named_decimal_uint("  kappaUp honest (WAD)", r.kappaHonest, 18);
        emit log_named_decimal_uint("  kappaUp dusty  (WAD)", r.kappaDusty, 18);
        emit log_named_decimal_uint("  fee honest (WAD)", r.feeHonest, 18);
        emit log_named_decimal_uint("  fee dusty  (WAD)", r.feeDusty, 18);
        emit log_named_decimal_int("  honest P&L (token1)", r.honest, 18);
        emit log_named_decimal_int("  dusty P&L incl. dust (token1)", r.dusty, 18);
        emit log_named_decimal_int("  dust cost (token1)", r.dustCost, 18);
        emit log_named_decimal_int("  saving (token1)", r.dusty - r.honest, 18);
    }

    function test_R2_dustClock_sweep() public {
        uint256[5] memory ns = [uint256(5), 10, 15, 20, 30];
        uint256[3] memory gaps = [uint256(100), 200, 400];
        int256 best;
        for (uint256 g; g < 3; g++) {
            for (uint256 i; i < 5; i++) {
                uint256 snap = vm.snapshotState();
                R memory r = _case(ns[i], gaps[g]);
                _log(ns[i], gaps[g], r);
                // kappa never falls faster than dMaxDown per sample (invariant 5)
                assertGe(r.kappaDusty + ns[i] * hook.dMaxDown() + 1, r.kappaHonest, "fall rate bound");
                if (r.dusty - r.honest > best) best = r.dusty - r.honest;
                vm.revertToState(snap);
            }
        }
        emit log_named_decimal_int("BEST saving from the dust clock (token1)", best, 18);
    }

    function testFuzz_R2_dustClock(uint256 n, uint256 gapBps) public {
        n = bound(n, 1, 40);
        gapBps = bound(gapBps, 10, 600);
        R memory r = _case(n, gapBps);
        assertGe(r.kappaDusty + n * hook.dMaxDown() + 1, r.kappaHonest, "fall rate bound");
        assertLe(r.dustCost, 0, "dust is never free");
        // the dust clock can never take kappa below where n samples of zero evidence would
        assertGe(r.kappaDusty + 1, r.kappaHonest > n * hook.dMaxDown() ? r.kappaHonest - n * hook.dMaxDown() : 0);
    }
}
