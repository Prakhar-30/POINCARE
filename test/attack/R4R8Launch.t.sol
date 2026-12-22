// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Create2} from "@openzeppelin/contracts/utils/Create2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

uint160 constant LFLAGS = uint160(
    Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
        | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
);

/// @title R4 (extreme decimals and supply) and R8 (first deposit / share inflation) on launch
///        pools opened through PoincareLaunchFactory with PoincareLaunchConfig.
contract R4R8LaunchTest is PoincareTestBase {
    PoincareLaunchFactory factory;
    MockERC20 quoteTok; // WETH-like 18-decimal quote
    MockERC20 token;
    PoincareHook hook;
    PoolKey key;
    PoincareLens lens;

    address team = makeAddr("team");
    address trader = makeAddr("trader");
    address attacker = makeAddr("attacker");
    uint256 constant DL = type(uint256).max;
    uint256 aT;
    uint256 aQ;
    uint256 tT;
    uint256 tQ;
    int24 constant LO = -887220;
    int24 constant HI = 887220;

    function setUp() public {
        vm.roll(100);
        vm.warp(1_700_000_000);
        deployArtifactsAndLabel();
        quoteTok = new MockERC20("WETH", "WETH", 18);
        factory = new PoincareLaunchFactory(poolManager, address(this));
        factory.setQuote(Currency.wrap(address(quoteTok)), true);
    }

    /// @dev Create2, not vm.computeCreate2Address: the cheatcode leaves memory behind on every try,
    ///      and a test with many launches then hits the gas cap.
    function _salt(address t, Currency q) internal view returns (bytes32 s) {
        bytes32 h = factory.initCodeHash(t, q);
        for (uint256 i;; ++i) {
            s = bytes32(i);
            if (uint160(Create2.computeAddress(s, h, address(factory))) & Hooks.ALL_HOOK_MASK == LFLAGS) return s;
        }
    }

    function _launch(uint8 dec, uint256 supply) internal {
        token = new MockERC20("LAUNCH", "L", dec);
        factory.setListed(address(token), true);
        Currency q = Currency.wrap(address(quoteTok));
        hook = factory.createPool(address(token), q, _salt(address(token), q));
        key = hook.poolKey();
        lens = new PoincareLens(hook);
        address[3] memory who = [team, trader, attacker];
        for (uint256 i; i < 3; i++) {
            token.mint(who[i], supply);
            quoteTok.mint(who[i], 1e30);
            vm.startPrank(who[i]);
            token.approve(address(hook), type(uint256).max);
            quoteTok.approve(address(hook), type(uint256).max);
            token.approve(address(swapRouter), type(uint256).max);
            quoteTok.approve(address(swapRouter), type(uint256).max);
            vm.stopPrank();
        }
    }

    function _isTok0() internal view returns (bool) {
        return Currency.unwrap(key.currency0) == address(token);
    }

    function _add(address who, uint256 amtTok, uint256 amtQuote, uint256 minBps) internal returns (bool ok) {
        BaseCustomAccounting.AddLiquidityParams memory p;
        (p.amount0Desired, p.amount1Desired) = _isTok0() ? (amtTok, amtQuote) : (amtQuote, amtTok);
        p.amount0Min = p.amount0Desired * minBps / 10_000;
        p.amount1Min = p.amount1Desired * minBps / 10_000;
        p.deadline = DL;
        p.tickLower = LO;
        p.tickUpper = HI;
        vm.prank(who);
        try hook.addLiquidity(p) {
            ok = true;
        } catch {}
    }

    function _remove(address who, uint256 shares) internal {
        BaseCustomAccounting.RemoveLiquidityParams memory p;
        p.liquidity = shares;
        p.deadline = DL;
        p.tickLower = LO;
        p.tickUpper = HI;
        vm.prank(who);
        hook.removeLiquidity(p);
    }

    /// @dev exact-in swap by `who`; `sellToken` sells the launch token for the quote.
    function _sell(address who, uint256 amt, bool sellToken) internal returns (uint256 out) {
        bool z = sellToken == _isTok0();
        MockERC20 tOut = sellToken ? quoteTok : token;
        uint256 b = tOut.balanceOf(who);
        vm.prank(who);
        swapRouter.swapExactTokensForTokens(amt, 0, z, key, "", who, DL);
        out = tOut.balanceOf(who) - b;
    }

    function _solvent() internal view {
        (uint256 c0_, uint256 c1_) = hook.claimReserves();
        (uint256 r0, uint256 r1) = hook.reserves();
        assertLe(r0, c0_, "reserve0 > claims");
        assertLe(r1, c1_, "reserve1 > claims");
    }

    // ------------------------------------------------------------------ R4

    function _r4(uint8 dec, uint256 supply, uint256 seedQuote, uint256 tiny, uint256 hugeBps) internal {
        _launch(dec, supply);
        // the team seeds half its supply against `seedQuote`
        assertTrue(_add(team, supply / 2, seedQuote, 10_000), "seed deposit");
        vm.roll(block.number + 1);
        _solvent();
        uint256[4] memory sizes;
        (uint256 rq0, uint256 rq1) = hook.reserves();
        (uint256 rTok, uint256 rQ) = _isTok0() ? (rq0, rq1) : (rq1, rq0);
        sizes[0] = tiny % 1000 + 1; // 1..1000 raw units
        sizes[1] = 10 ** dec + 1; // one whole token
        sizes[2] = rTok * hugeBps / 10_000 + 1; // up to 5x the token reserve
        sizes[3] = supply / 4; // a quarter of the supply in one go
        for (uint256 i; i < 4; i++) {
            if (sizes[i] > token.balanceOf(trader)) continue;
            vm.roll(block.number + 1);
            uint256 q = lens.quoteExactInput(_isTok0(), sizes[i]);
            uint256 got = _sell(trader, sizes[i], true); // never reverts for a valid exact-in
            assertEq(got, q, "Lens == execution (sell token)");
            _solvent();
            if (got > 0) {
                // round trip: buying back with all the quote received never returns more tokens
                uint256 back = _sell(trader, got, false);
                assertLe(back, sizes[i], "round trip returned more than sold");
                _solvent();
            }
        }
        // quote-side tiny and huge buys
        uint256[3] memory qs = [tiny % 1000 + 1, rQ / 1000 + 1, rQ * hugeBps / 10_000 + 1];
        for (uint256 i; i < 3; i++) {
            vm.roll(block.number + 1);
            uint256 q = lens.quoteExactInput(!_isTok0(), qs[i]);
            uint256 got = _sell(trader, qs[i], false);
            assertEq(got, q, "Lens == execution (buy token)");
            _solvent();
        }
        // add / remove by a second LP after the lock
        (rq0, rq1) = hook.reserves();
        (rTok, rQ) = _isTok0() ? (rq0, rq1) : (rq1, rq0);
        uint256 bT = token.balanceOf(attacker);
        uint256 bQ = quoteTok.balanceOf(attacker);
        if (_add(attacker, rTok / 10 + 1, rQ / 10 + 1, 0)) {
            vm.roll(block.number + 11);
            _remove(attacker, hook.balanceOf(attacker));
            assertLe(token.balanceOf(attacker), bT, "LP round trip gained token");
            assertLe(quoteTok.balanceOf(attacker), bQ, "LP round trip gained quote");
        }
        _solvent();
        // the team can always leave
        vm.roll(block.number + 11);
        _remove(team, hook.balanceOf(team));
        _solvent();
    }

    function testFuzz_R4_extremeDecimalsAndSupply(
        uint8 decIdx,
        uint256 supplyExp,
        uint256 seedQuoteExp,
        uint256 tiny,
        uint256 hugeBps
    ) public {
        uint8[6] memory decs = [uint8(0), 2, 6, 8, 18, 24];
        uint8 dec = decs[decIdx % 6];
        uint256 supply = 10 ** bound(supplyExp, 6, 33);
        uint256 seedQuote = 10 ** bound(seedQuoteExp, 9, 24); // 1 gwei .. 1,000,000 WETH
        _r4(dec, supply, seedQuote, tiny, bound(hugeBps, 1, 50_000));
    }

    function test_R4_fixedCorners() public {
        uint8[6] memory decs = [uint8(0), 2, 6, 8, 18, 24];
        for (uint256 i; i < 6; i++) {
            uint256 snap = vm.snapshotState();
            _r4(decs[i], 1e33, 1e18, 1, 50_000); // 1e33 raw supply vs 1 WETH
            vm.revertToState(snap);
            snap = vm.snapshotState();
            _r4(decs[i], 1e6, 1e24, 7, 10_000); // tiny raw supply vs 1,000,000 WETH
            vm.revertToState(snap);
        }
    }

    // ------------------------------------------------------------------ R8

    /// @dev (a) dust seed at a wrong ratio ahead of the team. With mins on the team's deposit
    ///      reverts; with mins off it fills at the attacker's ratio and the attacker arbitrages
    ///      it to the real price. Returns the team's loss in quote units, marked at the team's
    ///      intended price.
    function _r8a(uint256 skewX, uint256 dustQuote, bool minsOn) internal returns (bool teamFilled, int256 teamLoss, int256 attackerPi) {
        _launch(18, 1e27);
        uint256 T = 1_000_000e18; // team: 1,000,000 tokens : 100 WETH -> price 1e-4
        uint256 Q = 100e18;
        // attacker seeds dust priced skewX times the real price (shares must exceed 1000)
        uint256 dq = dustQuote;
        uint256 dt = dq * T / Q / skewX + 1;
        aT = token.balanceOf(attacker);
        aQ = quoteTok.balanceOf(attacker);
        assertTrue(_add(attacker, dt, dq, 0), "dust seed");
        tT = token.balanceOf(team);
        tQ = quoteTok.balanceOf(team);
        teamFilled = _add(team, T, Q, minsOn ? 9_900 : 0);
        if (!teamFilled) return (false, 0, 0);
        // attacker arbitrages to the real price: buys/sells until mid == Q/T, next block
        vm.roll(block.number + 1);
        _arbTo(T, Q);
        // team exits after the lock
        vm.roll(block.number + 11);
        _remove(team, hook.balanceOf(team));
        int256 dT = int256(token.balanceOf(team)) - int256(tT);
        int256 dQ = int256(quoteTok.balanceOf(team)) - int256(tQ);
        teamLoss = -(dQ + dT * int256(Q) / int256(T));
        _remove(attacker, hook.balanceOf(attacker));
        attackerPi = (int256(quoteTok.balanceOf(attacker)) - int256(aQ))
            + (int256(token.balanceOf(attacker)) - int256(aT)) * int256(Q) / int256(T);
    }

    /// @dev Sell tokens until the pool prices the token at Q/T.
    function _arbTo(uint256 T, uint256 Q) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 rT, uint256 rQ) = _isTok0() ? (r0, r1) : (r1, r0);
        uint256 target = _sqrt(rT * rQ / Q * T);
        if (target > rT) _sell(attacker, target - rT, true);
    }

    function _sqrt(uint256 x) internal pure returns (uint256 z) {
        if (x == 0) return 0;
        z = x;
        uint256 y = (x + 1) / 2;
        while (y < z) {
            z = y;
            y = (x / y + y) / 2;
        }
    }

    function test_R8a_dustSeedAheadOfTeam() public {
        uint256[3] memory skews = [uint256(2), 10, 1000];
        for (uint256 i; i < 3; i++) {
            uint256 snap = vm.snapshotState();
            (bool filled,,) = _r8a(skews[i], 1e15, true);
            assertFalse(filled, "mins on: the team's deposit must revert at a wrong ratio");
            vm.revertToState(snap);
            snap = vm.snapshotState();
            (bool f2, int256 loss, int256 pi) = _r8a(skews[i], 1e15, false);
            emit log_named_uint("skew x", skews[i]);
            emit log_named_uint("  team filled with mins off", f2 ? 1 : 0);
            emit log_named_decimal_int("  team loss (WETH) with mins off", loss, 18);
            emit log_named_decimal_int("  attacker P&L (WETH)", pi, 18);
            vm.revertToState(snap);
        }
    }

    function testFuzz_R8a_minsOnAlwaysProtect(uint256 skewX, uint256 dustQuote) public {
        skewX = bound(skewX, 2, 1e6);
        dustQuote = bound(dustQuote, 1e9, 1e18);
        (bool filled,,) = _r8a(skewX, dustQuote, true);
        assertFalse(filled, "mins on: deposit at a >=2x wrong ratio reverts");
    }

    /// @dev (b) share inflation: attacker seeds MINIMUM_LIQUIDITY + a little, pays fees round-trip
    ///      to raise one share's value, then a victim deposits. Victim loses < one share's value.
    function testFuzz_R8b_shareInflation(uint256 seedT, uint256 rounds, uint256 victimQ) public {
        _launch(18, 1e30);
        seedT = bound(seedT, 1001, 1e9);
        assertTrue(_add(attacker, seedT, seedT, 0), "attacker seed");
        rounds = bound(rounds, 1, 30);
        for (uint256 i; i < rounds; i++) {
            vm.roll(block.number + 1);
            (uint256 r0, uint256 r1) = hook.reserves();
            (uint256 rT,) = _isTok0() ? (r0, r1) : (r1, r0);
            uint256 got = _sell(attacker, rT * 3, true);
            if (got > 0) _sell(attacker, got, false);
        }
        // also donate raw tokens to the PoolManager and the hook: must not move the shadow
        token.mint(address(hook), 1e24);
        quoteTok.mint(address(hook), 1e24);
        (uint256 x0, uint256 x1) = hook.reserves();
        uint256 supply = hook.totalSupply();
        victimQ = bound(victimQ, 1e12, 1e24);
        (uint256 rT2, uint256 rQ2) = _isTok0() ? (x0, x1) : (x1, x0);
        uint256 vT = victimQ * rT2 / rQ2 + 1;
        uint256 bT = token.balanceOf(trader);
        uint256 bQ = quoteTok.balanceOf(trader);
        if (!_add(trader, vT, victimQ, 0)) return; // too small for one share: refused, no loss
        vm.roll(block.number + 11);
        _remove(trader, hook.balanceOf(trader));
        uint256 lostT = bT - token.balanceOf(trader);
        uint256 lostQ = bQ - quoteTok.balanceOf(trader);
        // one share's value (plus 1 wei rounding per side)
        uint256 shareT = rT2 / supply + 2;
        uint256 shareQ = rQ2 / supply + 2;
        assertLe(lostT, shareT, "victim lost more than one share of token");
        assertLe(lostQ, shareQ, "victim lost more than one share of quote");
    }
}
