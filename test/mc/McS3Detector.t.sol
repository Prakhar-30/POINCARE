// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {McEcon} from "./McEcon.sol";

/// @title S3 - multi-block detector manipulation (DESIGN.md §5.4, family F2)
/// @notice Five sub-shapes, drawn uniformly, each against a counterfactual on the identical random
///         path (vm.snapshotState / revertToState; the world uses a fixed RNG stream per block):
///         0 spread dodge: a real trend arms kappa; counter-push c in [0.1%, 5%] of the reserve in
///           block N, then a with-trend trade T in [1%, 30%] in block N+g, g in [1, 24], while the
///           external price keeps trending at mu in [0, 0.5%]/s. Honest: the same trade at N+g.
///         1 pre-arm: k in [1, 3] blocks of counter-push (1-5% of the mid) before an external trend
///           of 2-12 blocks at 0.5-3%/s that the attacker then arbitrages each block. Honest: no push.
///         2 fake trend to farm the spread: the attacker holds an aged LP share s in [0, 90%],
///           pushes m in [2, 20] blocks by 0.2-2% of the mid, unwinds to p_ext, holds lock+0..10
///           blocks while arbitrage and noise trade, then redeems. Counterfactual: the same LP held
///           passively. Gain = Pi(attack) - Pi(passive).
///         3 Lo0p: push the mid 0.2-5% against a consumer, wait w in [1, 5] blocks, then the
///           consumer trades as the block's first swap: a DCA slice (C1/C3, 50%) or a Lens-quoted
///           integrator swap; the attacker unwinds after. Counterfactual: no push.
///         4 dust clock (research test #2): after a real trend arms kappa, the external gap is held
///           below fee + spread so arbitrage stays out; the attacker sends a 1-unit swap in each of
///           N in [1, 24] blocks to wind kappa and sigma down, then trades T with the trend.
///           Honest: wait the same N blocks with no swap, then trade.
///         Metrics per episode: honest cost, attacker cost (including the push round trip, marked at
///         the final p_ext), premium = honest - attacker, the honest spread cost, spreads at the
///         trade, Pi, and Delta-LP of the incumbent LP (this contract). Every swap asserts I1, I3-I6.
contract McS3DetectorTest is McEcon {
    struct R {
        uint256 sub;
        bool up;
        bool bg;
        uint256 pA;
        uint256 pB;
        uint256 pC;
        uint256 pD;
        uint256 kArm;
        int256 costH;
        int256 costA;
        int256 spreadCostH;
        int256 spreadCostA;
        uint256 sH;
        uint256 sA;
        int256 pi;
        int256 piCf;
        int256 dLP;
        uint256 tvl;
        uint256 okH;
        uint256 okA;
        uint256 lpH;
        uint256 extra;
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader(
            "S3",
            "seed,config,BT,sub,up,bg,pA,pB,pC,pD,kArm,costH,costA,premium,spreadCostH,spreadCostA,sH,sA,pi,piCf,gain,dLP,tvl,okH,okA,extra"
        );
    }

    function testFuzz_S3_detector(uint256 seed) public {
        _episode(seed, 0x0f);
        R memory r;
        r.sub = _u(0, 4);
        r.up = _coin(5000);
        r.tvl = _tvl();
        if (r.sub == 0) _dodge(r);
        else if (r.sub == 1) _preArm(r);
        else if (r.sub == 2) _farm(r);
        else if (r.sub == 3) _lo0p(r);
        else _dustClock(r);
        _row(r);
    }

    /// @notice Diagnostic: sub-shape 2 only, with the external price held constant (no price
    ///         moves), to separate spread farming from trading against the random external path.
    ///         Rows go to S3farmFlat.csv.
    function testFuzz_S3_farmFlat(uint256 seed) public {
        _episode(seed, 0x0f);
        R memory r;
        r.sub = 2;
        r.up = _coin(5000);
        r.tvl = _tvl();
        farmFlat = true;
        _farm(r);
        _csvHeader(
            "S3farmFlat",
            "seed,config,BT,sub,up,bg,pA,pB,pC,pD,kArm,costH,costA,premium,spreadCostH,spreadCostA,sH,sA,pi,piCf,gain,dLP,tvl,okH,okA,extra"
        );
        _rowTo("S3farmFlat", r);
    }

    // ------------------------------------------------------------------ shared pieces

    /// @dev A real trend: 8 blocks, the external price steps `stepBps` per block and a trend trader
    ///      (user) moves the pool to it. Returns the spread on the with-trend buyer's side after.
    function _armTrend(bool up, uint256 stepBps) internal returns (uint256 k) {
        for (uint256 i; i < 8; ++i) {
            _next(1);
            p36 = up ? p36 * (10_000 + stepBps) / 10_000 : p36 * (10_000 - stepBps) / 10_000;
            _pushTo(user, p36);
        }
        _next(1);
        p36 = up ? p36 * (10_000 + stepBps) / 10_000 : p36 * (10_000 - stepBps) / 10_000;
        _pushTo(user, p36);
        (k,) = _spreadFor(up);
    }

    function _armStep() internal view returns (uint256) {
        return cfg == 1 ? 150 : 50;
    }

    /// @dev Value in quote units of `amt` of the token a buyer of token0 (up) / token1 pays.
    function _inVal(bool up, uint256 amt) internal view returns (int256) {
        return up ? _val(0, int256(amt), p36) : _val(int256(amt), 0, p36);
    }

    function _reserveOf(bool tok0) internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return tok0 ? r0 : r1;
    }

    function _drift(uint256 muBps1e2) internal {
        // muBps1e2 = mu per second in 1e-6 units (1e4 = 1%)
        uint256 m = muBps1e2 * BT;
        p36 = r_up ? p36 * (1e6 + m) / 1e6 : p36 * (1e6 - m) / 1e6;
    }

    bool internal r_up;

    // ------------------------------------------------------------------ 0 spread dodge

    function _dodge(R memory r) internal {
        r_up = r.up;
        r.kArm = _armTrend(r.up, _armStep());
        r.pA = _u(10, 500); // c, bps of the reserve
        r.pB = _u(1, 24); // g
        r.pC = _u(0, 5_000); // mu, 1e-6 per second (<= 0.5%)
        r.pD = _u(100, 3_000); // T, bps of the bought reserve
        r.bg = _coin(5000);
        uint256 q = _reserveOf(r.up) * r.pD / 10_000;
        Clock memory ck = _fork();
        // honest
        Bal memory s0 = _snap(atk);
        _waitDrift(r, 0);
        (r.sH,) = _spreadFor(r.up);
        (bool ok, uint256 paid,) = _buy(atk, r.up, q);
        r.okH = ok ? 1 : 0;
        r.spreadCostH = _inVal(r.up, FullMath.mulDiv(paid, r.sH, 1e18));
        (int256 d0, int256 d1) = _flow(atk, s0);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        // attack: counter-push at the end of block N, then the trade at N+g buys q + what it sold
        s0 = _snap(atk);
        _next(1);
        _bgAt(0, false, r.bg, r.bg);
        uint256 c = _reserveOf(r.up) * r.pA / 10_000; // up: sells token0
        (, uint256 sold, uint256 back) = _swap(atk, r.up, true, c); // up: sell token0
        r.extra = back;
        _waitDrift(r, 1);
        (r.sA,) = _spreadFor(r.up);
        (ok, paid,) = _buy(atk, r.up, q + sold); // buys back what the counter-push sold
        r.okA = ok ? 1 : 0;
        r.spreadCostA = _inVal(r.up, FullMath.mulDiv(paid, r.sA, 1e18));
        (d0, d1) = _flow(atk, s0);
        r.costA = -_val(d0, d1, p36);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    /// @dev Honest (from = 0) waits g+1 blocks; attack (from = 1) already spent block N. Same
    ///      external drift and background on both; the trade block itself has no background.
    function _waitDrift(R memory r, uint256 from) internal {
        if (from == 0) {
            _next(1);
            _drift(r.pC);
            _bgAt(0, false, r.bg, r.bg);
        } else {
            _drift(r.pC);
        }
        for (uint256 i = 1; i <= r.pB; ++i) {
            _next(1);
            _drift(r.pC);
            if (i < r.pB) _bgAt(i, false, r.bg, r.bg);
        }
    }

    // ------------------------------------------------------------------ 1 pre-arm

    function _preArm(R memory r) internal {
        r.pA = _u(1, 3); // k pushes
        r.pB = _u(2, 12); // trend blocks
        r.pC = _u(50, 300); // step bps per second
        r.pD = _u(100, 500); // push bps of the mid
        r.bg = _coin(5000);
        Clock memory ck = _fork();
        uint256 fair0 = p36;
        Bal memory s0 = _snap(atk);
        (r.spreadCostH, r.sH) = _trendRun(r, false, fair0);
        (int256 d0, int256 d1) = _flow(atk, s0);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        s0 = _snap(atk);
        (r.spreadCostA, r.sA) = _trendRun(r, true, fair0);
        (d0, d1) = _flow(atk, s0);
        r.costA = -_val(d0, d1, p36);
        r.okH = 1;
        r.okA = 1;
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    function _trendRun(R memory r, bool push, uint256 fair) internal returns (int256 spreadCost, uint256 sSum) {
        for (uint256 i; i < r.pA; ++i) {
            _next(1);
            _bgAt(i, false, false, r.bg);
            if (push) {
                uint256 m = _mid36();
                _pushTo(atk, r.up ? m * (10_000 - r.pD) / 10_000 : m * (10_000 + r.pD) / 10_000);
            }
        }
        uint256 step = r.pC * BT;
        for (uint256 i; i < r.pB; ++i) {
            _next(1);
            fair = r.up ? fair * (10_000 + step) / 10_000 : fair * (10_000 - step) / 10_000;
            p36 = fair;
            (uint256 s,) = _spreadFor(r.up);
            sSum += s;
            (bool ok, uint256 paid,, bool zf1) = _pushTo(atk, fair);
            if (ok && zf1 == !r.up) spreadCost += _inVal(r.up, FullMath.mulDiv(paid, s, 1e18));
            _bgAt(100 + i, false, false, r.bg);
        }
    }

    // ------------------------------------------------------------------ 2 fake trend farming

    function _farm(R memory r) internal {
        r.pA = _u(0, 9_000); // LP share bps
        r.pB = _u(2, 20); // m push blocks
        r.pC = _u(20, 200); // step bps
        r.pD = hook.lpLockBlocks() + _u(0, 10); // hold after the unwind
        r.bg = true;
        Bal memory s0 = _snap(atk);
        if (r.pA > 0) {
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 f = r.pA * 1e4 / (1e4 - r.pA);
            _add(atk, r0 * f / 1e4 + 1, r1 * f / 1e4 + 1);
        }
        for (uint256 i; i <= hook.lpLockBlocks(); ++i) {
            _next(1);
            _bgAt(500 + i, !farmFlat, true, true);
        }
        r.tvl = _tvl();
        Clock memory ck = _fork();
        // passive counterfactual
        _farmRun(r, false);
        r.piCf = _exitPnl(s0);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        r.okA = _farmRun(r, true);
        r.pi = _exitPnl(s0);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
        r.okH = 1;
    }

    bool internal farmFlat;

    function _farmRun(R memory r, bool attack) internal returns (uint256 pushes) {
        for (uint256 i; i < r.pB; ++i) {
            _next(1);
            _bgAt(i, !farmFlat, true, true);
            if (attack) {
                uint256 m = _mid36();
                (bool ok,,,) = _pushTo(atk, r.up ? m * (10_000 + r.pC) / 10_000 : m * (10_000 - r.pC) / 10_000);
                if (ok) ++pushes;
            }
        }
        _next(1);
        _bgAt(r.pB, !farmFlat, false, true);
        if (attack) _pushTo(atk, p36); // unwind to the external price
        for (uint256 i = 1; i <= r.pD; ++i) {
            _next(1);
            _bgAt(r.pB + i, !farmFlat, true, true);
        }
    }

    function _exitPnl(Bal memory s0) internal returns (int256) {
        uint256 sh = hook.balanceOf(atk);
        if (sh > 0) {
            (bool ok,,) = _remove(atk, sh);
            assertTrue(ok, "I7: unlocked redemption failed");
        }
        (int256 d0, int256 d1) = _flow(atk, s0);
        return _val(d0, d1, p36);
    }

    // ------------------------------------------------------------------ 3 Lo0p

    struct L {
        bool useDca;
        bool zf1;
        uint16 slip;
        uint256 amt;
        uint256 id;
    }

    function _lo0p(R memory r) internal {
        r.pA = _u(20, 500); // push bps of the mid
        r.pB = _u(1, 5); // wait
        r.pC = _u(10, 1_000); // consumer size, bps of the input reserve
        r.bg = _coin(5000);
        L memory l;
        l.useDca = address(dca) != address(0) && _coin(5000);
        uint16[5] memory slips = [uint16(10), 50, 100, 500, 10_000];
        l.slip = slips[_u(0, 4)];
        r.pD = l.slip;
        l.zf1 = !r.up; // consumer buys token0 when up
        l.amt = _reserveOf(l.zf1) * r.pC / 10_000;
        if (l.useDca) l.id = _order(l.zf1, l.amt, l.slip);
        r.extra = l.useDca ? 1 : 0;
        Clock memory ck = _fork();
        // counterfactual: no push
        Bal memory sU = _snap(user);
        _lo0pWait(r, false);
        r.okH = _consume(l) ? 1 : 0;
        (int256 d0, int256 d1) = _flow(user, sU);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        // attack
        sU = _snap(user);
        Bal memory sA = _snap(atk);
        (uint256 got, bool pz) = _lo0pWait(r, true);
        r.okA = _consume(l) ? 1 : 0;
        if (got > 0) _swap(atk, !pz, true, got); // unwind: sell back what the push bought
        (d0, d1) = _flow(user, sU);
        r.costA = -_val(d0, d1, p36);
        (d0, d1) = _flow(atk, sA);
        r.pi = _val(d0, d1, p36);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    function _lo0pWait(R memory r, bool push) internal returns (uint256 got, bool pz) {
        _next(1);
        _bgAt(0, true, r.bg, r.bg);
        if (push) {
            uint256 m = _mid36();
            (,, got, pz) = _pushTo(atk, r.up ? m * (10_000 + r.pA) / 10_000 : m * (10_000 - r.pA) / 10_000);
        }
        for (uint256 i = 1; i <= r.pB; ++i) {
            _next(1);
            if (i < r.pB) _bgAt(i, true, r.bg, r.bg);
        }
    }

    function _order(bool zf1, uint256 amt, uint16 slip) internal returns (uint256 id) {
        uint64 start = uint64(block.timestamp + 1); // the slot is open by the consumer block
        PoincareDCA.OrderParams memory p = PoincareDCA.OrderParams({
            zeroForOne: zf1,
            amountIn: uint128(amt),
            slices: 1,
            interval: 60,
            startTime: start,
            deadline: start + 3_600,
            maxSpreadBps: 10_000,
            pauseOnTrend: false,
            catchUp: true,
            maxSlippageBps: slip,
            minPriceWad: 0,
            recipient: address(0)
        });
        vm.prank(user);
        id = dca.createOrder(p);
    }

    function _consume(L memory l) internal returns (bool ok) {
        (bool zf1, uint256 amt, uint16 slip, uint256 id) = (l.zf1, l.amt, l.slip, l.id);
        if (!l.useDca) {
            // integrator: Lens quote, minOut = quote * (1 - slip); the quote equals execution (I6)
            (uint256 q, bool qOk) = _quote(zf1, true, amt);
            if (!qOk) return false;
            uint256 minOut = q * (10_000 - slip) / 10_000;
            (bool s, , uint256 got) = _swap(user, zf1, true, amt);
            if (s) assertGe(got, minOut, "integrator: fill below its Lens-quoted minimum");
            return s;
        }
        PoincareDCA.Order memory o = dca.getOrder(id);
        if (block.timestamp < o.startTime) vm.warp(o.startTime);
        PoincareDCA.Preview memory pv = dca.canExecute(id);
        if (pv.status != PoincareDCA.Status.Ready) return false;
        vm.prank(keeper);
        try dca.executeSlice(id) returns (uint256) {
            ok = true;
        } catch {}
        _checkDetector();
    }

    // ------------------------------------------------------------------ 4 dust clock

    function _dustClock(R memory r) internal {
        r_up = r.up;
        r.kArm = _armTrend(r.up, _armStep());
        r.pB = _u(1, 24); // N dust blocks
        r.pD = _u(100, 3_000); // T
        (uint256 s, uint256 f) = _spreadFor(r.up);
        r.pA = _u(3_000, 9_000); // gap as a fraction (bps) of fee + spread
        uint256 gapW = (s + f) * r.pA / 10_000;
        uint256 m = _mid36();
        p36 = r.up ? FullMath.mulDiv(m, 1e18 + gapW, 1e18) : FullMath.mulDiv(m, 1e18 - gapW, 1e18);
        r.pC = gapW / 1e12; // gap in 1e-6
        r.bg = false;
        uint256 q = _reserveOf(r.up) * r.pD / 10_000;
        Clock memory ck = _fork();
        Bal memory s0 = _snap(atk);
        _next(r.pB + 1);
        (r.sH,) = _spreadFor(r.up);
        (bool ok, uint256 paid,) = _buy(atk, r.up, q);
        r.okH = ok ? 1 : 0;
        r.spreadCostH = _inVal(r.up, FullMath.mulDiv(paid, r.sH, 1e18));
        (int256 d0, int256 d1) = _flow(atk, s0);
        r.costH = -_val(d0, d1, p36);
        r.lpH = uint256(_lpVal(address(this)));
        _back(ck);
        s0 = _snap(atk);
        for (uint256 i; i < r.pB; ++i) {
            _next(1);
            (bool dOk,,) = _swap(atk, i % 2 == 0, true, 1);
            if (dOk) ++r.extra;
        }
        _next(1);
        (r.sA,) = _spreadFor(r.up);
        (ok, paid,) = _buy(atk, r.up, q);
        r.okA = ok ? 1 : 0;
        r.spreadCostA = _inVal(r.up, FullMath.mulDiv(paid, r.sA, 1e18));
        (d0, d1) = _flow(atk, s0);
        r.costA = -_val(d0, d1, p36);
        r.dLP = _lpVal(address(this)) - int256(r.lpH);
    }

    // ------------------------------------------------------------------ output

    function _row(R memory r) internal {
        _rowTo("S3", r);
    }

    function _rowTo(string memory shape, R memory r) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _su(r.sub),
            ",",
            r.up ? "1" : "0",
            ",",
            r.bg ? "1" : "0",
            ",",
            _su(r.pA),
            ",",
            _su(r.pB),
            ",",
            _su(r.pC),
            ",",
            _su(r.pD),
            ",",
            _su(r.kArm)
        );
        string memory b = string.concat(
            ",",
            _s(r.costH),
            ",",
            _s(r.costA),
            ",",
            _s(r.costH - r.costA),
            ",",
            _s(r.spreadCostH),
            ",",
            _s(r.spreadCostA),
            ",",
            _su(r.sH),
            ",",
            _su(r.sA)
        );
        string memory c = string.concat(
            ",",
            _s(r.pi),
            ",",
            _s(r.piCf),
            ",",
            _s(r.pi - r.piCf),
            ",",
            _s(r.dLP),
            ",",
            _su(r.tvl),
            ",",
            _su(r.okH),
            ",",
            _su(r.okA),
            ",",
            _su(r.extra)
        );
        _csv(shape, string.concat(a, b, c));
    }
}
