// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";

import {PoincareHook, PoincareConfig} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {AsymmetricCurve} from "../../src/libraries/AsymmetricCurve.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @title McBase - shared harness for the Monte Carlo attack simulation (DESIGN.md §5.2)
/// @notice Four configurations (C1 main 6/18-dec, C2 launch pool through the real factory against
///         native ETH, C3 = C1 with protocol shares at the 25% cap, C4 native ETH : token), an
///         episode RNG keyed on the fuzz seed, a world model (regimes, jumps, arbitrage, noise),
///         flow-based marking at the external price `p36`, and a `_swap` that asserts I1, I3, I4,
///         I5 and I6 on every swap it routes.
/// @dev    Conventions:
///         - `p36` is the external price of token0 in token1 raw units, scaled by 1e36 (the same
///           scale as `AsymmetricCurve.marginalPrice`).
///         - Values are in quote raw units: token0 when `quoteIs0`, else token1.
///         - Every swap a shape makes MUST go through `_swap` (or be followed by `_checkDetector()`)
///           or the per-sample I5 rate check compares non-consecutive samples.
///         - Configs: 0 = C1, 1 = C2, 2 = C3, 3 = C4, >= 4 = fresh pools made by `_fresh`.
abstract contract McBase is PoincareTestBase {
    using CurrencyLibrary for Currency;

    // ------------------------------------------------------------------ constants

    int24 internal constant LO = -887220;
    int24 internal constant HI = 887220;
    uint256 internal constant DL = type(uint256).max;
    uint256 internal constant P36 = 1e36;
    uint256 internal constant FUND = 1e36; // per actor per currency
    uint160 internal constant FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
            | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
    );

    // ------------------------------------------------------------------ actors

    address internal atk = makeAddr("mc.attacker");
    address internal atk2 = makeAddr("mc.attacker2");
    address internal arb = makeAddr("mc.arb");
    address internal noise = makeAddr("mc.noise");
    address internal lpA = makeAddr("mc.lpA");
    address internal user = makeAddr("mc.user");
    address internal keeper = makeAddr("mc.keeper");
    address internal treasury = makeAddr("mc.treasury");
    address internal guardianAddr = makeAddr("mc.guardian");
    address[] internal actors;

    // ------------------------------------------------------------------ environments

    struct Env {
        PoincareHook hook;
        PoincareLens lens;
        PoolKey key;
        bool quoteIs0;
        PoincareDCA dca; // zero for native-ETH pools
    }

    Env[] internal envs;
    PoincareLaunchFactory internal factory;
    MockERC20 internal usdc; // 6 dec, C1/C3 quote
    MockERC20 internal weth; // 18 dec
    MockERC20 internal cn; // 18 dec, C4 quote (token1 against native ETH)
    MockERC20 internal launchToken; // 18 dec, C2 token (quote native ETH)

    // current episode
    PoincareHook internal hook;
    PoincareLens internal lens;
    PoolKey internal key;
    bool internal quoteIs0;
    PoincareDCA internal dca;
    uint256 internal cfg; // index into envs
    uint256 internal BT; // seconds per block, 1 or 2 (ignored for time when BMS != 0)
    /// @notice Milliseconds per block when MC_BLOCK_MS is set (Base: 200); 0 = BT whole seconds.
    ///         Block timestamps are whole seconds, so at 200 ms five blocks share each second.
    uint256 internal BMS;
    uint256 internal msFrac; // milliseconds not yet turned into a whole second, when BMS != 0
    uint256 internal p36; // external price, token0 in token1 raw, 1e36
    uint256 internal epSeed;
    uint256 internal nonce;
    uint256 internal epX0; // offset reserves at the episode mark (exact I12 tangent point)
    uint256 internal epY0;

    // I5 trace
    uint256 internal lastSampleSeen;
    uint256 internal lastUp;
    uint256 internal lastDown;

    // world
    int256 internal muWad;
    uint256 internal sigmaW;
    uint256 internal regimeLeft;
    bool internal bgOn;

    // diagnostics (per episode)
    uint256 internal swapsOk;
    uint256 internal swapsFail;
    uint256 internal quoteOkSwapFail;

    receive() external payable {}

    // ================================================================== setup

    function _mcSetUp() internal {
        vm.warp(1_700_000_000);
        vm.roll(100);
        deployArtifactsAndLabel();
        actors = [atk, atk2, arb, noise, lpA, user, keeper];

        usdc = new MockERC20("USD Coin", "USDC", 6);
        weth = new MockERC20("Wrapped Ether", "WETH", 18);
        cn = new MockERC20("Quote", "QT", 18);
        launchToken = new MockERC20("Launch", "LNCH", 18); // before any seeding
        vm.deal(address(this), FUND);

        PoincareConfig memory c1 = new DeployPoincareUnichain().exposedConfig();
        // Base timing runs (MC_BLOCK_MS=200): optional overrides for the timing sweep
        BMS = vm.envOr("MC_BLOCK_MS", uint256(0));
        c1.sampleInterval = vm.envOr("MC_SAMPLE_INTERVAL", c1.sampleInterval);
        c1.lpLockBlocks = vm.envOr("MC_LP_LOCK", c1.lpLockBlocks);
        c1.k = int256(vm.envOr("MC_K", uint256(c1.k)));
        c1.feeFloor = vm.envOr("MC_FEE_FLOOR", c1.feeFloor);
        (Currency u0, Currency u1) = _sorted(address(usdc), address(weth));
        bool usdcIs0 = Currency.unwrap(u0) == address(usdc);
        (uint256 s0, uint256 s1) = usdcIs0 ? (uint256(3_000_000e6), uint256(1_000e18)) : (1_000e18, 3_000_000e6);

        // C1
        _direct(c1, 0x4441, u0, u1, s0, s1, usdcIs0, 30, 1_667, true);
        // C2: launch pool through the real factory, native ETH quote (always currency0). In a Base
        // timing run the factory builds it as on Base (PoincareLaunchConfig.forChain(8453)).
        if (BMS != 0) vm.chainId(vm.envOr("MC_LAUNCH_CHAIN", uint256(8453)));
        _launch();
        // C3: C1 with protocol shares at the cap
        _direct(c1, 0x4443, u0, u1, s0, s1, usdcIs0, 2500, 2500, true);
        // C4: native ETH : token, quote token1
        _direct(c1, 0x4444, CurrencyLibrary.ADDRESS_ZERO, Currency.wrap(address(cn)), 1_000e18, 3_000_000e18, false, 30, 1_667, false);

        vm.roll(block.number + 20);
        vm.warp(block.timestamp + 40);
        _use(0);
    }

    function _sorted(address a, address b) internal pure returns (Currency, Currency) {
        return a < b ? (Currency.wrap(a), Currency.wrap(b)) : (Currency.wrap(b), Currency.wrap(a));
    }

    function _direct(
        PoincareConfig memory c,
        uint16 ns,
        Currency c0,
        Currency c1,
        uint256 s0,
        uint256 s1,
        bool q0,
        uint16 spreadShare,
        uint16 feeShare,
        bool withDca
    ) internal returns (uint256 idx) {
        PoincareHook h = deployPoincare(c, ns, c0, c1);
        PoolKey memory k = initPoincarePool(h, c0, c1);
        h.setProtocolRecipient(treasury);
        h.setProtocolShares(spreadShare, feeShare);
        h.setGuardian(guardianAddr);
        idx = _register(h, k, q0, withDca);
        _seed(h, k, s0, s1);
    }

    function _launch() internal returns (uint256 idx) {
        factory = new PoincareLaunchFactory(poolManager, address(this));
        factory.setGuardian(guardianAddr);
        factory.setDefaultRevenue(treasury, 30, 0);
        factory.setListed(address(launchToken), true);
        factory.setQuote(CurrencyLibrary.ADDRESS_ZERO, true);
        bytes32 salt = _salt(address(launchToken), CurrencyLibrary.ADDRESS_ZERO);
        PoincareHook h = factory.createPool(address(launchToken), CurrencyLibrary.ADDRESS_ZERO, salt);
        PoolKey memory k = h.poolKey();
        idx = _register(h, k, true, false);
        _seed(h, k, 50e18, 50_000_000e18);
    }

    function _salt(address t, Currency q) internal view returns (bytes32 s) {
        bytes32 ch = factory.initCodeHash(t, q);
        for (uint256 i;; ++i) {
            s = bytes32(i);
            if (uint160(vm.computeCreate2Address(s, ch, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) return s;
        }
    }

    function _register(PoincareHook h, PoolKey memory k, bool q0, bool withDca) internal returns (uint256 idx) {
        PoincareLens l = new PoincareLens(h);
        PoincareDCA d;
        if (withDca) {
            d = new PoincareDCA(l, swapRouter, address(this), 0, 0);
            d.setKeeper(keeper, true);
        }
        envs.push(Env(h, l, k, q0, d));
        idx = envs.length - 1;
        _fundAndApprove(k.currency0, address(h), address(d));
        _fundAndApprove(k.currency1, address(h), address(d));
    }

    /// @dev Fill fees waiting in `d` in currency `c`.
    function _feesOwed(PoincareDCA d, Currency c) internal view returns (uint256) {
        return d.feesOwed(IERC20(Currency.unwrap(c)));
    }

    /// @dev Mint FUND of `c` to every actor (and this) and approve the router, the hook and the DCA.
    function _fundAndApprove(Currency c, address h, address d) internal {
        for (uint256 i; i < actors.length; ++i) {
            address a = actors[i];
            if (c.isAddressZero()) {
                vm.deal(a, FUND);
                continue;
            }
            MockERC20 t = MockERC20(Currency.unwrap(c));
            if (t.balanceOf(a) < FUND / 2) t.mint(a, FUND);
            vm.startPrank(a);
            t.approve(address(swapRouter), type(uint256).max);
            t.approve(h, type(uint256).max);
            if (d != address(0)) t.approve(d, type(uint256).max);
            vm.stopPrank();
        }
        if (!c.isAddressZero()) {
            MockERC20 t = MockERC20(Currency.unwrap(c));
            if (t.balanceOf(address(this)) < FUND / 2) t.mint(address(this), FUND);
            t.approve(address(swapRouter), type(uint256).max);
            t.approve(h, type(uint256).max);
        }
    }

    function _seed(PoincareHook h, PoolKey memory k, uint256 s0, uint256 s1) internal {
        uint256 v = k.currency0.isAddressZero() ? s0 : 0;
        h.addLiquidity{value: v}(BaseCustomAccounting.AddLiquidityParams(s0, s1, 0, 0, DL, LO, HI, bytes32(0)));
    }

    // ================================================================== episodes

    /// @notice Start an episode: seed the RNG, pick a config allowed by `mask` (bit i = config i),
    ///         pick BT in {1,2}, set p36 to the pool mid, mark the exact-I12 tangent point and reset
    ///         the I5 trace and diagnostics. Returns the chosen config index.
    function _episode(uint256 seed, uint256 mask) internal returns (uint256 c) {
        epSeed = seed;
        nonce = 0;
        uint256[] memory ok = new uint256[](envs.length);
        uint256 n;
        for (uint256 i; i < envs.length && i < 256; ++i) {
            if (mask & (1 << i) != 0) ok[n++] = i;
        }
        require(n > 0, "mc: empty config mask");
        c = ok[_u(0, n - 1)];
        _use(c);
        BT = _u(1, 2);
        if (BMS != 0) BT = 1; // families scale moves per block: at 200 ms that is 5x harsher per second
        bgOn = false;
        regimeLeft = 0;
        swapsOk = 0;
        swapsFail = 0;
        quoteOkSwapFail = 0;
    }

    /// @notice Make env `c` current and re-mark p36, the tangent point and the I5 trace.
    function _use(uint256 c) internal {
        Env storage e = envs[c];
        cfg = c;
        hook = e.hook;
        lens = e.lens;
        key = e.key;
        quoteIs0 = e.quoteIs0;
        dca = e.dca;
        p36 = _mid36();
        _markStart();
        _resetTrace();
    }

    /// @notice Record the current offset reserves as the exact-I12 tangent point (X0, Y0).
    function _markStart() internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        epX0 = r0 + a;
        epY0 = r1 + b;
    }

    function _resetTrace() internal {
        lastSampleSeen = hook.lastSampledBlock();
        lastUp = hook.effectiveSpread(false);
        lastDown = hook.effectiveSpread(true);
    }

    /// @notice The blocks that cover `secs` seconds: secs / BT rounded up, or at BMS ms per block.
    function _blocksFor(uint256 secs) internal view returns (uint256) {
        return BMS == 0 ? (secs + BT - 1) / BT : (secs * 1000 + BMS - 1) / BMS;
    }

    /// @notice Advance n blocks and n*BT seconds (or n*BMS milliseconds, in whole-second timestamps).
    function _next(uint256 n) internal {
        if (n == 0) return;
        vm.roll(block.number + n);
        if (BMS == 0) {
            vm.warp(block.timestamp + n * BT);
        } else {
            msFrac += n * BMS;
            vm.warp(block.timestamp + msFrac / 1000);
            msFrac %= 1000;
        }
    }

    // ================================================================== RNG

    function _r() internal returns (uint256) {
        return uint256(keccak256(abi.encode(epSeed, nonce++)));
    }

    /// @notice Uniform integer in [lo, hi] (inclusive).
    function _u(uint256 lo, uint256 hi) internal returns (uint256) {
        if (hi <= lo) return lo;
        uint256 span = hi - lo;
        if (span == type(uint256).max) return _r();
        return lo + _r() % (span + 1);
    }

    /// @notice Log-uniform in [lo, hi], lo >= 1.
    function _lu(uint256 lo, uint256 hi) internal returns (uint256 v) {
        if (lo == 0) lo = 1;
        if (hi <= lo) return lo;
        // ln(hi/lo) in WAD, then lo * exp(u * ln(hi/lo))
        int256 span = FixedPointMathLib.lnWad(int256(FullMath.mulDiv(hi, 1e18, lo)));
        int256 x = int256(_u(0, 1e18)) * span / 1e18;
        v = FullMath.mulDiv(lo, uint256(FixedPointMathLib.expWad(x)), 1e18);
        if (v < lo) v = lo;
        if (v > hi) v = hi;
    }

    /// @notice Approximate standard normal in WAD (Irwin-Hall, 12 uniforms).
    function _normal() internal returns (int256 z) {
        uint256 r = _r();
        uint256 s;
        for (uint256 i; i < 12; ++i) {
            s += (r >> (i * 20)) & 0xFFFFF; // 20-bit uniforms
        }
        // s / 2^20 has mean 6, variance 1
        z = int256(s * 1e18 >> 20) - 6e18;
    }

    /// @notice True with probability bps/10_000.
    function _coin(uint256 bps) internal returns (bool) {
        return _r() % 10_000 < bps;
    }

    // ================================================================== balances and marking

    function _bal(Currency c, address who) internal view returns (uint256) {
        return c.balanceOf(who);
    }

    function _mid36() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        return AsymmetricCurve.marginalPrice(r0, r1, a, b);
    }

    /// @notice Signed x * m / d.
    function _smul(int256 x, uint256 m, uint256 d) internal pure returns (int256) {
        return x >= 0 ? int256(FullMath.mulDiv(uint256(x), m, d)) : -int256(FullMath.mulDiv(uint256(-x), m, d));
    }

    /// @notice Value of (d0, d1) in quote raw units at price p (token0 in token1, 1e36).
    function _val(int256 d0, int256 d1, uint256 p) internal view returns (int256) {
        return quoteIs0 ? d0 + _smul(d1, P36, p) : _smul(d0, p, P36) + d1;
    }

    /// @notice Pro-rata redemption value of `who`'s LP shares at p36 (quote units).
    function _lpVal(address who) internal view returns (int256) {
        uint256 sh = hook.balanceOf(who);
        if (sh == 0) return 0;
        uint256 sup = hook.totalSupply();
        (uint256 r0, uint256 r1) = hook.reserves();
        return _val(int256(FullMath.mulDiv(sh, r0, sup)), int256(FullMath.mulDiv(sh, r1, sup)), p36);
    }

    /// @notice Token holdings plus LP at p36. Only for comparisons at a FIXED p36 (holdings are ~1e36).
    function _wealth(address who) internal view returns (int256) {
        return _val(int256(_bal(key.currency0, who)), int256(_bal(key.currency1, who)), p36) + _lpVal(who);
    }

    /// @notice Pool TVL (LP reserves) at p36, quote units.
    function _tvl() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return uint256(_val(int256(r0), int256(r1), p36));
    }

    /// @notice v as basis points of tvl, scaled by 1e4 (1 = 0.0001 bp).
    function _bps(int256 v, uint256 tvl) internal pure returns (int256) {
        if (tvl == 0) return 0;
        return _smul(v, 1e8, tvl);
    }

    // ================================================================== exact I12 sign test

    /// @notice 512-bit product a*b as (hi, lo).
    function _mul512(uint256 a, uint256 b) internal pure returns (uint256 hi, uint256 lo) {
        assembly {
            let mm := mulmod(a, b, not(0))
            lo := mul(a, b)
            hi := sub(sub(mm, lo), lt(mm, lo))
        }
    }

    function _le512(uint256 ah, uint256 al, uint256 bh, uint256 bl) internal pure returns (bool) {
        return ah < bh || (ah == bh && al <= bl);
    }

    /// @notice Exact d0*Y0 + d1*X0 <= 0, i.e. value at the tangent price Y0/X0 is not positive.
    function _piLeZero(int256 d0, int256 d1, uint256 X0, uint256 Y0) internal pure returns (bool) {
        if (d0 <= 0 && d1 <= 0) return true;
        if (d0 >= 0 && d1 >= 0) return false; // at least one strictly positive
        // opposite signs: |positive term| <= |negative term|
        (uint256 ph, uint256 pl) = d0 > 0 ? _mul512(uint256(d0), Y0) : _mul512(uint256(d1), X0);
        (uint256 nh, uint256 nl) = d0 > 0 ? _mul512(uint256(-d1), X0) : _mul512(uint256(-d0), Y0);
        return _le512(ph, pl, nh, nl);
    }

    /// @notice Exact I12 test of the net flows (d0, d1) against the episode's marked tangent point.
    function _exactRoundTrip(int256 d0, int256 d1) internal view returns (bool) {
        return _piLeZero(d0, d1, epX0, epY0);
    }

    // ================================================================== swaps and liquidity

    struct Pre {
        uint256 q;
        bool qOk;
        uint256 a;
        uint256 b;
        uint256 kh;
        uint256 kl;
        uint256 bIn;
        uint256 bOut;
        uint256 value;
    }

    /// @notice Swap through the router as `who`, asserting I6 (Lens quote == execution to the wei),
    ///         then I3, I4, I5 and I1. Returns whether it executed and what was paid and received.
    function _swap(address who, bool zf1, bool exactIn, uint256 amt)
        internal
        returns (bool ok, uint256 paid, uint256 got)
    {
        if (amt == 0) return (false, 0, 0);
        Pre memory p;
        (p.q, p.qOk) = _quote(zf1, exactIn, amt);
        (p.a, p.b) = hook.baseOffsets();
        (p.kh, p.kl) = _k512(p.a, p.b);
        Currency inC = zf1 ? key.currency0 : key.currency1;
        Currency outC = zf1 ? key.currency1 : key.currency0;
        if (inC.isAddressZero()) {
            if (exactIn) p.value = amt;
            else if (p.qOk) p.value = p.q;
            else return (false, 0, 0); // cannot fund a native exact-out without a quote
        }
        p.bIn = _bal(inC, who);
        p.bOut = _bal(outC, who);
        ok = _route(who, zf1, exactIn, amt, p.value);
        if (!ok) {
            ++swapsFail;
            if (p.qOk) ++quoteOkSwapFail;
            return (false, 0, 0);
        }
        ++swapsOk;
        paid = p.bIn - _bal(inC, who);
        got = _bal(outC, who) - p.bOut;
        // I6
        assertTrue(p.qOk, "I6: swap executed but the Lens quote reverted");
        if (exactIn) {
            assertEq(got, p.q, "I6: exact-in output != Lens quote");
            assertEq(paid, amt, "I6: exact-in paid != amountIn");
        } else {
            assertEq(paid, p.q, "I6: exact-out input != Lens quote");
            assertEq(got, amt, "I6: exact-out received != amountOut");
        }
        _postSwapChecks(p.a, p.b, p.kh, p.kl);
    }

    function _quote(bool zf1, bool exactIn, uint256 amt) internal view returns (uint256 q, bool ok) {
        if (exactIn) {
            try lens.quoteExactInput(zf1, amt) returns (uint256 v) {
                return (v, true);
            } catch {
                return (0, false);
            }
        }
        try lens.quoteExactOutput(zf1, amt) returns (uint256 v) {
            return (v, true);
        } catch {
            return (0, false);
        }
    }

    function _route(address who, bool zf1, bool exactIn, uint256 amt, uint256 value) internal returns (bool ok) {
        PoolKey memory k = key;
        vm.prank(who);
        if (exactIn) {
            try swapRouter.swapExactTokensForTokens{value: value}(amt, 0, zf1, k, "", who, DL) {
                ok = true;
            } catch {}
        } else {
            try swapRouter.swapTokensForExactTokens{value: value}(amt, type(uint256).max, zf1, k, "", who, DL) {
                ok = true;
            } catch {}
        }
    }

    function _k512(uint256 a, uint256 b) internal view returns (uint256 hi, uint256 lo) {
        (uint256 r0, uint256 r1) = hook.reserves();
        return _mul512(r0 + a, r1 + b);
    }

    /// @notice I3 (offset curve k never decreases across a swap), I4, then I5 and I1.
    function _postSwapChecks(uint256 a, uint256 b, uint256 kh, uint256 kl) internal {
        (uint256 h2, uint256 l2) = _k512(a, b);
        assertTrue(_le512(kh, kl, h2, l2), "I3: offset curve k decreased across a swap");
        (uint256 r0, uint256 r1) = hook.reserves();
        assertGt(r0, 0, "I4: reserve0 hit zero");
        assertGt(r1, 0, "I4: reserve1 hit zero");
        _checkDetector();
    }

    function _riseCap(uint256 prev) internal view returns (uint256 cap) {
        uint256 dm = hook.dMax();
        cap = prev > type(uint256).max - dm ? type(uint256).max : prev + dm;
        uint256 kMin = hook.kappaMin();
        if (cap < kMin) cap = kMin;
    }

    function _side(uint256 prev, uint256 nowK, string memory what) internal view {
        if (nowK > prev) {
            assertLe(nowK, _riseCap(prev), string.concat("I5: ", what, " rose faster than dMax"));
        } else {
            assertLe(prev - nowK, hook.dMaxDown(), string.concat("I5: ", what, " fell faster than dMaxDown"));
        }
    }

    /// @notice I5 (kappa bounds, per-sample rise <= riseCap and fall <= dMaxDown, fee in
    ///         [floor, cap]) and I1 (shadow reserves <= ERC-6909 claims). Call after anything that
    ///         may have taken a detector sample.
    function _checkDetector() internal {
        uint256 sb = hook.lastSampledBlock();
        uint256 up = hook.effectiveSpread(false);
        uint256 dn = hook.effectiveSpread(true);
        uint256 kMax = hook.kappaMax();
        assertLe(up, kMax, "I5: kappaUp above kappaMax");
        assertLe(dn, kMax, "I5: kappaDown above kappaMax");
        if (sb != lastSampleSeen) {
            if (hook.flipGuard()) {
                _side(lastUp, up, "kappaUp");
                _side(lastDown, dn, "kappaDown");
            } else {
                _side(lastUp > lastDown ? lastUp : lastDown, up > dn ? up : dn, "kappa");
            }
            lastSampleSeen = sb;
            lastUp = up;
            lastDown = dn;
        } else {
            assertEq(up, lastUp, "I5: kappaUp changed without a new sample");
            assertEq(dn, lastDown, "I5: kappaDown changed without a new sample");
        }
        uint256 fee = hook.currentFeeWad();
        assertGe(fee, hook.feeFloor(), "I5: fee below floor");
        uint256 cap = hook.feeCap() > hook.feeFloor() ? hook.feeCap() : hook.feeFloor();
        assertLe(fee, cap, "I5: fee above cap");
        _checkClaims();
    }

    /// @notice I1: shadow reserves <= ERC-6909 claims.
    function _checkClaims() internal view {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 c0, uint256 c1) = hook.claimReserves();
        assertLe(r0, c0, "I1: reserve0 above claims");
        assertLe(r1, c1, "I1: reserve1 above claims");
    }

    /// @notice addLiquidity as `who` (native value sent as amount0 when currency0 is ETH; the hook
    ///         refunds the excess). Returns shares minted and what was actually paid.
    function _add(address who, uint256 a0, uint256 a1)
        internal
        returns (bool ok, uint256 shares, uint256 paid0, uint256 paid1)
    {
        uint256 v = key.currency0.isAddressZero() ? a0 : 0;
        uint256 s0 = hook.balanceOf(who);
        uint256 b0 = _bal(key.currency0, who);
        uint256 b1 = _bal(key.currency1, who);
        vm.prank(who);
        try hook.addLiquidity{value: v}(BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, DL, LO, HI, bytes32(0))) {
            ok = true;
        } catch {}
        if (!ok) return (false, 0, 0, 0);
        shares = hook.balanceOf(who) - s0;
        paid0 = b0 - _bal(key.currency0, who);
        paid1 = b1 - _bal(key.currency1, who);
        _checkClaims();
    }

    /// @notice removeLiquidity of `sh` shares as `who`. Returns what was received.
    function _remove(address who, uint256 sh) internal returns (bool ok, uint256 out0, uint256 out1) {
        if (sh == 0) return (false, 0, 0);
        uint256 b0 = _bal(key.currency0, who);
        uint256 b1 = _bal(key.currency1, who);
        vm.prank(who);
        try hook.removeLiquidity(BaseCustomAccounting.RemoveLiquidityParams(sh, 0, 0, DL, LO, HI, bytes32(0))) {
            ok = true;
        } catch {}
        if (!ok) return (false, 0, 0);
        out0 = _bal(key.currency0, who) - b0;
        out1 = _bal(key.currency1, who) - b1;
        _checkClaims();
    }

    // ================================================================== fresh pools

    /// @notice Deploy, initialise and seed a fresh pool on two new tokens with decimals (dec0, dec1)
    ///         for currency0/currency1, seeded (s0, s1). Becomes the current env (quote = token1).
    ///         Returns false (and leaves the current env unchanged) if the seed reverts.
    function _fresh(PoincareConfig memory c, uint16 ns, uint8 dec0, uint8 dec1, uint256 s0, uint256 s1)
        internal
        returns (bool ok)
    {
        MockERC20 t0 = new MockERC20("F0", "F0", dec0);
        MockERC20 t1 = new MockERC20("F1", "F1", dec1);
        while (address(t1) < address(t0)) t1 = new MockERC20("F1", "F1", dec1);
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
        _next(h.lpLockBlocks() + 1);
        _use(idx);
    }

    // ================================================================== world model

    /// @notice New regime: flat (mu = 0) or trend +-(0.05-0.5%)/block; sigma 0.01-0.2%/block (C2:
    ///         0.5-5%); geometric duration with mean 20-200 blocks.
    function _newRegime() internal {
        uint256 kind = _u(0, 2);
        if (kind == 0) muWad = 0;
        else muWad = (kind == 1 ? int256(1) : int256(-1)) * int256(_u(5e14, 5e15));
        sigmaW = cfg == 1 ? _u(5e15, 5e16) : _u(1e14, 2e15);
        uint256 mean = _u(20, 200);
        uint256 u = _u(1, 1e18);
        int256 ln = FixedPointMathLib.lnWad(int256(u)); // <= 0
        regimeLeft = 1 + uint256(-ln) * mean / 1e18;
    }

    /// @notice One block of the external price: log-return mu + sigma*eps, plus a jump of
    ///         +-(2-20%) with probability 0.5%.
    function _stepPrice() internal {
        if (regimeLeft == 0) _newRegime();
        --regimeLeft;
        int256 ret = muWad + _normal() * int256(sigmaW) / 1e18;
        if (_coin(50)) {
            uint256 j = _u(2e16, 2e17);
            ret += _coin(5000)
                ? FixedPointMathLib.lnWad(int256(1e18 + j))
                : FixedPointMathLib.lnWad(int256(1e18 - j));
        }
        p36 = FullMath.mulDiv(p36, uint256(FixedPointMathLib.expWad(ret)), 1e18);
        if (p36 == 0) p36 = 1;
    }

    /// @notice Arbitrage the pool toward p36 while the edge exceeds fee + spread + 1 bp: a
    ///         closed-form exact-out on the offset curve to the price where the marginal net
    ///         edge is zero. Returns whether a trade executed.
    function _arb(address who) internal returns (bool traded) {
        uint256 m = _mid36();
        if (m == 0) return false;
        traded = _arbBuy(who, m);
        if (!traded) traded = _arbSell(who, m);
    }

    /// @dev Buy token0 (oneForZero) while the pool is cheaper than p36 net of fee, spread and 1 bp.
    function _arbBuy(address who, uint256 m) internal returns (bool traded) {
        (uint256 s, uint256 f) = hook.previewSpread(false);
        uint256 tgt = FullMath.mulDiv(FullMath.mulDiv(p36, 1e18 - f, 1e18), 1e18 - s, 1e18);
        tgt = FullMath.mulDiv(tgt, 10_000, 10_001);
        if (tgt <= m) return false;
        (uint256 r0,) = hook.reserves();
        (uint256 a,) = hook.baseOffsets();
        uint256 X = r0 + a;
        // X' = X * sqrt(m / tgt)
        uint256 x2 = FullMath.mulDiv(X, FixedPointMathLib.sqrt(FullMath.mulDiv(m, 1e36, tgt)), 1e18);
        if (x2 >= X) return false;
        uint256 out = X - x2;
        if (out >= r0) out = r0 - 1;
        (traded,,) = _swap(who, false, false, out);
    }

    /// @dev Sell token0 (zeroForOne) while the pool is dearer than p36 plus fee, spread and 1 bp.
    function _arbSell(address who, uint256 m) internal returns (bool traded) {
        (uint256 s, uint256 f) = hook.previewSpread(true);
        uint256 tgt = FullMath.mulDiv(p36, 10_001, 10_000);
        tgt = FullMath.mulDiv(tgt, 1e18, 1e18 - f);
        tgt = FullMath.mulDiv(tgt, 1e18, 1e18 - s);
        if (tgt >= m) return false;
        (, uint256 r1) = hook.reserves();
        (, uint256 b) = hook.baseOffsets();
        uint256 Y = r1 + b;
        // Y' = Y * sqrt(tgt / m)
        uint256 y2 = FullMath.mulDiv(Y, FixedPointMathLib.sqrt(FullMath.mulDiv(tgt, 1e36, m)), 1e18);
        if (y2 >= Y) return false;
        uint256 out = Y - y2;
        if (out >= r1) out = r1 - 1;
        (traded,,) = _swap(who, true, false, out);
    }

    /// @notice 0-3 exact-in noise swaps, random side, size log-uniform 0.005%-0.5% of the input reserve.
    function _noise(address who) internal {
        uint256 n = _u(0, 3);
        for (uint256 i; i < n; ++i) {
            bool zf1 = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rin = zf1 ? r0 : r1;
            uint256 amt = _lu(rin / 20_000 + 1, rin / 200 + 2);
            _swap(who, zf1, true, amt);
        }
    }

    /// @notice One block of background: optionally move p36, then arbitrage and noise.
    function _world(bool movePrice) internal {
        if (movePrice) _stepPrice();
        _arb(arb);
        _noise(noise);
    }

    // ================================================================== output

    /// @notice MC_CSV_DIR (under analysis/simulation/) keeps a campaign's CSVs apart from others.
    function _csvPath(string memory shape) internal view returns (string memory) {
        return string.concat(vm.envOr("MC_CSV_DIR", string("analysis/simulation/mc/")), shape, ".csv");
    }

    /// @notice Write the header line once (when the file does not exist yet).
    function _csvHeader(string memory shape, string memory header) internal {
        vm.createDir(vm.envOr("MC_CSV_DIR", string("analysis/simulation/mc/")), true);
        string memory path = _csvPath(shape);
        if (!vm.exists(path)) vm.writeLine(path, header);
    }

    function _csv(string memory shape, string memory line) internal {
        vm.writeLine(_csvPath(shape), line);
    }

    /// @notice Common CSV prefix: "seed,config,BT" (seed mod 1e12; config as C1..C4, C5+ = fresh).
    function _pre() internal view returns (string memory) {
        return string.concat(vm.toString(epSeed % 1e12), ",C", vm.toString(cfg + 1), ",", vm.toString(BT));
    }
}
