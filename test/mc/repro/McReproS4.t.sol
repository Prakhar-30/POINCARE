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
///         The tests ASSERT the saving is positive, i.e. they pass while the issue exists.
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

    function test_REPRO_S4_chopBluntsDetector_C1() public {
        R memory r = _case(0, 1, true, 8, 354, 22, 14, 2907);
        assertGt(r.costH - r.costA, 0, "pre-trend chop is profitable on C1");
        assertLt(r.kA, r.kH, "the chop lowered the with-trend spread");
    }

    function test_REPRO_S4_chopBluntsDetector_C2() public {
        R memory r = _case(1, 1, true, 26, 40, 31, 11, 1118);
        assertGt(r.costH - r.costA, 0, "pre-trend chop is profitable on the launch config");
        assertLt(r.kA, r.kH, "the chop lowered the with-trend spread");
    }
}
