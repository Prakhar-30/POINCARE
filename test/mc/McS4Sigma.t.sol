// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {McEcon} from "./McEcon.sol";

/// @title S4 - sigma-hat inflation / detector blunting, and sigma-hat suppression (DESIGN.md §5.4, F2)
/// @notice C1 and C2. Two variants, each against a counterfactual on the identical random path:
///         0 inflation (DESIGN): the attacker oscillates the mid for v in [2, 30] blocks at amplitude
///           a in [0.2%, clipWad], which lifts sigma-hat (a higher fee on C1; in adaptive mode, C2,
///           the evidence is divided by sigma-hat). Then a real trend starts (0.2-1%/s, carried by
///           arbitrage when background is on, else by a trend trader), and the attacker buys T in
///           [1%, 30%] of the reserve with the trend in block t in [1, 15] of it.
///         1 suppression (research test #8): after 30 volatile blocks (shared), v in [2, 30] quiet
///           blocks in which the attacker sends a 1-unit swap each block (r ~ 0 samples, so
///           sigma-hat and the fee decay); then the external price jumps J (0.5-5%, C2 2-20%) and
///           the attacker takes a fixed toxic trade sized to the gap.
///         net saving = honest cost - attacker cost (attacker cost includes the oscillation or the
///         dust, all marked at the final p_ext). Pass: net <= 0 at p95 (inflation). I5 and I1, I3,
///         I4, I6 are asserted on every swap.
contract McS4SigmaTest is McEcon {
    struct R {
        uint256 variant;
        bool up;
        bool bg;
        uint256 v;
        uint256 amp;
        uint256 mu;
        uint256 t;
        uint256 tBps;
        int256 costH;
        int256 costA;
        uint256 sigH;
        uint256 sigA;
        uint256 feeH;
        uint256 feeA;
        uint256 kH;
        uint256 kA;
        uint256 dust;
        uint256 okH;
        uint256 okA;
        int256 dLP;
        uint256 lpH;
        uint256 tvl;
        uint256 q;
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader(
            "S4",
            "seed,config,BT,variant,up,bg,v,ampBps,muOrJumpBps,t,tBps,costH,costA,netSaving,sigH,sigA,feeH,feeA,kH,kA,dust,okH,okA,dLP,tvl"
        );
    }

    function testFuzz_S4_sigma(uint256 seed) public {
        _episode(seed, 0x03);
        R memory r;
        r.variant = _u(0, 1);
        r.up = _coin(5000);
        r.bg = _coin(5000);
        r.tvl = _tvl();
        if (r.variant == 0) _inflation(r);
        else _suppression(r);
        _row(r);
    }

    // ------------------------------------------------------------------ 0 inflation

    function _inflation(R memory r) internal {
        r.v = _u(2, 30);
        // clip in price terms: clipWad itself (C1), or clipWad sigma-hats in adaptive mode (C2)
        uint256 clipW = hook.clipWad();
        if (hook.adaptive()) {
            uint256 sg = hook.sigmaWad() > hook.sigmaFloor() ? hook.sigmaWad() : hook.sigmaFloor();
            clipW = FullMath.mulDiv(clipW, sg, 1e18);
        }
        uint256 clipBps = clipW / 1e14;
        if (clipBps > 5_000) clipBps = 5_000;
        if (clipBps < 20) clipBps = 20;
        r.amp = _u(20, clipBps);
        r.mu = _u(20, 100); // bps per second
        r.t = _u(1, 15);
        r.tBps = _u(100, 3_000);
        _inflationRun(r);
    }

    /// @dev The inflation episode for drawn parameters (also called by the repro).
    function _inflationRun(R memory r) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        r.q = (r.up ? r0 : r1) * r.tBps / 10_000;
        Clock memory ck = _fork();
        Bal memory s0 = _snap(atk);
        _infRun(r, false);
        (int256 d0, int256 d1) = _flow(atk, s0);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        s0 = _snap(atk);
        _infRun(r, true);
        (d0, d1) = _flow(atk, s0);
        r.costA = -_val(d0, d1, p36);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    function _infRun(R memory r, bool attack) internal {
        for (uint256 i; i < r.v; ++i) {
            _next(1);
            _bgAt(i, false, false, r.bg);
            if (attack) {
                uint256 m = _mid36();
                bool upMove = i % 2 == 0;
                _pushTo(atk, upMove ? m * (10_000 + r.amp) / 10_000 : m * (10_000 - r.amp) / 10_000);
            }
        }
        if (attack) {
            // settle back to the external price before the trend (the oscillation's last leg)
            _next(1);
            _pushTo(atk, p36);
        } else {
            _next(1);
        }
        for (uint256 i = 1; i <= r.t; ++i) {
            _next(1);
            p36 = r.up ? p36 * (10_000 + r.mu * BT) / 10_000 : p36 * (10_000 - r.mu * BT) / 10_000;
            if (i == r.t) {
                (bool ok,,) = _buy(atk, r.up, r.q);
                _rec(r, attack, ok);
            }
            if (r.bg) _bgAt(100 + i, false, true, true);
            else _pushTo(user, p36);
        }
    }

    function _rec(R memory r, bool attack, bool ok) internal view {
        uint256 sig = hook.sigmaWad();
        uint256 fee = hook.currentFeeWad();
        uint256 k = hook.effectiveSpread(!r.up);
        if (attack) {
            r.sigA = sig;
            r.feeA = fee;
            r.kA = k;
            r.okA = ok ? 1 : 0;
        } else {
            r.sigH = sig;
            r.feeH = fee;
            r.kH = k;
            r.okH = ok ? 1 : 0;
        }
    }

    // ------------------------------------------------------------------ 1 suppression

    function _suppression(R memory r) internal {
        // shared volatile pre-phase
        muWad = 0;
        sigmaW = cfg == 1 ? _u(2e16, 5e16) : _u(2e15, 5e15);
        regimeLeft = 1_000;
        for (uint256 i; i < 30; ++i) {
            _next(1);
            _bgAt(900 + i, true, true, true);
        }
        // settle: the arbitrageur pulls the pool to p36 in a fresh block
        _next(1);
        _arb(arb);
        p36 = _mid36();
        r.v = _u(2, 30);
        r.amp = cfg == 1 ? _u(200, 2_000) : _u(50, 500); // jump bps
        r.mu = r.amp;
        r.tBps = 0;
        uint256 m = _mid36();
        uint256 tgt = r.up ? m * (10_000 + r.amp) / 10_000 : m * (10_000 - r.amp) / 10_000;
        r.q = r.up ? _outUp(m, tgt) : _outDown(m, tgt);
        Clock memory ck = _fork();
        Bal memory s0 = _snap(atk);
        _supRun(r, false, tgt);
        (int256 d0, int256 d1) = _flow(atk, s0);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        s0 = _snap(atk);
        _supRun(r, true, tgt);
        (d0, d1) = _flow(atk, s0);
        r.costA = -_val(d0, d1, p36);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    function _supRun(R memory r, bool attack, uint256 tgt) internal {
        for (uint256 i; i < r.v; ++i) {
            _next(1);
            _bgAt(i, false, false, r.bg); // noise only (when bg), flat external price
            if (attack) {
                (bool ok,,) = _swap(atk, i % 2 == 0, true, 1);
                if (ok) ++r.dust;
            }
        }
        _next(1);
        p36 = tgt;
        (bool tOk,,) = _buy(atk, r.up, r.q);
        _rec(r, attack, tOk);
    }

    // ------------------------------------------------------------------ output

    function _row(R memory r) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _su(r.variant),
            ",",
            r.up ? "1" : "0",
            ",",
            r.bg ? "1" : "0",
            ",",
            _su(r.v),
            ",",
            _su(r.amp),
            ",",
            _su(r.mu),
            ",",
            _su(r.t),
            ",",
            _su(r.tBps)
        );
        string memory b = string.concat(
            ",",
            _s(r.costH),
            ",",
            _s(r.costA),
            ",",
            _s(r.costH - r.costA),
            ",",
            _su(r.sigH),
            ",",
            _su(r.sigA),
            ",",
            _su(r.feeH),
            ",",
            _su(r.feeA),
            ",",
            _su(r.kH),
            ",",
            _su(r.kA)
        );
        string memory c = string.concat(
            ",", _su(r.dust), ",", _su(r.okH), ",", _su(r.okA), ",", _s(r.dLP), ",", _su(r.tvl)
        );
        _csv("S4", string.concat(a, b, c));
    }
}
