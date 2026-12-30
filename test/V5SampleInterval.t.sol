// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {Vm} from "forge-std/Vm.sol";

import {PoincareHook, PoincareConfig} from "../src/PoincareHook.sol";
import {PoincareLens} from "../src/PoincareLens.sol";
import {DeployPoincareUnichain} from "../script/DeployPoincareUnichain.s.sol";
import {DeployPoincareBase} from "../script/DeployPoincareBase.s.sol";
import {PoincareTestBase} from "./utils/PoincareTestBase.sol";

/// @title V5SampleIntervalTest: the detector on Base's 0.2 s blocks
/// @notice v5 adds `sampleInterval`: the detector's statistics advance at most once per that many
///         seconds, from the mid of the last statistics update, while the block-open mid is still
///         recorded every block. This suite pins:
///           1. at interval 0 a pool is the v4 pool (every existing suite runs at 0);
///           2. between updates nothing but the block-open mid moves, and no sample is emitted;
///           3. an update takes the return over the whole interval, not over the last block;
///           4. `previewDetector` and the Lens quote what the next swap does, between and at updates;
///           5. the constructor refuses an interval above 60 s.
contract V5SampleIntervalTest is PoincareTestBase {
    Currency c0;
    Currency c1;
    PoincareHook hook;
    PoolKey key;

    uint256 constant DEADLINE = type(uint256).max;
    bytes32 immutable SAMPLE_TOPIC = PoincareHook.DetectorSample.selector;

    function setUp() public {
        vm.roll(100);
        vm.warp(1_000_000);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
    }

    // ------------------------------------------------------------------ helpers

    function _base() internal returns (PoincareConfig memory) {
        return new DeployPoincareBase().exposedConfig();
    }

    function _pool(PoincareConfig memory cfg, uint16 ns) internal {
        hook = deployPoincare(cfg, ns, c0, c1);
        key = initPoincarePool(hook, c0, c1);
        IERC20Minimal(Currency.unwrap(c0)).approve(address(hook), type(uint256).max);
        IERC20Minimal(Currency.unwrap(c1)).approve(address(hook), type(uint256).max);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(
                3_000_000e18, 1_000e18, 0, 0, DEADLINE, -887220, 887220, bytes32(0)
            )
        );
    }

    /// @dev One Base block: 0.2 s, so the whole-second timestamp moves on every fifth block.
    function _block() internal {
        vm.roll(block.number + 1);
        if (block.number % 5 == 0) vm.warp(block.timestamp + 1);
    }

    /// @dev Sell token0 for token1 (pushes the token0 price down), counting DetectorSample events.
    function _push(uint256 amountIn) internal returns (uint256 samples) {
        vm.recordLogs();
        swapRouter.swapExactTokensForTokens(amountIn, 0, true, key, "", address(this), DEADLINE);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(hook) && logs[i].topics[0] == SAMPLE_TOPIC) ++samples;
        }
    }

    // ------------------------------------------------------------------ 1. config

    function test_config_baseTimingAndDefaults() public {
        PoincareConfig memory b = _base();
        assertEq(b.sampleInterval, 2);
        assertEq(new DeployPoincareUnichain().exposedConfig().sampleInterval, 0, "v4 pools sample every block");
        _pool(b, 0x5501);
        assertEq(hook.sampleInterval(), 2);
        assertEq(hook.MAX_SAMPLE_INTERVAL(), 60);
    }

    function test_constructor_refusesLongInterval() public {
        PoincareConfig memory b = _base();
        b.sampleInterval = 61;
        vm.expectRevert();
        this.deployExternal(b);
        b.sampleInterval = 60;
        this.deployExternal(b); // the limit itself is fine
    }

    function deployExternal(PoincareConfig memory cfg) external returns (PoincareHook) {
        return deployPoincare(cfg, uint16(0x5500 + cfg.sampleInterval), c0, c1);
    }

    // ------------------------------------------------------------------ 2-3. between and at updates

    /// @dev Swaps every 0.2 s block for 6 s: the statistics move three times (at 0 s, the baseline,
    ///      then at 2 s, 4 s and 6 s), while the block-open mid follows every block.
    function test_statisticsAdvanceOncePerInterval() public {
        _pool(_base(), 0x5502);
        uint256 t0 = block.timestamp;
        uint256 emitted;
        uint256 updates;
        (int256 lastPos,) = hook.cusumState();
        for (uint256 i; i < 30; ++i) {
            _block();
            uint256 midBefore = hook.lastSampledMid();
            bool due = hook.previewDetector().statsDue;
            uint256 n = _push(2_000e18);
            emitted += n;
            assertEq(hook.lastSampledBlock(), block.number, "block-open mid recorded every block");
            if (i > 0) assertTrue(hook.lastSampledMid() != midBefore, "and it follows the price");
            (int256 sPos,) = hook.cusumState();
            if (!due) {
                assertEq(n, 0, "no sample between updates");
                assertEq(sPos, lastPos, "evidence frozen between updates");
            } else {
                ++updates;
            }
            lastPos = sPos;
        }
        // first swap establishes the statistics baseline; then one update per 2 s of timestamps
        assertEq(updates, 1 + (block.timestamp - t0) / 2, "one update per interval");
        assertEq(emitted, updates - 1, "a sample is emitted for every update with a return");
    }

    /// @dev The update's return spans the whole interval. The interval pool sees 2 s of steady
    ///      buying in nine 0.2 s blocks and reads it as one return; a per-block pool that sees the
    ///      same buying in one block reads the same evidence.
    function test_returnSpansTheInterval() public {
        PoincareConfig memory b = _base();
        _pool(b, 0x5503);
        PoincareHook intervalHook = hook;
        uint256 t = block.timestamp + 10;
        vm.roll(block.number + 1);
        vm.warp(t);
        _push(1e18); // statistics baseline
        vm.warp(t + 1);
        for (uint256 i; i < 9; ++i) {
            vm.roll(block.number + 1);
            assertEq(_push(3_000e18), 0, "no update inside the interval");
        }
        vm.roll(block.number + 1);
        vm.warp(t + 2);
        assertEq(_push(1e18), 1, "the update at 2 s");
        (, int256 sNegInterval) = intervalHook.cusumState(); // selling token0: the down side

        PoincareConfig memory perBlock = b;
        perBlock.sampleInterval = 0;
        _pool(perBlock, 0x5504);
        vm.roll(block.number + 1);
        _push(1e18);
        vm.roll(block.number + 1);
        _push(27_000e18); // the same buying, in one block
        vm.roll(block.number + 1);
        _push(1e18);
        (, int256 sNegPerBlock) = hook.cusumState();

        assertGt(sNegInterval, 0, "the interval pool sees the trend");
        assertApproxEqRel(sNegInterval, sNegPerBlock, 0.03e18, "one return over the interval");
    }

    // ------------------------------------------------------------------ 4. preview == swap

    function test_previewMatchesSwap_betweenAndAtUpdates() public {
        _pool(_base(), 0x5505);
        PoincareLens lens = new PoincareLens(hook);
        for (uint256 i; i < 15; ++i) {
            _block();
            PoincareHook.DetectorSnap memory p = hook.previewDetector();
            uint256 quoted = lens.quoteExactInput(true, 2_000e18);
            uint256 out = _out(2_000e18);
            assertEq(out, quoted, "lens quote exact at every block");
            (int256 sPos, int256 sNeg) = hook.cusumState();
            assertEq(sPos, p.sPos, "preview evidence");
            assertEq(sNeg, p.sNeg);
            assertEq(hook.lastSampledMid(), p.mid, "preview mid");
        }
    }

    function _out(uint256 amountIn) internal returns (uint256 out) {
        IERC20Minimal o = IERC20Minimal(Currency.unwrap(c1));
        uint256 b = o.balanceOf(address(this));
        swapRouter.swapExactTokensForTokens(amountIn, 0, true, key, "", address(this), DEADLINE);
        out = o.balanceOf(address(this)) - b;
    }
}
