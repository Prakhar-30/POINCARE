// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {PoincareHook, PoincareConfig} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {AsymmetricCurve} from "../../src/libraries/AsymmetricCurve.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @notice Shared plumbing for the 2026-12-21 research attack tests: the production (Unichain
///         deploy script) config, a seeded pool, a Lens and a DCA, funded actors.
abstract contract AttackBase is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoolKey key;
    PoincareHook hook;
    PoincareLens lens;
    PoincareDCA dca;

    address user = makeAddr("user");
    address keeper = makeAddr("keeper");
    address attacker = makeAddr("attacker");

    uint256 constant DEADLINE = type(uint256).max;
    int24 constant LO = -887220;
    int24 constant HI = 887220;

    function prodConfig() internal returns (PoincareConfig memory) {
        return new DeployPoincareUnichain().exposedConfig();
    }

    function _baseSetUp() internal {
        vm.warp(1_700_000_000);
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
    }

    function _t0() internal view returns (MockERC20) {
        return MockERC20(Currency.unwrap(c0));
    }

    function _t1() internal view returns (MockERC20) {
        return MockERC20(Currency.unwrap(c1));
    }

    /// @dev Pool on (c0, c1) seeded with (r0, r1) by this contract; DCA with a keeper.
    function _deploy(PoincareConfig memory cfg, uint256 r0, uint256 r1, uint16 ns) internal {
        _t0().mint(address(this), 3 * r0);
        _t1().mint(address(this), 3 * r1);
        hook = deployPoincare(cfg, ns, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(BaseCustomAccounting.AddLiquidityParams(r0, r1, 0, 0, DEADLINE, LO, HI, bytes32(0)));
        lens = new PoincareLens(hook);
        dca = new PoincareDCA(lens, swapRouter, address(this), 0, 0);
        dca.setKeeper(keeper, true);
        address[2] memory who = [user, attacker];
        for (uint256 i; i < 2; i++) {
            _t0().transfer(who[i], r0);
            _t1().transfer(who[i], r1);
            vm.startPrank(who[i]);
            _t0().approve(address(dca), type(uint256).max);
            _t1().approve(address(dca), type(uint256).max);
            _t0().approve(address(swapRouter), type(uint256).max);
            _t1().approve(address(swapRouter), type(uint256).max);
            _t0().approve(address(hook), type(uint256).max);
            _t1().approve(address(hook), type(uint256).max);
            vm.stopPrank();
        }
        _next(20, 2); // past the LP lock
    }

    /// @dev Advance `n` blocks of `secs` seconds each.
    function _next(uint256 n, uint256 secs) internal {
        vm.roll(block.number + n);
        vm.warp(block.timestamp + n * secs);
    }

    function _swapIn(address who, uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        MockERC20 tOut = zeroForOne ? _t1() : _t0();
        uint256 b = tOut.balanceOf(who);
        vm.prank(who);
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, key, "", who, DEADLINE);
        out = tOut.balanceOf(who) - b;
    }

    /// @dev Mid at MID_SCALE (1e36) as the DCA computes it.
    function _midScaled() internal view returns (uint256) {
        return hook.lastSampledMid() == 0 ? 0 : _curMid();
    }

    function _curMid() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        return AsymmetricCurve.marginalPrice(r0, r1, a, b);
    }
}
