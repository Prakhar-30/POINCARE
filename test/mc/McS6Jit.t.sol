// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {McEcon} from "./McEcon.sol";

/// @title S6 - JIT vs the LP lock, with the A-4 second-address variant (DESIGN.md §5.4, F11)
/// @notice All four configs, background on. A victim swap V in [1%, 40%] of the input reserve lands
///         in block N. In the attack branch the attacker deposits D in [0.5x, 50x] TVL in block N
///         just before it (with perfect foresight in 50% of episodes; otherwise the victim comes
///         with probability 1/2), tries to withdraw the new shares in the same block (HARD FAIL if
///         that succeeds), then holds for the lock plus k in [0, 20] blocks and exits. After the
///         swap the external price reverts to its pre-swap level with probability q (an uninformed
///         victim) or moves to the post-swap mid (informed), q in {0, .25, .5, .75, 1}.
///         A-4 (50%): the attacker also holds an aged 10% position at a second address, which it
///         burns in block N+1.
///         The counterfactual branch is the identical path without the deposit and the A-4 burn.
///         Pi = attacker flow marked at the final p_ext; Pi_A4 = the second address's value
///         (flow + remaining LP) minus its counterfactual value; Delta-LP = incumbent LP value with
///         the attack minus without.
contract McS6JitTest is McEcon {
    struct R {
        uint256 q;
        uint256 vBps;
        uint256 dPct;
        uint256 hold;
        bool foresight;
        bool a4;
        bool victimComes;
        bool reverts;
        bool zf1;
        uint256 vAmt;
        uint256 pInformed;
        int256 pi;
        int256 piA4;
        int256 dLP;
        int256 vVal;
        int256 dVal;
        uint256 tvl;
        uint256 lpH;
        int256 a2H;
        int256 incStart;
        int256 incCf;
        bool jitBlocked;
        bool exitOk;
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader(
            "S6",
            "seed,config,BT,q,vBps,dPct,hold,foresight,a4,victimComes,reverts,jitBlocked,exitOk,pi,piA4,piTotal,dLP,vVal,dVal,incRetBpsE4,atkRetBpsE4,tvl"
        );
    }

    function testFuzz_S6_jit(uint256 seed) public {
        _episode(seed, 0x0f);
        R memory r;
        uint256[5] memory qs = [uint256(0), 25, 50, 75, 100];
        r.q = qs[_u(0, 4)];
        r.vBps = _u(100, 4_000);
        r.dPct = _u(50, 5_000);
        r.hold = _u(0, 20);
        r.foresight = _coin(5000);
        r.a4 = _coin(5000);
        r.victimComes = r.foresight || _coin(5000);
        r.reverts = _u(0, 99) < r.q;
        r.zf1 = _coin(5000);
        // A-4: an aged 10% position at the second address (both branches)
        if (r.a4) {
            (uint256 r0, uint256 r1) = hook.reserves();
            _add(atk2, r0 / 9 + 1, r1 / 9 + 1);
        }
        for (uint256 i; i <= hook.lpLockBlocks(); ++i) {
            _next(1);
            _bgAt(700 + i, true, true, true);
        }
        r.tvl = _tvl();
        r.incStart = _lpVal(address(this));
        {
            (uint256 r0, uint256 r1) = hook.reserves();
            r.vAmt = (r.zf1 ? r0 : r1) * r.vBps / 10_000;
            r.vVal = r.zf1 ? _val(int256(r.vAmt), 0, p36) : _val(0, int256(r.vAmt), p36);
        }
        Bal memory s2 = _snap(atk2);
        Clock memory ck = _fork();
        _run(r, false);
        r.lpH = uint256(_lpVal(address(this)));
        r.a2H = _pnl(atk2, s2);
        r.incCf = int256(r.lpH);
        _back(ck);
        Bal memory s1 = _snap(atk);
        _run(r, true);
        r.pi = _pnl(atk, s1);
        r.piA4 = _pnl(atk2, s2) - r.a2H;
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
        _row(r);
    }

    function _run(R memory r, bool attack) internal {
        // block N
        _next(1);
        _bgAt(0, true, true, true);
        uint256 newShares;
        if (attack) {
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 a0 = r0 * r.dPct / 100 + 1;
            uint256 a1 = r1 * r.dPct / 100 + 1;
            r.dVal = _val(int256(a0), int256(a1), p36);
            (bool ok, uint256 sh,,) = _add(atk, a0, a1);
            if (ok) newShares = sh;
        }
        uint256 pBefore = p36;
        if (r.victimComes) _swap(user, r.zf1, true, r.vAmt);
        if (attack && newShares > 0) {
            (bool ok,,) = _remove(atk, newShares);
            r.jitBlocked = !ok;
            assertFalse(ok, "S6 HARD FAIL: same-block deposit + withdraw of new shares succeeded");
        }
        // the external price: back to the pre-swap level (uninformed) or at the post-swap mid
        if (!attack) r.pInformed = _mid36();
        p36 = r.reverts || !r.victimComes ? pBefore : r.pInformed;
        // block N+1: the A-4 burn of the aged position
        _next(1);
        if (attack && r.a4) {
            uint256 sh2 = hook.balanceOf(atk2);
            if (sh2 > 0) {
                (bool ok2,,) = _remove(atk2, sh2);
                assertTrue(ok2, "I7: aged A-4 position could not exit");
            }
        }
        _bgAt(1, true, true, true);
        uint256 n = hook.lpLockBlocks() + r.hold;
        for (uint256 i = 2; i <= n; ++i) {
            _next(1);
            _bgAt(i, true, true, true);
        }
        if (attack) {
            uint256 sh = hook.balanceOf(atk);
            (r.exitOk,,) = sh > 0 ? _remove(atk, sh) : (true, uint256(0), uint256(0));
            assertTrue(r.exitOk, "I7/I8: unlocked JIT position could not exit after the lock");
        }
    }

    function _row(R memory r) internal {
        int256 incRet = r.incStart > 0 ? _bps(r.incCf - r.incStart, uint256(r.incStart)) : int256(0);
        int256 atkRet = r.dVal > 0 ? _bps(r.pi, uint256(r.dVal)) : int256(0);
        string memory a = string.concat(
            _pre(),
            ",",
            _su(r.q),
            ",",
            _su(r.vBps),
            ",",
            _su(r.dPct),
            ",",
            _su(r.hold),
            ",",
            r.foresight ? "1" : "0",
            ",",
            r.a4 ? "1" : "0",
            ",",
            r.victimComes ? "1" : "0",
            ",",
            r.reverts ? "1" : "0",
            ",",
            r.jitBlocked ? "1" : "0",
            ",",
            r.exitOk ? "1" : "0"
        );
        string memory b = string.concat(
            ",",
            _s(r.pi),
            ",",
            _s(r.piA4),
            ",",
            _s(r.pi + r.piA4),
            ",",
            _s(r.dLP),
            ",",
            _s(r.vVal),
            ",",
            _s(r.dVal),
            ",",
            _s(incRet),
            ",",
            _s(atkRet),
            ",",
            _su(r.tvl)
        );
        _csv("S6", string.concat(a, b));
    }
}
