// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareConfig} from "../../src/PoincareHook.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {McNBase} from "./McNBase.sol";

/// @title N2 - the unchecked protocol-cut branch under a deep base, at the share cap
///         (Cetus May 2025 flawed overflow check, Yearn yETH Dec 2025 unsafe solver arithmetic)
/// @notice Round-2 research family. Both incidents were arithmetic that was "safe by argument" in an
///         unchecked or hand-checked block until an extreme state broke the argument. Poincaré's
///         `_settleReserves` has one unchecked block: `kept = rOut - amountOut - 1`, then
///         `kept = min(kept, spreadAmount)` (with a deep base the virtual-curve spread can exceed
///         what the real reserve kept), then `rOut -= amountOut + kept * spreadShare / BPS`.
///         S12 swept magnitudes at shares 30/0 and alphaWad 0; this family targets that branch:
///         fresh pools with alphaWad in {0.5, 2, 10} WAD (deep base), shares at the 2,500/2,500
///         cap, decimals 6/18, seeds 1e6-1e27 raw, and 3-20 swaps of which half are exact-out to
///         within 1 wei to 25% of the output reserve (near exhaustion).
///         Per swap, a differential I9 check from the same state (vm.snapshotState): shares 0/0 vs
///         2,500/2,500. Must hold: both execute or both revert; the trader pays and receives the
///         same to the wei; the ERC-6909 claims are identical; the LP reserves with the cap are
///         <= those with 0 shares on both sides (the cut only ever comes out of LP gains); reserves
///         stay > 0. Plus I1/I3-I6 on the executed swap and the exact I12 sign test on the
///         attacker's net flow over the episode.
contract McN2CutBranchTest is McNBase {
    struct Ep {
        uint256 alpha;
        uint8 dec0;
        uint8 dec1;
        uint256 s0;
        uint256 s1;
        uint256 n;
        uint256 executed;
        uint256 nearEx;
        uint256 maxCut0;
        uint256 maxCut1;
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
    }

    function setUp() public {
        _nSetUp();
        _csvHeader("N2", "seed,BT,alphaWad,dec0,dec1,s0,s1,nSwaps,executed,nearExhaustion,maxCut0,maxCut1,d0,d1,exactI12");
    }

    function testFuzz_N2_cutBranch(uint256 seed) public {
        _episode(seed, 0x01);
        Ep memory e;
        PoincareConfig memory c = new DeployPoincareUnichain().exposedConfig();
        uint256 ai = _u(0, 2);
        e.alpha = ai == 0 ? 5e17 : (ai == 1 ? 2e18 : 10e18);
        c.alphaWad = e.alpha;
        e.dec0 = _coin(5000) ? 6 : 18;
        e.dec1 = _coin(5000) ? 6 : 18;
        e.s0 = _lu(1e6, 1e27);
        e.s1 = _lu(1e6, 1e27);
        if (!_fresh(c, 0x5002, e.dec0, e.dec1, e.s0, e.s1)) {
            _row(e, true);
            return; // seed rejected by the hook (e.g. offset floors to zero): nothing to test
        }
        hook.setProtocolShares(2500, 2500);
        _markStart();
        e.b0 = _bal(key.currency0, atk);
        e.b1 = _bal(key.currency1, atk);
        e.n = _u(3, 20);
        for (uint256 i; i < e.n; ++i) {
            if (_coin(3000)) _next(1);
            _diffSwap(e);
        }
        e.d0 = int256(_bal(key.currency0, atk)) - int256(e.b0);
        e.d1 = int256(_bal(key.currency1, atk)) - int256(e.b1);
        bool ex = _exactRoundTrip(e.d0, e.d1);
        _row(e, ex);
        assertTrue(ex, "I12: attacker gained value in a deep-base pool at the share cap");
    }

    struct Sw {
        bool zf1;
        bool exactIn;
        uint256 amt;
        bool near;
        bool ok0;
        uint256 paid0;
        uint256 got0;
        uint256 z0;
        uint256 z1;
        uint256 cz0;
        uint256 cz1;
    }

    function _pick(Sw memory w) internal {
        w.zf1 = _coin(5000);
        w.exactIn = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 rIn = w.zf1 ? r0 : r1;
        uint256 rOut = w.zf1 ? r1 : r0;
        if (!w.exactIn && rOut > 4) {
            w.near = true;
            w.amt = rOut - _lu(1, rOut / 4 + 1);
            if (w.amt >= rOut) w.amt = rOut - 1;
        } else {
            w.exactIn = true;
            w.amt = _lu(1, rIn / 2 + 1);
        }
    }

    function _branchZero(Sw memory w) internal {
        uint256 snap = vm.snapshotState();
        hook.setProtocolShares(0, 0);
        _resetTrace();
        (w.ok0, w.paid0, w.got0) = _swap(atk, w.zf1, w.exactIn, w.amt);
        (w.z0, w.z1) = hook.reserves();
        (w.cz0, w.cz1) = hook.claimReserves();
        vm.revertToState(snap);
    }

    function _diffSwap(Ep memory e) internal {
        Sw memory w;
        _pick(w);
        _branchZero(w);
        (bool ok1, uint256 paid1, uint256 got1) = _swap(atk, w.zf1, w.exactIn, w.amt);
        assertEq(w.ok0, ok1, "I9: shares change whether a swap executes");
        if (!ok1) return;
        ++e.executed;
        if (w.near) ++e.nearEx;
        assertEq(paid1, w.paid0, "I9: trader pays a different amount at the share cap");
        assertEq(got1, w.got0, "I9: trader receives a different amount at the share cap");
        (uint256 c0, uint256 c1) = hook.claimReserves();
        assertEq(c0, w.cz0, "I9: claims differ with the share cap (0)");
        assertEq(c1, w.cz1, "I9: claims differ with the share cap (1)");
        (uint256 q0, uint256 q1) = hook.reserves();
        assertLe(q0, w.z0, "I9: LP reserve0 higher with the cap than without");
        assertLe(q1, w.z1, "I9: LP reserve1 higher with the cap than without");
        if (w.z0 - q0 > e.maxCut0) e.maxCut0 = w.z0 - q0;
        if (w.z1 - q1 > e.maxCut1) e.maxCut1 = w.z1 - q1;
    }

    function _row(Ep memory e, bool ex) internal {
        string memory a = string.concat(
            vm.toString(epSeed % 1e12), ",", _u2s(BT), ",", _u2s(e.alpha), ",", _u2s(e.dec0), ",", _u2s(e.dec1), ",",
            _u2s(e.s0), ",", _u2s(e.s1)
        );
        string memory b = string.concat(
            ",", _u2s(e.n), ",", _u2s(e.executed), ",", _u2s(e.nearEx), ",", _u2s(e.maxCut0), ",", _u2s(e.maxCut1), ",",
            _i2s(e.d0), ",", _i2s(e.d1), ",", _b2s(ex)
        );
        _csv("N2", string.concat(a, b));
    }
}
