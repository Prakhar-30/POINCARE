// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {McNBase} from "./McNBase.sol";

/// @title N7 - spot-quote / sampled-price consumers (SpiralCom Sep 2026, Impermax Apr 2025,
///         KiloEx Apr 2025, Bunni TOB-BUNNI-11 TWAP manipulation)
/// @notice Round-2 research family. Integrators that read Poincaré views as a price can be moved.
///         This family prices the attack for each view and pins the one property that makes the
///         sampled price harder to move than the spot mid:
///         - block N: (optional earlier swap), then the attacker pushes the mid by X (50-2000 bps,
///           random direction) with one exact-out sized in closed form;
///         - hard check (invariant 4 applied to the views): within block N the push leaves
///           lastSampledMid / lastSampledPriceWad at the block's opening sample;
///         - block N+1: midPriceWad is still pushed before any swap; a third party's tiny swap
///           samples, so lastSampledPriceWad now reports the pushed mid; more noise swaps in N+1
///           must not change it (hard check); the attacker unwinds after the read.
///         Metrics: achieved shift of midPriceWad (same block) and of lastSampledPriceWad (next
///         block), attacker cost in bps of TVL (p_ext constant), cost per 1% of shift.
///         Hard checks: the two same-block immutability checks, I1/I3-I6 on every swap, exact I12.
///         The cost distribution is integrator guidance (INTEGRATING.md), not a contract finding.
contract McN7SpotOracleTest is McNBase {
    struct Ep {
        uint256 xBps;
        bool down;
        bool preSampled;
        uint256 midShiftBps;
        uint256 sampShiftBps;
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
        uint256 tvl;
        uint256 got;
    }

    function setUp() public {
        _nSetUp();
        _csvHeader("N7", "seed,config,BT,xBps,down,preSampled,noise,midShiftBps,sampShiftBps,costBpsE4,costPerPctBpsE4,exactI12");
    }

    function _shift(uint256 a, uint256 b) internal pure returns (uint256) {
        return a > b ? FullMath.mulDiv(a - b, 10_000, b) : FullMath.mulDiv(b - a, 10_000, b);
    }

    function testFuzz_N7_spotOracle(uint256 seed) public {
        _episode(seed, 0x0f);
        Ep memory e;
        e.tvl = _tvl();
        e.b0 = _bal(key.currency0, atk);
        e.b1 = _bal(key.currency1, atk);
        e.xBps = _lu(50, 2000);
        e.down = _coin(5000);
        _next(1);
        uint256 m0 = _mid36();
        e.preSampled = _coin(5000);
        if (e.preSampled) {
            (uint256 r0, uint256 r1) = hook.reserves();
            bool z = _coin(5000);
            _swap(noise, z, true, _lu(1, (z ? r0 : r1) / 100_000 + 2));
            m0 = _mid36();
        }
        uint256 sampledBefore = hook.lastSampledMid();
        // push (exact-out, closed form on the offset curve)
        {
            (uint256 r0, uint256 r1) = hook.reserves();
            (uint256 a, uint256 b) = hook.baseOffsets();
            uint256 m = _mid36();
            if (e.down) {
                // sell token0: Y' = Y sqrt(m'/m)
                uint256 Y = r1 + b;
                uint256 y2 = FullMath.mulDiv(Y, FixedPointMathLib.sqrt((10_000 - e.xBps) * 1e32), 1e18);
                uint256 out = Y - y2;
                if (out >= r1) out = r1 - 1;
                (,, e.got) = _swap(atk, true, false, out);
            } else {
                uint256 X = r0 + a;
                uint256 x2 = FullMath.mulDiv(X, 1e18, FixedPointMathLib.sqrt((10_000 + e.xBps) * 1e32));
                uint256 out = X - x2;
                if (out >= r0) out = r0 - 1;
                (,, e.got) = _swap(atk, false, false, out);
            }
            m;
        }
        uint256 sampledAfterPush = hook.lastSampledMid();
        if (e.preSampled) {
            assertEq(sampledAfterPush, sampledBefore, "N7: same-block push moved the sampled mid");
        } else if (e.got > 0) {
            assertEq(sampledAfterPush, m0, "N7: first-swap sample is not the pre-push mid");
        }
        e.midShiftBps = _shift(_mid36(), m0);
        // block N+1: a swap samples, then optional third-party noise
        uint256 nn;
        _next(1);
        {
            (uint256 r0, uint256 r1) = hook.reserves();
            _swap(atk, true, true, r0 / 1_000_000 + 1); // the sampling swap (anyone; here the attacker)
            uint256 s1 = hook.lastSampledMid();
            e.sampShiftBps = _shift(s1, m0);
            nn = _coin(5000) ? 0 : _u(1, 3);
            for (uint256 i; i < nn; ++i) {
                bool z = _coin(5000);
                _swap(noise, z, true, _lu(1, (z ? r0 : r1) / 50));
            }
            assertEq(hook.lastSampledMid(), s1, "N7: later swaps in the block moved the sampled mid");
        }
        // unwind what the push bought
        if (e.got > 0) _swap(atk, !e.down, true, e.got);
        e.d0 = int256(_bal(key.currency0, atk)) - int256(e.b0);
        e.d1 = int256(_bal(key.currency1, atk)) - int256(e.b1);
        bool ex = _exactRoundTrip(e.d0, e.d1);
        int256 cost = -_bps(_val(e.d0, e.d1, p36), e.tvl);
        int256 perPct = e.sampShiftBps == 0 ? int256(0) : cost * 100 / int256(e.sampShiftBps);
        string memory a = string.concat(
            _pre(), ",", _u2s(e.xBps), ",", _b2s(e.down), ",", _b2s(e.preSampled), ",", _u2s(nn), ",", _u2s(e.midShiftBps), ",",
            _u2s(e.sampShiftBps)
        );
        _csv("N7", string.concat(a, ",", _i2s(cost), ",", _i2s(perPct), ",", _b2s(ex)));
        // I12 is exact only with no third-party flow between push and unwind
        if (nn == 0) assertTrue(ex, "I12: oracle push-and-unwind has positive value at constant p_ext");
    }
}
