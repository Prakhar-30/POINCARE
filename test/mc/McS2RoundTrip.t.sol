// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {McBase} from "./McBase.sol";

/// @title S2 - sequence / round-trip extraction (DESIGN.md §5.4, family F1, weight 10%)
/// @notice The attacker runs 2-12 swaps over 0-6 blocks, mixing exact-in and exact-out, random
///         sides, sizes log-uniform up to 50% of the relevant reserve, with optional LP deposits
///         (1%-5000% of the pool) and withdrawals between swaps and an optional aged LP position
///         (1%-90%) taken at the start. Background flow (arbitrage toward a CONSTANT p36 plus noise)
///         is on in half the episodes.
///
///         Marking: Π is the attacker's net token flow (d0, d1) over the whole episode, marked at
///         p36. The attacker's baseline is taken BEFORE its aged deposit, and every share it holds is
///         redeemed at the end (after the lock), so Π is pure token flow with no LP valuation.
///
///         Pass (background off): the exact sign test d0·Y0 + d1·X0 <= 0 at the episode's tangent
///         point (X0, Y0) = offset reserves at the mark, in 512-bit integers. Tolerance: ZERO wei.
///         Every swap also asserts I1, I3, I4, I5 and I6 (McBase._swap); the final redemption of
///         unlocked shares must succeed (I7).
contract McS2RoundTripTest is McBase {
    struct Ep {
        uint256 nSwaps;
        uint256 blocks;
        uint256 lpFracBps;
        uint256 lpOps;
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
        int256 pi;
        uint256 tvl;
        bool exitOk;
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader(
            "S2",
            "seed,config,BT,bg,nSwaps,blocks,lpFracBps,lpOps,swapsOk,swapsFail,exitOk,d0,d1,pi,piBpsE4,tvl"
        );
    }

    function testFuzz_S2_roundTrip(uint256 seed) public {
        _episode(seed, 0x0f);
        bgOn = _coin(5000);
        Ep memory e;
        e.nSwaps = _u(2, 12);
        e.blocks = _u(0, 6);
        e.tvl = _tvl();
        e.b0 = _bal(key.currency0, atk);
        e.b1 = _bal(key.currency1, atk);

        // optional aged LP position, inside the episode (pure token flow)
        if (_coin(5000)) {
            e.lpFracBps = _u(100, 9000);
            _addFrac(e.lpFracBps * 1e4 / (1e4 - e.lpFracBps)); // own lpFrac of the post-add pool
            for (uint256 i; i <= hook.lpLockBlocks(); ++i) {
                _next(1);
                if (bgOn) _world(false);
            }
        }

        uint256 blocksLeft = e.blocks;
        for (uint256 i; i < e.nSwaps; ++i) {
            if (i > 0 && blocksLeft > 0 && (_coin(5000) || blocksLeft >= e.nSwaps - i)) {
                _next(1);
                --blocksLeft;
                if (bgOn) _world(false);
            }
            _attackSwap();
            if (_coin(1500)) {
                ++e.lpOps;
                _lpOp();
            }
        }

        // exit: redeem every share after the lock (no background: the episode is over)
        uint256 sh = hook.balanceOf(atk);
        e.exitOk = true;
        if (sh > 0) {
            _next(hook.lpLockBlocks() + 1);
            (e.exitOk,,) = _remove(atk, sh);
            assertTrue(e.exitOk, "I7: unlocked redemption failed");
        }

        e.d0 = int256(_bal(key.currency0, atk)) - int256(e.b0);
        e.d1 = int256(_bal(key.currency1, atk)) - int256(e.b1);
        e.pi = _val(e.d0, e.d1, p36);
        if (!bgOn) {
            assertTrue(_exactRoundTrip(e.d0, e.d1), "I12: attacker round trip has positive value at constant p_ext");
            assertLe(e.pi, 0, "I12: Pi > 0 with background off");
        }
        _row(e);
    }

    /// @dev One attacker swap: random side and kind, size log-uniform up to 50% of the reserve on
    ///      the side the amount is denominated in.
    function _attackSwap() internal {
        bool zf1 = _coin(5000);
        bool exactIn = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 r = exactIn ? (zf1 ? r0 : r1) : (zf1 ? r1 : r0);
        uint256 amt = _lu(1, r / 2);
        _swap(atk, zf1, exactIn, amt);
    }

    /// @dev Deposit `fracBps` of the current reserves (ratio deposit; both sides a little over so
    ///      the binding side is random), as the attacker.
    function _addFrac(uint256 fracBps) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 a0 = r0 * fracBps / 1e4 + 1;
        uint256 a1 = r1 * fracBps / 1e4 + 1;
        if (_coin(5000)) a0 = a0 * 10_010 / 10_000;
        else a1 = a1 * 10_010 / 10_000;
        _add(atk, a0, a1);
    }

    /// @dev A large deposit (1%-5000% of the pool) or a withdrawal of a random fraction of the
    ///      attacker's shares (reverts while locked; that is recorded, not asserted).
    function _lpOp() internal {
        if (_coin(5000)) {
            _addFrac(_lu(100, 500_000));
        } else {
            uint256 sh = hook.balanceOf(atk);
            if (sh > 0) _remove(atk, _u(1, sh));
        }
    }

    function _row(Ep memory e) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            bgOn ? "1" : "0",
            ",",
            vm.toString(e.nSwaps),
            ",",
            vm.toString(e.blocks),
            ",",
            vm.toString(e.lpFracBps),
            ",",
            vm.toString(e.lpOps),
            ",",
            vm.toString(swapsOk),
            ",",
            vm.toString(swapsFail)
        );
        string memory b = string.concat(
            ",",
            e.exitOk ? "1" : "0",
            ",",
            vm.toString(e.d0),
            ",",
            vm.toString(e.d1),
            ",",
            vm.toString(e.pi),
            ",",
            vm.toString(_bps(e.pi, e.tvl)),
            ",",
            vm.toString(e.tvl)
        );
        _csv("S2", string.concat(a, b));
    }
}
