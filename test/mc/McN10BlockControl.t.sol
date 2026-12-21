// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {McNBase} from "./McNBase.sol";

/// @title N10 - consecutive-block control on fast-block L2s (Base Flashblocks / Unichain TEE builder)
/// @notice Round-2 research family. On Base (2 s blocks, 200 ms Flashblocks, priority-fee ordering,
///         no public mempool) and Unichain (1 s, TEE builder), a searcher paying the top priority
///         fee can hold the top-of-block position for many consecutive blocks, i.e. it chooses every
///         detector sample's reserves (multi-block MEV, arXiv 2303.04430; Base revert-spam
///         arbitrage, arXiv 2506.01462 / 2606.00720). S2 capped sequences at 0-6 blocks; this
///         family extends to 7-40 consecutive attacker-only blocks at BT 1 s and 2 s, with the
///         attacker optionally also the dominant aged LP (1-90% of shares), and three schedules:
///         random, pump-then-dump (push for the first half, unwind in the second), and
///         saw-tooth (alternate direction each block to train sigma, then a large final trade).
///         p_ext is constant and there is no other flow, so I12 must hold over the whole horizon.
///         Checks: every swap I1/I3/I4/I5/I6 (McBase._swap); unlocked exit I7; exact I12 sign test
///         at the episode tangent point (tolerance 0 wei); Pi <= 0.
contract McN10BlockControlTest is McNBase {
    struct Ep {
        uint256 blocks;
        uint256 sched;
        uint256 lpBps;
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
        uint256 tvl;
        uint256 maxKappa;
    }

    function setUp() public {
        _nSetUp();
        _csvHeader("N10", "seed,config,BT,blocks,sched,lpBps,swapsOk,swapsFail,maxKappaBpsE2,d0,d1,piBpsE4,exactI12");
    }

    function testFuzz_N10_blockControl(uint256 seed) public {
        _episode(seed, 0x0f);
        Ep memory e;
        e.tvl = _tvl();
        e.b0 = _bal(key.currency0, atk);
        e.b1 = _bal(key.currency1, atk);
        e.blocks = _u(7, 40);
        e.sched = _u(0, 2);
        if (_coin(5000)) {
            e.lpBps = _u(100, 9000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 f = e.lpBps * 1e4 / (1e4 - e.lpBps);
            _add(atk, r0 * f / 1e4 + 1, r1 * f / 1e4 + 1);
            _next(hook.lpLockBlocks() + 1);
            _resetTrace();
        }
        bool dir = _coin(5000);
        for (uint256 b; b < e.blocks; ++b) {
            _next(1);
            uint256 n = _u(1, 3);
            for (uint256 i; i < n; ++i) {
                bool zf1;
                if (e.sched == 0) zf1 = _coin(5000);
                else if (e.sched == 1) zf1 = b < e.blocks / 2 ? dir : !dir;
                else zf1 = (b % 2 == 0) ? dir : !dir;
                bool exactIn = _coin(5000);
                (uint256 r0, uint256 r1) = hook.reserves();
                uint256 r = exactIn ? (zf1 ? r0 : r1) : (zf1 ? r1 : r0);
                uint256 cap = (e.sched == 2 && b == e.blocks - 1) ? r * 3 / 10 : r / 20;
                _swap(atk, zf1, exactIn, _lu(1, cap + 1));
            }
            uint256 kup = hook.effectiveSpread(false);
            uint256 kdn = hook.effectiveSpread(true);
            uint256 k = kup > kdn ? kup : kdn;
            if (k > e.maxKappa) e.maxKappa = k;
        }
        uint256 sh = hook.balanceOf(atk);
        if (sh > 0) {
            _next(hook.lpLockBlocks() + 1);
            (bool ok,,) = _remove(atk, sh);
            assertTrue(ok, "I7: unlocked redemption failed");
        }
        e.d0 = int256(_bal(key.currency0, atk)) - int256(e.b0);
        e.d1 = int256(_bal(key.currency1, atk)) - int256(e.b1);
        bool ex = _exactRoundTrip(e.d0, e.d1);
        int256 pi = _val(e.d0, e.d1, p36);
        string memory a = string.concat(
            _pre(), ",", _u2s(e.blocks), ",", _u2s(e.sched), ",", _u2s(e.lpBps), ",", _u2s(swapsOk), ",", _u2s(swapsFail)
        );
        _csv(
            "N10",
            string.concat(
                a, ",", _u2s(e.maxKappa / 1e12), ",", _i2s(e.d0), ",", _i2s(e.d1), ",", _i2s(_bps(pi, e.tvl)), ",", _b2s(ex)
            )
        );
        assertTrue(ex, "I12: multi-block attacker-only sequence has positive value at constant p_ext");
        assertLe(pi, 0, "I12: Pi > 0");
    }
}
