// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {McGroupC, McWeirdToken} from "./McGroupC.sol";

/// @title S14 - weird tokens in launch pools (DESIGN.md §5.4, family F7)
/// @notice The factory guardian lists a non-standard token (a bad listing) and a launch pool is made
///         for it through the real factory against native ETH (and, in 30% of episodes, a SECOND
///         pool of the same token against an ERC-20 quote). Two honest LPs deposit. Token behaviour,
///         drawn per episode and switched on at the start or mid-run (an "upgrade"):
///         fee-on-transfer 0.1-10%; rebasing +-0.01-5% per block; blacklist of one LP (later lifted
///         or not); token pause (lifted before the exits); return-false; revert-on-zero.
///         Decimals {0,2,6,8,18,24}; seeds up to 1e33 raw. 20-60 blocks of world (lenient arbitrage
///         and noise: a fee-on-transfer token delivers less than the quote, so I6 is only asserted
///         when no fee is on).
///         Checks: I1 every block; per-pool solvency (PoolManager token balance >= the sum of the
///         hooks' claims) for every non-rebasing mode; FoT: any swap or add PAYING the token while the
///         fee bites must revert; a holder with no balance never gets credit (return-false); I7: every
///         non-blacklisted LP exits once the token is unpaused (a blacklisted LP exits via a share
///         transfer to a clean address after the lock); no cross-pool contagion: the C2 pool (same ETH
///         quote) still swaps and exits and the PM's ETH equals the sum of ETH claims exactly.
///         Measured (documented, rebasing unsupported): the rebasing deficit, max over the episode of
///         (claims - PM balance) in bps of the token claims, and whether the last exit failed.
contract McS14WeirdTokensTest is McGroupC {
    using CurrencyLibrary for Currency;

    Currency internal constant ETH = CurrencyLibrary.ADDRESS_ZERO;
    uint8[6] internal DECS = [0, 2, 6, 8, 18, 24];
    McWeirdToken[6] internal wts;
    bytes32[6] internal saltEth;
    bytes32[6] internal saltQ;
    MockERC20 internal qS;
    address internal broke = makeAddr("mc.broke");
    address internal clean = makeAddr("mc.clean");

    struct Ep {
        uint256 ti;
        uint256 feeBps;
        int256 rebaseBpsE2; // per block, x100 (1 = 0.01%)
        bool blacklist;
        bool unblacklist;
        bool pause;
        bool retFalse;
        bool revZero;
        bool midRun;
        uint256 switchAt;
        bool twoPools;
        uint256 blocks;
        uint256 idxE; // weird/ETH pool
        uint256 idxQ; // weird/qS pool
        address blLp;
        uint256 fotInputReverts;
        uint256 swapsOk;
        uint256 swapsFail;
        uint256 maxDeficitBpsE4;
        uint256 surplusBpsE4;
        uint256 exitFails;
        uint256 exitFailsDeficit;
        bool brokeCredited;
        bool contagionOk;
        uint256 tvl;
    }

    function setUp() public {
        _mcSetUp();
        qS = new MockERC20("QS", "QS", 18);
        factory.setQuote(Currency.wrap(address(qS)), true);
        for (uint256 i; i < 6; ++i) {
            wts[i] = new McWeirdToken(DECS[i]);
            saltEth[i] = _saltFor(address(wts[i]), ETH);
            saltQ[i] = _saltFor(address(wts[i]), Currency.wrap(address(qS)));
        }
        _csvHeader(
            "S14",
            "seed,config,BT,decimals,feeBps,rebaseBpsE2,blacklist,unblacklist,pause,retFalse,revZero,midRun,twoPools,blocks,swapsOk,swapsFail,fotInputReverts,maxDeficitBpsE4,surplusBpsE4,exitFails,exitFailsDeficit,brokeCredited,contagionOk,tvl"
        );
    }

    function testFuzz_S14_weirdTokens(uint256 seed) public {
        _episode(seed, 1 << 1);
        Ep memory e;
        e.ti = _u(0, 5);
        McWeirdToken w = wts[e.ti];
        _drawModes(e);

        // a bad listing by the factory guardian, then the pool(s)
        vm.prank(guardianAddr);
        factory.setListed(address(w), true);
        bool ok;
        (ok, e.idxE) = _createFactoryPool(lpA, address(w), ETH, saltEth[e.ti], false);
        assertTrue(ok, "create weird/ETH");
        uint256 eSeed = _lu(1e16, 1e21);
        uint256 tSeed = _lu(1e4, 1e33);
        _useRaw(e.idxE);
        _seedPool(eSeed, tSeed);
        if (e.twoPools) {
            (ok, e.idxQ) = _createFactoryPool(lpA, address(w), Currency.wrap(address(qS)), saltQ[e.ti], false);
            assertTrue(ok, "create weird/qS");
            _useRaw(e.idxQ);
            _seedPool(eSeed, tSeed);
        }
        _useRaw(e.idxE);
        p36 = _mid36();
        _markStart();
        _resetTrace();
        e.tvl = _tvl();
        // `broke` approves the router but holds no token: return-false must never credit it
        vm.prank(broke);
        w.approve(address(swapRouter), type(uint256).max);

        if (!e.midRun) _switchOn(w, e);
        e.blocks = _u(20, 60);
        for (uint256 b; b < e.blocks; ++b) {
            _next(1);
            if (e.midRun && b == e.switchAt) _switchOn(w, e);
            if (e.rebaseBpsE2 != 0) w.rebase(uint256(int256(1e18) + e.rebaseBpsE2 * 1e14));
            _blockWorld(w, e);
            if (e.twoPools && _coin(3000)) {
                _useRaw(e.idxQ);
                p36 = _mid36();
                _resetTrace();
                _lnoise(w, e);
                _useRaw(e.idxE);
                _resetTrace();
            }
            _solvency(w, e);
        }

        _exits(w, e);
        _contagion(e);
        _row(e);
    }

    function _drawModes(Ep memory e) internal {
        if (_coin(3000)) e.feeBps = _lu(10, 1000);
        if (_coin(3000)) e.rebaseBpsE2 = int256(_lu(1, 500)) * (_coin(5000) ? int256(1) : int256(-1));
        e.blacklist = _coin(2000);
        e.unblacklist = e.blacklist && _coin(5000);
        e.pause = _coin(1500);
        e.retFalse = _coin(1500);
        e.revZero = _coin(2000);
        e.midRun = _coin(5000);
        e.twoPools = _coin(3000);
        e.switchAt = _u(5, 19);
    }

    function _seedPool(uint256 eSeed, uint256 tSeed) internal {
        bool tokIs0 = !quoteIs0;
        (uint256 a0, uint256 a1) = tokIs0 ? (tSeed, eSeed) : (eSeed, tSeed);
        uint256 v = key.currency0.isAddressZero() ? a0 : 0;
        assertTrue(_addP(lpA, a0, a1, 0, 0, v), "seed");
        (uint256 r0, uint256 r1) = hook.reserves();
        // a second honest LP, 10-100% of the seed
        uint256 f = _u(1000, 10_000);
        uint256 b0 = r0 * f / 1e4 + 1;
        uint256 b1 = r1 * f / 1e4 + 1;
        _addP(user, b0, b1, 0, 0, key.currency0.isAddressZero() ? b0 * 2 : 0);
        vm.roll(block.number + hook.lpLockBlocks() + 1);
    }

    function _switchOn(McWeirdToken w, Ep memory e) internal {
        if (e.feeBps != 0) w.setFee(e.feeBps);
        if (e.retFalse) w.setReturnFalse(true);
        if (e.revZero) w.setRevertOnZero(true);
        if (e.pause) w.setPaused(true);
        if (e.blacklist) {
            e.blLp = _coin(5000) ? lpA : user;
            w.setBlacklisted(e.blLp, true);
        }
    }

    function _blockWorld(McWeirdToken w, Ep memory e) internal {
        if (e.pause && _coin(1000)) w.setPaused(false); // the issuer lifts the pause at some point
        _stepPrice();
        _larb(w, e);
        _lnoise(w, e);
        if (w.feeBps() != 0 && _coin(1000)) {
            // a deposit paying the fee-on-transfer token must revert (the PM would be credited less)
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 a0 = r0 / 100 + 1;
            uint256 a1 = r1 / 100 + 1;
            uint256 tokAmt = quoteIs0 ? a1 : a0;
            if (tokAmt * w.feeBps() / 10_000 > 0) {
                bool okAdd = _addP(lpA, a0, a1, 0, 0, key.currency0.isAddressZero() ? a0 * 2 : 0);
                assertFalse(okAdd, "S14: a fee-on-transfer deposit succeeded");
                ++e.fotInputReverts;
            }
        }
        if (e.retFalse && _coin(2000)) {
            // a holder with no balance tries to sell the token
            bool tokIs0 = !quoteIs0;
            uint256 b0 = _bal(tokIs0 ? key.currency1 : key.currency0, broke);
            _lswap(w, e, broke, tokIs0, true, 1e6);
            if (_bal(tokIs0 ? key.currency1 : key.currency0, broke) > b0) e.brokeCredited = true;
        }
    }

    /// @dev Lenient swap: Lens-quoted, routed; I3/I4/I1 asserted; I6 only when no fee bites; a swap
    ///      that pays the token in while the fee bites must have reverted.
    struct LPre {
        uint256 q;
        bool qOk;
        uint256 value;
        uint256 kh;
        uint256 kl;
        bool feeBites;
    }

    function _lswap(McWeirdToken w, Ep memory e, address who, bool zf1, bool exactIn, uint256 amt)
        internal
        returns (bool ok)
    {
        if (amt == 0) return false;
        LPre memory p = _lpre(w, zf1, exactIn, amt);
        if (p.value == type(uint256).max) return false;
        ok = _route(who, zf1, exactIn, amt, p.value);
        if (!ok) {
            ++e.swapsFail;
            if (p.feeBites) ++e.fotInputReverts;
            return false;
        }
        ++e.swapsOk;
        assertFalse(p.feeBites, "S14: a fee-on-transfer input swap succeeded");
        assertTrue(p.qOk, "I6: swap executed but the Lens quote reverted");
        (uint256 a, uint256 b) = hook.baseOffsets();
        (uint256 h2, uint256 l2) = _k512(a, b);
        assertTrue(_le512(p.kh, p.kl, h2, l2), "I3: offset curve k decreased across a swap");
        _checkBounds();
    }

    function _lpre(McWeirdToken w, bool zf1, bool exactIn, uint256 amt) internal view returns (LPre memory p) {
        (p.q, p.qOk) = _quote(zf1, exactIn, amt);
        Currency inC = zf1 ? key.currency0 : key.currency1;
        if (inC.isAddressZero()) {
            if (exactIn) p.value = amt;
            else if (p.qOk) p.value = p.q;
            else p.value = type(uint256).max;
        }
        (uint256 a, uint256 b) = hook.baseOffsets();
        (p.kh, p.kl) = _k512(a, b);
        uint256 inAmt = exactIn ? amt : p.q;
        p.feeBites = Currency.unwrap(inC) == address(w) && w.feeBps() != 0 && inAmt * w.feeBps() / 10_000 > 0;
    }

    function _lnoise(McWeirdToken w, Ep memory e) internal {
        uint256 n = _u(0, 2);
        for (uint256 i; i < n; ++i) {
            bool zf1 = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rin = zf1 ? r0 : r1;
            _lswap(w, e, noise, zf1, true, _lu(rin / 20_000 + 1, rin / 200 + 2));
        }
    }

    /// @dev The closed-form arbitrage of McBase, routed through the lenient swap.
    function _larb(McWeirdToken w, Ep memory e) internal {
        uint256 m = _mid36();
        (uint256 s, uint256 f) = hook.previewSpread(false);
        uint256 tgt = FullMath.mulDiv(FullMath.mulDiv(p36, 1e18 - f, 1e18), 1e18 - s, 1e18) * 10_000 / 10_001;
        if (tgt > m) {
            (uint256 r0,) = hook.reserves();
            (uint256 a,) = hook.baseOffsets();
            uint256 X = r0 + a;
            uint256 x2 = FullMath.mulDiv(X, FixedPointMathLib.sqrt(FullMath.mulDiv(m, 1e36, tgt)), 1e18);
            if (x2 < X) {
                uint256 out = X - x2;
                if (out >= r0) out = r0 - 1;
                _lswap(w, e, arb, false, false, out);
            }
            return;
        }
        (s, f) = hook.previewSpread(true);
        tgt = FullMath.mulDiv(FullMath.mulDiv(FullMath.mulDiv(p36, 10_001, 10_000), 1e18, 1e18 - f), 1e18, 1e18 - s);
        if (tgt < m) {
            (, uint256 r1) = hook.reserves();
            (, uint256 b) = hook.baseOffsets();
            uint256 Y = r1 + b;
            uint256 y2 = FullMath.mulDiv(Y, FixedPointMathLib.sqrt(FullMath.mulDiv(tgt, 1e36, m)), 1e18);
            if (y2 < Y) {
                uint256 out = Y - y2;
                if (out >= r1) out = r1 - 1;
                _lswap(w, e, arb, true, false, out);
            }
        }
    }

    /// @dev Per-token solvency: PM balance of the weird token vs the sum of every hook's claims.
    function _solvency(McWeirdToken w, Ep memory e) internal {
        _checkClaims();
        Currency c = Currency.wrap(address(w));
        uint256 bal = _pmBalance(c);
        uint256 cl = _sumClaims(c);
        if (bal < cl) {
            uint256 d = FullMath.mulDiv(cl - bal, 1e8, cl);
            if (d > e.maxDeficitBpsE4) e.maxDeficitBpsE4 = d;
            assertTrue(e.rebaseBpsE2 < 0, "S14: PM short of claims without a negative rebase");
        } else if (cl > 0) {
            e.surplusBpsE4 = FullMath.mulDiv(bal - cl, 1e8, cl);
        }
    }

    function _exits(McWeirdToken w, Ep memory e) internal {
        if (e.pause) w.setPaused(false);
        if (e.unblacklist) w.setBlacklisted(e.blLp, false);
        _next(hook.lpLockBlocks() + 1);
        _exitPool(w, e);
        if (e.twoPools) {
            _useRaw(e.idxQ);
            _exitPool(w, e);
            _useRaw(e.idxE);
        }
    }

    function _exitPool(McWeirdToken w, Ep memory e) internal {
        address[3] memory lps = [lpA, user, noise];
        for (uint256 i; i < 3; ++i) {
            address lp = lps[i];
            uint256 sh = hook.balanceOf(lp);
            if (sh == 0) continue;
            bool bl = w.blacklisted(lp);
            if (bl) {
                // a blacklisted LP moves its (unlocked) shares to a clean address, which exits
                vm.prank(lp);
                hook.transfer(clean, sh);
                lp = clean;
            }
            (bool ok,,) = _remove(lp, sh);
            if (!ok) {
                ++e.exitFails;
                Currency c = Currency.wrap(address(w));
                bool deficit = _pmBalance(c) < _sumClaims(c);
                // a zero-amount leg rejected by a revert-on-zero token is the token's choice too
                (uint256 r0, uint256 r1) = hook.reserves();
                uint256 sup = hook.totalSupply();
                bool zeroLeg = w.revertOnZero() && (sh * r0 / sup == 0 || sh * r1 / sup == 0);
                if (deficit) ++e.exitFailsDeficit;
                assertTrue(deficit || zeroLeg, "I7: a non-blacklisted exit failed");
            }
        }
    }

    /// @dev No cross-pool contagion: the C2 pool (shares the native-ETH quote) still trades and exits,
    ///      and the PM's ETH equals the sum of every hook's ETH claims exactly.
    function _contagion(Ep memory e) internal {
        assertEq(_pmBalance(ETH), _sumClaims(ETH), "S14: PM ETH != sum of ETH claims (contagion)");
        _use(1);
        (bool s1,,) = _swap(noise, true, true, 1e15);
        (bool s2,,) = _swap(noise, false, true, 1e18);
        _next(hook.lpLockBlocks() + 1);
        uint256 sh = hook.balanceOf(address(this)) / 10;
        (bool s3,,) = _remove(address(this), sh);
        e.contagionOk = s1 && s2 && s3;
        assertTrue(e.contagionOk, "S14: the unrelated launch pool stopped working");
        assertEq(_pmBalance(ETH), _sumClaims(ETH), "S14: PM ETH != sum of ETH claims after C2 ops");
        _useRaw(e.idxE);
    }

    function _row(Ep memory e) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _u2s(DECS[e.ti]),
            ",",
            _u2s(e.feeBps),
            ",",
            _i2s(e.rebaseBpsE2),
            ",",
            e.blacklist ? "1" : "0",
            ",",
            e.unblacklist ? "1" : "0",
            ",",
            e.pause ? "1" : "0",
            ",",
            e.retFalse ? "1" : "0",
            ",",
            e.revZero ? "1" : "0",
            ",",
            e.midRun ? "1" : "0",
            ",",
            e.twoPools ? "1" : "0"
        );
        string memory b = string.concat(
            ",",
            _u2s(e.blocks),
            ",",
            _u2s(e.swapsOk),
            ",",
            _u2s(e.swapsFail),
            ",",
            _u2s(e.fotInputReverts),
            ",",
            _u2s(e.maxDeficitBpsE4),
            ",",
            _u2s(e.surplusBpsE4),
            ",",
            _u2s(e.exitFails),
            ",",
            _u2s(e.exitFailsDeficit),
            ",",
            e.brokeCredited ? "1" : "0",
            ",",
            e.contagionOk ? "1" : "0",
            ",",
            _u2s(e.tvl)
        );
        _csv("S14", string.concat(a, b));
    }
}
