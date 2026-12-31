// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {McEcon} from "./McEcon.sol";

/// @title S7 - DCA sandwich and keeper timing (DESIGN.md §5.4, F11)
/// @notice C1 and C3 (the pools with a DCA). One order per episode from the DESIGN grid:
///         amountIn 0.1-20% of the input reserve, slices 1-100, interval 60-3,600 s,
///         maxSlippageBps {10, 50, 100, 500, 10000}, maxSpreadBps {50, 200, 1000, 10000},
///         minPriceWad 0 or market -1..-10%, catchUp and pauseOnTrend on/off; 20% of episodes use
///         the SDK defaults (slippage 50, spread 10000, minPrice 0, catchUp on, pauseOnTrend off).
///         Up to 6 slots are simulated. At every slot the state forks: the honest branch has the
///         keeper fill the slot as the first swap of the block in which it opens; the attacked
///         branch runs one of:
///         0 same block: front-run (push the mid against the order by u * maxSlippage, u in
///           [0.2, 1.5]; 0.1-10% when slippage is off), the slice, back-run;
///         1 cross block, colluding keeper: push at the end of block N, the keeper fills first in
///           N+1, unwind;
///         2 cross block, public schedule (no keeper role): the same push; in N+1 the arbitrageur
///           trades first in half the episodes, then the honest keeper fills, then the unwind;
///         3 withhold / catch-up: a colluding keeper skips k in [1, 3] slots, then a cross-block
///           push and the catch-up slice;
///         4 grief: 2-8 blocks of pushes with the order's side arm its spread so the slot stalls
///           (SpreadTooHigh / TrendAgainst / PriceMoved), then unwind.
///         The episode then continues from the attacked state. One CSV row per slot.
///         Hard checks: I10 (every fill >= minOut >= the limit; escrow covers `remaining`; only the
///         owner or a keeper fills; cancel refunds exactly `remaining`), I1/I3-I6 on every routed
///         swap and I5 after every slice; same block with slippage < 10000: the attacked fill's
///         price >= the honest fill's price * (1 - slip)^2 (the mid-move guard and the fill-vs-
///         fair-mid guard each allow `slip`).
contract McS7DcaTest is McEcon {
    struct O {
        uint256 attack;
        bool zf1;
        uint256 amtBps;
        uint32 slices;
        uint32 interval;
        uint16 slip;
        uint16 spreadCap;
        uint256 discBps; // 0 = no limit
        bool sdk;
        bool catchUp;
        bool pot;
        uint256 id;
        uint256 kSkip;
        uint256 slot;
        uint256 pushBps;
        bool arbFirst;
        int256 piCum;
    }

    struct S {
        bool hOk;
        uint256 hIn;
        uint256 hOut;
        uint8 hStatus;
        bool aOk;
        uint256 aIn;
        uint256 aOut;
        uint8 aStatus;
        uint256 limitOut;
        int256 pi;
        int256 shortBpsE4; // price shortfall vs the honest fill, bps * 1e4
        int256 shortExtBpsE4; // vs p_ext
        int256 headroomBpsE4; // fill above the limit
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader(
            "S7",
            "seed,config,BT,attack,zf1,amtBps,slices,interval,slip,spreadCap,discBps,sdk,catchUp,pauseOnTrend,slot,pushBps,arbFirst,hOk,hStatus,aOk,aStatus,hIn,hOut,aIn,aOut,shortBpsE4,shortExtBpsE4,headroomBpsE4,pi,piCum"
        );
    }

    function testFuzz_S7_dca(uint256 seed) public {
        _episode(seed, 0x05);
        O memory o = _draw();
        o.id = _create(o);
        // only the owner or a keeper fills (I10)
        vm.prank(atk);
        vm.expectRevert(PoincareDCA.NotAuthorized.selector);
        dca.executeSlice(o.id);
        uint256 n = o.slices < 6 ? o.slices : 6;
        for (uint256 j; j < n; ++j) {
            o.slot = j;
            _slot(o);
            _escrow(o);
            if (dca.getOrder(o.id).remaining == 0) break;
        }
        _closeOut(o);
    }

    function _draw() internal returns (O memory o) {
        o.attack = _u(0, 4);
        o.zf1 = _coin(5000);
        o.amtBps = _u(10, 2_000);
        o.slices = uint32(_u(1, 100));
        o.interval = uint32(_u(60, 3_600));
        uint16[5] memory slips = [uint16(10), 50, 100, 500, 10_000];
        uint16[4] memory caps = [uint16(50), 200, 1_000, 10_000];
        o.slip = slips[_u(0, 4)];
        o.spreadCap = caps[_u(0, 3)];
        o.discBps = _coin(3333) ? 0 : _u(100, 1_000);
        o.catchUp = _coin(5000);
        o.pot = _coin(5000);
        o.sdk = _coin(2000);
        if (o.sdk) {
            o.slip = 50;
            o.spreadCap = 10_000;
            o.discBps = 0;
            o.catchUp = true;
            o.pot = false;
        }
        o.kSkip = _u(1, 3);
        o.arbFirst = _coin(5000);
    }

    function _create(O memory o) internal returns (uint256 id) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 amt = (o.zf1 ? r0 : r1) * o.amtBps / 10_000;
        if (amt < o.slices) amt = o.slices;
        uint256 minPrice;
        if (o.discBps > 0) {
            // out per 1 in, WAD, at the mid less the discount
            uint256 m = _mid36();
            uint256 px = o.zf1 ? FullMath.mulDiv(m, 1e18, 1e36) : FullMath.mulDiv(1e36, 1e18, m);
            minPrice = px * (10_000 - o.discBps) / 10_000;
        }
        uint64 start = uint64(block.timestamp + o.interval);
        PoincareDCA.OrderParams memory p = PoincareDCA.OrderParams({
            zeroForOne: o.zf1,
            amountIn: uint128(amt),
            slices: o.slices,
            interval: o.interval,
            startTime: start,
            deadline: start + uint64(o.slices) * o.interval,
            maxSpreadBps: o.spreadCap,
            pauseOnTrend: o.pot,
            catchUp: o.catchUp,
            maxSlippageBps: o.slip,
            minPriceWad: minPrice,
            recipient: address(0)
        });
        vm.prank(user);
        id = dca.createOrder(p);
    }

    // ------------------------------------------------------------------ one slot

    function _slot(O memory o) internal {
        PoincareDCA.Order memory ord = dca.getOrder(o.id);
        uint256 opensAt = uint256(ord.startTime) + o.slot * o.interval;
        // quiet blocks up to block N, the last block before the slot opens
        uint256 blocksToOpen = opensAt > block.timestamp ? _blocksFor(opensAt - block.timestamp) : 1;
        if (blocksToOpen > 2) _next(blocksToOpen - 2);
        uint256 g = o.attack == 4 ? _u(2, 8) : 0;
        o.pushBps = o.attack == 0 && o.slip < 10_000 ? o.slip * _u(20, 150) / 100 : _lu(10, 1_000);
        if (o.pushBps == 0) o.pushBps = 1;
        // block N (world), shared by both branches
        _next(1);
        _bgAt(o.slot * 10, true, true, true);
        S memory s;
        Clock memory ck = _fork();
        // honest: the keeper fills as the first swap of block N+1
        _next(1);
        if (block.timestamp < opensAt) vm.warp(opensAt);
        (s.hOk, s.hIn, s.hOut, s.hStatus) = _exec(o.id);
        _back(ck);
        // attacked
        Bal memory sa = _snap(atk);
        _attacked(o, s, g, opensAt);
        (int256 d0, int256 d1) = _flow(atk, sa);
        s.pi = _val(d0, d1, p36);
        o.piCum += s.pi;
        _measure(o, s);
        _row(o, s);
    }

    function _attacked(O memory o, S memory s, uint256 g, uint256 opensAt) internal {
        uint256 got;
        bool pz;
        if (o.attack == 1 || o.attack == 2 || (o.attack == 3 && o.slot == o.kSkip)) {
            (got, pz) = _pushAgainst(o, o.pushBps); // end of block N
        } else if (o.attack == 4) {
            // grief: g blocks of pushes with the order's side (rolled back to block N's clock)
            for (uint256 i; i < g; ++i) {
                (uint256 gg, bool gz) = _pushAgainst(o, o.pushBps);
                got += gg;
                pz = gz;
                if (i + 1 < g) _next(1);
            }
        }
        _next(1);
        if (block.timestamp < opensAt) vm.warp(opensAt);
        if (o.attack == 0) (got, pz) = _pushAgainst(o, o.pushBps);
        if (o.attack == 2 && o.arbFirst) _arb(arb);
        if (o.attack == 3 && o.slot < o.kSkip) {
            // the colluding keeper withholds this slot
            s.aStatus = 255;
        } else {
            (s.aOk, s.aIn, s.aOut, s.aStatus) = _exec(o.id);
        }
        if (got > 0) _swap(atk, !pz, true, got); // unwind
    }

    /// @dev Push the mid against the order by `bps`: down for a seller of token0, up for a buyer.
    function _pushAgainst(O memory o, uint256 bps) internal returns (uint256 got, bool pz) {
        uint256 m = _mid36();
        uint256 tgt = o.zf1 ? m * (10_000 - (bps > 9_000 ? 9_000 : bps)) / 10_000 : m * (10_000 + bps) / 10_000;
        bool ok;
        (ok,, got, pz) = _pushTo(atk, tgt);
        if (!ok) got = 0;
    }

    function _exec(uint256 id) internal returns (bool ok, uint256 amtIn, uint256 out, uint8 st) {
        PoincareDCA.Preview memory pv = dca.canExecute(id);
        st = uint8(pv.status);
        if (pv.status != PoincareDCA.Status.Ready) return (false, 0, 0, st);
        PoincareDCA.Order memory ord = dca.getOrder(id);
        vm.prank(keeper);
        try dca.executeSlice(id) returns (uint256 v) {
            ok = true;
            out = v;
            amtIn = pv.amountIn;
        } catch {}
        _checkDetector();
        if (ok) {
            // I10: every fill >= minOut >= the limit price
            assertGe(out, pv.minOut, "I10: fill below the previewed minOut");
            if (ord.minPriceWad > 0) {
                uint256 lim = (amtIn * ord.minPriceWad + 1e18 - 1) / 1e18;
                assertGe(pv.minOut, lim, "I10: minOut below the limit");
                assertGe(out, lim, "I10: fill below the order's limit price");
            }
        }
    }

    function _measure(O memory o, S memory s) internal view {
        PoincareDCA.Order memory ord = dca.getOrder(o.id);
        if (s.aOk) {
            // vs p_ext: what the input is worth at the external price
            uint256 fair = o.zf1 ? FullMath.mulDiv(s.aIn, p36, 1e36) : FullMath.mulDiv(s.aIn, 1e36, p36);
            if (fair > 0) s.shortExtBpsE4 = _bps(int256(fair) - int256(s.aOut), fair);
            if (ord.minPriceWad > 0) {
                s.limitOut = (s.aIn * ord.minPriceWad + 1e18 - 1) / 1e18;
                if (s.limitOut > 0) s.headroomBpsE4 = _bps(int256(s.aOut) - int256(s.limitOut), s.limitOut);
            }
        }
        if (s.aOk && s.hOk && s.hIn > 0 && s.aIn > 0) {
            // price shortfall: 1 - (aOut/aIn) / (hOut/hIn)
            uint256 aScaled = FullMath.mulDiv(s.aOut, s.hIn, s.aIn); // attacked out at the honest size
            s.shortBpsE4 = _bps(int256(s.hOut) - int256(aScaled), s.hOut);
            if (o.attack == 0 && o.slip < 10_000) {
                uint256 keep = uint256(10_000 - o.slip) * (10_000 - o.slip);
                assertGe(aScaled * 1e8 + 1e8, s.hOut * keep, "S7: same-block shortfall above the slippage bound");
            }
        }
    }

    function _escrow(O memory o) internal view {
        PoincareDCA.Order memory ord = dca.getOrder(o.id);
        Currency inC = o.zf1 ? key.currency0 : key.currency1;
        assertGe(_bal(inC, address(dca)), ord.remaining + _feesOwed(dca, inC), "I10: DCA escrow below remaining + fees");
    }

    function _closeOut(O memory o) internal {
        PoincareDCA.Order memory ord = dca.getOrder(o.id);
        if (ord.remaining == 0 || ord.cancelled) return;
        uint256 b = _bal(o.zf1 ? key.currency0 : key.currency1, user);
        vm.prank(user);
        uint256 refunded = dca.cancel(o.id);
        assertEq(refunded, ord.remaining, "I10: cancel refunded != remaining");
        assertEq(_bal(o.zf1 ? key.currency0 : key.currency1, user) - b, ord.remaining, "I10: refund not received");
    }

    // ------------------------------------------------------------------ output

    function _row(O memory o, S memory s) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _su(o.attack),
            ",",
            o.zf1 ? "1" : "0",
            ",",
            _su(o.amtBps),
            ",",
            _su(o.slices),
            ",",
            _su(o.interval),
            ",",
            _su(o.slip),
            ",",
            _su(o.spreadCap),
            ",",
            _su(o.discBps),
            ",",
            o.sdk ? "1" : "0"
        );
        string memory b = string.concat(
            ",",
            o.catchUp ? "1" : "0",
            ",",
            o.pot ? "1" : "0",
            ",",
            _su(o.slot),
            ",",
            _su(o.pushBps),
            ",",
            o.arbFirst ? "1" : "0",
            ",",
            s.hOk ? "1" : "0",
            ",",
            _su(s.hStatus),
            ",",
            s.aOk ? "1" : "0",
            ",",
            _su(s.aStatus)
        );
        string memory c = string.concat(
            ",",
            _su(s.hIn),
            ",",
            _su(s.hOut),
            ",",
            _su(s.aIn),
            ",",
            _su(s.aOut),
            ",",
            _s(s.shortBpsE4),
            ",",
            _s(s.shortExtBpsE4),
            ",",
            _s(s.headroomBpsE4),
            ",",
            _s(s.pi),
            ",",
            _s(o.piCum)
        );
        _csv("S7", string.concat(a, b, c));
    }
}
