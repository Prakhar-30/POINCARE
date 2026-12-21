// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {McNBase, McBatchRouter} from "./McNBase.sol";

/// @title N1 - batched rounding drain inside one unlock (Balancer V2 Nov 2025, Bunni v2 Sep 2025)
/// @notice Round-2 research family. Balancer's $128M loss came from many exact-out steps inside ONE
///         batchSwap, with amounts crafted so each step's rounding favoured the attacker while a
///         balance sat at a rounding boundary (8-9 wei). Bunni compounded floor roundings over 44
///         tiny withdrawals. S5 ran tiny swaps as separate router calls; this family runs them
///         INSIDE one PoolManager unlock with net settlement at the end (flash accounting), with:
///         - an optional push that drives the output-side reserve down to r* (log-uniform, 1e3 wei
///           to 1e-3 of the reserve) so later steps sit near rounding boundaries;
///         - k = 2-150 micro hops (1 wei to 1e-6 of reserve; exact-out in 70%), alternating or
///           random sides, each amount chosen greedily among amt-1, amt, amt+1, 2amt by the best
///           Lens output/input ratio (precise-amount crafting);
///         - an optional unwind; settlement in tokens or in ERC-6909 claims (mint/burn).
///         Checks per hop inside the unlock: I3 (offset product never decreases), I4, I6 (hop ==
///         mid-unlock Lens quote to the wei). After: I1 and I5 (_checkDetector).
///         Pass: zero I3/I4/I6 violations AND the exact I12 sign test on the router's net flow
///         (tokens + claims) at the episode's tangent point, tolerance 0 wei.
contract McN1BatchRoundingTest is McNBase {
    function setUp() public {
        _nSetUp();
        _csvHeader(
            "N1",
            "seed,config,BT,push,rStar,k,exactOutPct,claims,unwind,hopsOk,hopsFail,i3Bad,i4Bad,i6Bad,d0,d1,piBpsE4,exactI12"
        );
    }

    struct Ep {
        bool push;
        uint256 rStar;
        uint256 k;
        uint256 eoBps;
        bool claims;
        bool unwind;
        int256 d0;
        int256 d1;
        uint256 tvl;
    }

    function testFuzz_N1_batchRounding(uint256 seed) public {
        _episode(seed, 0x0f);
        _brUse();
        Ep memory e;
        e.tvl = _tvl();
        uint256 h0 = _brHold(key.currency0);
        uint256 h1 = _brHold(key.currency1);
        e.push = _coin(6000);
        e.k = _u(2, 150);
        e.eoBps = 7000;
        e.claims = _coin(5000);
        e.unwind = _coin(5000);
        bool outIs0 = _coin(5000); // the reserve the push drains
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 rOut = outIs0 ? r0 : r1;

        uint256 nh = e.k + (e.push ? 1 : 0) + (e.unwind ? 1 : 0);
        McBatchRouter.Hop[] memory hs = new McBatchRouter.Hop[](nh);
        uint256 j;
        if (e.push) {
            e.rStar = _lu(1e3, rOut / 1000 + 1e3);
            if (e.rStar >= rOut) e.rStar = rOut / 2;
            // exact-out of (rOut - rStar) of the out token: zf1 = !outIs0 (selling token1 buys token0)
            hs[j++] = McBatchRouter.Hop(!outIs0, false, rOut - e.rStar, 0, false);
        }
        uint256 ref = e.push ? e.rStar : rOut;
        bool alt = _coin(5000);
        for (uint256 i; i < e.k; ++i) {
            bool exactIn = !_coin(e.eoBps);
            bool zf1 = alt ? (i % 2 == 0) : _coin(5000);
            uint256 amt = _lu(1, ref / 1_000_000 + 2);
            hs[j++] = McBatchRouter.Hop(zf1, exactIn, amt, 0, true);
        }
        if (e.unwind && e.push) {
            // sell back roughly what the push bought (exact-in of the bought token)
            hs[j++] = McBatchRouter.Hop(outIs0, true, (rOut - e.rStar) * _u(50, 100) / 100, 0, false);
        } else if (e.unwind) {
            hs[j++] = McBatchRouter.Hop(_coin(5000), true, _lu(1, ref / 1000 + 2), 0, false);
        }

        McBatchRouter.Stats memory s = br.run(hs, e.claims);
        assertEq(s.i3Bad, 0, "I3: offset product decreased across a hop inside the unlock");
        assertEq(s.i4Bad, 0, "I4: a reserve hit zero");
        assertEq(s.i6Bad, 0, "I6: hop != mid-unlock Lens quote");
        _checkDetector();

        e.d0 = int256(_brHold(key.currency0)) - int256(h0);
        e.d1 = int256(_brHold(key.currency1)) - int256(h1);
        bool ok = _exactRoundTrip(e.d0, e.d1);
        _row(e, s, ok);
        assertTrue(ok, "I12: batched sequence has positive value at the tangent price");
    }

    function _row(Ep memory e, McBatchRouter.Stats memory s, bool ok) internal {
        string memory a = string.concat(
            _pre(), ",", _b2s(e.push), ",", _u2s(e.rStar), ",", _u2s(e.k), ",", _u2s(e.eoBps / 100), ",",
            _b2s(e.claims), ",", _b2s(e.unwind)
        );
        string memory b = string.concat(
            ",", _u2s(s.ok), ",", _u2s(s.failed), ",", _u2s(s.i3Bad), ",", _u2s(s.i4Bad), ",", _u2s(s.i6Bad), ",",
            _i2s(e.d0), ",", _i2s(e.d1), ",", _i2s(_bps(_val(e.d0, e.d1, p36), e.tvl)), ",", _b2s(ok)
        );
        _csv("N1", string.concat(a, b));
    }
}
