// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";

import {PoincareRouter} from "../../src/periphery/PoincareRouter.sol";
import {PoincareDCATest} from "../dca/PoincareDCA.t.sol";
import {PoincareDCAV2Test} from "../dca/PoincareDCAV2.t.sol";
import {PoincareDCAV3AuditTest} from "../dca/PoincareDCAV3Audit.t.sol";

/// @title The three DCA suites, re-run with PoincareRouter in place of hookmate's V4Router.
/// @notice `Deployers.deployRouter` is the one seam: every DCA built in these suites, and every
///         third-party swap they make, goes through PoincareRouter. PoincareDCA itself is
///         unchanged (it is constructed with `IUniswapV4Router04(address(poincareRouter))`).
contract PoincareDCAOnPoincareRouterTest is PoincareDCATest {
    function deployRouter() internal override {
        swapRouter = IUniswapV4Router04(payable(address(new PoincareRouter(poolManager))));
    }
}

contract PoincareDCAV2OnPoincareRouterTest is PoincareDCAV2Test {
    function deployRouter() internal override {
        swapRouter = IUniswapV4Router04(payable(address(new PoincareRouter(poolManager))));
    }
}

contract PoincareDCAV3AuditOnPoincareRouterTest is PoincareDCAV3AuditTest {
    function deployRouter() internal override {
        swapRouter = IUniswapV4Router04(payable(address(new PoincareRouter(poolManager))));
    }
}
