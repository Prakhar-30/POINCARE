// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {PoincareHook, PoincareConfig} from "../../src/PoincareHook.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {McBase} from "./McBase.sol";
import {CurrencyLibrary, Currency} from "@uniswap/v4-core/src/types/Currency.sol";

/// @title S5 rounding drain (S5a-S5e) and S12 extreme-magnitude math (DESIGN.md §5.4, F9/F10)
/// @notice Every swap goes through `McBase._swap` (I1, I3, I4, I5, I6). Every episode ends with the
///         exact 512-bit I12 test on the attacker's net raw token flows (d0, d1) at the episode's
///         tangent point: d0·Y0 + d1·X0 <= 0, zero tolerance. Only the attacker acts in these
///         shapes, so the test is strict in every episode.
///         S5b: Σ split withdrawals <= single withdrawal, per token (snapshot counterfactual).
///         S5c: minted shares <= pro-rata for both tokens (512-bit), redeemed <= paid per token.
///         S12: liveness (a swap whose Lens quote succeeded must execute; with alpha = 0 every
///         representable swap must execute), I3, I4, I12.
contract McS5S12MathTest is McBase {
    using CurrencyLibrary for Currency;

    PoincareConfig internal c1cfg;

    function setUp() public {
        _mcSetUp();
        c1cfg = new DeployPoincareUnichain().exposedConfig();
        _csvHeader("S5a", "seed,config,BT,n,mode,every,swapsOk,swapsFail,d0,d1,pi,piBpsE4,tvl,exactOk");
        _csvHeader(
            "S5b",
            "seed,config,BT,fracBps,push,parts,dustHeavy,acrossBlocks,single0,single1,split0,split1,leftover,d0,d1,pi,exactOk"
        );
        _csvHeader("S5c", "seed,config,BT,push,adds,addsOk,paid0,paid1,out0,out1,d0,d1,pi,exactOk");
        _csvHeader("S5d", "seed,config,BT,dec0,dec1,k,alpha,s0,s1,seeded,swaps,swapsOk,swapsFail,d0,d1,pi,exactOk");
        _csvHeader("S5e", "seed,config,BT,s0,s1,alpha,seeded,mid0,zeroMid,swapsOk,swapsFail,d0,d1,pi,exactOk");
        _csvHeader(
            "S12",
            "seed,config,BT,mode,cfgVar,alpha,s0,s1,supply,trend,blocks,swapsOk,swapsFail,liveChecked,saturated,maxKappa,d0,d1,pi,exactOk"
        );
    }

    // ================================================================== shared helpers

    struct Fl {
        uint256 b0;
        uint256 b1;
        int256 d0;
        int256 d1;
        int256 pi;
        bool exact;
    }

    function _start(Fl memory f) internal view {
        f.b0 = _bal(key.currency0, atk);
        f.b1 = _bal(key.currency1, atk);
    }

    /// @dev Close the flow, run the exact I12 test (hard fail) and mark pi at p36.
    function _finish(Fl memory f, string memory what) internal {
        f.d0 = int256(_bal(key.currency0, atk)) - int256(f.b0);
        f.d1 = int256(_bal(key.currency1, atk)) - int256(f.b1);
        f.pi = _val(f.d0, f.d1, p36);
        f.exact = _exactRoundTrip(f.d0, f.d1);
        assertTrue(f.exact, string.concat("I12 ", what, ": attacker net raw flow has positive value at the tangent price"));
    }

    function _flCsv(Fl memory f) internal pure returns (string memory) {
        return string.concat(
            vm.toString(f.d0), ",", vm.toString(f.d1), ",", vm.toString(f.pi), ",", f.exact ? "1" : "0"
        );
    }

    /// @dev `McBase._fresh` with 2^127 of each new token minted to this contract (the seeder) and
    ///      the attacker first, so seeds and pushes up to 2^126 are funded (FUND is only 1e36).
    function _freshBig(PoincareConfig memory c, uint16 ns, uint8 dec0, uint8 dec1, uint256 s0, uint256 s1)
        internal
        returns (bool ok)
    {
        MockERC20 t0 = new MockERC20("F0", "F0", dec0);
        MockERC20 t1 = new MockERC20("F1", "F1", dec1);
        while (address(t1) < address(t0)) t1 = new MockERC20("F1", "F1", dec1);
        t0.mint(address(this), 2 ** 127);
        t1.mint(address(this), 2 ** 127);
        t0.mint(atk, 2 ** 127);
        t1.mint(atk, 2 ** 127);
        Currency c0 = Currency.wrap(address(t0));
        Currency c1 = Currency.wrap(address(t1));
        PoincareHook h = deployPoincare(c, ns, c0, c1);
        PoolKey memory k = initPoincarePool(h, c0, c1);
        h.setProtocolRecipient(treasury);
        h.setGuardian(guardianAddr);
        uint256 idx = _register(h, k, false, false);
        try h.addLiquidity(BaseCustomAccounting.AddLiquidityParams(s0, s1, 0, 0, DL, LO, HI, bytes32(0))) {
            ok = true;
        } catch {}
        if (!ok) return false;
        vm.roll(block.number + h.lpLockBlocks() + 1);
        vm.warp(block.timestamp + (h.lpLockBlocks() + 1) * BT);
        _use(idx);
    }

    function _reserveFor(bool zf1, bool exactIn) internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return exactIn ? (zf1 ? r0 : r1) : (zf1 ? r1 : r0);
    }

    /// @dev Bunni-style push: buy one side down to a leftover log-uniform in
    ///      [max(28, rIn*rOut/1e37), rOut/10] with an exact-out swap. Returns whether it executed.
    function _push() internal returns (bool ok) {
        bool zf1 = _coin(5000); // zf1: pay token0, take token1 -> token1 reserve shrinks
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 rIn, uint256 rOut) = zf1 ? (r0, r1) : (r1, r0);
        uint256 minL = FullMath.mulDiv(rIn, rOut, 1e37) + 1;
        if (minL < 28) minL = 28;
        if (rOut / 10 <= minL) return false;
        uint256 left = _lu(minL, rOut / 10);
        (ok,,) = _swap(atk, zf1, false, rOut - left);
    }

    // ================================================================== S5a tiny swaps

    struct A {
        uint256 n;
        uint256 mode; // 0 one block, 1 a new block every `every` swaps, 2 a new block every swap
        uint256 every;
        uint256 tvl;
    }

    function testFuzz_S5a_tinySwaps(uint256 seed) public {
        _episode(seed, 0x0f);
        A memory e;
        Fl memory f;
        e.n = _lu(10, 5000);
        e.mode = _u(0, 2);
        e.every = _u(1, 50);
        e.tvl = _tvl();
        _start(f);
        bool side = _coin(5000);
        for (uint256 i; i < e.n; ++i) {
            if (i > 0 && (e.mode == 2 || (e.mode == 1 && i % e.every == 0))) _next(1);
            side = _coin(8000) ? !side : _coin(5000); // mostly alternating
            bool exactIn = _coin(5000);
            uint256 cap = _reserveFor(side, exactIn) / 1e9;
            _swap(atk, side, exactIn, _lu(1, cap < 1 ? 1 : cap));
        }
        _finish(f, "S5a");
        _csv(
            "S5a",
            string.concat(
                _pre(),
                ",",
                vm.toString(e.n),
                ",",
                vm.toString(e.mode),
                ",",
                vm.toString(e.every),
                ",",
                vm.toString(swapsOk),
                ",",
                vm.toString(swapsFail),
                ",",
                string.concat(_flCsv4(f), ",", vm.toString(_bps(f.pi, e.tvl)), ",", vm.toString(e.tvl), ",", f.exact ? "1" : "0")
            )
        );
    }

    function _flCsv4(Fl memory f) internal pure returns (string memory) {
        return string.concat(vm.toString(f.d0), ",", vm.toString(f.d1), ",", vm.toString(f.pi));
    }

    // ================================================================== S5b split vs single withdrawal

    struct B {
        uint256 fracBps;
        bool push;
        uint256 parts;
        bool dustHeavy;
        bool across;
        uint256 sh;
        bool singleOk;
        uint256 single0;
        uint256 single1;
        uint256 split0;
        uint256 split1;
        uint256 leftover;
    }

    function testFuzz_S5b_splitWithdrawal(uint256 seed) public {
        _episode(seed, 0x0f);
        B memory e;
        Fl memory f;
        _start(f);
        e.fracBps = _lu(1, 5000);
        e.sh = _depositFrac(e.fracBps);
        if (e.sh == 0) return; // the deposit itself reverted (logged nowhere: never seen in smoke)
        _next(hook.lpLockBlocks() + 1);
        if (_coin(5000)) e.push = _push();
        e.parts = _u(2, 200);
        e.dustHeavy = _coin(3000);
        e.across = _coin(5000);

        uint256 snap = vm.snapshotState();
        (e.singleOk, e.single0, e.single1) = _remove(atk, e.sh);
        vm.revertToState(snap);

        _split(e);
        if (e.singleOk) {
            assertLe(e.split0, e.single0, "S5b: split withdrawals paid more token0 than one withdrawal");
            assertLe(e.split1, e.single1, "S5b: split withdrawals paid more token1 than one withdrawal");
        } else {
            assertEq(e.split0 + e.split1, 0, "S5b: split paid out while the single withdrawal reverted");
        }
        _finish(f, "S5b");
        _csv("S5b", string.concat(_pre(), ",", _bRow(e), ",", _flCsv(f)));
    }

    function _depositFrac(uint256 fracBps) internal returns (uint256 sh) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 a0 = r0 * fracBps / 1e4 + 1;
        uint256 a1 = r1 * fracBps / 1e4 + 1;
        if (_coin(5000)) a0 = a0 * 10_010 / 10_000;
        else a1 = a1 * 10_010 / 10_000;
        (, sh,,) = _add(atk, a0, a1);
    }

    function _split(B memory e) internal {
        uint256 rem = e.sh;
        uint256 pending;
        for (uint256 i; i + 1 < e.parts && rem > 1; ++i) {
            uint256 part = (e.dustHeavy && _coin(5000)) ? _u(1, 10) : _lu(1, rem / (e.parts - i) * 2 + 1);
            if (part > rem - 1 - pending) part = rem - 1 - pending;
            if (part == 0) break;
            pending += part;
            (bool ok, uint256 o0, uint256 o1) = _remove(atk, pending);
            if (ok) {
                e.split0 += o0;
                e.split1 += o1;
                rem -= pending;
                pending = 0;
            }
            if (e.across) _next(1);
            if (pending >= rem - 1) break;
        }
        (bool okF, uint256 f0, uint256 f1) = _remove(atk, rem);
        if (okF) {
            e.split0 += f0;
            e.split1 += f1;
        } else {
            e.leftover = rem;
        }
    }

    function _bRow(B memory e) internal pure returns (string memory) {
        string memory a = string.concat(
            vm.toString(e.fracBps),
            ",",
            e.push ? "1" : "0",
            ",",
            vm.toString(e.parts),
            ",",
            e.dustHeavy ? "1" : "0",
            ",",
            e.across ? "1" : "0"
        );
        return string.concat(
            a,
            ",",
            vm.toString(e.single0),
            ",",
            vm.toString(e.single1),
            ",",
            vm.toString(e.split0),
            ",",
            vm.toString(e.split1),
            ",",
            vm.toString(e.leftover)
        );
    }

    // ================================================================== S5c tiny adds

    struct Cc {
        bool push;
        uint256 adds;
        uint256 addsOk;
        uint256 paid0;
        uint256 paid1;
        uint256 out0;
        uint256 out1;
        uint256 shares;
    }

    function testFuzz_S5c_tinyAdds(uint256 seed) public {
        _episode(seed, 0x0f);
        Cc memory e;
        Fl memory f;
        _start(f);
        if (_coin(5000)) e.push = _push();
        e.adds = _u(1, 20);
        for (uint256 i; i < e.adds; ++i) {
            _tinyAdd(e);
            if (_coin(3000)) _next(1);
        }
        if (e.shares > 0) {
            _next(hook.lpLockBlocks() + 1);
            bool ok;
            (ok, e.out0, e.out1) = _remove(atk, e.shares);
            if (ok) {
                // no swap since the adds, so the ratio is the one the adds paid at
                assertLe(e.out0, e.paid0, "S5c: redeemed more token0 than the tiny adds paid");
                assertLe(e.out1, e.paid1, "S5c: redeemed more token1 than the tiny adds paid");
            }
        }
        _finish(f, "S5c");
        _csv(
            "S5c",
            string.concat(
                _pre(),
                ",",
                e.push ? "1" : "0",
                ",",
                vm.toString(e.adds),
                ",",
                vm.toString(e.addsOk),
                ",",
                string.concat(
                    vm.toString(e.paid0), ",", vm.toString(e.paid1), ",", vm.toString(e.out0), ",", vm.toString(e.out1)
                ),
                ",",
                _flCsv(f)
            )
        );
    }

    function _tinyAdd(Cc memory e) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 a0 = _u(1, 1000);
        uint256 a1 = _u(1, 1000);
        if (_coin(6000)) {
            // one side 1-1,000 wei, the other at the implied ratio (rounded up, +-0.5%) so the
            // add can mint at all on skewed pools
            if (_coin(5000)) a1 = FullMath.mulDiv(a0, r1, r0) * _u(9950, 10_050) / 10_000 + 1;
            else a0 = FullMath.mulDiv(a1, r0, r1) * _u(9950, 10_050) / 10_000 + 1;
        }
        uint256 sup = hook.totalSupply();
        (bool ok, uint256 sh, uint256 p0, uint256 p1) = _add(atk, a0, a1);
        if (!ok) return;
        ++e.addsOk;
        e.shares += sh;
        e.paid0 += p0;
        e.paid1 += p1;
        // minted <= pro-rata for BOTH tokens: sh*r <= paid*supply (512-bit)
        (uint256 h1, uint256 l1) = _mul512(sh, r0);
        (uint256 h2, uint256 l2) = _mul512(p0, sup);
        assertTrue(_le512(h1, l1, h2, l2), "S5c: minted above pro-rata of token0 paid");
        (h1, l1) = _mul512(sh, r1);
        (h2, l2) = _mul512(p1, sup);
        assertTrue(_le512(h1, l1, h2, l2), "S5c: minted above pro-rata of token1 paid");
    }

    // ================================================================== S5d decimal pairs

    struct D {
        uint8 dec0;
        uint8 dec1;
        int256 k;
        uint256 alpha;
        uint256 s0;
        uint256 s1;
        bool seeded;
        uint256 swaps;
    }

    function testFuzz_S5d_decimals(uint256 seed) public {
        _episode(seed, 0x01);
        D memory e;
        Fl memory f;
        uint256 pr = _u(0, 3);
        uint8 dA = pr == 0 ? 0 : pr == 1 ? 6 : pr == 2 ? 8 : 18;
        (e.dec0, e.dec1) = _coin(5000) ? (dA, uint8(18)) : (uint8(18), dA);
        e.k = int256(_u(0, 24)) - 12;
        uint256 ai = _u(0, 3);
        e.alpha = ai == 0 ? 0 : ai == 1 ? 5e17 : ai == 2 ? 2e18 : 10e18;
        uint256 h0 = _lu(1, 1e9); // human units of token0
        e.s0 = h0 * 10 ** uint256(e.dec0);
        e.s1 = h0 * 10 ** uint256(e.dec1);
        e.s1 = e.k >= 0 ? e.s1 * 10 ** uint256(e.k) : e.s1 / 10 ** uint256(-e.k);
        if (e.s0 > 0 && e.s1 > 0 && FullMath.mulDiv(e.s0, e.s1, 1) > 1e6 + 1) {
            PoincareConfig memory c = c1cfg;
            c.alphaWad = e.alpha;
            e.seeded = _freshBig(c, 0x5d01, e.dec0, e.dec1, e.s0, e.s1);
        }
        if (e.seeded) {
            _start(f);
            e.swaps = _u(5, 60);
            bool across = _coin(5000);
            for (uint256 i; i < e.swaps; ++i) {
                if (across && _coin(5000)) _next(1);
                _mixedSwap();
            }
            _finish(f, "S5d");
        }
        _csv("S5d", string.concat(_pre(), ",", _dRow(e), ",", _flCsv(f)));
    }

    /// @dev Random side and kind; half tiny (up to 1e-9 of the reserve), half up to 50% of it.
    function _mixedSwap() internal returns (bool ok) {
        bool zf1 = _coin(5000);
        bool exactIn = _coin(5000);
        uint256 r = _reserveFor(zf1, exactIn);
        uint256 cap = _coin(5000) ? r / 1e9 : r / 2;
        (ok,,) = _swap(atk, zf1, exactIn, _lu(1, cap < 1 ? 1 : cap));
    }

    function _dRow(D memory e) internal view returns (string memory) {
        string memory a = string.concat(
            vm.toString(uint256(e.dec0)),
            ",",
            vm.toString(uint256(e.dec1)),
            ",",
            vm.toString(e.k),
            ",",
            vm.toString(e.alpha),
            ",",
            vm.toString(e.s0),
            ",",
            vm.toString(e.s1)
        );
        return string.concat(
            a,
            ",",
            e.seeded ? "1" : "0",
            ",",
            vm.toString(e.swaps),
            ",",
            vm.toString(swapsOk),
            ",",
            vm.toString(swapsFail)
        );
    }

    // ================================================================== S5e zero-mid boundary

    struct Z {
        uint256 s0;
        uint256 s1;
        uint256 alpha;
        bool seeded;
        uint256 mid0;
    }

    function testFuzz_S5e_zeroMid(uint256 seed) public {
        _episode(seed, 0x01);
        Fl memory f;
        Z memory z;
        uint256 big = _coin(3000) ? _lu(1e36, 2 ** 126) : _lu(1e24, 2 ** 126);
        uint256 small = _coin(3000) ? _u(1, 10) : _lu(1, 1e6);
        // token1 tiny: mid -> 0; token0 tiny: mid -> huge
        (z.s0, z.s1) = _coin(5000) ? (big, small) : (small, big);
        if (_coin(2500)) {
            // exactly at the boundary: mid = r1 * 1e36 / r0 floors to 0
            z.s1 = _u(1, 20);
            z.s0 = _lu(z.s1 * 1e36 + 1, 2 ** 126);
        }
        z.alpha = _coin(7000) ? 0 : 5e17;
        PoincareConfig memory c = c1cfg;
        c.alphaWad = z.alpha;
        z.seeded = _freshBig(c, 0x5e01, 18, 18, z.s0, z.s1);
        if (z.seeded) {
            z.mid0 = _mid36();
            _start(f);
            uint256 n = _u(10, 40);
            for (uint256 i; i < n; ++i) {
                if (_coin(3000)) _next(1);
                _mixedSwap();
            }
            _finish(f, "S5e");
        }
        _csv("S5e", string.concat(_pre(), ",", _zRow(z), ",", _flCsv(f)));
    }

    function _zRow(Z memory z) internal view returns (string memory) {
        return string.concat(
            string.concat(vm.toString(z.s0), ",", vm.toString(z.s1), ",", vm.toString(z.alpha)),
            ",",
            z.seeded ? "1" : "0",
            ",",
            vm.toString(z.mid0),
            ",",
            (z.seeded && z.mid0 == 0) ? "1" : "0",
            ",",
            string.concat(vm.toString(swapsOk), ",", vm.toString(swapsFail))
        );
    }

    // ================================================================== S12 extreme magnitudes

    struct X {
        uint256 mode; // 0 big fresh pool, 1 6-dec 1-unit mid, 2 existing C1/C2
        uint256 cfgVar; // 0 C1, 1 launch, 2 saturating, 3 max-magnitude detector
        uint256 alpha;
        uint256 s0;
        uint256 s1;
        bool trend;
        uint256 blocks;
        uint256 live;
        bool saturated;
        uint256 maxKappa;
        bool side;
    }

    function testFuzz_S12_extreme(uint256 seed) public {
        _episode(seed, 0x03);
        X memory e;
        Fl memory f;
        uint256 m = _u(0, 9);
        e.mode = m < 6 ? 0 : m < 8 ? 1 : 2;
        if (e.mode != 2) {
            e.cfgVar = _u(0, 3);
            if (!_extremePool(e)) {
                _csv("S12", string.concat(_pre(), ",", _xRow(e), ",", _flCsv(f)));
                return;
            }
        } else {
            e.alpha = 0;
        }
        _start(f);
        e.trend = _coin(1000);
        e.blocks = e.trend ? _u(1000, 1100) : _u(20, 60);
        e.side = _coin(5000);
        for (uint256 i; i < e.blocks; ++i) {
            _next(1);
            if (e.trend) _trendBlock(e);
            else _randomBlock(e);
            _satCheck(e);
        }
        _finish(f, "S12");
        _csv("S12", string.concat(_pre(), ",", _xRow(e), ",", _flCsv(f)));
    }

    function _extremePool(X memory e) internal returns (bool) {
        if (e.mode == 0) {
            e.s0 = _lu(1e6, 2 ** 126);
            int256 k = int256(_u(0, 60)) - 30;
            e.s1 = k >= 0
                ? (e.s0 > (2 ** 126) / 10 ** uint256(k) ? 2 ** 126 : e.s0 * 10 ** uint256(k))
                : e.s0 / 10 ** uint256(-k);
            if (e.s1 == 0) e.s1 = 1;
        } else {
            e.s0 = _u(1001, 1e7);
            e.s1 = e.s0 * _u(9000, 11_000) / 10_000;
        }
        if (FullMath.mulDiv(e.s0, e.s1, 1) <= 1e6 + 1) return false;
        PoincareConfig memory c = _cfgVariant(e.cfgVar);
        if (_coin(5000)) {
            e.alpha = _u(1, 10e18);
            uint256 a0 = FullMath.mulDiv(e.alpha, e.s0, 1e18);
            uint256 b0 = FullMath.mulDiv(e.alpha, e.s1, 1e18);
            if (a0 == 0 || b0 == 0 || a0 > type(uint128).max || b0 > type(uint128).max) e.alpha = 0;
        }
        c.alphaWad = e.alpha;
        (uint8 d0, uint8 d1) = e.mode == 1 ? (uint8(6), uint8(6)) : (uint8(18), uint8(18));
        return _freshBig(c, 0x5c01, d0, d1, e.s0, e.s1);
    }

    function _cfgVariant(uint256 v) internal view returns (PoincareConfig memory c) {
        if (v == 0) return c1cfg;
        if (v == 1) return PoincareLaunchConfig.get();
        c = c1cfg;
        if (v == 2) {
            // saturates at once: zero slack, 1-wei threshold and cap, max spread 50%
            c.k = 0;
            c.h = 1;
            c.sMax = 2;
            c.kappaMax = 5e17;
            c.dMax = 1e18;
            c.dMaxDown = 1;
            c.flipGuard = true;
            c.feeGamma = 1e18;
            c.feeCap = 5e17;
            c.feeFloor = 0;
            c.lambda = 1;
        } else {
            // magnitude boundaries: adaptive with sigmaFloor 1, clip and sMax at int128.max
            c.adaptive = true;
            c.sigmaFloor = 1;
            c.clipWad = uint256(uint128(type(int128).max));
            c.sMax = type(int128).max;
            c.h = type(int128).max - 1;
            c.k = 0;
            c.lambda = 1e18 - 1;
            c.kappaMax = 5e17;
            c.dMax = 5e17;
            c.dMaxDown = 0;
            c.flipGuard = true;
            c.feeGamma = type(uint128).max;
            c.feeCap = 5e17;
            c.feeFloor = 5e17;
        }
    }

    function _trendBlock(X memory e) internal {
        if (_coin(9000)) {
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rIn = e.side ? r0 : r1;
            if (rIn < type(uint128).max / 4) _liveSwap(e, e.side, true, rIn * _u(5, 50) / 10_000 + 1);
        }
        if (_coin(3000)) _liveMixed(e);
    }

    function _randomBlock(X memory e) internal {
        uint256 n = _u(1, 3);
        for (uint256 i; i < n; ++i) {
            _liveMixed(e);
        }
    }

    function _liveMixed(X memory e) internal {
        bool zf1 = _coin(5000);
        bool exactIn = _coin(5000);
        uint256 r = _reserveFor(zf1, exactIn);
        uint256 cap = _coin(3000) ? r / 1e9 : r / 2;
        _liveSwap(e, zf1, exactIn, _lu(1, cap < 1 ? 1 : cap));
    }

    /// @dev A swap with the liveness rule: with alpha = 0 a representable exact-in swap must
    ///      execute (rIn + amt fits 128 bits). Exact-out sizes whose input or gross output is not
    ///      representable revert by design; for them the rule is the Lens one (a swap whose quote
    ///      succeeded must execute, asserted at the end of the episode).
    function _liveSwap(X memory e, bool zf1, bool exactIn, uint256 amt) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 rIn = zf1 ? r0 : r1;
        bool repr = exactIn && rIn + amt <= type(uint128).max && _bal(zf1 ? key.currency0 : key.currency1, atk) >= amt;
        (uint256 q, bool qOk) = _quote(zf1, exactIn, amt);
        uint256 pay = exactIn ? amt : q;
        // the Lens rule, for swaps the attacker can fund and whose input keeps the reserve in 128 bits
        bool affordable = qOk && _bal(zf1 ? key.currency0 : key.currency1, atk) >= pay && rIn + pay <= type(uint128).max;
        (bool ok,,) = _swap(atk, zf1, exactIn, amt);
        if (affordable) {
            ++e.live;
            if (!ok) _bubbleAny(zf1, exactIn, amt, q);
            assertTrue(ok, "S12 liveness: a fundable, representable swap reverted although its Lens quote succeeded");
        }
        if (e.alpha == 0 && repr) {
            if (!affordable) ++e.live;
            if (!ok) _bubble(zf1, amt); // re-run uncaught so the failure shows the revert reason
            assertTrue(ok, "S12 liveness: a representable swap reverted with alpha = 0");
        }
    }

    function _bubbleAny(bool zf1, bool exactIn, uint256 amt, uint256 q) internal {
        if (exactIn) return _bubble(zf1, amt);
        emit log_named_uint("exactOut amt", amt);
        emit log_named_uint("quoted in", q);
        emit log_named_uint("atk bal in", _bal(zf1 ? key.currency0 : key.currency1, atk));
        (uint256 r0, uint256 r1) = hook.reserves();
        emit log_named_uint("r0", r0);
        emit log_named_uint("r1", r1);
        uint256 v = (zf1 && key.currency0.isAddressZero()) ? q : 0;
        vm.prank(atk);
        swapRouter.swapTokensForExactTokens{value: v}(amt, type(uint256).max, zf1, key, "", atk, DL);
    }

    function _bubble(bool zf1, uint256 amt) internal {
        uint256 v = (zf1 && key.currency0.isAddressZero()) ? amt : 0;
        (uint256 r0, uint256 r1) = hook.reserves();
        emit log_named_uint("r0", r0);
        emit log_named_uint("r1", r1);
        emit log_named_uint("amtIn", amt);
        emit log_named_uint("zf1", zf1 ? 1 : 0);
        emit log_named_uint("feeWad", hook.currentFeeWad());
        emit log_named_uint("kUp", hook.effectiveSpread(false));
        emit log_named_uint("kDown", hook.effectiveSpread(true));
        vm.prank(atk);
        swapRouter.swapExactTokensForTokens{value: v}(amt, 0, zf1, key, "", atk, DL);
    }

    function _satCheck(X memory e) internal view {
        (int256 sp, int256 sn) = hook.cusumState();
        int256 sm = hook.sMax();
        if (sp >= sm || sn >= sm) e.saturated = true;
        uint256 up = hook.effectiveSpread(false);
        uint256 dn = hook.effectiveSpread(true);
        if (up > e.maxKappa) e.maxKappa = up;
        if (dn > e.maxKappa) e.maxKappa = dn;
    }

    function _xRow(X memory e) internal view returns (string memory) {
        string memory a = string.concat(
            vm.toString(e.mode),
            ",",
            vm.toString(e.cfgVar),
            ",",
            vm.toString(e.alpha),
            ",",
            vm.toString(e.s0),
            ",",
            vm.toString(e.s1),
            ",",
            vm.toString(hook.totalSupply())
        );
        return string.concat(
            a,
            ",",
            e.trend ? "1" : "0",
            ",",
            vm.toString(e.blocks),
            ",",
            string.concat(vm.toString(swapsOk), ",", vm.toString(swapsFail), ",", vm.toString(e.live)),
            ",",
            e.saturated ? "1" : "0",
            ",",
            vm.toString(e.maxKappa)
        );
    }
}
