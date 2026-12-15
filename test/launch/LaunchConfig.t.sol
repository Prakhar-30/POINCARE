// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareConfig} from "../../src/PoincareHook.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {ManipulationTest} from "../manipulation/Manipulation.t.sol";

/// @title Every manipulation attack, re-run on the launch configuration
/// @notice A fake-trend round trip still loses money, a single-block flash still cannot move the
///         detector, and whipsawing to inflate the volatility estimate still costs money and
///         stops blinding the detector once it stops.
contract LaunchManipulationTest is ManipulationTest {
    function _config() internal pure override returns (PoincareConfig memory) {
        return PoincareLaunchConfig.get();
    }

    function _adaptiveConfig() internal pure override returns (PoincareConfig memory) {
        return PoincareLaunchConfig.get();
    }
}
