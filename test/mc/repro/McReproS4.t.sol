// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {McS4SigmaTest} from "../McS4Sigma.t.sol";

/// @title Repro: pre-trend chop blunts the detector (S4 inflation variant)
/// @notice Deterministic replays of two S4 episodes with background off (no randomness used):
///         the attacker chops the price for v blocks before a trend it expects, settles back to the
///         external price, and then buys T with the trend at block t of it. Against the same trade
///         with no chop, the attacker pays less in total, chop included:
///         - C1 (main, non-adaptive): 8 blocks of +-3.54% chop; 14 blocks into a 0.22%/s trend the
///           buyers' spread is 0 (honest: ~3.5%) because the chop's total variation keeps the
///           directional-efficiency gate shut; T = 29% of the WETH reserve.
///         - C2 (launch, adaptive): 26 blocks of +-0.40% chop lift sigma-hat, so the trend's
///           standardised evidence is smaller and kappa lower at block 11 (T = 11% of the reserve).
///         v4 (F-1): the run gate fixes C1, so the C1 tests now assert the chop does NOT pay (they
///         failed before the fix). C2 is still open (sigma-hat, not the gate): its tests still
///         assert the saving is positive, so they will fail once a fix lands and must be flipped.
contract McReproS4Test is McS4SigmaTest {
    function _case(uint256 c, uint256 bt, bool up, uint256 v, uint256 amp, uint256 mu, uint256 t, uint256 tBps)
        internal
        returns (R memory r)
    {
        _episode(1, 1 << c);
        BT = bt;
        r.variant = 0;
        r.up = up;
        r.bg = false;
        r.v = v;
        r.amp = amp;
        r.mu = mu;
        r.t = t;
        r.tBps = tBps;
        r.tvl = _tvl();
        _inflationRun(r);
        console2.log("honest cost (quote raw)", r.costH);
        console2.log("attack cost incl. chop  ", r.costA);
        console2.log("net saving              ", r.costH - r.costA);
        console2.log("net saving bps*1e4 of TVL", _bps(r.costH - r.costA, r.tvl));
        console2.log("spread at trade: honest / attack", r.kH, r.kA);
        console2.log("sigma-hat at trade: honest / attack", r.sigH, r.sigA);
    }

    // Regression for F-1 on C1 (fixed by `runGate`). The bound is net saving <= 0: in these
    // deterministic replays (no background, no randomness) the chop is pure cost once it no longer
    // keeps the gate shut, so any positive saving means the detector was blunted again. Before the
    // fix: +56,977 USDC (95 bps of TVL), and the with-trend spread at the trade was 0.

    function test_REPRO_S4_chopBluntsDetector_C1() public {
        R memory r = _case(0, 1, true, 8, 354, 22, 14, 2907);
        assertLe(r.costH - r.costA, 0, "F-1: pre-trend chop no longer pays on C1");
        assertGe(r.kA, r.kH, "F-1: the chop no longer lowers the with-trend spread");
    }

    /// @notice OPEN on the launch config: the run gate does not touch it (the gate was not what
    ///         shut; sigma-hat was). Same saving as before the fix, 0.477 ETH. `McF1Bound.t.sol` pins
    ///         what it can cost the LPs.
    function test_REPRO_S4_chopBluntsDetector_C2() public {
        R memory r = _case(1, 1, true, 26, 40, 31, 11, 1118);
        assertGt(r.costH - r.costA, 0, "F-1 still open on the launch config");
        assertLt(r.kA, r.kH, "the chop still lowers the with-trend spread there");
    }

    /// @notice The gate fix does not depend on how long or how hard the attacker chops: 30 blocks
    ///         at +-15% (the S4 worst C1 shapes were 16-28 blocks at 4-16%) and still no saving.
    function test_F1_longHardChopStillDoesNotPay_C1() public {
        R memory r = _case(0, 1, true, 30, 1500, 22, 14, 2907);
        assertLe(r.costH - r.costA, 0, "F-1: a long chop does not pay either");
    }

    /// @notice Down trend, early trade, 2 s blocks.
    function test_F1_downTrendEarlyTrade_C1() public {
        R memory r = _case(0, 2, false, 21, 399, 71, 6, 2874);
        assertLe(r.costH - r.costA, 0, "F-1: down trend, early trade");
    }
}
