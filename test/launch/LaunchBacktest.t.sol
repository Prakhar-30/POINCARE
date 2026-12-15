// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";

import {PoincareHook, PoincareConfig} from "../../src/PoincareHook.sol";
import {AsymmetricCurve} from "../../src/libraries/AsymmetricCurve.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @title LaunchBacktest: real token launches through the real hook
/// @notice Replays each token's first day of trading (5-minute closes, `analysis/simulation/fetch_launches.py`)
///         against the PoincareHook contract on a local v4 PoolManager, one pool per variant:
///         plain fixed-fee pools (the same contract with the spread off and the fee pinned), the
///         deployed ETH/USDC configuration, and the launch candidates. token0 is the launched
///         token, token1 is ETH, and every pool starts with 1,000 + 1,000 at the launch price.
///
///         Each bar is one block. An arbitrageur trades the pool to the market price where that
///         pays after the pool's fee and spread, then one uninformed order trades: the same
///         direction and the same ETH size in every pool, sized off an ideal constant-product
///         pool at the market price so a pool that is cheaper or dearer to trade sees the same
///         order. Everything is marked in ETH at the market price.
///
///         Opt-in and heavy: POINCARE_LAUNCH=1 FOUNDRY_PROFILE=sweep forge test --match-path test/launch/*
contract LaunchBacktestTest is PoincareTestBase {
    uint256 internal constant WAD = 1e18;
    uint256 internal constant SEED = 1_000e18;
    uint256 internal constant PARTS = 4; // one test per core
    uint256 internal constant N_FLOWS = 3;
    uint256 internal constant CHOSEN = 12; // launch_summary.py's pick on the calibration half

    struct Variant {
        string name;
        PoincareConfig cfg;
        uint16 protocolShareBps;
    }

    /// @dev What one replay produced, all in ETH wei at the market price.
    struct Result {
        uint256 lp; // LP reserves
        uint256 arb; // arbitrage profit taken from the pool
        uint256 cost; // what uninformed orders paid in fee and spread
        uint256 spreadBars; // bars that opened with a spread engaged
        uint256 revenue; // protocol cut, collected or not
    }

    /// @dev Another token set (a launcher's own token, say) can be replayed from any folder
    ///      under analysis/simulation/ laid out like the default one.
    string dir;
    DeployPoincareUnichain script;
    Currency c0;
    Currency c1;
    Variant[] variants;
    uint256[] prices;

    modifier launchOnly() {
        if (!vm.envOr("POINCARE_LAUNCH", false)) return;
        _;
    }

    function setUp() public {
        dir = vm.envOr("POINCARE_LAUNCH_DIR", string("analysis/simulation/launch/"));
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
        // a 1,000x pump needs ~30,000 ETH of arbitrage per pool; mint well past every path
        MockERC20(Currency.unwrap(c0)).mint(address(this), 1e36);
        MockERC20(Currency.unwrap(c1)).mint(address(this), 1e36);
        script = new DeployPoincareUnichain();
        _defineVariants();
    }

    /// @dev The launch configuration is the grid variant the calibration half chose, field for field.
    function test_launchConfigIsTheChosenVariant() public view {
        assertEq(abi.encode(PoincareLaunchConfig.get()), abi.encode(variants[CHOSEN].cfg));
        assertEq(variants[CHOSEN].name, "1% + adaptive 10% at 2 sigma");
    }

    function test_launch_part0() public launchOnly {
        _part(0);
    }

    function test_launch_part1() public launchOnly {
        _part(1);
    }

    function test_launch_part2() public launchOnly {
        _part(2);
    }

    function test_launch_part3() public launchOnly {
        _part(3);
    }

    // ------------------------------------------------------------------ variants

    function _defineVariants() internal {
        _push("plain 0.3%", _fixed(3e15, 0), 0);
        _push("plain 1%", _fixed(1e16, 0), 0);
        _push("plain 2%", _fixed(2e16, 0), 0);
        _push("plain 3%", _fixed(3e16, 0), 0);
        _push("plain 5%", _fixed(5e16, 0), 0);
        _push("deployed", script.exposedConfig(), 0);
        _push("1% + spread 5%", _fixed(1e16, 5e16), 0);
        _push("1% + spread 10%", _fixed(1e16, 1e17), 0);
        _push("1% + adaptive 10%", _adaptive(_fixed(1e16, 1e17)), 0);
        _push("1% + adaptive 10% with 10% cut", _adaptive(_fixed(1e16, 1e17)), 1_000);
        // the calibration grid around it, fixed before any launch data was replayed
        _push("2% + adaptive 10%", _adaptive(_fixed(2e16, 1e17)), 0);
        _push("1% + adaptive 20%", _adaptive(_fixed(1e16, 2e17)), 0);
        _push("1% + adaptive 10% at 2 sigma", _evidence(_adaptive(_fixed(1e16, 1e17)), 2e18), 0);
        _push("1% + adaptive 10% at 5 sigma", _evidence(_adaptive(_fixed(1e16, 1e17)), 5e18), 0);
    }

    function _push(string memory name, PoincareConfig memory cfg, uint16 protocolShareBps) internal {
        variants.push(Variant(name, cfg, protocolShareBps));
    }

    /// @dev The deployed detector with the fee pinned at `fee` (floor == cap, what launch pools
    ///      charge) and the spread capped at `kappaMax`, ramping like the deployed one: up in one
    ///      sample, down over ten. `kappaMax == 0` is a plain fixed-fee pool.
    function _fixed(uint256 fee, uint256 kappaMax) internal view returns (PoincareConfig memory c) {
        c = script.exposedConfig();
        c.feeGamma = 0;
        c.feeCap = fee;
        c.feeFloor = fee;
        c.kappaMax = kappaMax;
        c.dMax = kappaMax == 0 ? 1 : kappaMax;
        c.dMaxDown = kappaMax / 10;
    }

    /// @dev Thresholds in units of the pool's own volatility, so one setting reads a token that
    ///      moves 2% a bar and one that moves 20% the same way.
    function _adaptive(PoincareConfig memory c) internal pure returns (PoincareConfig memory) {
        c.adaptive = true;
        c.k = 5e17; // 0.5 sigma slack
        c.h = 3e18; // 3 sigma of evidence
        c.sMax = 12e18;
        c.sigmaFloor = 1e15;
        c.clipWad = 4e18;
        return c;
    }

    /// @dev The evidence a trend needs before the spread engages, in sigma; the cap stays 4x.
    function _evidence(PoincareConfig memory c, int256 h) internal pure returns (PoincareConfig memory) {
        c.h = h;
        c.sMax = 4 * h;
        return c;
    }

    // ------------------------------------------------------------------ replay

    function _part(uint256 part) internal {
        string memory out = string.concat(dir, "results_", vm.toString(part), ".csv");
        vm.writeFile(out, "token,variant,flow_bps,lp,hodl,arb,cost,spread_bars,revenue\n");
        uint256 n = _tokenCount();
        for (uint256 t = part; t < n; t += PARTS) {
            _load(t);
            uint256 hodl = SEED + FullMath.mulDiv(SEED, prices[prices.length - 1], WAD);
            for (uint256 f = 0; f < N_FLOWS; f++) {
                for (uint256 v = 0; v < variants.length; v++) {
                    Result memory r = _replay(variants[v], uint16(0x1000 + ((t * N_FLOWS + f) << 5) + v), _flowBps(f));
                    string memory head = string.concat(vm.toString(t), ",", variants[v].name, ",", vm.toString(_flowBps(f)));
                    vm.writeLine(out, string.concat(head, ",", _row(r, hodl)));
                }
            }
        }
    }

    function _row(Result memory r, uint256 hodl) internal pure returns (string memory) {
        return string.concat(
            vm.toString(r.lp), ",", vm.toString(hodl), ",", vm.toString(r.arb), ",",
            vm.toString(r.cost), ",", vm.toString(r.spreadBars), ",", vm.toString(r.revenue)
        );
    }

    /// @dev Uninformed flow per bar, as bps of the ETH side of an ideal pool at the market price.
    function _flowBps(uint256 f) internal pure returns (uint256) {
        return f == 0 ? 25 : f == 1 ? 100 : 400;
    }

    function _replay(Variant storage v, uint16 ns, uint256 flowBps) internal returns (Result memory r) {
        PoincareHook h = deployPoincare(v.cfg, ns, c0, c1);
        PoolKey memory k = initPoincarePool(h, c0, c1);
        IERC20Minimal(Currency.unwrap(c0)).approve(address(h), type(uint256).max);
        IERC20Minimal(Currency.unwrap(c1)).approve(address(h), type(uint256).max);
        h.addLiquidity(BaseCustomAccounting.AddLiquidityParams(SEED, SEED, 0, 0, type(uint256).max, -887220, 887220, bytes32(0)));
        if (v.protocolShareBps != 0) {
            h.setProtocolRecipient(address(this));
            h.setProtocolShares(v.protocolShareBps, v.protocolShareBps);
        }

        for (uint256 t = 1; t < prices.length; t++) {
            vm.roll(block.number + 1);
            uint256 fair = prices[t];
            r.arb += _arb(h, k, fair);
            if (h.kappa() != 0) r.spreadBars++;
            uint256 hh = uint256(keccak256(abi.encode(t, "launch noise")));
            // ETH side of an ideal pool at this price, times flow, times U[0, 2)
            uint256 size = FullMath.mulDiv(Math.sqrt(FullMath.mulDiv(SEED * SEED, fair, WAD)), flowBps * (hh % 2e4), 1e8);
            r.cost += _noise(h, k, ((hh >> 128) & 1) == 0, size, fair);
        }

        uint256 fairEnd = prices[prices.length - 1];
        (uint256 r0, uint256 r1) = h.reserves();
        r.lp = FullMath.mulDiv(r0, fairEnd, WAD) + r1;
        (uint256 p0, uint256 p1) = h.protocolRevenue();
        r.revenue = FullMath.mulDiv(p0, fairEnd, WAD) + p1;
    }

    function _arb(PoincareHook h, PoolKey memory k, uint256 fair) internal returns (uint256 profit) {
        (bool zeroForOne, uint256 amountIn) = _arbSize(h, fair);
        if (amountIn == 0) return 0;
        (bool ok, uint256 got) = _swap(k, zeroForOne, amountIn);
        if (!ok) return 0;
        (uint256 vIn, uint256 vOut) =
            zeroForOne ? (FullMath.mulDiv(amountIn, fair, WAD), got) : (amountIn, FullMath.mulDiv(got, fair, WAD));
        if (vOut > vIn) profit = vOut - vIn;
    }

    /// @dev The profit-maximising trade against this block's fee f (on input) and spread s (on
    ///      output): the marginal rate (1-s)(1-f)XY/(base+u)^2 meets the market price at
    ///      base + u = sqrt((1-s)(1-f)XY * F) buying token0, or sqrt((1-s)(1-f)XY / F) selling it.
    function _arbSize(PoincareHook h, uint256 fair) internal view returns (bool zeroForOne, uint256 amountIn) {
        (uint256 x, uint256 y) = h.reserves();
        {
            (uint256 a, uint256 b) = h.baseOffsets();
            (x, y) = (x + a, y + b);
        }
        zeroForOne = FullMath.mulDiv(y, WAD, x) > fair; // the pool overprices the token
        (uint256 s, uint256 f) = h.previewSpread(zeroForOne);
        uint256 xy = FullMath.mulDiv(x * y, FullMath.mulDiv(WAD - s, WAD - f, WAD), WAD);
        uint256 root = Math.sqrt(zeroForOne ? FullMath.mulDiv(xy, WAD, fair) : FullMath.mulDiv(xy, fair, WAD));
        uint256 base = zeroForOne ? x : y;
        if (root > base) amountIn = FullMath.mulDiv(root - base, WAD, WAD - f);
    }

    /// @dev One uninformed order of `sizeEth`. Its cost is what the pool's fee and spread held
    ///      back against the same pool's bare curve.
    function _noise(PoincareHook h, PoolKey memory k, bool zeroForOne, uint256 sizeEth, uint256 fair)
        internal
        returns (uint256 cost)
    {
        uint256 amountIn = zeroForOne ? FullMath.mulDiv(sizeEth, WAD, fair) : sizeEth;
        if (amountIn == 0) return 0;
        (uint256 r0, uint256 r1) = h.reserves();
        (uint256 a, uint256 b) = h.baseOffsets();
        uint256 bare = AsymmetricCurve.swapExactIn(r0, r1, a, b, amountIn, zeroForOne);
        (bool ok, uint256 got) = _swap(k, zeroForOne, amountIn);
        if (!ok || bare <= got) return 0;
        cost = zeroForOne ? bare - got : FullMath.mulDiv(bare - got, fair, WAD);
    }

    function _swap(PoolKey memory k, bool zeroForOne, uint256 amountIn) internal returns (bool ok, uint256 got) {
        IERC20Minimal outT = IERC20Minimal(Currency.unwrap(zeroForOne ? k.currency1 : k.currency0));
        uint256 before = outT.balanceOf(address(this));
        try swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, k, "", address(this), type(uint256).max) {
            return (true, outT.balanceOf(address(this)) - before);
        } catch {}
    }

    // ------------------------------------------------------------------ data

    function _tokenCount() internal returns (uint256 n) {
        string memory index = string.concat(dir, "tokens.csv");
        vm.readLine(index); // header
        while (bytes(vm.readLine(index)).length != 0) n++;
        vm.closeFile(index);
    }

    function _load(uint256 t) internal {
        delete prices;
        string memory file = string.concat(dir, "t", t < 10 ? "00" : t < 100 ? "0" : "", vm.toString(t), ".txt");
        while (true) {
            string memory line = vm.readLine(file);
            if (bytes(line).length == 0) break;
            prices.push(vm.parseUint(line));
        }
        vm.closeFile(file);
    }
}
