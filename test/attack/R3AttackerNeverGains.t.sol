// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareConfig} from "../../src/PoincareHook.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {AttackBase} from "./AttackBase.sol";

/// @title R3: one attacker, fixed outside price, no other actors, never ends ahead
/// @notice Random sequences of exact-in / exact-out swaps (tiny to large, both ways), adds,
///         removes and block rolls by a single attacker. At the end the attacker withdraws every
///         share it holds. Asserts it never holds >= its start in both tokens with one strictly
///         more, and that its P&L marked at the starting mid is <= 0. Pool shapes: balanced deep,
///         deployed-like 3,000,000 : 1,000, tiny (1e7 : 1e7 wei), extreme ratio (1e30 : 1e9).
contract R3AttackerNeverGainsTest is AttackBase {
    uint256 constant OPS = 14;
    uint256 okSwaps;
    uint256 okLp;

    function setUp() public {
        _baseSetUp();
    }

    function _shape(uint8 s) internal pure returns (uint256 r0, uint256 r1) {
        s %= 4;
        if (s == 0) return (1_000_000e18, 1_000_000e18);
        if (s == 1) return (3_000_000e18, 1_000e18);
        if (s == 2) return (1e7, 1e7);
        return (1e30, 1e9);
    }

    function _try(bytes memory call) internal returns (bool ok) {
        vm.prank(attacker);
        (ok,) = address(swapRouter).call(call);
        if (ok) okSwaps++;
    }

    function _run(uint256 seed, uint8 shape, bool launch) internal {
        (uint256 r0, uint256 r1) = _shape(shape);
        PoincareConfig memory cfg = launch ? PoincareLaunchConfig.get() : prodConfig();
        _deploy(cfg, r0, r1, launch ? 0x7302 : 0x7301);
        // the attacker holds 2x the pool on each side (funded by _deploy with r0, r1)
        _t0().mint(attacker, r0);
        _t1().mint(attacker, r1);
        uint256 s0 = _t0().balanceOf(attacker);
        uint256 s1 = _t1().balanceOf(attacker);
        (uint256 p0r0, uint256 p0r1) = hook.reserves();

        for (uint256 i; i < OPS; i++) {
            _op(uint256(keccak256(abi.encode(seed, i))));
        }
        // close out: wait for the lock, withdraw everything
        _next(12, 2);
        uint256 shares = hook.balanceOf(attacker);
        if (shares > 0) {
            vm.prank(attacker);
            hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, DEADLINE, LO, HI, 0));
        }
        int256 d0 = int256(_t0().balanceOf(attacker)) - int256(s0);
        int256 d1 = int256(_t1().balanceOf(attacker)) - int256(s1);
        assertFalse(d0 >= 0 && d1 >= 0 && (d0 > 0 || d1 > 0), "attacker ahead in both tokens");
        // P&L at the starting mid (outside price fixed), in token1, rounded in the attacker's favour
        int256 pi = d1 + (d0 * int256(p0r1) + (d0 > 0 ? int256(p0r0) - 1 : int256(0))) / int256(p0r0);
        assertLe(pi, 1, "attacker P&L at the start mid > 1 wei");
        // solvency
        (uint256 c0_, uint256 c1_) = hook.claimReserves();
        (uint256 x0, uint256 x1) = hook.reserves();
        assertLe(x0, c0_);
        assertLe(x1, c1_);
    }

    function _op(uint256 h) internal {
        uint256 op = h % 7;
        bool z = (h >> 8) & 1 == 1;
        (uint256 q0, uint256 q1) = hook.reserves();
        // size: from 1 wei to ~60% of the input-side reserve, log-uniform-ish
        uint256 base = z ? q0 : q1;
        uint256 mag = (h >> 16) % 64;
        uint256 amt = mag >= 60 ? base * ((h >> 32) % 60 + 1) / 100 : (base >> (60 - mag)) + ((h >> 40) % 3);
        if (amt == 0) amt = 1;
        if (op <= 1) {
            _try(abi.encodeWithSignature(
                "swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)",
                amt, 0, z, key, bytes(""), attacker, DEADLINE));
        } else if (op == 2) {
            uint256 outBase = z ? q1 : q0;
            uint256 out = outBase * ((h >> 48) % 50) / 100 + ((h >> 56) % 3);
            if (out == 0) out = 1;
            _try(abi.encodeWithSignature(
                "swapTokensForExactTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)",
                out, type(uint256).max, z, key, bytes(""), attacker, DEADLINE));
        } else if (op == 3) {
            _add(h, q0, q1);
        } else if (op == 4) {
            _remove(h);
        } else {
            _next(op == 5 ? 1 : (h >> 88) % 12 + 1, 2);
        }
    }

    function _add(uint256 h, uint256 q0, uint256 q1) internal {
        BaseCustomAccounting.AddLiquidityParams memory p;
        p.amount0Desired = q0 * ((h >> 64) % 100 + 1) / 100 + 1;
        p.amount1Desired = q1 * ((h >> 72) % 100 + 1) / 100 + 1;
        p.deadline = DEADLINE;
        p.tickLower = LO;
        p.tickUpper = HI;
        vm.prank(attacker);
        try hook.addLiquidity(p) { okLp++; } catch {}
    }

    function _remove(uint256 h) internal {
        uint256 sh = hook.balanceOf(attacker);
        if (sh == 0) return;
        BaseCustomAccounting.RemoveLiquidityParams memory p;
        p.liquidity = sh * ((h >> 80) % 100 + 1) / 100;
        p.deadline = DEADLINE;
        p.tickLower = LO;
        p.tickUpper = HI;
        vm.prank(attacker);
        try hook.removeLiquidity(p) { okLp++; } catch {}
    }

    function testFuzz_R3_prodConfig(uint256 seed, uint8 shape) public {
        _run(seed, shape, false);
    }

    function testFuzz_R3_launchConfig(uint256 seed, uint8 shape) public {
        _run(seed, shape, true);
    }

    function test_R3_fixedSeeds() public {
        uint256 sw;
        uint256 lp;
        for (uint256 i; i < 8; i++) {
            uint256 snap = vm.snapshotState();
            _run(uint256(keccak256(abi.encode("R3", i))), uint8(i), i % 2 == 1);
            (sw, lp) = (sw + okSwaps, lp + okLp);
            vm.revertToState(snap);
        }
        emit log_named_uint("successful swaps over 8 sequences", sw);
        emit log_named_uint("successful adds/removes over 8 sequences", lp);
        assertGt(sw, 20);
        assertGt(lp, 3);
    }
}
