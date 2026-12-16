// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {PoincareHook, PoincareConfig} from "../src/PoincareHook.sol";
import {PoincareLens} from "../src/PoincareLens.sol";
import {AsymmetricCurve} from "../src/libraries/AsymmetricCurve.sol";
import {DeployPoincareUnichain} from "../script/DeployPoincareUnichain.s.sol";
import {PoincareTestBase} from "./utils/PoincareTestBase.sol";

/// @title V3RevenueAndPauseTest: protocol revenue split and emergency lock
/// @notice Runs on the configuration the deploy script ships. Pins that the split never
///         changes what a trader pays, books exactly the capped share of fee and spread, can
///         be collected by anyone to the owner's recipient only, and that the lock stops
///         swaps and deposits but never withdrawals or collection.
contract V3RevenueAndPauseTest is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoincareHook hook;
    PoolKey key;
    PoincareLens lens;
    PoincareConfig cfg;

    address treasury = makeAddr("treasury");
    address guardian = makeAddr("guardian");
    address stranger = makeAddr("stranger");

    uint16 constant MAX = 2_500;
    uint256 constant SEED = 1_000e18;

    function setUp() public {
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
        cfg = new DeployPoincareUnichain().exposedConfig();
        (hook, key) = _pool(0x7100);
        lens = new PoincareLens(hook);
        hook.setProtocolRecipient(treasury);
        hook.setGuardian(guardian);
    }

    // ------------------------------------------------------------------ helpers

    function _pool(uint16 ns) internal returns (PoincareHook h, PoolKey memory k) {
        h = deployPoincare(cfg, ns, c0, c1);
        k = initPoincarePool(h, c0, c1);
        _token(c0).approve(address(h), type(uint256).max);
        _token(c1).approve(address(h), type(uint256).max);
        h.addLiquidity(_add(SEED, SEED));
    }

    function _token(Currency c) internal pure returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c));
    }

    function _add(uint256 a0, uint256 a1) internal pure returns (BaseCustomAccounting.AddLiquidityParams memory) {
        return BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, type(uint256).max, -887220, 887220, bytes32(0));
    }

    function _swap(PoolKey memory k, uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        IERC20Minimal outT = _token(zeroForOne ? k.currency1 : k.currency0);
        uint256 b = outT.balanceOf(address(this));
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, k, "", address(this), type(uint256).max);
        out = outT.balanceOf(address(this)) - b;
    }

    /// @dev The same up-trend on `a` and, if it is another pool, `b`, so buying token0 pays
    ///      the spread on both.
    function _upTrend(PoolKey memory a, PoolKey memory b) internal {
        for (uint256 i; i < 8; i++) {
            vm.roll(block.number + 1);
            _swap(a, 25e17, false);
            if (address(b.hooks) != address(a.hooks)) _swap(b, 25e17, false);
        }
        vm.roll(block.number + 1);
    }

    function _wrappedSwapRevert(string memory reason) internal view returns (bytes memory) {
        return wrappedSwapRevert(address(hook), reason);
    }

    // ------------------------------------------------------------------ revenue

    function test_revenue_offByDefault() public {
        _upTrend(key, key);
        _swap(key, 1e18, false);
        (uint256 p0, uint256 p1) = hook.protocolRevenue();
        assertEq(p0 + p1, 0, "no shares, no revenue");
    }

    /// @notice One with-trend swap books exactly floor(share * fee) of the input token and
    ///         floor(share * spread) of the output token, and pays the Lens quote to the wei.
    function test_revenue_bookedExactly() public {
        hook.setProtocolShares(MAX, MAX);
        _upTrend(key, key);

        (uint256 spread, uint256 fee) = hook.previewSpread(false);
        assertGt(spread, 0, "with-trend side pays a spread");
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        (uint256 wantOut, uint256 feeAmt, uint256 spreadAmt) =
            AsymmetricCurve.swapExactInPriced(r0, r1, a, b, 5e18, false, spread, fee);
        uint256 quoted = lens.quoteExactInput(false, 5e18);
        (uint256 p0, uint256 p1) = hook.protocolRevenue();

        assertEq(_swap(key, 5e18, false), wantOut, "trader gets the priced output");
        assertEq(wantOut, quoted, "Lens quote == execution");
        (uint256 q0, uint256 q1) = hook.protocolRevenue();
        assertEq(q1 - p1, feeAmt * MAX / 10_000, "fee share, input token");
        assertEq(q0 - p0, spreadAmt * MAX / 10_000, "spread share, output token");
    }

    /// @notice Audit round 2: with a deep virtual base the spread is measured on the virtual curve
    ///         and can exceed what the real reserve keeps. The protocol's share is then taken of
    ///         what the reserve kept, so it never takes more than 25% of the real remainder.
    function test_revenue_deepBaseCutNeverExceedsShareOfRealRemainder() public {
        PoincareConfig memory deep = cfg;
        deep.alphaWad = 100e18;
        // thresholds small enough that the small moves of a 100x-deep pool arm the spread
        (deep.k, deep.h, deep.sMax) = (0, 1e12, 2e12);
        PoincareHook h = deployPoincare(deep, 0x7181, c0, c1);
        PoolKey memory k = initPoincarePool(h, c0, c1);
        _token(c0).approve(address(h), type(uint256).max);
        _token(c1).approve(address(h), type(uint256).max);
        h.addLiquidity(_add(SEED, SEED));
        h.setProtocolShares(MAX, 0);
        for (uint256 i; i < 3; i++) {
            vm.roll(block.number + 1);
            _swap(k, 1e18, false); // buying token0 pushes the price up
        }
        vm.roll(block.number + 1);

        (uint256 spread,) = h.previewSpread(false);
        assertGt(spread, 0, "buyers of token0 pay a spread");
        (uint256 r0,) = h.reserves();
        bool straddled;
        for (uint256 amountIn = r0 * 9 / 10; amountIn < r0 * 13 / 10; amountIn += r0 / 1000) {
            uint256 out;
            uint256 spreadAmt;
            try this.priceBuy(h, amountIn) returns (uint256 o, uint256 sa) {
                (out, spreadAmt) = (o, sa);
            } catch {
                break; // the output would reach the real reserve
            }
            if (out + spreadAmt < r0) continue;
            straddled = true; // the virtual spread reaches past the real reserve
            _assertCutWithinShare(h, k, amountIn, r0 - out);
        }
        assertTrue(straddled, "the scan reached the deep-base region");
    }

    /// @dev What buying token0 with `amountIn` pays out and withholds as spread, this block.
    function priceBuy(PoincareHook h, uint256 amountIn) external view returns (uint256 out, uint256 spreadAmt) {
        (uint256 spread, uint256 fee) = h.previewSpread(false);
        (uint256 r0, uint256 r1) = h.reserves();
        (uint256 a, uint256 b) = h.baseOffsets();
        (out,, spreadAmt) = AsymmetricCurve.swapExactInPriced(r0, r1, a, b, amountIn, false, spread, fee);
    }

    function _assertCutWithinShare(PoincareHook h, PoolKey memory k, uint256 amountIn, uint256 kept) internal {
        uint256 snap = vm.snapshotState();
        (uint256 p0,) = h.protocolRevenue();
        _swap(k, amountIn, false);
        (uint256 q0,) = h.protocolRevenue();
        assertLe((q0 - p0) * 10_000, kept * MAX, "cut within 25% of what the reserve kept");
        vm.revertToState(snap);
    }

    /// @notice Two pools with identical history: switching revenue on changes nothing a trader
    ///         receives, and the LP reserves differ from the baseline by exactly the protocol's cut.
    function testFuzz_revenue_traderPaysTheSame(uint256 amountIn, bool zeroForOne, uint16 spreadBps, uint16 feeBps)
        public
    {
        amountIn = bound(amountIn, 1e12, 50e18);
        spreadBps = uint16(bound(spreadBps, 0, MAX));
        feeBps = uint16(bound(feeBps, 0, MAX));
        (PoincareHook base, PoolKey memory baseKey) = _pool(0x7200);
        _upTrend(key, baseKey);
        hook.setProtocolShares(spreadBps, feeBps);

        assertEq(_swap(key, amountIn, zeroForOne), _swap(baseKey, amountIn, zeroForOne), "same output");
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 s0, uint256 s1) = base.reserves();
        (uint256 p0, uint256 p1) = hook.protocolRevenue();
        assertEq(r0 + p0, s0, "token0: LP reserve + protocol == baseline reserve");
        assertEq(r1 + p1, s1, "token1: LP reserve + protocol == baseline reserve");
        assertEq(lens.quoteExactInput(!zeroForOne, 1e15), _swap(key, 1e15, !zeroForOne), "Lens still exact");
    }

    function test_collect_paysRecipient_lpsUntouched() public {
        hook.setProtocolShares(MAX, MAX);
        _upTrend(key, key);
        _swap(key, 5e18, false);
        (uint256 p0, uint256 p1) = hook.protocolRevenue();
        assertGt(p0, 0, "spread share accrued");
        assertGt(p1, 0, "fee share accrued");
        (uint256 r0, uint256 r1) = hook.reserves();

        vm.prank(stranger);
        hook.collectProtocolRevenue();

        assertEq(_token(c0).balanceOf(treasury), p0, "token0 to treasury");
        assertEq(_token(c1).balanceOf(treasury), p1, "token1 to treasury");
        (uint256 n0, uint256 n1) = hook.reserves();
        assertEq(n0, r0, "LP reserve0 unchanged");
        assertEq(n1, r1, "LP reserve1 unchanged");
        (uint256 c0Claims, uint256 c1Claims) = hook.claimReserves();
        assertEq(c0Claims, n0, "claims back exactly the LP reserves");
        assertEq(c1Claims, n1, "claims back exactly the LP reserves");
    }

    function test_collect_needsRecipient() public {
        (PoincareHook fresh,) = _pool(0x7300);
        vm.expectRevert(bytes("no recipient"));
        fresh.collectProtocolRevenue();
    }

    function test_admin_capsAndAccess() public {
        vm.expectRevert(bytes("share cap"));
        hook.setProtocolShares(MAX + 1, 0);
        vm.expectRevert(bytes("share cap"));
        hook.setProtocolShares(0, MAX + 1);
        vm.expectRevert(bytes("zero recipient"));
        hook.setProtocolRecipient(address(0));
        vm.expectRevert(bytes("renounce disabled"));
        hook.renounceOwnership();

        bytes memory notOwner = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger);
        vm.startPrank(stranger);
        vm.expectRevert(notOwner);
        hook.setProtocolShares(1, 1);
        vm.expectRevert(notOwner);
        hook.setProtocolRecipient(stranger);
        vm.expectRevert(notOwner);
        hook.setGuardian(stranger);
        vm.stopPrank();

        hook.transferOwnership(stranger);
        assertEq(hook.owner(), address(this), "two-step: nothing moves until accepted");
        vm.prank(stranger);
        hook.acceptOwnership();
        assertEq(hook.owner(), stranger, "accepted");
    }

    // ------------------------------------------------------------------ emergency lock

    function test_lock_stopsSwapsAndDeposits_keepsExits() public {
        hook.setProtocolShares(MAX, MAX);
        _upTrend(key, key);
        _swap(key, 5e18, false);
        vm.roll(block.number + cfg.lpLockBlocks);

        vm.prank(guardian);
        hook.setPaused(true);

        vm.expectRevert(_wrappedSwapRevert("paused"));
        swapRouter.swapExactTokensForTokens(1e18, 0, true, key, "", address(this), type(uint256).max);
        vm.expectRevert(bytes("paused"));
        hook.addLiquidity(_add(1e18, 1e18));

        uint256 shares = hook.balanceOf(address(this));
        hook.removeLiquidity(
            BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, type(uint256).max, -887220, 887220, bytes32(0))
        );
        assertEq(hook.balanceOf(address(this)), 0, "LP fully out while paused");
        hook.collectProtocolRevenue();
        assertGt(_token(c1).balanceOf(treasury), 0, "revenue collectable while paused");

        hook.setPaused(false); // owner may unpause too
        hook.addLiquidity(_add(1e18, 1e18));
        assertGt(_swap(key, 1e15, true), 0, "trading resumes");
    }

    function test_lock_pauserOnly() public {
        vm.prank(stranger);
        vm.expectRevert(bytes("not pauser"));
        hook.setPaused(true);
    }

    /// @notice Audit round 2: the guardian stops at once but cannot resume, so it can never
    ///         reopen a stale pool and trade first in the same transaction.
    function test_lock_guardianCannotResume() public {
        vm.startPrank(guardian);
        hook.setPaused(true);
        vm.expectRevert(bytes("not pauser"));
        hook.setPaused(false);
        vm.stopPrank();
        hook.setPaused(false);
        assertFalse(hook.paused(), "the owner resumes");
    }
}

