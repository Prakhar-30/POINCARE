// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {V4RouterDeployer} from "hookmate/artifacts/V4Router.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {PoincareRouter} from "../../src/periphery/PoincareRouter.sol";
import {AttackBase} from "../attack/AttackBase.sol";

/// @dev Receives native ETH output and tries to re-enter the router from `receive`.
contract ReenteringReceiver {
    PoincareRouter immutable router;
    PoolKey key;
    bool public reentered;
    bool public reentrySucceeded;

    constructor(PoincareRouter r, PoolKey memory k) {
        router = r;
        key = k;
    }

    receive() external payable {
        if (reentered) return;
        reentered = true;
        try router.swapExactTokensForTokens{value: 1}(1, 0, true, key, "", address(this), type(uint256).max) {
            reentrySucceeded = true;
        } catch {}
    }
}

/// @dev Accepts no ETH: a refund to it fails.
contract NoEthPayer {
    function swap(PoincareRouter r, PoolKey memory k, uint256 amt, uint256 value) external payable {
        r.swapExactTokensForTokens{value: value}(amt, 0, true, k, "", address(this), type(uint256).max);
    }
}

/// @dev Leaves a token synced but not settled in the PoolManager, then swaps native ETH.
contract SyncThenSwap {
    function swap(PoincareRouter r, PoolKey memory k, Currency synced) external payable {
        r.poolManager().sync(synced);
        r.swapExactTokensForTokens{value: msg.value}(msg.value, 0, true, k, "", msg.sender, type(uint256).max);
    }
}

