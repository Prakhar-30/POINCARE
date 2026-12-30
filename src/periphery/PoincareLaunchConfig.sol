// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareConfig} from "../PoincareHook.sol";

/// @title The configuration for a newly launched token's pool
/// @notice Chosen on the first day of real launches (`test/launch/LaunchBacktest.t.sol`,
///         BACKTESTING.md section 4) by a rule fixed before the replay, on the earlier half of the
///         launches, and reported on the later half. Against the deployed ETH/USDC configuration:
///         - a flat 1% fee instead of the volatility fee (what launch pools charge);
///         - trend thresholds in units of the pool's own volatility, so a token that moves 20%
///           a block is read the way ETH is read at 0.2%, with 2 sigma of evidence to engage;
///         - a spread cap of 10%, rising in one block and falling over ten.
///         `LaunchBacktest.t.sol` pins it to the chosen variant; `LaunchConfig.t.sol` re-runs the
///         attack suite on it.
library PoincareLaunchConfig {
    function get() internal pure returns (PoincareConfig memory c) {
        c.k = 5e17; // 0.5 sigma slack
        c.h = 2e18; // 2 sigma of evidence
        c.sMax = 8e18; // saturation at 4h
        c.lambda = 9e17; // EWMA decay 0.9, as deployed
        c.dFloor = 25e16; // directional-efficiency gate 0.25, as deployed
        c.adaptive = true;
        c.sigmaFloor = 1e15; // 0.1% floor on the volatility estimate
        c.clipWad = 4e18; // one block counts at most 4 sigma
        c.kappaMax = 1e17; // 10% max spread
        c.dMax = 1e17; // full rise in one block
        c.dMaxDown = 1e16; // fall over ten blocks
        c.flipGuard = true; // required by a binding fall rate
        c.feeCap = 1e16; // flat 1%: floor == cap, no volatility term
        c.feeFloor = 1e16;
        c.lpLockBlocks = 10; // as deployed
        // v4 (2026-12 battle test, F-1): as deployed, four samples beyond the slack pass the
        // efficiency gate. This does NOT close F-1 here: chop also lifts sigma, which shrinks
        // the trend's evidence in sigma units. At worst the spread is off for that trade and the
        // pool earns what a plain 1% pool would (SECURITY.md, "F-1 again").
        c.runGate = 4;
    }

    /// @notice The launch configuration for the chain a pool is built on. On Base (8453, a block
    ///         every 0.2 s) the detector's statistics advance once per second, the block time the
    ///         launch replay was calibrated on (its thresholds are in units of the pool's own
    ///         volatility, so no rescaling is needed), and the LP lock is 25 blocks (5 s, as on
    ///         the Base ETH/USDC pool; analysis/simulation/mc/BASE-TIMING.md). Every other chain
    ///         gets `get()` unchanged.
    function forChain(uint256 chainId) internal pure returns (PoincareConfig memory c) {
        c = get();
        if (chainId == BASE_CHAIN_ID) {
            c.sampleInterval = 1;
            c.lpLockBlocks = 25;
        }
    }

    uint256 internal constant BASE_CHAIN_ID = 8453;
}
