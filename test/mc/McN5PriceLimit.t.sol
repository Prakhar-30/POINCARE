// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {McNBase, McBatchRouter} from "./McNBase.sol";

/// @title N5 - sqrtPriceLimitX96 edge cases on a NoOp (custom-curve) hook
/// @notice Round-2 research family (Uniswap v4 security framework "custom accounting / NoOp";
///         Sherlock v4 contest M-13 "price limit used as the price range"; round-1 note
///         "sqrtPriceLimitX96 ignored: Partly, known"). Poincaré absorbs every swap in beforeSwap,
///         so v4's Pool.swap returns before it checks the limit and slot0 stays at the cosmetic 1:1.
///         This family MEASURES what a caller that relies only on a price limit gets. Each episode:
///         one swap through PoolManager.swap with a limit drawn from {0, MIN, MIN+1, MAX-1, MAX,
///         slot0 (2^96), wrong side of slot0, the hook's true mid -/+ 0.1-5% (what a careful
///         integrator sets)}, size log-uniform 1e-6 to 30% of the input reserve, then an optional
///         reversing hop in the same unlock.
///         Metrics: executed (y/n) per limit class; "breach" = executed at an average price beyond
///         the limit read against the hook's real mid, and its size in bps.
///         Hard checks: I3/I4/I6 per hop, I1/I5 after, exact I12 on the round trip.
///         Pass: hard checks hold. The breach rate is a documented, known property (no new finding
///         unless an INVALID limit is accepted in a way that changes accounting, which I12 catches).
contract McN5PriceLimitTest is McNBase {
    uint160 constant MIN_SQRT = 4295128739;
    uint160 constant MAX_SQRT = 1461446703485210103287273052203988822378723970342;

    function setUp() public {
        _nSetUp();
        _csvHeader("N5", "seed,config,BT,limitClass,zf1,exactIn,amt,executed,breach,breachBps,reverse,d0,d1,exactI12");
    }

    function _midSqrtX96() internal view returns (uint256) {
        return FixedPointMathLib.sqrt(FullMath.mulDiv(_mid36(), 1 << 192, 1e36));
    }

    struct E {
        uint256 h0;
        uint256 h1;
        uint256 b0;
        uint256 b1;
        uint256 cls;
        bool zf1;
        bool exactIn;
        uint256 amt;
        uint160 lim;
        bool reverse;
        bool executed;
        bool breach;
        uint256 breachBps;
        int256 d0;
        int256 d1;
    }

    function _limit(E memory e) internal returns (uint160 lim) {
        uint256 mSq = _midSqrtX96();
        uint256 tolBps = _u(10, 500);
        uint256 cls = e.cls;
        if (cls == 0) lim = 1; // below MIN: invalid
        else if (cls == 1) lim = MIN_SQRT;
        else if (cls == 2) lim = MIN_SQRT + 1;
        else if (cls == 3) lim = MAX_SQRT - 1;
        else if (cls == 4) lim = MAX_SQRT;
        else if (cls == 5) lim = uint160(1 << 96);
        else if (cls == 6) lim = e.zf1 ? uint160(3 << 96) : uint160(1 << 95); // wrong side of slot0
        else {
            uint256 f = e.zf1
                ? FixedPointMathLib.sqrt((10_000 - tolBps) * 1e32)
                : FixedPointMathLib.sqrt((10_000 + tolBps) * 1e32);
            uint256 l = FullMath.mulDiv(mSq, f, 1e18);
            if (l <= MIN_SQRT) l = MIN_SQRT + 1;
            if (l >= MAX_SQRT) l = MAX_SQRT - 1;
            lim = uint160(l);
        }
    }

    function testFuzz_N5_priceLimit(uint256 seed) public {
        _episode(seed, 0x0f);
        _brUse();
        E memory e;
        e.h0 = _brHold(key.currency0);
        e.h1 = _brHold(key.currency1);
        e.cls = _u(0, 8);
        e.zf1 = _coin(5000);
        e.exactIn = _coin(6000);
        {
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rin = e.zf1 ? r0 : r1;
            uint256 rout = e.zf1 ? r1 : r0;
            e.amt = e.exactIn ? _lu(rin / 1_000_000 + 1, rin * 3 / 10) : _lu(rout / 1_000_000 + 1, rout * 3 / 10);
        }
        e.lim = _limit(e);
        e.reverse = _coin(5000);
        e.b0 = _brHold(key.currency0);
        e.b1 = _brHold(key.currency1);
        McBatchRouter.Hop[] memory one = new McBatchRouter.Hop[](1);
        one[0] = McBatchRouter.Hop(e.zf1, e.exactIn, e.amt, e.lim, false);
        McBatchRouter.Stats memory s = br.run(one, false);
        assertEq(s.i3Bad + s.i4Bad + s.i6Bad, 0, "I3/I4/I6 on a limit hop");
        _checkDetector();
        e.executed = s.ok == 1;
        if (e.executed) _afterHop(e);
        e.d0 = int256(_brHold(key.currency0)) - int256(e.h0);
        e.d1 = int256(_brHold(key.currency1)) - int256(e.h1);
        bool ok = _exactRoundTrip(e.d0, e.d1);
        _row(e, ok);
        assertTrue(ok, "I12: limit swap round trip has positive value");
    }

    function _row(E memory e, bool ok) internal {
        string memory x = string.concat(
            _pre(), ",", _u2s(e.cls), ",", _b2s(e.zf1), ",", _b2s(e.exactIn), ",", _u2s(e.amt), ",", _b2s(e.executed)
        );
        string memory y = string.concat(
            ",", _b2s(e.breach), ",", _u2s(e.breachBps), ",", _b2s(e.reverse), ",", _i2s(e.d0), ",", _i2s(e.d1), ",", _b2s(ok)
        );
        _csv("N5", string.concat(x, y));
    }

    function _afterHop(E memory e) internal {
        uint256 in_ = e.zf1 ? e.b0 - _brHold(key.currency0) : e.b1 - _brHold(key.currency1);
        uint256 out_ = e.zf1 ? _brHold(key.currency1) - e.b1 : _brHold(key.currency0) - e.b0;
        if (in_ > 0 && out_ > 0) {
            uint256 lim36 = FullMath.mulDiv(FullMath.mulDiv(uint256(e.lim), uint256(e.lim), 1 << 96), 1e36, 1 << 96);
            uint256 avg36 = e.zf1 ? FullMath.mulDiv(out_, 1e36, in_) : FullMath.mulDiv(in_, 1e36, out_);
            if (e.zf1 && avg36 < lim36) {
                e.breach = true;
                e.breachBps = FullMath.mulDiv(lim36 - avg36, 10_000, lim36);
            } else if (!e.zf1 && avg36 > lim36) {
                e.breach = true;
                e.breachBps = lim36 == 0 ? type(uint32).max : FullMath.mulDiv(avg36 - lim36, 10_000, lim36);
            }
        }
        if (e.reverse) {
            McBatchRouter.Hop[] memory r = new McBatchRouter.Hop[](1);
            r[0] = McBatchRouter.Hop(!e.zf1, true, out_, 0, false);
            McBatchRouter.Stats memory s = br.run(r, false);
            assertEq(s.i3Bad + s.i4Bad + s.i6Bad, 0, "I3/I4/I6 on the reverse hop");
            _checkDetector();
        }
    }
}
