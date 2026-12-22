// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta, toBalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {ImmutableState} from "@uniswap/v4-periphery/src/base/ImmutableState.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {AttackBase} from "./AttackBase.sol";

/// @dev An attacker contract that unlocks the PoolManager itself and, inside its own unlock,
///      calls the hook's callbacks directly with forged arguments.
contract UnlockingAttacker is IUnlockCallback {
    IPoolManager immutable pm;
    address immutable hook;
    bytes public lastRevert;
    bool public anySucceeded;

    constructor(IPoolManager pm_, address hook_) {
        pm = pm_;
        hook = hook_;
    }

    function go() external {
        pm.unlock("x");
    }

    function unlockCallback(bytes calldata) external returns (bytes memory) {
        // forged CallbackData naming this contract as the LP, removing a huge amount
        bytes memory forged = abi.encode(
            BaseCustomAccounting.CallbackData(
                address(this), ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: -1e30, salt: 0})
            )
        );
        bytes[3] memory payloads = [bytes(""), forged, bytes(hex"deadbeef")];
        for (uint256 i; i < 3; i++) {
            (bool ok, bytes memory ret) = hook.call(abi.encodeWithSelector(IUnlockCallback.unlockCallback.selector, payloads[i]));
            if (ok) anySucceeded = true;
            else lastRevert = ret;
        }
        return "";
    }
}

/// @title R9: Cork-style direct calls to the hook's callbacks, and unauthorised unlocks
contract R9DirectCallbacksTest is AttackBase {
    function setUp() public {
        _baseSetUp();
        _deploy(prodConfig(), 3_000_000e18, 1_000e18, 0x9001);
    }

    function _expectNotPM(bytes memory call) internal {
        vm.prank(attacker);
        (bool ok, bytes memory ret) = address(hook).call(call);
        assertFalse(ok, "direct callback succeeded");
        assertEq(bytes4(ret), ImmutableState.NotPoolManager.selector, "reverts NotPoolManager");
    }

    function test_R9_directHookCallbacksRevert() public {
        SwapParams memory sp = SwapParams({zeroForOne: true, amountSpecified: -1e18, sqrtPriceLimitX96: 0});
        ModifyLiquidityParams memory mp =
            ModifyLiquidityParams({tickLower: LO, tickUpper: HI, liquidityDelta: 1e18, salt: 0});
        BalanceDelta d = toBalanceDelta(0, 0);
        _expectNotPM(abi.encodeCall(IHooks.beforeInitialize, (attacker, key, Constants.SQRT_PRICE_1_1)));
        _expectNotPM(abi.encodeCall(IHooks.beforeSwap, (attacker, key, sp, hex"1234")));
        _expectNotPM(abi.encodeCall(IHooks.beforeAddLiquidity, (attacker, key, mp, "")));
        _expectNotPM(abi.encodeCall(IHooks.beforeRemoveLiquidity, (attacker, key, mp, "")));
        // flags the hook does not use still sit behind onlyPoolManager / HookNotImplemented
        bytes[3] memory unused = [
            abi.encodeCall(IHooks.afterSwap, (attacker, key, sp, d, "")),
            abi.encodeCall(IHooks.afterAddLiquidity, (attacker, key, mp, d, d, "")),
            abi.encodeCall(IHooks.beforeDonate, (attacker, key, 1, 1, ""))
        ];
        for (uint256 i; i < 3; i++) {
            vm.prank(attacker);
            (bool ok,) = address(hook).call(unused[i]);
            assertFalse(ok, "unused callback succeeded");
        }
    }

    function test_R9_directUnlockCallbackReverts() public {
        _expectNotPM(abi.encodeCall(IUnlockCallback.unlockCallback, ("")));
        bytes memory forged = abi.encode(
            BaseCustomAccounting.CallbackData(
                attacker, ModifyLiquidityParams({tickLower: LO, tickUpper: HI, liquidityDelta: -1e30, salt: 0})
            )
        );
        _expectNotPM(abi.encodeCall(IUnlockCallback.unlockCallback, (forged)));
    }

    /// @dev Inside the attacker's own unlock the PoolManager is unlocked, but the hook still sees
    ///      msg.sender == attacker contract, so every payload reverts.
    function test_R9_callbacksFromInsideAnotherUnlockRevert() public {
        (uint256 r0, uint256 r1) = hook.reserves();
        UnlockingAttacker a = new UnlockingAttacker(poolManager, address(hook));
        a.go();
        assertFalse(a.anySucceeded(), "a callback went through inside a foreign unlock");
        assertEq(bytes4(a.lastRevert()), ImmutableState.NotPoolManager.selector);
        (uint256 r0b, uint256 r1b) = hook.reserves();
        assertEq(r0b, r0);
        assertEq(r1b, r1);
    }

    /// @dev A second pool naming this hook (other fee / spacing / tokens) cannot initialize.
    function testFuzz_R9_foreignKeyCannotInitialize(uint24 fee, int24 spacing, bool otherTokens, address initer)
        public
    {
        spacing = int24(bound(spacing, 1, 32767));
        fee = otherTokens ? LPFeeLibrary.DYNAMIC_FEE_FLAG : uint24(bound(fee, 0, 1_000_000));
        PoolKey memory k = PoolKey(c0, c1, fee, spacing, IHooks(address(hook)));
        if (otherTokens) {
            (Currency x0, Currency x1) = deployCurrencyPair();
            k.currency0 = x0;
            k.currency1 = x1;
        }
        vm.assume(!(fee == LPFeeLibrary.DYNAMIC_FEE_FLAG && spacing == 60 && !otherTokens));
        // v4 skips a hook's callbacks when the hook is the caller; this hook never calls initialize.
        vm.assume(initer != address(hook));
        vm.prank(initer);
        vm.expectRevert();
        poolManager.initialize(k, Constants.SQRT_PRICE_1_1);
    }

    /// @dev Core liquidity and donate through the PoolManager directly also revert (no
    ///      core liquidity can exist, so donate has nothing to credit).
    function test_R9_coreDonateReverts() public {
        vm.prank(attacker);
        vm.expectRevert();
        poolManager.donate(key, 1, 1, "");
    }
}
