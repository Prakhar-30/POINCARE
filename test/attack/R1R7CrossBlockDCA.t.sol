// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {AttackBase} from "./AttackBase.sol";

/// @title R1 / R7: cross-block sandwich of a scheduled DCA slice, and a dominant LP thinning the
///        pool across a block boundary (A-2 on Base timing)
/// @notice Production config (DeployPoincareUnichain exposedConfig). No keeper collusion: the
///         attacker only reads the public schedule. Block N: attacker sells X token0 (the slice
///         also sells token0) as the last swap of the block. Block N+1: the keeper's slice is the
///         block's FIRST swap, so the same-block guard (`_movedAgainst`) has nothing to compare
///         and `_thinFill` measures against the already-pushed mid. Then the attacker buys back
///         exactly X token0 in N+1. Results are marked at the block-N-open mid, which stands in
///         for an unchanged outside price.
contract R1R7CrossBlockDCATest is AttackBase {
    struct Case {
        uint256 r0; // pool depth token0
        uint256 r1;
        uint256 sliceBps; // slice as bps of r0
        uint256 pushBps; //  push as bps of r0
        uint16 slipBps;
        bool limit; //       minPriceWad = limitKeepBps of the open quote's price (99% unless a test sets it)
        uint16 maxSpreadBps;
        uint256 blockSecs;
    }

    struct Out {
        bool filled;
        PoincareDCA.Status status;
        uint256 baseOut; //  honest fill in N+1 with no push
        uint256 userOut; //  fill after the push
        uint256 fairOut; //  amountIn at the block-N-open mid, fee-free, impact-free
        int256 attackerPi; // token1 P&L of the attacker (token0 returned exactly), marked flat
        uint256 spreadBps; // spread the slice paid
        uint256 limitOut; // amountIn * minPriceWad
    }

    /// @dev Share of the open quote's price a `limit` case keeps as its minPriceWad.
    uint256 internal limitKeepBps = 9_900;

    function setUp() public {
        _baseSetUp();
    }

    function _order(uint256 amountIn, uint16 slip, uint256 minPriceWad, uint16 maxSpread)
        internal
        returns (uint256 id)
    {
        PoincareDCA.OrderParams memory p;
        p.zeroForOne = true;
        p.amountIn = uint128(amountIn * 10);
        p.slices = 10;
        p.interval = 3600;
        p.deadline = uint64(block.timestamp + 9 * 3600 + 1800);
        p.maxSpreadBps = maxSpread;
        p.maxSlippageBps = slip;
        p.minPriceWad = minPriceWad;
        p.catchUp = false;
        vm.prank(user);
        id = dca.createOrder(p);
    }

    function _run(Case memory c) internal returns (Out memory o) {
        _deploy(prodConfig(), c.r0, c.r1, 0x7001);
        // a calm history so sigma and the fee are realistic, not a cold pool
        for (uint256 i; i < 30; i++) {
            _next(1, c.blockSecs);
            _swapIn(attacker, i % 2 == 0 ? c.r0 / 2000 : c.r1 / 2000, i % 2 == 0);
        }
        _next(1, c.blockSecs);
        uint256 slice = c.r0 * c.sliceBps / 10_000;
        uint256 openMid = _curMid(); // the price the attack block opens at (outside price)
        uint256 openQuote = lens.quoteExactInput(true, slice);
        uint256 minPrice = c.limit ? openQuote * 1e18 / slice * limitKeepBps / 10_000 : 0;
        uint256 id = _order(slice, c.slipBps, minPrice, c.maxSpreadBps);
        o.fairOut = slice * openMid / 1e36;
        o.limitOut = slice * minPrice / 1e18;

        // honest baseline: nothing in front, the slice is the first swap of N+1
        uint256 snap = vm.snapshotState();
        _next(1, c.blockSecs);
        if (dca.canExecute(id).status == PoincareDCA.Status.Ready) {
            uint256 b = _t1().balanceOf(user);
            vm.prank(keeper);
            dca.executeSlice(id);
            o.baseOut = _t1().balanceOf(user) - b;
        }
        vm.revertToState(snap);

        // attack: push at the end of block N
        uint256 x = c.r0 * c.pushBps / 10_000;
        uint256 a0 = _t0().balanceOf(attacker);
        uint256 a1 = _t1().balanceOf(attacker);
        if (x > 0) _swapIn(attacker, x, true);
        _next(1, c.blockSecs); // block N+1
        PoincareDCA.Preview memory pv = dca.canExecute(id);
        o.status = pv.status;
        o.spreadBps = pv.spreadBps;
        if (pv.status == PoincareDCA.Status.Ready) {
            uint256 b = _t1().balanceOf(user);
            vm.prank(keeper);
            dca.executeSlice(id);
            o.userOut = _t1().balanceOf(user) - b;
            o.filled = true;
        }
        // unwind: buy back exactly what was sold
        uint256 spent0 = a0 - _t0().balanceOf(attacker);
        if (spent0 > 0) {
            vm.prank(attacker);
            swapRouter.swapTokensForExactTokens(spent0, type(uint256).max, false, key, "", attacker, DEADLINE);
        }
        assertEq(_t0().balanceOf(attacker), a0, "attacker flat in token0");
        o.attackerPi = int256(_t1().balanceOf(attacker)) - int256(a1);
    }

    function _log(Case memory c, Out memory o) internal {
        emit log_named_uint("  slipBps", c.slipBps);
        emit log_named_uint("  limit(1=set)", c.limit ? 1 : 0);
        emit log_named_uint("  pushBps of r0", c.pushBps);
        emit log_named_uint("  status", uint8(o.status));
        if (o.filled) {
            emit log_named_int(
                "  shortfall vs honest N+1 fill (bps)", (int256(o.baseOut) - int256(o.userOut)) * 10_000 / int256(o.baseOut)
            );
            emit log_named_int(
                "  shortfall vs open-mid fair (bps)", (int256(o.fairOut) - int256(o.userOut)) * 10_000 / int256(o.fairOut)
            );
            emit log_named_uint("  spread charged to slice (bps)", o.spreadBps);
        }
        emit log_named_int("  attacker Pi (token1 wei)", o.attackerPi);
        emit log_named_int("  attacker Pi (bps of slice value)", o.attackerPi * 10_000 / int256(o.fairOut));
    }

    /// @dev Deterministic sweep for one slippage: limit off/on x push sizes.
    function _sweep(uint256 r0, uint256 r1, uint16 slip, uint16 maxSpread, uint256 secs)
        internal
        returns (int256 worstShort, int256 bestPi)
    {
        uint256[5] memory pushes = [uint256(0), 20, 50, 200, 1000];
        bestPi = type(int256).min;
        for (uint256 l; l < 2; l++) {
            for (uint256 p; p < 5; p++) {
                uint256 snap = vm.snapshotState();
                Case memory c = Case(r0, r1, 30, pushes[p], slip, l == 1, maxSpread, secs);
                Out memory o = _run(c);
                _log(c, o);
                if (o.filled) {
                    int256 sh = (int256(o.baseOut) - int256(o.userOut)) * 10_000 / int256(o.baseOut);
                    if (sh > worstShort) worstShort = sh;
                    // the documented bounds: the limit price and the spread cap always hold
                    assertGe(o.userOut, o.limitOut, "limit price held");
                    assertLe(o.spreadBps, maxSpread, "spread cap held");
                }
                if (o.attackerPi > bestPi) bestPi = o.attackerPi;
                vm.revertToState(snap);
            }
        }
        emit log_named_int("WORST slice shortfall vs honest fill (bps)", worstShort);
        emit log_named_int("BEST attacker Pi (token1 wei)", bestPi);
    }

    // deep pool 3,000,000 : 1,000 (as deployed), slice = 0.3% of the pool, 2 s blocks (Base)
    function test_R1_deep_slip10() public { _sweep(3_000_000e18, 1_000e18, 10, 10_000, 2); }
    function test_REPRO_R1_crossBlockSandwichSdkDefaults() public {
        (int256 w, int256 pi) = _sweep(3_000_000e18, 1_000e18, 50, 10_000, 2);
        // characterisation: with SDK defaults the cross-block push is NOT bounded by maxSlippageBps
        assertGt(w, 1000, "shortfall exceeds 10% (bounded only by limit/spread cap)");
        assertGt(pi, 0, "attacker profits");
    }
    /// @dev F-3 fix: the SDK, API, MCP server and app now default `maxSpreadBps` to 100 and, given
    ///      the current price, a limit 10% from it. The same sweep under those defaults (limit half:
    ///      90% of the open quote): the push that arms the detector is held by the cap, and what is
    ///      left is a push too small to arm it, which costs less than the default 50 bps slippage.
    function test_R1_sdkDefaults_cap100_limit10pct() public {
        limitKeepBps = 9_000;
        (int256 w, int256 pi) = _sweep(3_000_000e18, 1_000e18, 50, 100, 2);
        assertLt(w, 50, "with the new defaults a cross-block push costs less than the default slippage");
        (, int256 piOld) = _sweep(3_000_000e18, 1_000e18, 50, 10_000, 2); // old defaults, same limit
        assertLt(pi * 10, piOld, "attacker's best gain under 1/10 of the old defaults'");
    }
    /// @dev Why 100 and not 200: a 2% cap lets through the push that arms a 1.33% spread.
    function test_R1_spreadCap200_lets_armedPushThrough() public {
        (int256 w,) = _sweep(3_000_000e18, 1_000e18, 50, 200, 2);
        assertGt(w, 200, "a 2% cap still passes an armed push");
        assertLt(w, 300, "but far below the 2,165 bps with no cap");
    }
    function test_R1_deep_slip100() public { _sweep(3_000_000e18, 1_000e18, 100, 10_000, 2); }
    function test_R1_deep_slip500() public { _sweep(3_000_000e18, 1_000e18, 500, 10_000, 2); }
    // a spread cap of 1% (user-set) bounds it
    function test_R1_deep_slip50_spreadCap100() public { _sweep(3_000_000e18, 1_000e18, 50, 100, 2); }
    // shallow 1,000 : 1,000 pool (the DCA suite's), 1 s blocks (Unichain)
    function test_R1_shallow_slip50_1s() public { _sweep(1_000e18, 1_000e18, 50, 10_000, 1); }
    function test_R1_shallow_slip500_1s() public { _sweep(1_000e18, 1_000e18, 500, 10_000, 1); }

    /// @dev Fuzz: any push, slice, slippage, limit, cap, block time. The only guarantees that
    ///      hold across blocks are the limit price and the spread cap.
    function testFuzz_R1_crossBlockBoundedOnlyByLimitAndCap(
        uint256 pushBps, uint256 sliceBps, uint8 slipIdx, bool limit, bool cap, bool twoSec, bool shallow
    ) public {
        uint16[4] memory slips = [uint16(10), 50, 100, 500];
        Case memory c = Case(
            shallow ? 1_000e18 : 3_000_000e18,
            1_000e18,
            bound(sliceBps, 5, 100),
            bound(pushBps, 0, 2000),
            slips[slipIdx % 4],
            limit,
            cap ? 100 : 10_000,
            twoSec ? 2 : 1
        );
        Out memory o = _run(c);
        if (o.filled) {
            assertGe(o.userOut, o.limitOut, "limit price held");
            assertLe(o.spreadBps, c.maxSpreadBps, "spread cap held");
            if (limit) {
                // with a limit at 99% of the open quote the attacker's gain is bounded by that 1%
                assertLe(o.attackerPi * 10_000, int256(o.fairOut) * 100, "limit bounds the gain");
            }
        }
    }

    // ------------------------------------------------------------------ R7

    /// @dev R7: the dominant LP withdraws 99% at the end of block N (ratio withdrawal: mid
    ///      unchanged); the slice is the first swap of N+1 on the thin pool. A-2's `_thinFill` is
    ///      block-independent, so it must still hold the slice.
    function test_R7_dominantLpWithdrawAcrossBlockIsHeld() public {
        _deploy(prodConfig(), 3_000_000e18, 1_000e18, 0x7002);
        _next(1, 2);
        uint256 slice = 9_000e18;
        uint256 id = _order(slice, 100, 0, 10_000);
        uint256 shares = hook.balanceOf(address(this));
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(shares * 99 / 100, 0, 0, DEADLINE, LO, HI, 0));
        _next(1, 2); // slice is the first swap of N+1 (Base timing)
        assertEq(uint8(dca.canExecute(id).status), uint8(PoincareDCA.Status.PriceMoved), "held across the block");
    }

    /// @dev R7 fuzz: withdraw fraction w in N, optional push in N, slice first in N+1. Either the
    ///      slice is held, or its fill is within maxSlippage of the fair price at the CURRENT
    ///      (possibly pushed) mid. Logs what the LP+attacker extracts vs the honest fill.
    function testFuzz_R7_dominantLpAcrossBlock(uint256 wBps, uint256 pushBps, uint8 slipIdx, bool twoSec) public {
        uint16[4] memory slips = [uint16(10), 50, 100, 500];
        uint16 slip = slips[slipIdx % 4];
        _deploy(prodConfig(), 3_000_000e18, 1_000e18, 0x7003);
        _next(1, twoSec ? 2 : 1);
        uint256 slice = 9_000e18;
        uint256 id = _order(slice, slip, 0, 10_000);
        uint256 shares = hook.balanceOf(address(this));
        wBps = bound(wBps, 0, 9_990);
        if (wBps > 0) {
            hook.removeLiquidity(
                BaseCustomAccounting.RemoveLiquidityParams(shares * wBps / 10_000, 0, 0, DEADLINE, LO, HI, 0)
            );
        }
        (uint256 r0,) = hook.reserves();
        pushBps = bound(pushBps, 0, 1000);
        if (pushBps > 0) _swapIn(attacker, r0 * pushBps / 10_000, true);
        _next(1, twoSec ? 2 : 1);
        PoincareDCA.Preview memory pv = dca.canExecute(id);
        if (pv.status != PoincareDCA.Status.Ready) return;
        (uint256 spreadWad, uint256 feeWad) = hook.previewSpread(true);
        uint256 fairNow = slice * 999 / 1000 * (1e18 - feeWad) / 1e18 * _curMid() / 1e36 * (1e18 - spreadWad) / 1e18;
        uint256 b = _t1().balanceOf(user);
        vm.prank(keeper);
        dca.executeSlice(id);
        uint256 got = _t1().balanceOf(user) - b;
        assertGe(got * 10_000, fairNow * (10_000 - slip) - fairNow, "A-2 bound vs the current mid holds");
    }
}
