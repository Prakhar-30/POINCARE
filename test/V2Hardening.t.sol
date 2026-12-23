// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook, PoincareConfig} from "../src/PoincareHook.sol";
import {PoincareLens} from "../src/PoincareLens.sol";
import {ControlLaw} from "../src/libraries/ControlLaw.sol";
import {Cusum} from "../src/libraries/Cusum.sol";
import {DeployPoincareUnichain} from "../script/DeployPoincareUnichain.s.sol";
import {PoincareTestBase} from "./utils/PoincareTestBase.sol";

/// @title V2HardeningTest: the controls added after the 2026-10 reviews
/// @notice v2 adds four opt-in controls to the hook (`dMaxDown`, `flipGuard`, `feeFloor`,
///         `lpLockBlocks`). None of them was in scope for the Olympix scan or the SFS-Labs
///         scoped review. This suite pins three things:
///           1. with all four off, every changed code path computes exactly what v1 did;
///           2. each control does what it claims, on the configuration the deploy script uses;
///           3. the Lens still quotes the v2 pipeline to the wei.
///         The attack that motivated the fall rate (the "spread dodge") is in section 4.
contract V2HardeningTest is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoincareHook hook;
    PoincareLens lens;
    PoolKey key;

    uint256 constant WAD = 1e18;
    uint256 constant DEADLINE = type(uint256).max;
    int24 constant MIN_TICK = -887220;
    int24 constant MAX_TICK = 887220;

    address lp2 = makeAddr("lp2");
    address lp3 = makeAddr("lp3");

    function setUp() public {
        vm.roll(100);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
    }

    // ------------------------------------------------------------------ helpers

    /// @dev The exact configuration `script/DeployPoincareUnichain.s.sol` deploys.
    function _deployedV2() internal returns (PoincareConfig memory) {
        return new DeployPoincareUnichain().exposedConfig();
    }

    /// @dev The same configuration with every v2 control off: the reviewed v1 parameters.
    function _deployedV1() internal returns (PoincareConfig memory c) {
        c = _deployedV2();
        c.dMaxDown = 0;
        c.feeFloor = 0;
        c.lpLockBlocks = 0;
        c.flipGuard = false;
        c.runGate = 0; // v4 (F-1)
    }

    function _t0() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c0));
    }

    function _t1() internal view returns (IERC20Minimal) {
        return IERC20Minimal(Currency.unwrap(c1));
    }

    /// @dev A pool seeded like the live one: 3,000,000 token0 : 1,000 token1.
    function _pool(PoincareConfig memory cfg, uint16 ns) internal {
        hook = deployPoincare(cfg, ns, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        lens = new PoincareLens(hook);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(_addParams(3_000_000e18, 1_000e18));
    }

    function _addParams(uint256 a0, uint256 a1) internal pure returns (BaseCustomAccounting.AddLiquidityParams memory) {
        return BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, DEADLINE, MIN_TICK, MAX_TICK, bytes32(0));
    }

    function _removeParams(uint256 shares) internal pure returns (BaseCustomAccounting.RemoveLiquidityParams memory) {
        return BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, DEADLINE, MIN_TICK, MAX_TICK, bytes32(0));
    }

    function _swapIn(uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        IERC20Minimal outT = zeroForOne ? _t1() : _t0();
        uint256 b = outT.balanceOf(address(this));
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, key, "", address(this), DEADLINE);
        out = outT.balanceOf(address(this)) - b;
    }

    function _swapOut(uint256 amountOut, bool zeroForOne) internal returns (uint256 spent) {
        IERC20Minimal inT = zeroForOne ? _t0() : _t1();
        uint256 b = inT.balanceOf(address(this));
        swapRouter.swapTokensForExactTokens(amountOut, type(uint256).max, zeroForOne, key, "", address(this), DEADLINE);
        spent = b - inT.balanceOf(address(this));
    }

    function _next() internal {
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
    }

    /// @dev One block of trend: up = the mid (token1 per token0) rising = buying token0.
    function _trendBlock(bool up, uint256 stepBps) internal {
        _next();
        (uint256 r0, uint256 r1) = hook.reserves();
        if (up) _swapIn(r1 * stepBps / 20_000, false);
        else _swapIn(r0 * stepBps / 20_000, true);
    }

    /// @dev Sample the current block with a dust swap.
    function _touch() internal {
        _swapIn(1e15, true);
    }

    function _upTrendAtMax() internal {
        for (uint256 i; i < 8; i++) {
            _trendBlock(true, 50);
        }
        _next();
        _touch();
        assertEq(uint8(hook.trend()), uint8(Cusum.Trend.Up), "trend up");
        assertEq(hook.kappa(), hook.kappaMax(), "kappa at its cap");
    }

    // ================================================================== 1. v1 equivalence

    function test_v1Config_controlsAreOff() public {
        PoincareConfig memory c = defaultConfig();
        c.dMax = c.kappaMax; // v1 without flipGuard needs a fall rate that cannot bind
        c.dMaxDown = 0;
        _pool(c, 0x4444);
        assertEq(hook.dMaxDown(), hook.dMax(), "dMaxDown 0 means the symmetric v1 limit");
        assertEq(hook.feeFloor(), 0, "no floor");
        assertEq(hook.lpLockBlocks(), 0, "no lock");
        assertFalse(hook.flipGuard(), "no flip guard");
        // v1: deposit and withdraw in the same block, as before.
        uint256 sh = hook.balanceOf(address(this));
        hook.removeLiquidity(_removeParams(sh / 2));
        assertEq(hook.lpUnlockBlock(address(this)), 0, "nothing recorded with the lock off");
    }

    /// @dev The v1 `rateLimit`, copied verbatim from the reviewed commit.
    function _v1RateLimit(uint256 prev, uint256 target, uint256 dMax) internal pure returns (uint256) {
        if (target > prev) {
            return target - prev > dMax ? prev + dMax : target;
        }
        uint256 down = prev > dMax ? prev - dMax : 0;
        return target > down ? target : down;
    }

    function testFuzz_rateLimit_matchesV1WhenSymmetric(uint256 prev, uint256 target, uint256 d) public pure {
        assertEq(ControlLaw.rateLimit(prev, target, d), _v1RateLimit(prev, target, d), "3-arg == v1");
        assertEq(ControlLaw.rateLimit(prev, target, d, d), _v1RateLimit(prev, target, d), "4-arg, dUp == dDown == v1");
    }

    function testFuzz_rateLimit_twoRatesBounded(uint256 prev, uint256 target, uint256 up, uint256 down) public pure {
        uint256 k = ControlLaw.rateLimit(prev, target, up, down);
        if (target > prev) {
            assertGe(k, prev, "rises never fall");
            assertLe(k, target, "rises never overshoot");
            assertLe(k - prev, up, "rise bounded by dUp");
        } else {
            assertLe(k, prev, "falls never rise");
            assertGe(k, target, "falls never undershoot");
            assertLe(prev - k, down, "fall bounded by dDown");
        }
    }

    function testFuzz_step_matchesV1WhenSymmetric(uint256 prev, int256 s) public pure {
        ControlLaw.Config memory c = ControlLaw.Config(5e15, 2e16, 0, 5e16, 5e16);
        prev = bound(prev, 0, 2e17);
        s = bound(s, -1e18, 1e18);
        uint256 v1 = _v1RateLimit(prev, ControlLaw.targetKappa(s, c), c.dMax);
        if (v1 > c.kappaMax) v1 = c.kappaMax;
        assertEq(ControlLaw.step(prev, s, c), v1, "3-arg step == v1");
        assertEq(ControlLaw.step(prev, s, c, c.dMax), v1, "4-arg step with dMaxDown == dMax == v1");
    }

    function testFuzz_volFee_floor(uint256 sigma, uint256 gamma, uint256 cap, uint256 floor) public pure {
        sigma = bound(sigma, 0, 1e18);
        gamma = bound(gamma, 0, 1e19);
        cap = bound(cap, 0, WAD - 1);
        floor = bound(floor, 0, cap);
        uint256 v1 = FullMath.mulDiv(gamma, sigma, WAD);
        if (v1 > cap) v1 = cap;
        assertEq(ControlLaw.volFee(sigma, gamma, cap), v1, "3-arg == v1");
        assertEq(ControlLaw.volFee(sigma, gamma, cap, 0), v1, "floor 0 == v1");
        uint256 f = ControlLaw.volFee(sigma, gamma, cap, floor);
        assertEq(f, v1 > floor ? v1 : floor, "max(v1 fee, floor)");
        assertLe(f, cap, "never above the cap");
    }

    // ================================================================== 2. config validation

    function test_config_feeFloorAboveCapRejected() public {
        PoincareConfig memory c = _deployedV2();
        c.feeFloor = c.feeCap + 1;
        vm.expectRevert(bytes("fee cfg"));
        deployPoincare(c, 0x5001, c0, c1);
    }

    function test_config_lockAboveMaxRejected() public {
        PoincareConfig memory c = _deployedV2();
        c.lpLockBlocks = 7_201;
        vm.expectRevert(bytes("lock cfg"));
        deployPoincare(c, 0x5002, c0, c1);
    }

    /// @dev v4 (F-1): the run counters saturate at 255, so a longer run gate could never open.
    function test_config_runGateAboveCounterRejected() public {
        PoincareConfig memory c = _deployedV2();
        c.runGate = 256;
        vm.expectRevert(bytes("gate cfg"));
        deployPoincare(c, 0x50F1, c0, c1);
    }

    /// @dev 24 blocks of +-1.75% chop, then a trend with a small counter-trade every fourth block.
    ///      The chop keeps D under its floor, so only the run gate can open the spread.
    function _chopThenTrend(PoincareConfig memory c, uint16 ns) internal {
        _pool(c, ns);
        for (uint256 i; i < 24; i++) {
            _trendBlock(i % 2 == 0, 350);
        }
        for (uint256 i = 1; i <= 12; i++) {
            if (i % 4 == 0) _trendBlock(false, 5);
            else _trendBlock(true, 30);
        }
        _next();
        _touch();
        assertLt(hook.directionalEfficiency(), hook.dFloor(), "D alone must still be blocked by the chop");
    }

    /// @dev v4 (F-1): the counter-trades must not restart the run count and keep the gate shut.
    function test_runGate_counterTradesDoNotRestartTheRun() public {
        _chopThenTrend(_deployedV2(), 0x50F2);
        assertEq(uint8(hook.trend()), uint8(Cusum.Trend.Up), "trend up");
        assertGt(hook.kappa(), 0, "the counter-trades kept the gate shut");
    }

    /// @dev v4: 0 turns the gate off, so the same history leaves the spread shut, as in v3.
    function test_runGate_offAtZero() public {
        PoincareConfig memory c = _deployedV2();
        c.runGate = 0;
        _chopThenTrend(c, 0x50F3);
        assertEq(hook.kappa(), 0, "gate off, D under its floor: no spread");
    }

    /// @dev v4: with one shared kappa (no flip guard) the gate reads the dominant side's count.
    function test_runGate_oneKappaMode() public {
        PoincareConfig memory c = _deployedV2();
        c.flipGuard = false;
        c.dMaxDown = 0;
        _chopThenTrend(c, 0x50F4);
        assertEq(uint8(hook.trend()), uint8(Cusum.Trend.Up), "trend up");
        assertGt(hook.kappa(), 0, "the up count must open the gate for the up side");
    }

    /// @dev v4: a long trend saturates the count at 255 instead of wrapping it back to 0.
    function test_runGate_countSaturates() public {
        _pool(_deployedV2(), 0x50F5);
        for (uint256 i; i < 262; i++) {
            _trendBlock(true, 30);
        }
        assertEq(hook.previewDetector().runUp, 255, "saturated");
    }

    // An independent model of the v4 gate: every block replays the whole return history.
    int256[] private returnsSeen;
    uint256 private modelUp;
    uint256 private modelDown;

    function testFuzz_runGate_matchesModel(uint256 seed) public {
        PoincareConfig memory c = _deployedV2();
        _pool(c, 0x50F6);
        for (uint256 i; i < 40; i++) {
            seed = uint256(keccak256(abi.encode(seed)));
            _next();
            _checkAgainstModel(hook.previewDetector(), c);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 step = 1 + (seed >> 8) % ((seed >> 32) % 3 == 0 ? 400 : 40);
            if (seed % 100 < 55) _swapIn(r1 * step / 20_000, false);
            else _swapIn(r0 * step / 20_000, true);
        }
    }

    function _checkAgainstModel(PoincareHook.DetectorSnap memory s, PoincareConfig memory c) internal {
        if (!s.hasReturn) return;
        returnsSeen.push(s.r);
        bool open = s.d >= c.dFloor;
        modelUp = _modelSide(1, modelUp, s.runUp, s.sPos, open, c);
        modelDown = _modelSide(-1, modelDown, s.runDown, s.sNeg, open, c);
        assertEq(s.kappaUp, modelUp, "kappaUp");
        assertEq(s.kappaDown, modelDown, "kappaDown");
    }

    function _modelSide(int256 sign, uint256 kappa, uint256 run, int256 evidence, bool open, PoincareConfig memory c)
        internal
        view
        returns (uint256)
    {
        uint256 n;
        int256 e;
        for (uint256 i; i < returnsSeen.length; i++) {
            int256 r = sign * returnsSeen[i];
            e += r - c.k;
            if (r > c.k) n++;
            if (e <= 0) (e, n) = (int256(0), 0);
            if (e > c.sMax) e = c.sMax;
        }
        assertEq(run, n, "run count");
        assertEq(evidence, e, "evidence");
        ControlLaw.Config memory law = ControlLaw.Config(c.h, c.sMax, c.kappaMin, c.kappaMax, c.dMax);
        return ControlLaw.step(kappa, open || n >= c.runGate ? e : int256(0), law, c.dMaxDown);
    }

    /// @dev SFS-Labs N-1: a binding fall rate without the flip guard is exactly the case where
    ///      kappa built for one side could be relabelled onto the other. The constructor refuses it.
    function test_config_bindingFallRateNeedsFlipGuard() public {
        PoincareConfig memory c = _deployedV2();
        c.flipGuard = false;
        vm.expectRevert(bytes("control cfg"));
        deployPoincare(c, 0x5003, c0, c1);

        // dMaxDown 0 falls back to dMax, which is checked as the fall rate it becomes
        c.dMaxDown = 0;
        c.dMax = c.kappaMax - c.kappaMin - 1;
        vm.expectRevert(bytes("control cfg"));
        deployPoincare(c, 0x5006, c0, c1);

        // a fall rate that cannot bind does not need it
        c.dMaxDown = c.kappaMax - c.kappaMin;
        deployPoincare(c, 0x5004, c0, c1);
    }

    function test_config_deployedV2IsValid() public {
        _pool(_deployedV2(), 0x5005);
        assertEq(hook.dMaxDown(), 5e15, "fall rate");
        assertEq(hook.dMax(), 5e16, "rise rate unchanged");
        assertTrue(hook.flipGuard(), "flip guard");
        assertEq(hook.feeFloor(), 5e14, "fee floor");
        assertEq(hook.lpLockBlocks(), 10, "lp lock");
    }

    // ================================================================== 3. each control

    /// @dev After a real up-trend at kappa max, a large counter-move can take at most `dMaxDown`
    ///      per block off the spread the up side pays. (The counter-move's own evidence may
    ///      legitimately build the down side's spread; that is the detector working, not the dodge,
    ///      and it never comes out of the up side's.)
    function test_fallRate_counterMoveTakesAtMostDMaxDown() public {
        _pool(_deployedV2(), 0x5010);
        _upTrendAtMax();
        _next();
        (uint256 r0,) = hook.reserves();
        _swapIn(r0 * 2 / 100, true); // 2% of the token0 reserve against the trend
        uint256 prev = hook.effectiveSpread(false);
        uint256 blocksToZero;
        for (uint256 i; i < 16; i++) {
            _next();
            _touch();
            uint256 k = hook.effectiveSpread(false);
            if (k < prev) assertLe(prev - k, hook.dMaxDown(), "the up side's spread falls at most dMaxDown per block");
            if (k == 0 && blocksToZero == 0) blocksToZero = i + 1;
            prev = k;
        }
        assertGe(blocksToZero, (hook.kappaMax() - hook.dMaxDown()) / hook.dMaxDown(), "takes ~kappaMax/dMaxDown blocks");
    }

    /// @dev A genuine reversal: the up side's spread winds down at the fall rate while the down
    ///      side's builds from its own evidence, and the label follows the larger. At no block does
    ///      the up side's spread move to the down side (v3: a kappa per side).
    function test_perSide_reversalWindsDownOldSideBuildsNewSide() public {
        _pool(_deployedV2(), 0x5011);
        _upTrendAtMax();
        uint256 prevUp = hook.effectiveSpread(false);
        bool flipped;
        for (uint256 i; i < 40 && !flipped; i++) {
            _trendBlock(false, 50);
            uint256 up = hook.effectiveSpread(false);
            uint256 down = hook.effectiveSpread(true);
            if (up < prevUp) assertLe(prevUp - up, hook.dMaxDown(), "the old side winds down at the fall rate");
            if (hook.trend() == Cusum.Trend.Down) {
                assertGt(down, up, "the label is the side with the larger spread");
                flipped = true;
            }
            prevUp = up;
        }
        assertTrue(flipped, "a sustained reversal does flip the label");
        // and the new side is then charged as usual
        for (uint256 i; i < 6; i++) {
            _trendBlock(false, 50);
        }
        (uint256 sDown,) = hook.previewSpread(true);
        (uint256 sUp,) = hook.previewSpread(false);
        assertGt(sDown, 0, "the new with-trend side pays");
        assertEq(sUp, 0, "the old side no longer does");
    }

    /// @dev Audit round 2: a trend that ends in a calm market leaves both sides at 0, and the
    ///      label must read None again, or the DCA would hold that side's orders until the next
    ///      opposite trend.
    function test_perSide_calmEndClearsTheLabel() public {
        _pool(_deployedV2(), 0x5013);
        _upTrendAtMax();
        for (uint256 i; i < 40 && hook.kappa() != 0; i++) {
            _next();
            _touch();
        }
        assertEq(hook.kappa(), 0, "both sides wound down");
        assertEq(uint8(hook.trend()), uint8(Cusum.Trend.None), "no trend is reported");
        assertEq(uint8(hook.previewDetector().trend), uint8(Cusum.Trend.None), "nor previewed");
    }

    /// @dev For contrast, v1 (no guard, non-binding fall) relabels as soon as live evidence
    ///      points the other way. Pinned so the behavioural difference is explicit.
    function test_flipGuard_off_v1RelabelsImmediately() public {
        _pool(_deployedV1(), 0x5012);
        _upTrendAtMax();
        uint256 blocks;
        while (hook.trend() == Cusum.Trend.Up && blocks < 40) {
            _trendBlock(false, 50);
            blocks++;
        }
        assertEq(uint8(hook.trend()), uint8(Cusum.Trend.Down), "v1 relabels");
        _pool(_deployedV2(), 0x5013);
        _upTrendAtMax();
        uint256 blocksV2;
        while (hook.trend() == Cusum.Trend.Up && blocksV2 < 40) {
            _trendBlock(false, 50);
            blocksV2++;
        }
        assertGt(blocksV2, blocks, "v2 takes longer: it winds kappa down first");
    }

    function test_feeFloor_freshPoolPaysTheFloor() public {
        _pool(_deployedV2(), 0x5020);
        (, uint256 fee) = hook.previewSpread(true);
        assertEq(fee, 5e14, "sigma is 0, the fee sits on the floor");
        assertEq(hook.currentFeeWad(), 5e14, "stored fee too");
        _next();
        uint256 q = lens.quoteExactInput(true, 1_000e18);
        assertEq(_swapIn(1_000e18, true), q, "floor priced into the quote to the wei");
    }

    function test_feeFloor_neverAboveCap() public {
        _pool(_deployedV2(), 0x5021);
        // choppy: high sigma
        for (uint256 i; i < 20; i++) {
            _trendBlock(i % 2 == 0, 300);
        }
        _next();
        (, uint256 fee) = hook.previewSpread(true);
        assertLe(fee, hook.feeCap(), "cap still binds");
        assertGe(fee, hook.feeFloor(), "floor still binds");
    }

    function test_lpLock_sameBlockWithdrawReverts() public {
        _pool(_deployedV2(), 0x5030);
        _t0().transfer(lp2, 300_000e18);
        _t1().transfer(lp2, 100e18);
        vm.startPrank(lp2);
        _t0().approve(address(hook), type(uint256).max);
        _t1().approve(address(hook), type(uint256).max);
        hook.addLiquidity(_addParams(300_000e18, 100e18));
        uint256 sh = hook.balanceOf(lp2);
        assertEq(hook.lpUnlockBlock(lp2), block.number + 10, "locked for 10 blocks");

        vm.expectRevert(bytes("lp locked"));
        hook.removeLiquidity(_removeParams(sh));
        vm.expectRevert(bytes("lp locked"));
        hook.transfer(lp3, sh);
        hook.approve(lp3, sh);
        vm.stopPrank();
        vm.prank(lp3);
        vm.expectRevert(bytes("lp locked"));
        hook.transferFrom(lp2, lp3, sh);

        vm.roll(block.number + 9);
        vm.prank(lp2);
        vm.expectRevert(bytes("lp locked"));
        hook.removeLiquidity(_removeParams(sh));

        vm.roll(block.number + 1);
        vm.prank(lp2);
        hook.removeLiquidity(_removeParams(sh / 2));
        assertEq(hook.balanceOf(lp2), sh - sh / 2, "unlocked after lpLockBlocks");
    }

    /// @dev Receiving shares never locks the recipient, so no one can lock another address.
    function test_lpLock_recipientsAreNeverLocked() public {
        _pool(_deployedV2(), 0x5031);
        vm.roll(block.number + 10);
        uint256 sh = hook.balanceOf(address(this)) / 10;
        hook.transfer(lp3, sh);
        assertEq(hook.lpUnlockBlock(lp3), 0, "the recipient has no lock");
        vm.prank(lp3);
        hook.removeLiquidity(_removeParams(sh));
    }

    /// @dev Audit round 2: ERC-20 treats a zero transfer as a normal one, so the lock lets it through.
    function test_lpLock_zeroTransferPasses() public {
        _pool(_deployedV2(), 0x5034);
        assertTrue(hook.transfer(lp3, 0), "zero moves nothing, so nothing is locked");
        vm.expectRevert(bytes("lp locked"));
        hook.transfer(lp3, 1);
    }

    function test_lpLock_newDepositExtendsTheLock() public {
        _pool(_deployedV2(), 0x5032);
        vm.roll(block.number + 8);
        hook.addLiquidity(_addParams(3_000e18, 1e18));
        assertEq(hook.lpUnlockBlock(address(this)), block.number + 10, "lock restarts on the new mint");
        vm.roll(block.number + 5);
        vm.expectRevert(bytes("lp locked"));
        hook.removeLiquidity(_removeParams(1e18));
    }

    /// @dev The JIT sequence (add, swap through, remove) cannot complete inside one block.
    function test_lpLock_blocksSameBlockJit() public {
        _pool(_deployedV2(), 0x5033);
        vm.roll(block.number + 10);
        (uint256 r0, uint256 r1) = hook.reserves();
        MockERC20(Currency.unwrap(c0)).mint(address(this), r0 * 9);
        MockERC20(Currency.unwrap(c1)).mint(address(this), r1 * 9);
        uint256 before = hook.balanceOf(address(this));
        hook.addLiquidity(_addParams(r0 * 9, r1 * 9));
        uint256 sh = hook.balanceOf(address(this)) - before;
        _swapIn(100e18, false);
        vm.expectRevert(bytes("lp locked"));
        hook.removeLiquidity(_removeParams(sh));
    }

    // ================================================================== 4. the spread dodge

    /// @dev v1: one block of counter-flow after a real up-trend switches the buyers' spread off.
    ///      v2: the same move leaves at least kappaMax - 2*dMaxDown on them (one natural decay
    ///      step plus the counter-move's step). The full economics are in SECURITY.md.
    function test_spreadDodge_oneBlockCounterMove() public {
        _pool(_deployedV1(), 0x5040);
        _upTrendAtMax();
        _next();
        (uint256 r0,) = hook.reserves();
        _swapIn(r0 * 2 / 100, true);
        _next();
        (uint256 v1Spread,) = hook.previewSpread(false);
        assertEq(v1Spread, 0, "v1: buyers pay no spread mid-trend");

        _pool(_deployedV2(), 0x5041);
        _upTrendAtMax();
        _next();
        (r0,) = hook.reserves();
        _swapIn(r0 * 2 / 100, true);
        _next();
        (uint256 v2Spread,) = hook.previewSpread(false);
        assertGe(v2Spread, hook.kappaMax() - 2 * hook.dMaxDown(), "v2: the spread is still on");
    }

    // ================================================================== 5. Lens fidelity

    /// @dev Up-trend, reversal, new trend: every quote taken before a swap
    ///      in a fresh block equals that swap's execution, both sides, exact-in and exact-out.
    function test_lens_matchesExecution_throughFlipGuard() public {
        _pool(_deployedV2(), 0x5050);
        bool sawFlip;
        for (uint256 i; i < 40; i++) {
            bool up = i < 12;
            _next();
            (uint256 r0, uint256 r1) = hook.reserves();
            if (i % 2 == 0) {
                uint256 amt = up ? r1 * 50 / 20_000 : r0 * 50 / 20_000;
                uint256 q = lens.quoteExactInput(!up, amt);
                assertEq(_swapIn(amt, !up), q, "exact-in quote == execution");
            } else {
                uint256 want = up ? r0 * 50 / 20_000 : r1 * 50 / 20_000;
                uint256 q = lens.quoteExactOutput(!up, want);
                assertEq(_swapOut(want, !up), q, "exact-out quote == execution");
            }
            // a counter-trend swap later in the same block quotes exactly too
            uint256 small = up ? r0 / 10_000 : r1 / 10_000;
            uint256 q2 = lens.quoteExactInput(up, small);
            assertEq(_swapIn(small, up), q2, "same-block counter-trend quote == execution");
            if (!up && hook.trend() == Cusum.Trend.Down) sawFlip = true;
        }
        assertTrue(sawFlip, "the run crossed the flip guard into the new trend");
    }
}
