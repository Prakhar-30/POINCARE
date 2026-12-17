// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @title Async Swap $GOV pilot: a Poincaré pool next to GOV's launch pool, on a Base fork
/// @notice What a governance proposal would execute from the Async Swap treasury: open the
///         Poincaré GOV/WETH pool, seed it at the launch pool's live price, and later take the
///         liquidity back out. The launch pool, and whoever manages it, is untouched.
///
///         Runs only with BASE_RPC_URL set (e.g. https://mainnet.base.org):
///           BASE_RPC_URL=https://mainnet.base.org forge test --match-path test/integrations/AsyncGovPilot.t.sol -vv
///
///         GOV is a Base-native token: its code is the single byte 0xef and Base's node runs its
///         transfers, which a local EVM cannot. The test therefore puts a standard ERC-20 at
///         GOV's address. Everything else is live Base state: Uniswap v4's PoolManager and
///         router, WETH, and the price of GOV's launch pool.
contract AsyncGovPilotTest is PoincareTestBase {
    using StateLibrary for *;

    address constant GOV = 0xB200000000000000000000FC69049724CBAa631f;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    /// @dev GOV/WETH 0.3% on Uniswap v4, the launch pool (currency0 = WETH, currency1 = GOV)
    PoolId constant LAUNCH_POOL = PoolId.wrap(0x478df49e9c9634cd0c3fa53b3088cdf96fbf70202609b6a70d05b7ef52c186a9);
    uint256 constant PILOT_WETH = 0.5 ether; // the pilot's size, a governance choice
    uint256 constant Q96 = 1 << 96;
    uint160 constant FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
            | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
    );

    address treasury = makeAddr("asyncTreasury"); // the executor of an Async Swap proposal
    address poincare = makeAddr("poincareTimelock");
    address guardian = makeAddr("poincareSafe");
    address trader = makeAddr("trader");

    bool live;
    PoincareLaunchFactory factory;

    function setUp() public {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc);
        vm.createSelectFork(rpc, block.number - 30); // public RPCs lag at the tip
        live = true;
        vm.etch(GOV, address(new MockERC20("Gov Maxxing", "GOV", 18)).code);
        deployArtifactsAndLabel(); // Base's own PoolManager and v4 router

        // Poincaré's side, done once before any partner pool: the factory, WETH as a quote, GOV listed
        factory = new PoincareLaunchFactory(poolManager, poincare);
        vm.startPrank(poincare);
        factory.setGuardian(guardian);
        factory.setQuote(Currency.wrap(WETH), true);
        vm.stopPrank();
        vm.prank(guardian);
        factory.setListed(GOV, true);
    }

    modifier onBase() {
        if (!live) return;
        _;
    }

    /// @notice The proposal end to end: open, seed at the launch price, trade, exit.
    function test_pilot_openSeedTradeExit() public onBase {
        (uint160 sqrtP,,,) = poolManager.getSlot0(LAUNCH_POOL);
        assertGt(sqrtP, 0, "reads GOV's launch pool");
        uint256 pilotGov = FullMath.mulDiv(FullMath.mulDiv(PILOT_WETH, sqrtP, Q96), sqrtP, Q96); // GOV per WETH
        MockERC20(GOV).mint(treasury, pilotGov);
        deal(WETH, treasury, PILOT_WETH);

        // ---- the proposal's transactions, from the treasury
        vm.startPrank(treasury);
        PoincareHook hook = factory.createPool(GOV, Currency.wrap(WETH), _salt());
        IERC20Minimal(WETH).approve(address(hook), PILOT_WETH);
        IERC20Minimal(GOV).approve(address(hook), pilotGov);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(PILOT_WETH, pilotGov, 0, 0, block.timestamp, -887220, 887220, 0)
        );
        vm.stopPrank();

        (uint256 rWeth, uint256 rGov) = hook.reserves();
        assertApproxEqRel(rGov * 1e18 / rWeth, pilotGov * 1e18 / PILOT_WETH, 1e15, "opens at the launch pool's price");
        uint256 shares = hook.balanceOf(treasury);
        console2.log("Poincare GOV/WETH pool:", address(hook));
        console2.log("seeded WETH:", rWeth, "GOV:", rGov);

        // ---- traders use it through Uniswap's own router, both ways
        PoolKey memory key = hook.poolKey();
        deal(WETH, trader, 1 ether);
        MockERC20(GOV).mint(trader, pilotGov);
        vm.startPrank(trader);
        IERC20Minimal(WETH).approve(address(swapRouter), type(uint256).max);
        IERC20Minimal(GOV).approve(address(swapRouter), type(uint256).max);
        for (uint256 i; i < 6; ++i) {
            vm.roll(block.number + 1);
            swapRouter.swapExactTokensForTokens(0.02 ether, 0, true, key, "", trader, block.timestamp); // buy GOV
            vm.roll(block.number + 1);
            swapRouter.swapExactTokensForTokens(pilotGov / 60, 0, false, key, "", trader, block.timestamp); // sell
        }
        vm.stopPrank();

        // ---- the treasury can always take its liquidity back
        vm.roll(block.number + hook.lpLockBlocks() + 1);
        uint256 wethBefore = IERC20Minimal(WETH).balanceOf(treasury);
        vm.prank(treasury);
        hook.removeLiquidity(
            BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, block.timestamp, -887220, 887220, 0)
        );
        uint256 wethOut = IERC20Minimal(WETH).balanceOf(treasury) - wethBefore;
        uint256 govOut = IERC20Minimal(GOV).balanceOf(treasury);
        console2.log("returned WETH:", wethOut, "GOV:", govOut);
        // valued at the launch price, LPs end with more than they put in: the fees stayed in the pool
        assertGt(wethOut + FullMath.mulDiv(govOut, PILOT_WETH, pilotGov), 2 * PILOT_WETH, "LPs kept the fees");
    }

    /// @notice Only tokens Poincaré has listed get a pool, so nobody can open an impostor GOV pool.
    function test_pilot_needsListing() public onBase {
        vm.prank(guardian);
        factory.setListed(GOV, false);
        vm.expectRevert(bytes("not listed"));
        factory.createPool(GOV, Currency.wrap(WETH), bytes32(0));
    }

    /// @dev What the app does: search salts for a hook address carrying Poincaré's flags.
    function _salt() internal view returns (bytes32 salt) {
        bytes32 h = factory.initCodeHash(GOV, Currency.wrap(WETH));
        for (uint256 i;; ++i) {
            salt = bytes32(i);
            if (uint160(vm.computeCreate2Address(salt, h, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) return salt;
        }
    }
}