/// @dev How the PoolManager wraps a `require` failing in the hook's beforeSwap.
function wrappedSwapRevert(address hook, string memory reason) pure returns (bytes memory) {
    return abi.encodeWithSelector(
        CustomRevert.WrappedError.selector,
        hook,
        IHooks.beforeSwap.selector,
        abi.encodeWithSignature("Error(string)", reason),
        abi.encodeWithSelector(Hooks.HookCallFailed.selector)
    );
}

/// @title V3NativeCollectTest: Olympix M-1, for revenue payouts
/// @notice The PoolManager stays unlocked while a native-ETH revenue payout runs, so the
///         recipient could call `swap` from `receive`. The liquidity lock must refuse it.
contract V3NativeCollectTest is PoincareTestBase {
    function test_collect_reentrantSwapIsBlocked() public {
        deployArtifactsAndLabel();
        MockERC20 token = deployToken();
        Currency native = CurrencyLibrary.ADDRESS_ZERO;
        PoincareHook hook = deployPoincare(defaultConfig(), 0x7400, native, Currency.wrap(address(token)));
        PoolKey memory key = initPoincarePool(hook, native, Currency.wrap(address(token)));
        token.approve(address(hook), type(uint256).max);
        hook.addLiquidity{value: 10 ether}(
            BaseCustomAccounting.AddLiquidityParams(10 ether, 10 ether, 0, 0, type(uint256).max, -887220, 887220, 0)
        );
        ReentrantRecipient recipient = new ReentrantRecipient(poolManager, key);
        hook.setProtocolRecipient(address(recipient));
        hook.setProtocolShares(2_500, 0);

        // Buying ETH into an up-trend pays the spread in ETH, so revenue accrues in native.
        for (uint256 i; i < 9; i++) {
            vm.roll(block.number + 1);
            swapRouter.swapExactTokensForTokens(1e18, 0, false, key, "", address(this), type(uint256).max);
        }
        (uint256 owed,) = hook.protocolRevenue();
        assertGt(owed, 0, "native revenue accrued");

        hook.collectProtocolRevenue();
        assertEq(address(recipient).balance, owed, "paid in full");
        assertEq(recipient.reentryError(), wrappedSwapRevert(address(hook), "reentrant swap"), "reentry refused");
    }

    receive() external payable {}
}

/// @notice Revenue recipient that tries to swap from inside its native-ETH payout.
contract ReentrantRecipient {
    IPoolManager internal immutable pm;
    PoolKey internal key;
    bytes public reentryError;

    constructor(IPoolManager pm_, PoolKey memory key_) {
        pm = pm_;
        key = key_;
    }

    receive() external payable {
        SwapParams memory p = SwapParams(false, -1e15, TickMath.MAX_SQRT_PRICE - 1);
        try pm.swap(key, p, "") {}
        catch (bytes memory e) {
            reentryError = e;
        }
    }
}
