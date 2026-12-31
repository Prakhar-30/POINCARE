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

/// @title PoincareDCAV2Test: the DCA rules added after the attack simulation
/// @notice The DCA periphery was never in a review's scope. The simulation found that a slice
///         could be sandwiched: v1 bounded slippage only against a Lens quote taken inside the
///         slice's own transaction, which follows whatever ran before it in the block. On a
///         live-sized pool a single front-run took 4,878 bps of a slice. v2 checks the mid
///         against the price the block opened at. This suite runs on a pool seeded like the live
///         one (3,000,000 : 1,000) with the hook configuration the deploy script uses.
contract PoincareDCAV2Test is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoolKey key;
    PoincareHook hook;
    PoincareLens lens;
    PoincareDCA dca;

    address user = makeAddr("user");
    address keeper = makeAddr("keeper");
    address attacker = makeAddr("attacker");

    uint256 constant WAD = 1e18;
    uint32 constant H = 3600;
    uint256 constant DEADLINE = type(uint256).max;
    uint256 constant MIN0 = 1e18; // 1 token0 (USDC-like)
    uint256 constant MIN1 = 5e14; // 0.0005 token1 (WETH-like)

    function setUp() public {
        vm.warp(1_700_000_000);
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
        hook = deployPoincare(new DeployPoincareUnichain().exposedConfig(), 0x4444, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(3_000_000e18, 1_000e18, 0, 0, DEADLINE, -887220, 887220, bytes32(0))
        );
        lens = new PoincareLens(hook);
        dca = new PoincareDCA(lens, swapRouter, address(this), MIN0, MIN1);
        dca.setKeeper(keeper, true);

        address[2] memory who = [user, attacker];
        for (uint256 i; i < 2; i++) {
            _t0().transfer(who[i], 1_000_000e18);
            _t1().transfer(who[i], 300e18);
            vm.startPrank(who[i]);
            _t0().approve(address(dca), type(uint256).max);
            _t1().approve(address(dca), type(uint256).max);
            _t0().approve(address(swapRouter), type(uint256).max);
            _t1().approve(address(swapRouter), type(uint256).max);
            vm.stopPrank();
        }
        vm.roll(block.number + 1);
    }

    function _t0() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c0));
    }

    function _t1() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c1));
    }

    /// @dev An order selling `amountIn` token0 for token1 in `slices` hourly slices.
    function _params(bool zeroForOne, uint128 amountIn, uint32 slices) internal view returns (PoincareDCA.OrderParams memory p) {
        p.zeroForOne = zeroForOne;
        p.amountIn = amountIn;
        p.slices = slices;
        p.interval = H;
        p.deadline = uint64(block.timestamp + uint256(slices - 1) * H + H / 2);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 100;
    }

    function _create(PoincareDCA.OrderParams memory p) internal returns (uint256 id) {
        vm.prank(user);
        id = dca.createOrder(p);
    }

    function _swap(address who, uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        IERC20Minimal outT = zeroForOne ? _t1() : _t0();
        uint256 b = outT.balanceOf(who);
        vm.prank(who);
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, key, "", who, DEADLINE);
        out = outT.balanceOf(who) - b;
    }

    function _status(uint256 id) internal view returns (PoincareDCA.Status) {
        return dca.canExecute(id).status;
    }

    // ------------------------------------------------------------------ the sandwich guard

    function test_statusCodeIsAppended() public pure {
        // The SDK and app map statuses by number: the new one goes at the end.
        assertEq(uint8(PoincareDCA.Status.Paused), 10);
        assertEq(uint8(PoincareDCA.Status.PriceMoved), 11);
    }

    /// @dev The simulated attack: dump token0 in front of a token0-selling slice. v1 filled it at
    ///      the dumped price; v2 refuses, and the keeper's call reverts with the reason.
    function test_frontRunInTheSameBlockBlocksTheSlice() public {
        uint256 id = _create(_params(true, 100_000e18, 10)); // 10,000 token0 a slice
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));

        _swap(attacker, 60_000e18, true); // ~4% down on a 3M reserve
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.PriceMoved), "front-run detected");
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.NotExecutable.selector, PoincareDCA.Status.PriceMoved));
        dca.executeSlice(id);
    }

    /// @dev A move in the order's favour never blocks it, and neither does one inside tolerance.
    function test_favourableOrSmallMovesDoNotBlock() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        _swap(attacker, 20e18, false); // buys token0: the mid rises, good for a token0 seller
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready), "favourable move");

        vm.roll(block.number + 1);
        _swap(attacker, 6_000e18, true); // ~0.4% down: inside the order's 1%
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready), "inside tolerance");
        vm.prank(keeper);
        dca.executeSlice(id);
    }

    /// @dev The other side: a token1-selling slice is protected against a pushed-up mid.
    function test_guardWorksForOneForZero() public {
        uint256 id = _create(_params(false, 30e18, 10));
        _swap(attacker, 20e18, false); // ~4% up
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.PriceMoved));
    }

    function test_maxSlippage10000DisablesTheGuard() public {
        PoincareDCA.OrderParams memory p = _params(true, 100_000e18, 10);
        p.maxSlippageBps = 10_000;
        uint256 id = _create(p);
        _swap(attacker, 60_000e18, true);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready), "no bound asked for, none applied");
    }

    /// @dev The guard checks moves inside the block only. A move held across the block boundary
    ///      becomes the new opening price (that is the keeper's off-chain guard's and the limit
    ///      price's job, and the attacker carries it through other traders' arbitrage).
    function test_previousBlockMoveIsTheNewOpeningPrice() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        _swap(attacker, 60_000e18, true);
        vm.roll(block.number + 1);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));
    }

    /// @dev What the keeper sends: the minOut it read before the push. The fill then reverts, and an
    ///      undisturbed one goes through. A caller's floor only ever tightens the order's own.
    function test_executeSliceMin_refusesAPushFromAnEarlierBlock() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        uint256 minOut = dca.canExecute(id).minOut;
        uint256 s = vm.snapshotState();
        _swap(attacker, 60_000e18, true);
        vm.roll(block.number + 1);
        vm.startPrank(keeper);
        vm.expectRevert();
        dca.executeSliceMin(id, minOut);
        dca.executeSlice(id); // without the floor it fills at the pushed price
        vm.revertToState(s);
        assertGe(dca.executeSliceMin(id, minOut), minOut);
        vm.stopPrank();
    }

    function test_executeSliceMin_keepsTheOrdersOwnRules() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        vm.prank(attacker);
        vm.expectRevert(PoincareDCA.NotAuthorized.selector);
        dca.executeSliceMin(id, 0);
        _swap(attacker, 60_000e18, true); // same block: the order's own guard, whatever the caller passes
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.NotExecutable.selector, PoincareDCA.Status.PriceMoved));
        dca.executeSliceMin(id, 0);
    }

    /// @dev What an attacker can still take: push the mid just inside the 1% tolerance, let the
    ///      slice fill, unwind. The slice still gets at least ~98% of what it would have got at
    ///      the opening price (v1: about 51% in the simulation).
    function test_sandwichInsideToleranceIsBounded() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        uint256 atOpen = lens.quoteExactInput(true, 10_000e18);

        // the largest same-block push that still passes the guard
        uint256 lo;
        uint256 hi = 60_000e18;
        for (uint256 i; i < 40; i++) {
            uint256 mid = (lo + hi) / 2;
            uint256 s = vm.snapshotState();
            _swap(attacker, mid, true);
            bool ok = _status(id) == PoincareDCA.Status.Ready;
            vm.revertToState(s);
            if (ok) lo = mid;
            else hi = mid;
        }
        _swap(attacker, lo, true);
        uint256 b = _t1().balanceOf(user);
        vm.prank(keeper);
        dca.executeSlice(id);
        uint256 got = _t1().balanceOf(user) - b;
        assertGe(got * 10_000, atOpen * 9_800, "within ~2% of the opening-price fill");
        emit log_named_uint("slice fill vs opening quote (bps)", got * 10_000 / atOpen);
    }

    // ------------------------------------------------------------------ minimum slice

    function test_minSlice_enforcedOnCreate() public {
        PoincareDCA.OrderParams memory p = _params(true, uint128(MIN0 * 10 - 1), 10);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "slice size"));
        dca.createOrder(p);

        p.amountIn = uint128(MIN0 * 10);
        _create(p); // exactly the minimum is fine

        PoincareDCA.OrderParams memory q = _params(false, uint128(MIN1 * 4 - 1), 4);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "slice size"));
        dca.createOrder(q);
    }

    function test_minSlice_enforcedOnEdit() public {
        uint256 id = _create(_params(true, uint128(MIN0 * 10), 10));
        PoincareDCA.EditParams memory e;
        e.slices = 11; // remaining / 11 < MIN0
        e.interval = H;
        e.deadline = uint64(block.timestamp + 11 * H);
        e.maxSpreadBps = 10_000;
        e.maxSlippageBps = 100;
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "slice size"));
        dca.editOrder(id, e);
    }

    // ------------------------------------------------------------------ limit price cap

    function test_minPrice_cappedAt128Bits() public {
        PoincareDCA.OrderParams memory p = _params(true, 100_000e18, 10);
        p.minPriceWad = uint256(type(uint128).max) + 1;
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "minPrice"));
        dca.createOrder(p);

        // the largest allowed limit no longer overflows the view: the order just waits
        p.minPriceWad = type(uint128).max;
        uint256 id = _create(p);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.BelowLimit));

        PoincareDCA.EditParams memory e;
        e.slices = 5;
        e.interval = H;
        e.deadline = uint64(block.timestamp + 5 * H);
        e.maxSpreadBps = 10_000;
        e.maxSlippageBps = 100;
        e.minPriceWad = uint256(type(uint128).max) + 1;
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "minPrice"));
        dca.editOrder(id, e);
    }

    // ------------------------------------------------------------------ edit spacing

    function test_editOfUnfilledOrderIsNotSpaced() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        PoincareDCA.EditParams memory e;
        e.slices = 5;
        e.interval = H;
        e.deadline = uint64(block.timestamp + 5 * H);
        e.maxSpreadBps = 10_000;
        e.maxSlippageBps = 100;
        vm.prank(user);
        dca.editOrder(id, e);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready), "nothing filled yet: nothing to space from");
        assertEq(dca.lastFillAt(id), 0);
    }

    function test_editAfterFillWaitsMinInterval() public {
        uint256 id = _create(_params(true, 100_000e18, 10));
        vm.prank(keeper);
        dca.executeSlice(id);
        assertEq(dca.lastFillAt(id), block.timestamp, "fill time recorded");

        PoincareDCA.EditParams memory e;
        e.slices = 3;
        e.interval = H;
        e.deadline = uint64(block.timestamp + 3 * H);
        e.maxSpreadBps = 10_000;
        e.maxSlippageBps = 100;
        vm.prank(user);
        dca.editOrder(id, e);

        vm.warp(block.timestamp + 59);
        vm.roll(block.number + 1);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.WaitingForSlot), "no second fill inside the minute");
        vm.warp(block.timestamp + 1);
        assertEq(uint8(_status(id)), uint8(PoincareDCA.Status.Ready));
    }
}
