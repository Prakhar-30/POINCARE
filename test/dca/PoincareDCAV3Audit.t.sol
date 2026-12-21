// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

interface MockMint {
    function mint(address to, uint256 amount) external;
}

/// @title PoincareDCAV3AuditTest: the DCA findings of the post-review audit, as regressions
/// @notice Each test is an attack that worked before the fix: a slice filled on a thin pool
///         after its dominant LP pulled liquidity, a front-run on a low-price pair slipped under
///         a WAD-floored guard, a pauseOnTrend order paid its own side's spread, and the owner
///         could renounce while paused.
contract PoincareDCAV3AuditTest is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoolKey key;
    PoincareHook hook;
    PoincareLens lens;
    PoincareDCA dca;

    address user = makeAddr("user");
    address keeper = makeAddr("keeper");
    address attacker = makeAddr("attacker");

    uint32 constant H = 3600;
    uint256 constant DEADLINE = type(uint256).max;

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
    }

    /// @dev A pool seeded with (r0, r1) and a DCA on it; `user` and `attacker` are funded.
    function _deploy(uint256 r0, uint256 r1, uint16 ns) internal {
        MockMint(Currency.unwrap(c0)).mint(address(this), 3 * r0);
        MockMint(Currency.unwrap(c1)).mint(address(this), 3 * r1);
        hook = deployPoincare(new DeployPoincareUnichain().exposedConfig(), ns, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(BaseCustomAccounting.AddLiquidityParams(r0, r1, 0, 0, DEADLINE, -887220, 887220, bytes32(0)));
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
            vm.stopPrank();
        }
        vm.roll(block.number + 20); // past the LP lock
    }

    function _t0() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c0));
    }

    function _t1() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c1));
    }

    function _order(bool zeroForOne, uint128 amountIn, uint32 slices, uint16 slipBps, bool pauseOnTrend)
        internal
        returns (uint256 id)
    {
        PoincareDCA.OrderParams memory p;
        p.zeroForOne = zeroForOne;
        p.amountIn = amountIn;
        p.slices = slices;
        p.interval = H;
        p.deadline = uint64(block.timestamp + uint256(slices - 1) * H + H / 2);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = slipBps;
        p.pauseOnTrend = pauseOnTrend;
        vm.prank(user);
        id = dca.createOrder(p);
    }

    function _swap(address who, uint256 amountIn, bool zeroForOne) internal {
        vm.prank(who);
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, key, "", who, DEADLINE);
    }

    function _status(uint256 id) internal view returns (PoincareDCA.Status) {
        return dca.canExecute(id).status;
    }

    /// @dev Finding: a dominant LP pulls 99% of the liquidity (a ratio withdrawal, so the mid does
    ///      not move) in front of a slice. Before the fix the slice filled at the thin-pool price.
    function test_dominantLpCannotThinThePoolUnderASlice() public {
        _deploy(3_000_000e18, 1_000e18, 0x4444);
        uint256 id = _order(true, 100_000e18, 10, 100, false); // 10,000 token0 a slice, 1% slippage
        uint256 fairOut = dca.canExecute(id).quoteOut;

        // the seeding LP (this contract) withdraws 99% of its shares in front of the keeper
        uint256 shares = hook.balanceOf(address(this));
        hook.removeLiquidity(
            BaseCustomAccounting.RemoveLiquidityParams(shares * 99 / 100, 0, 0, DEADLINE, -887220, 887220, bytes32(0))
        );
        PoincareDCA.Preview memory pv = dca.canExecute(id);
        assertLt(pv.quoteOut * 100, fairOut * 80, "the thin pool quotes >20% worse");
        assertEq(uint8(pv.status), uint8(PoincareDCA.Status.PriceMoved), "the slice is held");
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.NotExecutable.selector, PoincareDCA.Status.PriceMoved));
        dca.executeSlice(id);
    }

    /// @dev The impact bound must not hold an ordinary slice on a deep pool.
    function test_ordinarySliceStillFills() public {
        _deploy(3_000_000e18, 1_000e18, 0x4444);
        uint256 id = _order(true, 100_000e18, 10, 100, false);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));
        vm.prank(keeper);
        dca.executeSlice(id);
    }

    /// @dev Finding: on a low-price pair the WAD mid is ~10, so an ~8% front-run floored to the same
    ///      integer and the guard passed it. The fix compares at MID_SCALE.
    function test_frontRunOnLowPricePairIsCaught() public {
        // token0 is an 18-decimal token at ~$0.0000109, token1 a 6-decimal USDC: WAD mid = 10
        _deploy(1e30, 1.09e13, 0x4445);
        assertEq(lens.midPriceWad(), 10, "a single-digit WAD mid");
        uint256 id = _order(true, 1e27, 10, 100, false); // sells token0, 1% slippage
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));

        _swap(attacker, 4e28, true); // ~8% down; the WAD mid still floors to 10 or 9
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.PriceMoved), "front-run detected");
    }

    /// @dev The opposite error: a move far inside tolerance must not read as a move.
    function test_tinyMoveOnLowPricePairDoesNotBlock() public {
        _deploy(1e30, 1.09e13, 0x4445);
        uint256 id = _order(true, 1e27, 10, 100, false);
        _swap(attacker, 1e25, true); // ~0.002% down
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));
    }

    /// @dev Finding: with flipGuard each side carries its own kappa, and the label names only the
    ///      larger. A pauseOnTrend order on the smaller, still-charged side used to fill.
    function test_pauseOnTrendHoldsWheneverItsOwnSideIsCharged() public {
        _deploy(3_000_000e18, 1_000e18, 0x4444);
        uint256 id = _order(true, 100_000e18, 10, 10_000, true); // sells token0: pays kappaDown
        bool seen;
        // push the mid up ~1% a block (token0 bought), then down in smaller steps: both sides arm
        uint256[6] memory down = [uint256(12_000e18), 6_000e18, 6_000e18, 6_000e18, 6_000e18, 6_000e18];
        for (uint256 i; i < 12 && !seen; i++) {
            vm.roll(block.number + 1);
            if (i < 6) _swap(attacker, 5e18, false);
            else _swap(attacker, down[i - 6], true);
            vm.roll(block.number + 1);
            (uint256 own,) = hook.previewSpread(true);
            if (own > hook.kappaMin()) {
                seen = true;
                assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.TrendAgainst), "held while charged");
            }
        }
        assertTrue(seen, "the order's own side was charged at some point");
    }

    /// @dev A pauseOnTrend order whose own side pays nothing is not held.
    function test_pauseOnTrendDoesNotHoldAnUnchargedSide() public {
        _deploy(3_000_000e18, 1_000e18, 0x4444);
        uint256 id = _order(true, 100_000e18, 10, 10_000, true);
        (uint256 own,) = hook.previewSpread(true);
        assertEq(own, 0);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));
    }

    /// @dev Finding (manual review): renouncing while paused would freeze fills for good.
    function test_renounceOwnershipIsDisabled() public {
        _deploy(3_000_000e18, 1_000e18, 0x4444);
        vm.expectRevert();
        dca.renounceOwnership();
        assertEq(dca.owner(), address(this));
    }
}
