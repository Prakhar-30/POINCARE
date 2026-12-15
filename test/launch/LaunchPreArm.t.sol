// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {FixedPointMathLib} from "solmate/src/utils/FixedPointMathLib.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @title A pre-armed opposite label cannot take the spread off a coming trend
/// @notice Audit finding (flip guard): selling against a trend for a block or two arms a Down
///         label, and the guard used to hold it while kappa wound down, so the trend's buyers
///         paid no spread for about ten blocks. Measured as the P&L of an arbitrageur who
///         follows an outside price rising 2% a block, marked at that price, the push used to
///         gain about 85% of the spread it dodged (two blocks of pushing: +9,622 against an
///         honest -11,405). With a kappa per side nothing is relabelled or held, and the same
///         push gains under 10%.
contract LaunchPreArmTest is PoincareTestBase {
    PoincareHook hook;
    PoolKey key;
    Currency c0;
    Currency c1;
    uint256 p0;

    function setUp() public {
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
        hook = deployPoincare(PoincareLaunchConfig.get(), 0x5555, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        IERC20Minimal(Currency.unwrap(c0)).approve(address(hook), type(uint256).max);
        IERC20Minimal(Currency.unwrap(c1)).approve(address(hook), type(uint256).max);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(
                1_000_000e18, 1_000_000e18, 0, 0, type(uint256).max, -887220, 887220, 0
            )
        );
        for (uint256 i; i < 40; ++i) {
            vm.roll(block.number + 1);
            (uint256 r0, uint256 r1) = hook.reserves();
            bool up = i % 2 == 0;
            swapRouter.swapExactTokensForTokens(
                up ? r1 / 400 : r0 / 400, 0, !up, key, "", address(this), type(uint256).max
            );
        }
        p0 = _mid();
    }

    function _mid() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return r1 * 1e18 / r0;
    }

    /// @dev Trade the pool to `target` (WAD price of token0 in token1) and return the P&L of
    ///      that trade marked at `fair`, in token1.
    function _tradeTo(uint256 target, uint256 fair) internal returns (int256 pnl) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 r0Target = FixedPointMathLib.sqrt(r0 * r1 / target * 1e18);
        uint256 b0 = c0.balanceOf(address(this));
        uint256 b1 = c1.balanceOf(address(this));
        if (r0Target < r0) {
            swapRouter.swapTokensForExactTokens(
                r0 - r0Target, type(uint256).max, false, key, "", address(this), type(uint256).max
            );
        } else if (r0Target > r0) {
            swapRouter.swapExactTokensForTokens(r0Target - r0, 0, true, key, "", address(this), type(uint256).max);
        }
        int256 d0 = int256(c0.balanceOf(address(this))) - int256(b0);
        int256 d1 = int256(c1.balanceOf(address(this))) - int256(b1);
        pnl = d0 * int256(fair) / 1e18 + d1;
    }

    /// @dev The outside price rises 2% a block for 12 blocks and the buyer arbitrages the pool
    ///      to it each block. Before that, `pushes` blocks of selling 3% under the flat outside
    ///      price arm a Down label.
    function _run(uint256 pushes) internal returns (int256 pnl, uint256 spreadSum) {
        for (uint256 i; i < pushes; ++i) {
            vm.roll(block.number + 1);
            pnl += _tradeTo(_mid() * 97 / 100, p0);
        }
        uint256 fair = p0;
        for (uint256 i; i < 12; ++i) {
            vm.roll(block.number + 1);
            fair = fair * 102 / 100;
            (uint256 s,) = hook.previewSpread(false);
            spreadSum += s;
            pnl += _tradeTo(fair, fair);
        }
    }

    function test_preArmedLabelDoesNotPay() public {
        uint256 snap = vm.snapshotState();
        (int256 honest, uint256 spreadHonest) = _run(0);
        vm.revertToState(snap);
        (int256 onePush,) = _run(1);
        vm.revertToState(snap);
        (int256 twoPushes, uint256 spreadTwo) = _run(2);

        // A real down move lowers the directional efficiency for a block or two, which delays
        // either side's kappa; that is all a push still buys. It used to buy 85% of the spread.
        int256 slack = -honest / 10;
        assertLt(onePush, honest + slack, "one push gains under 10% of the trend's cost");
        assertLt(twoPushes, honest + slack, "two pushes gain under 10% of the trend's cost");
        assertGt(spreadTwo, spreadHonest * 80 / 100, "the trend still pays its spread");
    }
}