/// @title PoincareRouter: the minimal single-pool router that replaces hookmate's V4Router
///        (finding F-2) for the app, SDK and PoincareDCA.
contract PoincareRouterTest is AttackBase {
    using CurrencyLibrary for Currency;

    PoincareRouter router;
    address victim = makeAddr("victim");
    address payee = makeAddr("payee");

    // native-ETH pool (currency0 = ETH)
    Currency constant NATIVE = CurrencyLibrary.ADDRESS_ZERO;
    MockERC20 ntok;
    PoolKey nkey;

    function setUp() public {
        _baseSetUp();
        _deploy(prodConfig(), 3_000_000e18, 1_000e18, 0x9006);
        router = new PoincareRouter(poolManager);

        // user and attacker trade through the new router with exact approvals per test;
        // the victim keeps an UNLIMITED allowance on it (the worst case F-2 exploits)
        _t0().mint(victim, 1_000_000e18);
        _t1().mint(victim, 1_000e18);
        vm.startPrank(victim);
        _t0().approve(address(router), type(uint256).max);
        _t1().approve(address(router), type(uint256).max);
        vm.stopPrank();

        // native pool: 10 ETH : 10 TOKEN
        ntok = deployToken();
        PoincareHook nhook = deployPoincare(defaultConfig(), 0x4444, NATIVE, Currency.wrap(address(ntok)));
        nkey = initPoincarePool(nhook, NATIVE, Currency.wrap(address(ntok)));
        ntok.approve(address(nhook), type(uint256).max);
        vm.deal(address(this), 100 ether);
        nhook.addLiquidity{value: 10 ether}(
            BaseCustomAccounting.AddLiquidityParams(10 ether, 10 ether, 0, 0, DEADLINE, LO, HI, bytes32(0))
        );
        ntok.transfer(user, 1_000 ether);
        vm.deal(user, 100 ether);
        _next(20, 2);
    }

    receive() external payable {}

    // ------------------------------------------------------------------ helpers

    function _assertRouterEmpty() internal view {
        assertEq(_t0().balanceOf(address(router)), 0, "router holds token0");
        assertEq(_t1().balanceOf(address(router)), 0, "router holds token1");
        assertEq(ntok.balanceOf(address(router)), 0, "router holds ntok");
        assertEq(address(router).balance, 0, "router holds ETH");
        assertEq(poolManager.balanceOf(address(router), c0.toId()), 0, "router holds 6909 c0");
        assertEq(poolManager.balanceOf(address(router), c1.toId()), 0, "router holds 6909 c1");
        assertEq(poolManager.balanceOf(address(router), NATIVE.toId()), 0, "router holds 6909 ETH");
    }

    function _tok(bool zeroForOne) internal view returns (MockERC20 tIn, MockERC20 tOut) {
        (tIn, tOut) = zeroForOne ? (_t0(), _t1()) : (_t1(), _t0());
    }

    /// @dev What hookmate's router pays out / charges for the same swap in the same state.
    function _hookmateExactIn(uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        uint256 snap = vm.snapshotState();
        out = _swapIn(user, amountIn, zeroForOne);
        vm.revertToState(snap);
    }

    function _hookmateExactOut(uint256 amountOut, bool zeroForOne) internal returns (uint256 paid) {
        uint256 snap = vm.snapshotState();
        (MockERC20 tIn,) = _tok(zeroForOne);
        uint256 b = tIn.balanceOf(user);
        vm.prank(user);
        swapRouter.swapTokensForExactTokens(amountOut, type(uint256).max, zeroForOne, key, "", user, DEADLINE);
        paid = b - tIn.balanceOf(user);
        vm.revertToState(snap);
    }

    // ------------------------------------------------------------------ interface

    /// @dev Same selectors as IUniswapV4Router04, so PoincareDCA, the SDK and the app call it unchanged.
    function test_selectorsMatchRouter04() public pure {
        assertEq(
            PoincareRouter.swapExactTokensForTokens.selector,
            bytes4(keccak256("swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)"))
        );
        assertEq(
            PoincareRouter.swapTokensForExactTokens.selector,
            bytes4(keccak256("swapTokensForExactTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)"))
        );
        // and hookmate's router bytecode (the one the app and DCA used) dispatches both: its
        // init code holds `PUSH4 <selector>` for each
        bytes memory code = V4RouterDeployer.initcode();
        assertTrue(_hasPush4(code, PoincareRouter.swapExactTokensForTokens.selector), "exact-in selector");
        assertTrue(_hasPush4(code, PoincareRouter.swapTokensForExactTokens.selector), "exact-out selector");
    }

    function _hasPush4(bytes memory code, bytes4 sel) internal pure returns (bool) {
        for (uint256 i; i + 4 < code.length; i++) {
            if (
                code[i] == 0x63 && code[i + 1] == sel[0] && code[i + 2] == sel[1] && code[i + 3] == sel[2]
                    && code[i + 4] == sel[3]
            ) return true;
        }
        return false;
    }

    // ------------------------------------------------------------------ exact input

    function _exactIn(bool zeroForOne) internal {
        uint256 amt = zeroForOne ? 30_000e18 : 10e18;
        uint256 expected = _hookmateExactIn(amt, zeroForOne);
        (MockERC20 tIn, MockERC20 tOut) = _tok(zeroForOne);
        vm.prank(user);
        tIn.approve(address(router), amt);
        uint256 in0 = tIn.balanceOf(user);
        uint256 out0 = tOut.balanceOf(payee);
        vm.prank(user);
        BalanceDelta d = router.swapExactTokensForTokens(amt, expected, zeroForOne, key, "", payee, block.timestamp);
        assertEq(in0 - tIn.balanceOf(user), amt, "paid exactly amountIn");
        assertEq(tOut.balanceOf(payee) - out0, expected, "same output as the v4 router");
        assertEq(tIn.allowance(user, address(router)), 0, "exact approval used up");
        int128 dIn = zeroForOne ? d.amount0() : d.amount1();
        int128 dOut = zeroForOne ? d.amount1() : d.amount0();
        assertEq(int256(dIn), -int256(amt));
        assertEq(int256(dOut), int256(expected));
        _assertRouterEmpty();
    }

    function test_exactIn_zeroForOne() public {
        _exactIn(true);
    }

    function test_exactIn_oneForZero() public {
        _exactIn(false);
    }

    // ------------------------------------------------------------------ exact output

    function _exactOut(bool zeroForOne) internal {
        uint256 want = zeroForOne ? 5e18 : 10_000e18;
        uint256 cost = _hookmateExactOut(want, zeroForOne);
        (MockERC20 tIn, MockERC20 tOut) = _tok(zeroForOne);
        uint256 maxIn = cost + cost / 10;
        vm.prank(user);
        tIn.approve(address(router), maxIn);
        uint256 in0 = tIn.balanceOf(user);
        uint256 out0 = tOut.balanceOf(payee);
        vm.prank(user);
        router.swapTokensForExactTokens(want, maxIn, zeroForOne, key, "", payee, block.timestamp);
        assertEq(tOut.balanceOf(payee) - out0, want, "received exactly amountOut");
        assertEq(in0 - tIn.balanceOf(user), cost, "paid what the v4 router charges");
        assertEq(tIn.allowance(user, address(router)), maxIn - cost, "only the cost was pulled");
        _assertRouterEmpty();
    }

    function test_exactOut_zeroForOne() public {
        _exactOut(true);
    }

    function test_exactOut_oneForZero() public {
        _exactOut(false);
    }

    // ------------------------------------------------------------------ bounds

    function test_deadline_equalPasses_pastReverts() public {
        vm.prank(user);
        _t0().approve(address(router), 2e18);
        vm.prank(user);
        router.swapExactTokensForTokens(1e18, 0, true, key, "", user, block.timestamp); // == now: ok
        uint256 dl = block.timestamp - 1;
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareRouter.DeadlinePassed.selector, dl));
        router.swapExactTokensForTokens(1e18, 0, true, key, "", user, dl);
    }

    function test_slippage_exactInFloor() public {
        uint256 amt = 30_000e18;
        uint256 expected = _hookmateExactIn(amt, true);
        vm.prank(user);
        _t0().approve(address(router), amt);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareRouter.TooLittleReceived.selector, expected + 1, expected));
        router.swapExactTokensForTokens(amt, expected + 1, true, key, "", user, DEADLINE);
    }

    function test_slippage_exactOutCeiling() public {
        uint256 want = 5e18;
        uint256 cost = _hookmateExactOut(want, true);
        vm.prank(user);
        _t0().approve(address(router), type(uint256).max);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareRouter.TooMuchRequested.selector, cost - 1, cost));
        router.swapTokensForExactTokens(want, cost - 1, true, key, "", user, DEADLINE);
        // and exactly `cost` passes
        vm.prank(user);
        router.swapTokensForExactTokens(want, cost, true, key, "", user, DEADLINE);
        vm.prank(user);
        _t0().approve(address(router), 0);
    }

    function test_rejectsZeroAmountAndBadReceiver() public {
        vm.startPrank(user);
        _t0().approve(address(router), 1e18);
        vm.expectRevert(PoincareRouter.InvalidAmount.selector);
        router.swapExactTokensForTokens(0, 0, true, key, "", user, DEADLINE);
        vm.expectRevert(PoincareRouter.InvalidAmount.selector);
        router.swapTokensForExactTokens(uint256(type(int256).max) + 1, type(uint256).max, true, key, "", user, DEADLINE);
        vm.expectRevert(PoincareRouter.InvalidReceiver.selector);
        router.swapExactTokensForTokens(1e18, 0, true, key, "", address(0), DEADLINE);
        vm.expectRevert(PoincareRouter.InvalidReceiver.selector);
        router.swapExactTokensForTokens(1e18, 0, true, key, "", address(router), DEADLINE);
        vm.stopPrank();
    }

    /// @dev ERC-20 input with ETH attached reverts, so no ETH can be stranded in the router.
    function test_rejectsValueOnErc20Input() public {
        vm.deal(user, 1 ether);
        vm.startPrank(user);
        _t0().approve(address(router), 1e18);
        vm.expectRevert(PoincareRouter.UnexpectedValue.selector);
        router.swapExactTokensForTokens{value: 1}(1e18, 0, true, key, "", user, DEADLINE);
        vm.stopPrank();
    }

    /// @dev The router has no receive/fallback: plain ETH transfers and unknown selectors revert.
    function test_noReceiveNoFallback() public {
        vm.deal(user, 1 ether);
        vm.prank(user);
        (bool ok,) = address(router).call{value: 1}("");
        assertFalse(ok, "accepted plain ETH");
        vm.prank(user);
        (ok,) = address(router).call(abi.encodeWithSignature("msgSender()"));
        assertFalse(ok, "unknown selector accepted");
    }

    // ------------------------------------------------------------------ native ETH

    function test_native_exactIn_ethIn_refundsExcess() public {
        uint256 e0 = user.balance;
        uint256 t0 = ntok.balanceOf(user);
        vm.prank(user);
        router.swapExactTokensForTokens{value: 1.5 ether}(1 ether, 1, true, nkey, "", user, DEADLINE);
        assertEq(e0 - user.balance, 1 ether, "paid exactly 1 ETH, 0.5 refunded");
        assertGt(ntok.balanceOf(user), t0, "received tokens");
        _assertRouterEmpty();
    }

    function test_native_exactIn_tokenIn_ethOut() public {
        vm.prank(user);
        ntok.approve(address(router), 1 ether);
        uint256 e0 = payee.balance;
        vm.prank(user);
        router.swapExactTokensForTokens(1 ether, 1, false, nkey, "", payee, DEADLINE);
        assertGt(payee.balance, e0, "native ETH delivered to the receiver");
        _assertRouterEmpty();
    }

    function test_native_exactOut_ethIn_refundsUnspent() public {
        uint256 e0 = user.balance;
        uint256 t0 = ntok.balanceOf(payee);
        vm.prank(user);
        router.swapTokensForExactTokens{value: 2 ether}(0.5 ether, 2 ether, true, nkey, "", payee, DEADLINE);
        uint256 spent = e0 - user.balance;
        assertEq(ntok.balanceOf(payee) - t0, 0.5 ether, "exact output");
        assertGt(spent, 0.5 ether, "paid the curve price");
        assertLt(spent, 2 ether, "unspent value refunded");
        _assertRouterEmpty();
    }

    function test_native_exactOut_tokenIn_ethOut() public {
        vm.prank(user);
        ntok.approve(address(router), 10 ether);
        uint256 e0 = payee.balance;
        vm.prank(user);
        router.swapTokensForExactTokens(0.25 ether, 10 ether, false, nkey, "", payee, DEADLINE);
        assertEq(payee.balance - e0, 0.25 ether, "exact native output");
        _assertRouterEmpty();
    }

    /// @dev R-1: a token an earlier step of the same transaction synced and never settled must not
    ///      make the native payment revert (NonzeroNativeValue).
    function test_native_ethIn_afterUnsettledSync() public {
        SyncThenSwap s = new SyncThenSwap();
        uint256 t0 = ntok.balanceOf(user);
        vm.prank(user);
        s.swap{value: 1 ether}(router, nkey, nkey.currency1);
        assertGt(ntok.balanceOf(user), t0, "swap filled");
        _assertRouterEmpty();
    }

    function test_native_insufficientValueReverts() public {
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(PoincareRouter.InsufficientValue.selector, 1 ether, 0.5 ether));
        router.swapExactTokensForTokens{value: 0.5 ether}(1 ether, 0, true, nkey, "", user, DEADLINE);
    }

    function test_native_refundToNonPayableCallerReverts() public {
        NoEthPayer p = new NoEthPayer();
        vm.deal(address(p), 0);
        vm.expectRevert(PoincareRouter.RefundFailed.selector);
        p.swap{value: 2 ether}(router, nkey, 1 ether, 2 ether);
        // exact value: no refund needed, works
        p.swap{value: 1 ether}(router, nkey, 1 ether, 1 ether);
        _assertRouterEmpty();
    }

    // ------------------------------------------------------------------ callback and reentrancy

    /// @dev Anyone calling the callback directly with a payload naming the victim as payer is refused.
    function test_unlockCallbackOnlyPoolManager() public {
        PoincareRouter.CallbackData memory d = PoincareRouter.CallbackData({
            payer: victim,
            receiver: attacker,
            key: key,
            zeroForOne: true,
            exactInput: true,
            amount: 1_000e18,
            limit: 0,
            value: 0,
            hookData: ""
        });
        vm.prank(attacker);
        vm.expectRevert(PoincareRouter.NotPoolManager.selector);
        router.unlockCallback(abi.encode(d));
    }

    /// @dev A native-ETH receiver that re-enters the router mid-swap is refused; the outer swap
    ///      still completes and the router ends empty.
    function test_reentryFromReceiverRefused() public {
        ReenteringReceiver r = new ReenteringReceiver(router, nkey);
        vm.deal(address(r), 1 ether);
        vm.prank(user);
        ntok.approve(address(router), 1 ether);
        vm.prank(user);
        router.swapExactTokensForTokens(1 ether, 1, false, nkey, "", address(r), DEADLINE);
        assertTrue(r.reentered(), "receiver called");
        assertFalse(r.reentrySucceeded(), "re-entry went through");
        _assertRouterEmpty();
    }

    // ------------------------------------------------------------------ F-2: the R6 attack class

    function _victimState() internal view returns (uint256, uint256, uint256, uint256) {
        return (
            _t0().balanceOf(victim),
            _t1().balanceOf(victim),
            _t0().allowance(victim, address(router)),
            _t1().allowance(victim, address(router))
        );
    }

    /// @dev The exact R6 exploit calldata (hookmate's `swap(bytes,uint256)` with a non-canonical
    ///      offset) and its canonical form both revert on PoincareRouter: no such function, no fallback.
    function test_R6_hookmateExploitCalldataReverts() public {
        bytes memory real = abi.encode(uint256(10_000e18), uint256(0), victim, attacker, uint256(1), true, key, bytes(""));
        bytes memory cd = abi.encodePacked(
            bytes4(0xaf2b4aba), uint256(0x40 + 5 * 32), DEADLINE, uint256(0), uint256(0), uint256(0),
            uint256(uint160(attacker)), uint256(0), uint256(real.length), real
        );
        (uint256 a, uint256 b, uint256 c, uint256 d) = _victimState();
        vm.prank(attacker);
        (bool ok,) = address(router).call(cd);
        assertFalse(ok, "exploit calldata accepted");
        vm.prank(attacker);
        (ok,) = address(router).call(abi.encodeWithSelector(bytes4(0xaf2b4aba), real, DEADLINE));
        assertFalse(ok, "canonical swap(bytes) accepted");
        (uint256 a2, uint256 b2, uint256 c2, uint256 d2) = _victimState();
        assertEq(a, a2);
        assertEq(b, b2);
        assertEq(c, c2);
        assertEq(d, d2);
    }

    /// @dev Non-canonical encodings of the router's own functions: `hookData`'s offset word moved
    ///      to point at a block holding the victim's address, the victim's address planted in every
    ///      word. The payer is msg.sender (the attacker, with no allowance), so every variant
    ///      reverts and the victim's balances and allowances are unchanged.
    function test_R6_nonCanonicalOffsetsCannotSpendVictim() public {
        (uint256 a, uint256 b, uint256 c, uint256 d) = _victimState();
        bytes4[2] memory sels = [PoincareRouter.swapExactTokensForTokens.selector, PoincareRouter.swapTokensForExactTokens.selector];
        for (uint256 s; s < 2; s++) {
            for (uint256 off = 0x160; off <= 0x200; off += 0x20) {
                // head: amount, limit, zeroForOne, key(5 words), hookData offset, receiver, deadline
                bytes memory cd = abi.encodePacked(
                    sels[s],
                    abi.encode(s == 0 ? uint256(1_000e18) : uint256(1e18), s == 0 ? uint256(0) : type(uint256).max, true, key),
                    uint256(off), // non-canonical offset of hookData (canonical is 0x160)
                    uint256(uint160(attacker)),
                    DEADLINE
                );
                // tail: decoy words naming the victim, then a zero-length bytes at each candidate offset
                cd = abi.encodePacked(cd, uint256(uint160(victim)), uint256(uint160(victim)), uint256(0), uint256(0), uint256(0), uint256(0));
                vm.prank(attacker);
                (bool ok,) = address(router).call(cd);
                assertFalse(ok, "attacker without allowance swapped");
            }
        }
        (uint256 a2, uint256 b2, uint256 c2, uint256 d2) = _victimState();
        assertEq(a, a2, "victim token0 moved");
        assertEq(b, b2, "victim token1 moved");
        assertEq(c, c2, "victim allowance0 moved");
        assertEq(d, d2, "victim allowance1 moved");
    }

    /// @dev Positive control for the test above: the same non-canonical encoding sent by a payer
    ///      with an allowance decodes and swaps, and it is that payer (msg.sender) who pays.
    function test_R6_nonCanonicalOffsetChargesMsgSender() public {
        vm.prank(attacker);
        _t0().approve(address(router), 1_000e18);
        bytes memory cd = abi.encodePacked(
            PoincareRouter.swapExactTokensForTokens.selector,
            abi.encode(uint256(1_000e18), uint256(0), true, key),
            uint256(0x180), // hookData one word further than canonical
            uint256(uint160(attacker)),
            DEADLINE,
            uint256(uint160(victim)), // skipped decoy word
            uint256(0) // hookData length 0
        );
        (uint256 a,,,) = _victimState();
        uint256 at0 = _t0().balanceOf(attacker);
        vm.prank(attacker);
        (bool ok,) = address(router).call(cd);
        assertTrue(ok, "non-canonical but valid encoding");
        assertEq(at0 - _t0().balanceOf(attacker), 1_000e18, "msg.sender paid");
        (uint256 a2,,,) = _victimState();
        assertEq(a, a2, "victim untouched");
    }

    /// @dev Fuzz: arbitrary calldata from a third party, under either selector (or a random one),
    ///      never moves the victim's funds or allowances, and never leaves funds in the router.
    function testFuzz_R6_arbitraryCalldataNeverSpendsVictim(uint8 which, bytes calldata tail, uint256 w0, uint256 w1) public {
        bytes4 sel = which % 3 == 0
            ? PoincareRouter.swapExactTokensForTokens.selector
            : which % 3 == 1 ? PoincareRouter.swapTokensForExactTokens.selector : bytes4(0xaf2b4aba);
        // a well-formed head (victim planted everywhere it could be read as a payer) + fuzz tail
        // the attacker holds a real allowance too, so some variants do execute (paid by the attacker)
        vm.startPrank(attacker);
        _t0().approve(address(router), 2_000e18);
        _t1().approve(address(router), 2_000e18);
        vm.stopPrank();
        bytes memory cd = abi.encodePacked(
            sel,
            abi.encode(w0 % 500e18, which % 3 == 0 ? (w1 % 4 == 0 ? w1 : 0) : type(uint256).max, which % 2 == 0, key),
            uint256(0x160 + (w1 % 8) * 0x20),
            uint256(uint160(victim)),
            DEADLINE,
            new bytes(256), // zero words: wherever the offset points, `hookData` decodes (length 0)
            tail
        );
        (uint256 a, uint256 b, uint256 c, uint256 d) = _victimState();
        uint256 at0 = _t0().balanceOf(attacker);
        uint256 at1 = _t1().balanceOf(attacker);
        vm.prank(attacker);
        (bool ok,) = address(router).call(cd);
        if (ok) {
            // whatever executed was paid by msg.sender
            assertTrue(_t0().balanceOf(attacker) < at0 || _t1().balanceOf(attacker) < at1, "a swap nobody paid for");
        }
        (uint256 a2, uint256 b2, uint256 c2, uint256 d2) = _victimState();
        // the victim may only RECEIVE (it is named as receiver), never pay
        assertGe(a2, a, "victim token0 spent");
        assertGe(b2, b, "victim token1 spent");
        assertEq(c, c2, "victim allowance0 used");
        assertEq(d, d2, "victim allowance1 used");
        _assertRouterEmpty();
    }

    // ------------------------------------------------------------------ never holds funds

    function testFuzz_routerNeverHoldsFunds(uint256 amt, bool zeroForOne, bool exactIn, bool native, uint256 extraValue) public {
        extraValue = bound(extraValue, 0, 1 ether);
        if (native) {
            if (zeroForOne) {
                // ETH in
                amt = bound(amt, 1e9, 1 ether);
                if (exactIn) {
                    vm.prank(user);
                    router.swapExactTokensForTokens{value: amt + extraValue}(amt, 0, true, nkey, "", payee, DEADLINE);
                } else {
                    vm.prank(user);
                    try router.swapTokensForExactTokens{value: 5 ether}(amt / 2, 5 ether, true, nkey, "", payee, DEADLINE) {} catch {}
                }
            } else {
                amt = bound(amt, 1e9, 1 ether);
                vm.startPrank(user);
                ntok.approve(address(router), 5 ether);
                if (exactIn) router.swapExactTokensForTokens(amt, 0, false, nkey, "", payee, DEADLINE);
                else try router.swapTokensForExactTokens(amt / 2, 5 ether, false, nkey, "", payee, DEADLINE) {} catch {}
                ntok.approve(address(router), 0);
                vm.stopPrank();
            }
        } else {
            (MockERC20 tIn,) = _tok(zeroForOne);
            amt = zeroForOne ? bound(amt, 1e6, 300_000e18) : bound(amt, 1e6, 100e18);
            vm.startPrank(user);
            tIn.approve(address(router), type(uint256).max);
            if (exactIn) {
                router.swapExactTokensForTokens(amt, 0, zeroForOne, key, "", payee, DEADLINE);
            } else {
                uint256 want = zeroForOne ? amt / 3_000 + 1 : amt * 1_000;
                try router.swapTokensForExactTokens(want, type(uint256).max, zeroForOne, key, "", payee, DEADLINE) {} catch {}
            }
            tIn.approve(address(router), 0);
            vm.stopPrank();
        }
        _assertRouterEmpty();
    }

    // ------------------------------------------------------------------ no partial fills

    /// @dev A plain (no-hook) v4 pool with liquidity only in [-60, 60]: a swap larger than the
    ///      range runs to the price limit with part of the specified amount unfilled. The router
    ///      reverts `PartialFill` instead of charging the payer for less than they specified, and
    ///      nothing moves.
    function _thinPlainPool() internal returns (PoolKey memory k) {
        k = PoolKey(c0, c1, 3000, 60, IHooks(address(0)));
        poolManager.initialize(k, 79228162514264337593543950336); // price 1
        PoolModifyLiquidityTest lr = new PoolModifyLiquidityTest(poolManager);
        _t0().mint(address(this), 1_000e18);
        _t1().mint(address(this), 1_000e18);
        _t0().approve(address(lr), type(uint256).max);
        _t1().approve(address(lr), type(uint256).max);
        lr.modifyLiquidity(k, ModifyLiquidityParams(-60, 60, 100e18, bytes32(0)), "");
    }

    function test_partialFill_exactInReverts() public {
        PoolKey memory k = _thinPlainPool();
        vm.startPrank(user);
        _t0().approve(address(router), 100e18);
        uint256 b0 = _t0().balanceOf(user);
        vm.expectRevert(PoincareRouter.PartialFill.selector);
        router.swapExactTokensForTokens(100e18, 0, true, k, "", user, DEADLINE);
        // a swap inside the range fills in full
        router.swapExactTokensForTokens(0.1e18, 1, true, k, "", user, DEADLINE);
        assertEq(b0 - _t0().balanceOf(user), 0.1e18);
        vm.stopPrank();
        _assertRouterEmpty();
    }

    function test_partialFill_exactOutReverts() public {
        PoolKey memory k = _thinPlainPool();
        vm.startPrank(user);
        _t0().approve(address(router), type(uint256).max);
        vm.expectRevert(PoincareRouter.PartialFill.selector);
        router.swapTokensForExactTokens(100e18, type(uint256).max, true, k, "", user, DEADLINE);
        _t0().approve(address(router), 0);
        vm.stopPrank();
        _assertRouterEmpty();
    }

    /// @dev `hookData` reaches the pool as given (the Poincaré hook ignores it; a non-empty
    ///      payload swaps exactly like an empty one).
    function test_hookDataPassedThrough() public {
        uint256 expected = _hookmateExactIn(1_000e18, true);
        vm.startPrank(user);
        _t0().approve(address(router), 1_000e18);
        uint256 b = _t1().balanceOf(user);
        router.swapExactTokensForTokens(1_000e18, expected, true, key, abi.encode(uint256(42), victim), user, DEADLINE);
        assertEq(_t1().balanceOf(user) - b, expected);
        vm.stopPrank();
        _assertRouterEmpty();
    }

    // ------------------------------------------------------------------ PoincareDCA unchanged

    /// @dev PoincareDCA, unchanged, deployed against PoincareRouter: create, fill, fill again,
    ///      cancel. Output reaches the recipient, the DCA keeps no router allowance, the router
    ///      ends empty.
    function test_dcaUnchangedOnPoincareRouter() public {
        PoincareDCA dca2 = new PoincareDCA(lens, IUniswapV4Router04(payable(address(router))), address(this), 0, 0);
        dca2.setKeeper(keeper, true);
        assertEq(address(dca2.router()), address(router));

        vm.startPrank(user);
        _t0().approve(address(dca2), type(uint256).max);
        PoincareDCA.OrderParams memory p;
        p.zeroForOne = true;
        p.amountIn = 100_000e18;
        p.slices = 10;
        p.interval = 3600;
        p.deadline = uint64(block.timestamp + 9 * 3600 + 1800);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 100;
        p.recipient = payee;
        uint256 id = dca2.createOrder(p);
        vm.stopPrank();

        uint256 b = _t1().balanceOf(payee);
        vm.prank(keeper);
        uint256 out1 = dca2.executeSlice(id);
        assertGt(out1, 0, "slice filled");
        assertEq(_t1().balanceOf(payee) - b, out1, "output to the recipient");
        assertEq(_t0().allowance(address(dca2), address(router)), 0, "no allowance left");

        vm.warp(block.timestamp + 3600);
        vm.roll(block.number + 1);
        vm.prank(keeper);
        uint256 out2 = dca2.executeSlice(id);
        assertGt(out2, 0, "second slice filled");
        assertEq(_t0().balanceOf(address(dca2)), 80_000e18 + 20e18, "escrow = 8 slices, and two fees");

        vm.prank(user);
        uint256 refunded = dca2.cancel(id);
        assertEq(refunded, 80_000e18);
        assertEq(_t0().balanceOf(address(dca2)), 20e18, "only the fees are left");
        _assertRouterEmpty();
    }
}
