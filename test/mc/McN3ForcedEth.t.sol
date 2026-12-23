// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {McNBase, ForceSend} from "./McNBase.sol";

/// @title N3 - forced native ETH (selfdestruct) and raw balance donations vs native refunds
/// @notice Round-2 research family. Classes: forced-ETH / balance-accounting bugs (contracts that
///         read address(this).balance), native refund paths (OZ hooks milestone-1 H "hooks do not
///         support native tokens", Gamma L-22 "unvalidated msg.value locks native balance",
///         Doppler H-04 missing receive()), and donation/exchange-rate manipulation (Resupply June
///         2025, ERC-4626 inflation). Poincaré's native pools (C2 launch, C4) settle ETH from the
///         hook's balance during addLiquidity and refund msg.value - amount0.
///         Each episode: 10-40 random ops by the attacker on C1, C2 or C4: forced ETH into the
///         hook and into the PoolManager (a self-destructing constructor; no receive() runs), a
///         take-without-paying attempt on the PoolManager's stranded ETH, addLiquidity with a
///         random msg.value excess (native pools), removes, swaps, raw token transfers to the
///         hook, collectProtocolRevenue, block rolls.
///         Hard checks after every op: the hook's ETH balance equals exactly what was forced into it
///         (nothing settles or refunds out of stranded ETH); the attacker's ETH paid on an add equals
///         the add's amount0 to the wei; the steal attempt reverts; donations leave reserves()
///         unchanged; I1; swaps carry I3-I6. End: unlocked exit succeeds (I7) and the exact I12 sign
///         test on the attacker's net pool-currency flow (donations count as losses).
contract McN3ForcedEthTest is McNBase {
    struct Ep {
        uint256 nOps;
        uint256 forcedHook;
        uint256 forcedPm;
        uint256 steals;
        uint256 adds;
        uint256 refundChecks;
        uint256 removes;
        uint256 donations;
        uint256 collects;
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
        uint256 tvl;
    }

    function setUp() public {
        _nSetUp();
        _csvHeader(
            "N3",
            "seed,config,BT,nOps,forcedHook,forcedPm,steals,adds,refundChecks,removes,donations,collects,swapsOk,d0,d1,piBpsE4,exactI12"
        );
    }

    function testFuzz_N3_forcedEth(uint256 seed) public {
        _episode(seed, 0x0b); // C1, C2, C4
        Ep memory e;
        e.tvl = _tvl();
        e.nOps = _u(10, 40);
        uint256 hookEth0 = address(hook).balance;
        e.b0 = _bal(key.currency0, atk);
        e.b1 = _bal(key.currency1, atk);
        for (uint256 i; i < e.nOps; ++i) {
            _op(e, _u(0, 8));
            assertEq(address(hook).balance, hookEth0 + e.forcedHook, "N3: hook ETH balance moved off the forced amount");
            _checkClaims();
        }
        uint256 sh = hook.balanceOf(atk);
        if (sh > 0) {
            _next(hook.lpLockBlocks() + 1);
            (bool ok,,) = _remove(atk, sh);
            assertTrue(ok, "I7: unlocked redemption failed");
            assertEq(address(hook).balance, hookEth0 + e.forcedHook, "N3: hook ETH balance moved on exit");
        }
        e.d0 = int256(_bal(key.currency0, atk)) - int256(e.b0);
        e.d1 = int256(_bal(key.currency1, atk)) - int256(e.b1);
        bool ex = _exactRoundTrip(e.d0, e.d1);
        _row(e, ex);
        assertTrue(ex, "I12: attacker gained value with forced ETH / donations");
    }

    function _op(Ep memory e, uint256 k) internal {
        if (k == 0) {
            uint256 x = _lu(1, 1e20);
            vm.prank(atk);
            new ForceSend{value: x}(payable(address(hook)));
            e.forcedHook += x;
        } else if (k == 1) {
            uint256 x = _lu(1, 1e20);
            vm.prank(atk);
            new ForceSend{value: x}(payable(address(poolManager)));
            e.forcedPm += x;
        } else if (k == 2) {
            ++e.steals;
            uint256 amt = e.forcedPm > 0 ? _u(1, e.forcedPm) : _lu(1, 1e18);
            assertFalse(br.steal(amt), "N3: took native ETH from the PoolManager without paying");
        } else if (k == 3) {
            _addExcess(e);
        } else if (k == 4) {
            uint256 sh = hook.balanceOf(atk);
            if (sh > 0) {
                (bool ok,,) = _remove(atk, _u(1, sh));
                if (ok) ++e.removes;
            }
        } else if (k == 5) {
            bool zf1 = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            _swap(atk, zf1, _coin(5000), _lu(1, (zf1 ? r0 : r1) / 10));
        } else if (k == 6) {
            // raw token donation to the hook (the non-native side, or either side of C1)
            Currency c = key.currency0.isAddressZero() || _coin(5000) ? key.currency1 : key.currency0;
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 x = _lu(1, (c == key.currency0 ? r0 : r1) / 10 + 1);
            vm.prank(atk);
            MockERC20(Currency.unwrap(c)).transfer(address(hook), x);
            (uint256 s0, uint256 s1) = hook.reserves();
            assertEq(s0, r0, "N3: donation moved reserve0");
            assertEq(s1, r1, "N3: donation moved reserve1");
            ++e.donations;
        } else if (k == 7) {
            (uint256 r0, uint256 r1) = hook.reserves();
            vm.prank(atk);
            try hook.collectProtocolRevenue() {
                ++e.collects;
            } catch {}
            (uint256 s0, uint256 s1) = hook.reserves();
            assertEq(s0, r0, "N3: collect moved reserve0");
            assertEq(s1, r1, "N3: collect moved reserve1");
        } else {
            _next(_u(1, 3));
            _resetTrace();
        }
    }

    /// @dev Deposit 0.01-50% of the pool. On a native pool send amount0 plus a random excess and
    ///      check the refund to the wei.
    function _addExcess(Ep memory e) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 f = _lu(1, 5000);
        uint256 a0 = r0 * f / 10_000 + 1;
        uint256 a1 = r1 * f / 10_000 + 1;
        bool native = key.currency0.isAddressZero();
        uint256 extra = native ? _lu(1, a0 * 3) : 0;
        uint256 ethBefore = atk.balance;
        vm.prank(atk);
        try hook.addLiquidity{value: native ? a0 + extra : 0}(
            BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, DL, LO, HI, bytes32(0))
        ) returns (BalanceDelta d) {
            ++e.adds;
            if (native) {
                uint256 used = uint256(uint128(-d.amount0()));
                assertEq(ethBefore - atk.balance, used, "N3: native refund != msg.value - amount0");
                ++e.refundChecks;
            }
        } catch {}
    }

    function _row(Ep memory e, bool ex) internal {
        string memory a = string.concat(
            _pre(), ",", _u2s(e.nOps), ",", _u2s(e.forcedHook), ",", _u2s(e.forcedPm), ",", _u2s(e.steals), ",",
            _u2s(e.adds), ",", _u2s(e.refundChecks), ",", _u2s(e.removes)
        );
        string memory b = string.concat(
            ",", _u2s(e.donations), ",", _u2s(e.collects), ",", _u2s(swapsOk), ",", _i2s(e.d0), ",", _i2s(e.d1), ",",
            _i2s(_bps(_val(e.d0, e.d1, p36), e.tvl)), ",", _b2s(ex)
        );
        _csv("N3", string.concat(a, b));
    }
}
