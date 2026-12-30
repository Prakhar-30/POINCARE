// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {McNBase} from "./McNBase.sol";

/// @title N8 - guardian pause / timelocked unpause race (governance and guardian race conditions)
/// @notice Round-2 research family. Classes: emergency-pause races and stale-price capture at
///         resume (OZ AntiSandwichHook M-3 "start-of-block anchor stale"; Uniswap v4 security
///         framework "test pause/kill-switch procedures"; Bunni Arbitrum block-time assumptions),
///         keeper liveness while paused (SECURITY.md I-1 regression). Poincaré: the guardian can
///         pause, only the owner (2-day timelock) resumes; exits stay open.
///         Each episode: 15 warm blocks with background flow; lpA holds 10-40% of shares; `user`
///         holds 1-20%; on C1/C3 an open DCA order (no price checks) exists; guardian pauses; the
///         pause lasts L = 5-1,500 blocks while p_ext follows the regime/jump process; during
///         the pause `user` exits random fractions (must succeed: I7), swaps and deposits must
///         fail, the DCA must not report Ready and a keeper fill must revert; then the owner
///         resumes and the attacker is first to arbitrage the stale price.
///         Counterfactual on the identical price path (vm.snapshotState): no pause, arbitrage each
///         block. Metrics: attacker capture at resume, gap at resume, delta LP value for lpA
///         (pause - no pause, bps of TVL), first-sample kappa jump. Hard checks: I7 for exits,
///         no swap/deposit while paused, DCA never Ready while paused and fills revert, I5 on the
///         first sample after the gap (and every swap), I1.
contract McN8PauseRaceTest is McNBase {
    struct Ep {
        uint256 L;
        uint256 exits;
        uint256 blockedSwaps;
        uint256 blockedAdds;
        uint256 dcaChecks;
        int256 atkPi;
        uint256 gapBps;
        int256 dLpBps;
        uint256 tvl;
        uint256 kBefore;
        uint256 kAfter;
    }

    function setUp() public {
        _nSetUp();
        _csvHeader(
            "N8",
            "seed,config,BT,L,exits,blockedSwaps,blockedAdds,dcaChecks,gapBps,atkPiBpsE4,dLpBpsE4,kappaBeforeE14,kappaAfterE14"
        );
    }

    function testFuzz_N8_pauseRace(uint256 seed) public {
        _episode(seed, 0x0f);
        bgOn = true;
        Ep memory e;
        // LPs
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 fA = _u(1000, 4000);
        _add(lpA, r0 * fA / 1e4 + 1, r1 * fA / 1e4 + 1);
        uint256 fU = _u(100, 2000);
        _add(user, r0 * fU / 1e4 + 1, r1 * fU / 1e4 + 1);
        uint256 oid = type(uint256).max;
        if (address(dca) != address(0)) oid = _openOrder();
        // warm up past the LP lock (25 blocks on Base), so an exit while paused is never refused
        // for the lock rather than the pause
        uint256 warm = hook.lpLockBlocks() + 1 > 15 ? hook.lpLockBlocks() + 1 : 15;
        for (uint256 i; i < warm; ++i) {
            _next(1);
            _world(true);
        }
        e.L = _lu(5, 1500);
        uint256[] memory path = new uint256[](e.L);
        uint256 pStart = p36;
        for (uint256 i; i < e.L; ++i) {
            _stepPrice();
            path[i] = p36;
        }
        p36 = pStart;
        e.tvl = _tvl();
        _setPaused(true, guardianAddr);
        uint256 snap = vm.snapshotState();

        // ---- pause branch
        for (uint256 i; i < e.L; ++i) {
            _next(1);
            p36 = path[i];
            if (_coin(300)) _pausedOps(e, oid);
        }
        e.kBefore = _kmax();
        _setPaused(false, address(this));
        {
            uint256 m = _mid36();
            e.gapBps = m > p36 ? (m - p36) * 10_000 / p36 : (p36 - m) * 10_000 / p36;
            uint256 a0 = _bal(key.currency0, atk);
            uint256 a1 = _bal(key.currency1, atk);
            _arb(atk);
            e.atkPi = _val(int256(_bal(key.currency0, atk)) - int256(a0), int256(_bal(key.currency1, atk)) - int256(a1), p36);
        }
        e.kAfter = _kmax();
        int256 vPause = _lpVal(lpA);

        // ---- counterfactual: no pause, arbitrage each block on the same path
        vm.revertToState(snap);
        _setPaused(false, address(this));
        _resetTrace();
        for (uint256 i; i < e.L; ++i) {
            _next(1);
            p36 = path[i];
            _arb(arb);
        }
        int256 vCf = _lpVal(lpA);
        e.dLpBps = _bps(vPause - vCf, e.tvl);
        _row(e);
    }

    /// @dev C2's hook is owned by the launch factory: pause and resume go through it.
    function _setPaused(bool v, address who) internal {
        vm.prank(who);
        if (cfg == 1) factory.setPaused(hook, v);
        else hook.setPaused(v);
    }

    function _kmax() internal view returns (uint256) {
        uint256 a = hook.effectiveSpread(false);
        uint256 b = hook.effectiveSpread(true);
        return a > b ? a : b;
    }

    function _openOrder() internal returns (uint256 id) {
        (uint256 r0, uint256 r1) = hook.reserves();
        bool z = _coin(5000);
        uint256 amt = (z ? r0 : r1) / 1000;
        PoincareDCA.OrderParams memory p;
        p.zeroForOne = z;
        p.amountIn = uint128(amt);
        p.slices = 50;
        p.interval = 60;
        p.startTime = 0;
        p.deadline = uint64(block.timestamp + 60 * 50 * 100);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 10_000;
        vm.prank(user);
        id = dca.createOrder(p);
    }

    function _pausedOps(Ep memory e, uint256 oid) internal {
        // exits must work
        uint256 sh = hook.balanceOf(user);
        if (sh > 0) {
            (bool ok,,) = _remove(user, _u(1, sh));
            assertTrue(ok, "I7: exit failed while paused");
            ++e.exits;
        }
        // swaps and deposits must not
        (uint256 r0, uint256 r1) = hook.reserves();
        (bool sOk,,) = _swap(noise, true, true, r0 / 10_000 + 1);
        assertFalse(sOk, "N8: swap executed while paused");
        ++e.blockedSwaps;
        (bool aOk,,,) = _add(atk, r0 / 1000 + 1, r1 / 1000 + 1);
        assertFalse(aOk, "N8: deposit executed while paused");
        ++e.blockedAdds;
        if (oid != type(uint256).max) {
            PoincareDCA.Preview memory pv = dca.canExecute(oid);
            assertTrue(pv.status != PoincareDCA.Status.Ready, "N8 (I-1 regression): DCA reads Ready while the hook is paused");
            vm.prank(keeper);
            try dca.executeSlice(oid) {
                revert("N8: DCA fill executed while the hook is paused");
            } catch {}
            ++e.dcaChecks;
        }
    }

    function _row(Ep memory e) internal {
        string memory a = string.concat(
            _pre(), ",", _u2s(e.L), ",", _u2s(e.exits), ",", _u2s(e.blockedSwaps), ",", _u2s(e.blockedAdds), ",",
            _u2s(e.dcaChecks), ",", _u2s(e.gapBps)
        );
        string memory b = string.concat(
            ",", _i2s(_bps(e.atkPi, e.tvl)), ",", _i2s(e.dLpBps), ",", _u2s(e.kBefore / 1e14), ",", _u2s(e.kAfter / 1e14)
        );
        _csv("N8", string.concat(a, b));
    }
}
