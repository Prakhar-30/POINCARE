// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {AttackBase} from "./AttackBase.sol";
import {WeirdToken} from "./mocks/WeirdToken.sol";

/// @title R5: non-standard tokens against the hook and the DCA
/// @notice One pool token is a WeirdToken (fee-on-transfer, return-false, revert-on-zero,
///         pausable / blacklistable like USDC), the other a standard MockERC20. Checks the
///         SECURITY.md N-7 claims and the keeper-grief and paused-exit behaviour.
contract R5NonStandardTokensTest is AttackBase {
    WeirdToken w;
    address user2 = makeAddr("user2");
    address recipientBL = makeAddr("blacklistedRecipient");

    function setUp() public {
        _baseSetUp();
        w = new WeirdToken(6);
        MockERC20 m = new MockERC20("M", "M", 18);
        (c0, c1) = address(w) < address(m)
            ? (Currency.wrap(address(w)), Currency.wrap(address(m)))
            : (Currency.wrap(address(m)), Currency.wrap(address(w)));
        // standard behaviour while seeding
        if (address(w) < address(m)) _deploy(prodConfig(), 3_000_000e6, 1_000e18, 0x7501);
        else _deploy(prodConfig(), 1_000e18, 3_000_000e6, 0x7501);
        _t0().mint(user2, 1e30);
        _t1().mint(user2, 1e30);
        vm.startPrank(user2);
        _t0().approve(address(dca), type(uint256).max);
        _t1().approve(address(dca), type(uint256).max);
        vm.stopPrank();
    }

    function _wIs0() internal view returns (bool) {
        return Currency.unwrap(c0) == address(w);
    }

    function _wReserve() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return _wIs0() ? r0 : r1;
    }

    // ------------------------------------------------------------------ fee-on-transfer

    function test_R5_feeOnTransfer_addAndSwapFailSafely() public {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 cl0, uint256 cl1) = hook.claimReserves();
        w.setFee(100); // dormant fee switch turned on: 1%
        // add
        vm.prank(attacker);
        vm.expectRevert();
        hook.addLiquidity(BaseCustomAccounting.AddLiquidityParams(r0 / 100, r1 / 100, 0, 0, DEADLINE, LO, HI, 0));
        // swap paying in the weird token
        vm.prank(attacker);
        vm.expectRevert();
        swapRouter.swapExactTokensForTokens(1_000e6, 0, _wIs0(), key, "", attacker, DEADLINE);
        // swap paying OUT the weird token: the PM sends 1% less to the trader; the pool books the full amount
        uint256 b = w.balanceOf(attacker);
        vm.prank(attacker);
        swapRouter.swapExactTokensForTokens(1e18, 0, !_wIs0(), key, "", attacker, DEADLINE);
        emit log_named_uint("weird token received when paid out (fee taken by token)", w.balanceOf(attacker) - b);
        // solvency is unaffected: shadow <= claims
        (uint256 x0, uint256 x1) = hook.reserves();
        (cl0, cl1) = hook.claimReserves();
        assertLe(x0, cl0);
        assertLe(x1, cl1);
        r0;
        r1;
    }

    function test_R5_feeOnTransfer_dcaRefusesUnderfundedOrder() public {
        w.setFee(100);
        PoincareDCA.OrderParams memory p = _params(_wIs0(), 10_000e6, user2);
        vm.prank(user2);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "transfer amount"));
        dca.createOrder(p);
    }

    /// @dev Fee switched on after orders exist: fills revert (nothing lost), cancel still refunds.
    function test_R5_feeSwitchedOnLater_ordersStuckButRefundable() public {
        PoincareDCA.OrderParams memory p = _params(_wIs0(), 10_000e6, user2);
        vm.prank(user2);
        uint256 id = dca.createOrder(p);
        w.setFee(100);
        vm.prank(keeper);
        vm.expectRevert();
        dca.executeSlice(id);
        uint256 b = w.balanceOf(user2);
        vm.prank(user2);
        dca.cancel(id);
        assertEq(w.balanceOf(user2) - b, 9_900e6, "refund less the token's own fee");
    }

    // ------------------------------------------------------------------ return-false / revert-on-zero

    function test_R5_returnFalse_swapWithoutFundsCreditsNothing() public {
        w.setReturnFalse(true);
        address poor = makeAddr("poor");
        vm.prank(poor);
        w.approve(address(swapRouter), type(uint256).max);
        (uint256 cl0, uint256 cl1) = hook.claimReserves();
        vm.prank(poor);
        vm.expectRevert();
        swapRouter.swapExactTokensForTokens(1_000e6, 0, _wIs0(), key, "", poor, DEADLINE);
        (uint256 d0, uint256 d1) = hook.claimReserves();
        assertEq(d0, cl0);
        assertEq(d1, cl1);
    }

    function test_R5_revertOnZero_swapsAndExitsStillWork() public {
        w.setRevertOnZero(true);
        _swapIn(attacker, 1e18, !_wIs0());
        _swapIn(attacker, 1_000e6, _wIs0());
        // a 1-wei input paying out 0 weird tokens: the PM's take of 0 may revert; record it
        vm.prank(attacker);
        (bool ok,) = address(swapRouter).call(
            abi.encodeWithSignature(
                "swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)",
                1, 0, !_wIs0(), key, bytes(""), attacker, DEADLINE
            )
        );
        emit log_named_uint("1-wei swap with a zero payout succeeded (1=yes)", ok ? 1 : 0);
        _next(12, 2);
        uint256 sh = hook.balanceOf(address(this));
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh / 2, 0, 0, DEADLINE, LO, HI, 0));
    }

    // ------------------------------------------------------------------ pause / blacklist

    function _params(bool zeroForOne, uint128 amountIn, address recipient)
        internal
        view
        returns (PoincareDCA.OrderParams memory p)
    {
        p.zeroForOne = zeroForOne;
        p.amountIn = amountIn;
        p.slices = 10;
        p.interval = 3600;
        p.deadline = uint64(block.timestamp + 9 * 3600 + 1800);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 500;
        p.recipient = recipient;
    }

    /// @dev Keeper grief: an order whose recipient the token blacklisted reads Ready but every
    ///      fill reverts. It must not block other orders, and the owner can still cancel.
    function test_REPRO_R5_blacklistedRecipientReadsReady() public {
        bool buyW = !_wIs0(); // pays the standard token, receives the weird one
        uint128 amt = 10e18;
        vm.prank(user2);
        uint256 bad = dca.createOrder(_params(buyW, amt, recipientBL));
        vm.prank(user2);
        uint256 good = dca.createOrder(_params(buyW, amt, user2));
        w.setBlacklisted(recipientBL, true);
        assertEq(uint8(dca.canExecute(bad).status), uint8(PoincareDCA.Status.Ready), "reads Ready");
        uint256 g0 = gasleft();
        vm.prank(keeper);
        vm.expectRevert();
        dca.executeSlice(bad);
        emit log_named_uint("gas a keeper burns per failed attempt (approx.)", g0 - gasleft());
        // the next order in the same block still fills
        vm.prank(keeper);
        dca.executeSlice(good);
        // and the bad order still reads Ready next slot: a keeper that trusts canExecute retries forever
        _next(1800, 2);
        assertEq(uint8(dca.canExecute(bad).status), uint8(PoincareDCA.Status.Ready));
        // owner can cancel (refund goes to the owner, not the blacklisted recipient)
        vm.prank(user2);
        dca.cancel(bad);
    }

    function test_R5_pausedToken_exitsFreezeThenRecover() public {
        // an LP position and an open order
        vm.prank(user2);
        uint256 id = dca.createOrder(_params(_wIs0(), 10_000e6, user2));
        _next(12, 2);
        w.setPaused(true);
        uint256 sh = hook.balanceOf(address(this));
        vm.expectRevert();
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh / 2, 0, 0, DEADLINE, LO, HI, 0));
        vm.prank(user2);
        vm.expectRevert();
        dca.cancel(id);
        vm.expectRevert();
        hook.collectProtocolRevenue();
        // unpaused: everything works again, nothing lost
        w.setPaused(false);
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh / 2, 0, 0, DEADLINE, LO, HI, 0));
        vm.prank(user2);
        dca.cancel(id);
    }

    /// @dev A blacklisted LP cannot withdraw (both legs pay to msg.sender) but, after its lock,
    ///      can move its shares to a clean address that withdraws.
    function test_R5_blacklistedLp_exitsViaShareTransfer() public {
        address lp = makeAddr("lp");
        address clean = makeAddr("clean");
        (uint256 r0, uint256 r1) = hook.reserves();
        _t0().mint(lp, r0);
        _t1().mint(lp, r1);
        vm.startPrank(lp);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(BaseCustomAccounting.AddLiquidityParams(r0 / 10, r1 / 10, 0, 0, DEADLINE, LO, HI, 0));
        vm.stopPrank();
        _next(11, 2);
        w.setBlacklisted(lp, true);
        uint256 sh = hook.balanceOf(lp);
        vm.prank(lp);
        vm.expectRevert();
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh, 0, 0, DEADLINE, LO, HI, 0));
        vm.prank(lp);
        hook.transfer(clean, sh);
        vm.prank(clean);
        hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh, 0, 0, DEADLINE, LO, HI, 0));
        assertGt(w.balanceOf(clean), 0);
    }

    /// @dev Fuzz: random fee / mode switches between random swaps never break solvency.
    function testFuzz_R5_modesNeverBreakSolvency(uint256 seed) public {
        for (uint256 i; i < 10; i++) {
            uint256 h = uint256(keccak256(abi.encode(seed, i)));
            uint256 m = h % 5;
            if (m == 0) w.setFee((h >> 8) % 500);
            else if (m == 1) w.setReturnFalse(!w.returnFalse());
            else if (m == 2) w.setRevertOnZero(!w.revertOnZero());
            else if (m == 3) w.setPaused((h >> 8) % 4 == 0);
            bool z = (h >> 16) & 1 == 1;
            uint256 amt = (z ? _wIs0() : !_wIs0()) ? (h >> 24) % 100_000e6 + 1 : (h >> 24) % 30e18 + 1;
            vm.prank(attacker);
            (bool ok,) = address(swapRouter).call(
                abi.encodeWithSignature(
                    "swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)",
                    amt, 0, z, key, bytes(""), attacker, DEADLINE
                )
            );
            ok;
            _next(1, 2);
            (uint256 x0, uint256 x1) = hook.reserves();
            (uint256 cl0, uint256 cl1) = hook.claimReserves();
            assertLe(x0, cl0, "solvency 0");
            assertLe(x1, cl1, "solvency 1");
        }
    }
}
