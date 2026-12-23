// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {PoincareConfig} from "../../../src/PoincareHook.sol";
import {DeployPoincareUnichain} from "../../../script/DeployPoincareUnichain.s.sol";
import {PoincareLaunchConfig} from "../../../src/periphery/PoincareLaunchConfig.sol";
import {McEcon} from "../McEcon.sol";

/// @title What F-1 can still cost
/// @notice Chop before a trend can still switch the launch config's spread off for a trade
///         (SECURITY.md). These tests pin the worst case, on both configs: the LPs end no worse
///         than in the same pool with no spread, and a trader who expects the trend does
///         better by buying at its first block.
contract McF1BoundTest is McEcon {
    struct Attack {
        bool up;
        bool bg;
        uint256 v; // chop blocks, 0 = none
        uint256 amp; // chop half-amplitude, bps
        uint256 mu; // trend, bps per second
        uint256 buyAt; // block of the trend the trade lands in
        uint256 t; // length of the trend
        uint256 tBps; // trade, bps of the reserve
        uint256 brk; // every `brk` blocks of the trend the attacker pushes the price back; 0 = never
        uint256 pull; // how far below the block's open that push goes, bps
    }

    uint256 internal launch;
    uint256 internal launchPlain; // the same pool with the spread off
    uint256 internal main;
    uint256 internal mainPlain;

    function setUp() public {
        _mcSetUp();
        BT = 1;
        (launch, launchPlain) = _pair(PoincareLaunchConfig.get(), 0x5151);
        (main, mainPlain) = _pair(new DeployPoincareUnichain().exposedConfig(), 0x5153);
    }

    function _pair(PoincareConfig memory c, uint16 ns) internal returns (uint256 withSpread, uint256 without) {
        require(_fresh(c, ns, 18, 18, 50e18, 50e18), "seed");
        withSpread = envs.length - 1;
        c.kappaMax = 0;
        require(_fresh(c, ns + 1, 18, 18, 50e18, 50e18), "plain seed");
        without = envs.length - 1;
    }

    /// @notice Any chop (none, or 2-120 blocks of +-0.1-4%), any trend, any trade up to 30% of the
    ///         reserve, with or without background flow, and counter-trades of 0.01-3% as often as
    ///         every block of the trend: the LPs end no worse than in a plain 1% pool nobody attacks.
    ///         (Attacked the same way, the plain pool can end up to 9.8 bps of TVL higher, because it
    ///         collects more of what the attacker loses.)
    function testFuzz_F1_launchLpNeverWorseThanNoSpread(uint256 seed) public {
        _checkBound(seed, launch, launchPlain, 400, false);
    }

    /// @notice The main config, with chop up to +-15%: no worse than the same pool with no spread
    ///         under the same attack. (Counter-trades can cost the LPs of either one up to 4.5 bps of
    ///         TVL against being left alone, by taking fees from arbitrage; the spread plays no part.)
    function testFuzz_F1_mainLpNeverWorseThanNoSpread(uint256 seed) public {
        _checkBound(seed, main, mainPlain, 1_500, true);
    }

    function _checkBound(uint256 seed, uint256 pool, uint256 noSpread, uint256 maxAmp, bool attackBoth) internal {
        _episode(seed, 1 << pool);
        uint256 bt = BT;
        Attack memory a;
        a.up = _coin(5000);
        a.bg = _coin(5000);
        a.v = _coin(8000) ? _lu(2, 120) : 0;
        a.amp = _lu(10, maxAmp);
        a.mu = _lu(5, 150);
        a.t = _u(1, 20);
        a.buyAt = a.t;
        a.tBps = _u(100, 3_000);
        a.brk = _coin(7500) ? _u(1, 8) : 0;
        a.pull = _lu(1, 300);
        (, uint256 lp, uint256 tvl) = _run(pool, bt, a);
        if (!attackBoth) (a.v, a.brk) = (0, 0);
        (, uint256 lpNoSpread,) = _run(noSpread, bt, a);
        assertGe(lp + tvl / 10_000, lpNoSpread, "F-1 cost the LPs more than the spread itself");
    }

    /// @notice Regression on the main config: chop plus one small counter-trade every fourth block
    ///         of the trend used to restart the run count and save 82 bps of TVL. Now it loses.
    function test_F1_mainChopWithCounterTradesDoesNotPay() public {
        _episode(1, 1 << main);
        Attack memory a = Attack(true, false, 24, 354, 22, 16, 16, 2_907, 0, 5);
        (int256 chop,, uint256 tvl) = _run(main, 1, a);
        a.brk = 4;
        (int256 both,,) = _run(main, 1, a);
        a.v = 0;
        a.brk = 0;
        (int256 honest,,) = _run(main, 1, a);
        a.buyAt = 1;
        (int256 early,,) = _run(main, 1, a);
        console2.log("chop + counter-trades save, bps of TVL x100");
        console2.logInt((honest - both) * 1e6 / int256(tvl));
        assertLe(honest, chop, "chop alone must not pay on the main config");
        assertLe(honest, both, "chop with counter-trades must not pay on the main config");
        assertGt(both, early, "chop should not beat simply buying early");
    }

    /// @notice The open C2 replay (0.477 ETH saved): the chop pays against waiting, but buying at the
    ///         trend's first block saves more, and the LPs still beat the plain pool.
    function test_F1_replay_buyingEarlyBeatsTheChop() public {
        _episode(1, 1 << launch);
        Attack memory a = Attack(true, false, 26, 40, 31, 11, 11, 1_118, 0, 5);
        (int256 chop, uint256 lpLaunch,) = _run(launch, 1, a);
        (, uint256 lpPlain,) = _run(launchPlain, 1, a);
        a.v = 0;
        (int256 honest,,) = _run(launch, 1, a);
        a.buyAt = 1;
        (int256 early,,) = _run(launch, 1, a);
        console2.log("chop saves, wei ", honest - chop);
        console2.log("early saves, wei", honest - early);
        console2.log("LP above plain pool, wei", int256(lpLaunch) - int256(lpPlain));
        assertGt(honest, chop, "F-1 closed: update SECURITY.md");
        assertGt(chop, early, "chop should not beat simply buying early");
        assertGt(lpLaunch, lpPlain);
    }

    /// @dev One attack on pool `idx` from a fresh state, rolled back afterwards. Returns the
    ///      attacker's cost and the LP value, both at the final external price.
    function _run(uint256 idx, uint256 bt, Attack memory a) internal returns (int256 cost, uint256 lp, uint256 tvl) {
        Clock memory ck = _fork();
        _use(idx);
        BT = bt;
        tvl = _tvl();
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 q = (a.up ? r0 : r1) * a.tBps / 10_000;
        Bal memory s0 = _snap(atk);
        if (a.v != 0) _chop(a);
        for (uint256 i = 1; i <= a.t; ++i) {
            _next(1);
            uint256 open = _mid36();
            p36 = p36 * (a.up ? 10_000 + a.mu * BT : 10_000 - a.mu * BT) / 10_000;
            if (i == a.buyAt) _buyTo(a.up, q, s0);
            if (a.bg) _bgAt(1_000 + i, false, true, true);
            else _pushTo(user, p36);
            if (a.brk != 0 && i % a.brk == a.brk - 1 && i < a.t) {
                _pushTo(atk, open * (a.up ? 10_000 - a.pull : 10_000 + a.pull) / 10_000);
            }
        }
        (int256 d0, int256 d1) = _flow(atk, s0);
        cost = -_val(d0, d1, p36);
        lp = uint256(_lpVal(address(this)));
        _back(ck);
    }

    /// @dev Buy until the attacker is up exactly `q` since `s0`, so runs that sold on the way
    ///      (chop, counter-trades) end with the same position and their costs compare.
    function _buyTo(bool up, uint256 q, Bal memory s0) internal {
        (int256 d0, int256 d1) = _flow(atk, s0);
        int256 need = int256(q) - (up ? d0 : d1);
        if (need > 0) _buy(atk, up, uint256(need));
    }

    function _chop(Attack memory a) internal {
        for (uint256 i; i < a.v; ++i) {
            _next(1);
            _bgAt(i, false, false, a.bg);
            uint256 m = _mid36();
            _pushTo(atk, m * (i % 2 == 0 ? 10_000 + a.amp : 10_000 - a.amp) / 10_000);
        }
        _next(1);
        _pushTo(atk, p36);
    }
}
