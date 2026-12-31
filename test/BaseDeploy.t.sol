// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";
import {V4PoolManagerDeployer} from "hookmate/artifacts/V4PoolManager.sol";

import {PoincareHook, PoincareConfig} from "../src/PoincareHook.sol";
import {PoincareRouter} from "../src/periphery/PoincareRouter.sol";
import {BaseAddresses} from "../script/BaseAddresses.sol";
import {DeployPoincareBase, PoolOpener} from "../script/DeployPoincareBase.s.sol";
import {DeployPoincareUnichain} from "../script/DeployPoincareUnichain.s.sol";
import {SafeAcceptOwnershipBatch} from "../script/SafeAcceptOwnershipBatch.s.sol";

/// @dev Stands in for a Safe: a contract account with a threshold and one known owner.
contract MockSafe {
    uint256 public immutable getThreshold;
    address immutable owner;

    constructor(uint256 threshold, address owner_) {
        (getThreshold, owner) = (threshold, owner_);
    }

    function getOwners() external view returns (address[] memory o) {
        o = new address[](1);
        o[0] = owner;
    }

    function isOwner(address who) external view returns (bool) {
        return who == owner;
    }
}

/// @title The Base mainnet deploy, run locally (no RPC, no broadcast to any chain)
/// @notice Chain id set to 8453; the canonical PoolManager, USDC (6 decimals) and WETH addresses
///         carry locally built stand-ins (constructed in place, so their immutables are right).
///         The deploy script then runs unchanged against its own hard-coded Base addresses.
/// @dev Every test but `test_run_envGuardsAndEndToEnd` passes inputs to `deploy` directly: env is
///      process-wide and tests run in parallel, so all env reads live in that one test.
contract BaseDeployTest is Test {
    uint256 constant SEED_USDC = 300_000e6; // 300k USDC
    uint256 constant SEED_WETH = 100e18; // 100 WETH: 3000 USDC/WETH

    address constant ETH_USD = 0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70;

    DeployPoincareBase script;
    address deployer = makeAddr("deployer");
    address keeper = makeAddr("keeper");
    address safe;

    function setUp() public {
        vm.warp(1_700_000_000); // a timelock op stamped at timestamp 1 would read as done
        vm.chainId(BaseAddresses.CHAIN_ID);
        _constructAt(BaseAddresses.POOL_MANAGER, abi.encodePacked(V4PoolManagerDeployer.initcode(), abi.encode(address(0x4444))));
        _constructAt(BaseAddresses.USDC, abi.encodePacked(type(MockERC20).creationCode, abi.encode("USD Coin", "USDC", uint8(6))));
        _constructAt(BaseAddresses.WETH, abi.encodePacked(type(MockERC20).creationCode, abi.encode("Wrapped Ether", "WETH", uint8(18))));
        MockERC20(BaseAddresses.USDC).mint(deployer, SEED_USDC);
        MockERC20(BaseAddresses.WETH).mint(deployer, SEED_WETH);
        safe = address(new MockSafe(2, makeAddr("safe owner")));
        script = new DeployPoincareBase();
        _market(3000e8);
    }

    function _market(int256 usd) internal {
        vm.mockCall(ETH_USD, abi.encodeWithSignature("latestRoundData()"), abi.encode(uint80(1), usd, uint256(0), block.timestamp, uint80(1)));
    }

    /// @dev Run `initcode` as if deployed at `where`, so immutables like NoDelegateCall's are `where`.
    function _constructAt(address where, bytes memory initcode) internal {
        vm.etch(where, initcode);
        (bool ok, bytes memory runtime) = where.call("");
        require(ok, "construct");
        vm.etch(where, runtime);
    }

    function _params() internal view returns (DeployPoincareBase.Params memory p) {
        p.deployer = deployer;
        p.safe = safe;
        p.recipient = safe;
        p.keeper = keeper;
        p.delay = 2 days;
        p.seedUsdc = SEED_USDC;
        p.seedWeth = SEED_WETH;
        p.minSliceUsdc = 1e6;
        p.minSliceWeth = 5e14;
        p.withFactory = true;
        p.quotes = new address[](2);
        (p.quotes[0], p.quotes[1]) = (BaseAddresses.WETH, BaseAddresses.USDC);
    }

    // ------------------------------------------------------------------ addresses

    function test_baseAddresses_matchJsonAndHookmate() public view {
        string memory j = vm.readFile("./deployments/base-uniswap.json");
        assertEq(vm.parseJsonUint(j, ".chainId"), 8453);
        assertEq(vm.parseJsonUint(j, ".usdcDecimals"), 6);
        assertEq(vm.parseJsonAddress(j, ".poolManager"), BaseAddresses.POOL_MANAGER);
        assertEq(vm.parseJsonAddress(j, ".positionManager"), BaseAddresses.POSITION_MANAGER);
        assertEq(vm.parseJsonAddress(j, ".stateView"), BaseAddresses.STATE_VIEW);
        assertEq(vm.parseJsonAddress(j, ".quoter"), BaseAddresses.QUOTER);
        assertEq(vm.parseJsonAddress(j, ".universalRouter"), BaseAddresses.UNIVERSAL_ROUTER);
        assertEq(vm.parseJsonAddress(j, ".universalRouter_2_1_2"), BaseAddresses.UNIVERSAL_ROUTER_2_1_2);
        assertEq(vm.parseJsonAddress(j, ".permit2"), BaseAddresses.PERMIT2);
        assertEq(vm.parseJsonAddress(j, ".usdc"), BaseAddresses.USDC);
        assertEq(vm.parseJsonAddress(j, ".weth"), BaseAddresses.WETH);
        assertEq(vm.parseJsonAddress(j, ".doNotUse.hookmateV4Router"), BaseAddresses.HOOKMATE_V4_ROUTER_DO_NOT_USE);
        // Uniswap's page lists the PoolManager lower-case; same 160 bits.
        assertEq(uint160(BaseAddresses.POOL_MANAGER), uint160(0x00498581ff718922c3f8e6a244956af099b2652b2b));
        // hookmate agrees on the core contracts, and its Base router is the F-2 one we record as unusable.
        assertEq(AddressConstants.getPoolManagerAddress(8453), BaseAddresses.POOL_MANAGER);
        assertEq(AddressConstants.getPositionManagerAddress(8453), BaseAddresses.POSITION_MANAGER);
        assertEq(AddressConstants.getPermit2Address(), BaseAddresses.PERMIT2);
        assertEq(AddressConstants.getV4SwapRouterAddress(8453), BaseAddresses.HOOKMATE_V4_ROUTER_DO_NOT_USE);
    }

    // ------------------------------------------------------------------ the deploy

    function test_deploy_endState() public {
        DeployPoincareBase.Params memory p = _params();
        DeployPoincareBase.Result memory r = script.deploy(p);

        // hook: mined flags, the pinned production config, the USDC/WETH ERC-20 pool on the Base PoolManager
        assertEq(uint160(address(r.hook)) & Hooks.ALL_HOOK_MASK, uint160(
            Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
                | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
        ), "hook flags");
        assertEq(address(r.hook.poolManager()), BaseAddresses.POOL_MANAGER);
        _assertConfigIsProduction(r.hook);
        PoolKey memory k = r.hook.poolKey();
        assertEq(Currency.unwrap(k.currency0), BaseAddresses.WETH, "WETH sorts first on Base");
        assertEq(Currency.unwrap(k.currency1), BaseAddresses.USDC);
        assertEq(k.fee, LPFeeLibrary.DYNAMIC_FEE_FLAG);
        assertEq(k.tickSpacing, 60);
        assertEq(address(k.hooks), address(r.hook));
        assertEq(r.hook.protocolSpreadShareBps(), 30);
        assertEq(r.hook.protocolFeeShareBps(), 1_667, "platform fee: one sixth of the trading fee");

        // seeded at 3000 USDC/WETH in sorted order; the opener holds the LP shares, no allowance left
        (uint256 r0, uint256 r1) = r.hook.reserves();
        assertEq(r0, SEED_WETH);
        assertEq(r1, SEED_USDC);
        uint256 shares = r.hook.balanceOf(address(r.opener));
        assertGt(shares, 0, "seed LP shares");
        assertEq(r.hook.balanceOf(deployer), 0, "none on the deployer key");
        assertEq(MockERC20(BaseAddresses.USDC).allowance(deployer, address(r.opener)), 0);
        assertEq(MockERC20(BaseAddresses.WETH).allowance(deployer, address(r.opener)), 0);

        // anyone can send them to the Safe once the lock has passed, and nowhere else
        vm.expectRevert();
        r.opener.release(r.hook);
        vm.roll(block.number + 25);
        r.opener.release(r.hook);
        assertEq(r.hook.balanceOf(safe), shares);

        // lens, router, DCA
        assertEq(address(r.lens.hook()), address(r.hook));
        PoincareRouter ref = new PoincareRouter(IPoolManager(BaseAddresses.POOL_MANAGER));
        assertEq(address(r.router).codehash, address(ref).codehash, "router is PoincareRouter bytecode");
        assertEq(address(r.router.poolManager()), BaseAddresses.POOL_MANAGER);
        assertEq(address(r.dca.router()), address(r.router), "DCA bound to the PoincareRouter");
        assertTrue(address(r.dca.router()) != BaseAddresses.HOOKMATE_V4_ROUTER_DO_NOT_USE);
        assertEq(address(r.dca.lens()), address(r.lens));
        // minimums in sorted order: currency0 is WETH
        assertEq(r.dca.minSlice0(), 5e14);
        assertEq(r.dca.minSlice1(), 1e6, "1 USDC at 6 decimals");
        assertTrue(r.dca.isKeeper(keeper));
        assertEq(r.dca.fillFeeBps(), 10, "0.10% of each fill");

        // governance
        assertEq(r.hook.owner(), address(r.hookTimelock));
        assertEq(r.hook.guardian(), safe);
        assertEq(r.hook.protocolRecipient(), safe);
        assertEq(r.hookTimelock.getMinDelay(), 2 days);
        _assertOnlySafe(r.hookTimelock);
        assertEq(r.dca.owner(), deployer, "DCA stays with the deployer until the Safe accepts");
        assertEq(r.dca.pendingOwner(), safe, "DCA offered to the Safe");
        assertEq(r.factory.owner(), address(r.factoryTimelock));
        assertEq(r.factory.guardian(), safe);
        assertEq(address(r.factory.poolManager()), BaseAddresses.POOL_MANAGER);
        assertTrue(r.factory.isQuote(CurrencyLibrary.ADDRESS_ZERO));
        assertTrue(r.factory.isQuote(Currency.wrap(BaseAddresses.WETH)));
        assertTrue(r.factory.isQuote(Currency.wrap(BaseAddresses.USDC)));
        _assertOnlySafe(r.factoryTimelock);

        // the Safe's one step completes the DCA handover
        vm.prank(safe);
        r.dca.acceptOwnership();
        assertEq(r.dca.owner(), safe);
    }

    /// @dev Only the opener can initialize the pool, and only the deployer can use the opener.
    function test_opener_nobodyElseCanOpenThePool() public {
        PoolOpener opener = new PoolOpener(deployer, safe);
        PoolKey memory k;
        vm.expectRevert(bytes("PoolOpener: deployer only"));
        opener.open(PoincareHook(payable(address(1))), k, 0, 0);
    }

    function test_deploy_refusesSeedOffTheMarket() public {
        DeployPoincareBase.Params memory p = _params();
        _market(1641e8); // the seed says 3000
        vm.expectRevert(bytes("seed price more than 3% from Chainlink"));
        script.deploy(p);
        _market(3000e8);
        vm.warp(block.timestamp + 4 hours);
        vm.expectRevert(bytes("Chainlink ETH / USD is stale"));
        script.deploy(p);
    }

    function test_deploy_refusesOwnerSlips() public {
        DeployPoincareBase.Params memory p = _params();
        p.delay = 172_800_000; // milliseconds
        vm.expectRevert(bytes("TIMELOCK_DELAY above 30 days (it is in seconds)"));
        script.deploy(p);
        p = _params();
        p.recipient = BaseAddresses.USDC;
        vm.expectRevert(bytes("PROTOCOL_RECIPIENT is the deployer or a token"));
        script.deploy(p);
        p = _params();
        p.minSliceUsdc = 1;
        vm.expectRevert(bytes("MIN_SLICE_USDC outside 0.1..1000 USDC (6 decimals)"));
        script.deploy(p);
    }

    function test_deploy_withoutFactoryOrKeeper() public {
        DeployPoincareBase.Params memory p = _params();
        p.withFactory = false;
        p.keeper = address(0);
        DeployPoincareBase.Result memory r = script.deploy(p);
        assertEq(address(r.factory), address(0));
        assertEq(address(r.factoryTimelock), address(0));
        assertFalse(r.dca.isKeeper(keeper));
        assertEq(r.dca.pendingOwner(), safe);
    }

    function test_deploy_refusesMissingSafe() public {
        DeployPoincareBase.Params memory p = _params();
        p.safe = address(0);
        vm.expectRevert(bytes("SAFE is required"));
        script.deploy(p);
    }

    function test_deploy_refusesSafeWithoutCode() public {
        DeployPoincareBase.Params memory p = _params();
        p.safe = makeAddr("eoa");
        vm.expectRevert(bytes("SAFE has no code on this chain"));
        script.deploy(p);
    }

    function test_deploy_refusesNonSafeContract() public {
        DeployPoincareBase.Params memory p = _params();
        p.safe = BaseAddresses.WETH; // a contract, but not a Safe
        vm.expectRevert(bytes("SAFE does not answer getThreshold()"));
        script.deploy(p);
    }

    function test_deploy_refusesSingleSignerSafe() public {
        DeployPoincareBase.Params memory p = _params();
        p.safe = address(new MockSafe(1, makeAddr("safe owner")));
        vm.expectRevert(bytes("SAFE must need at least 2 signatures"));
        script.deploy(p);
    }

    function test_deploy_refusesDeployerAsSafeOwner() public {
        DeployPoincareBase.Params memory p = _params();
        p.safe = address(new MockSafe(2, deployer));
        vm.expectRevert(bytes("DEPLOYER must not be a SAFE owner"));
        script.deploy(p);
    }

    function test_deploy_refusesShortDelay() public {
        DeployPoincareBase.Params memory p = _params();
        p.delay = 1 days - 1;
        vm.expectRevert(bytes("TIMELOCK_DELAY below 1 day"));
        script.deploy(p);
    }

    /// @dev 18-decimal USDC amounts on 6-decimal USDC: off by 1e12, caught before anything is built.
    function test_deploy_refusesSeedAtWrongDecimals() public {
        DeployPoincareBase.Params memory p = _params();
        p.seedUsdc = 300_000e18;
        vm.expectRevert(bytes("seed price outside 500..100000 USDC/WETH"));
        script.deploy(p);
        p.seedUsdc = SEED_USDC;
        p.seedWeth = 0;
        vm.expectRevert(bytes("set both SEED_USDC and SEED_WETH, or neither"));
        script.deploy(p);
    }

    function test_deploy_refusesUnfundedDeployer() public {
        DeployPoincareBase.Params memory p = _params();
        p.seedUsdc = SEED_USDC * 2;
        p.seedWeth = SEED_WETH * 2;
        vm.expectRevert(bytes("DEPLOYER: USDC below SEED_USDC"));
        script.deploy(p);
    }

    function test_deploy_refusesOtherChains() public {
        DeployPoincareBase.Params memory p = _params();
        vm.chainId(1301);
        vm.expectRevert(bytes("DeployPoincareBase: Base mainnet (8453) only"));
        script.deploy(p);
    }

    // ------------------------------------------------------------------ env: guards and the full run

    /// @dev All env-reading checks in one test (env is process-wide; tests run in parallel).
    function test_run_envGuardsAndEndToEnd() public {
        vm.setEnv("CONFIRM_MAINNET", "0");
        vm.expectRevert(bytes("Base mainnet: set CONFIRM_MAINNET=1 to run"));
        script.run();

        vm.setEnv("CONFIRM_MAINNET", "1");
        vm.setEnv("DEPLOYER", vm.toString(address(0)));
        vm.expectRevert(bytes("DEPLOYER is required (the broadcasting address)"));
        script.readParams();

        vm.setEnv("DEPLOYER", vm.toString(deployer));
        vm.setEnv("SAFE", vm.toString(address(0)));
        vm.expectRevert(bytes("SAFE is required"));
        script.run();

        vm.setEnv("SAFE", vm.toString(safe));
        vm.setEnv("SEED_USDC", "0");
        vm.setEnv("SEED_WETH", "0");
        vm.setEnv("ALLOW_UNSEEDED", "0");
        vm.expectRevert(bytes("SEED_USDC and SEED_WETH are required"));
        script.readParams();

        vm.setEnv("SEED_USDC", vm.toString(SEED_USDC));
        vm.setEnv("SEED_PRICE_USDC", "3000");
        vm.setEnv("SEED_WETH", vm.toString(SEED_WETH));
        vm.setEnv("KEEPER", vm.toString(keeper));
        vm.setEnv("TIMELOCK_DELAY", vm.toString(uint256(2 days)));
        vm.setEnv("PROTOCOL_RECIPIENT", vm.toString(safe));
        vm.setEnv("MIN_SLICE_USDC", vm.toString(uint256(1e6)));
        vm.setEnv("MIN_SLICE_WETH", vm.toString(uint256(5e14)));
        vm.setEnv("DEPLOY_LAUNCH_FACTORY", "true");
        vm.setEnv("QUOTES", string.concat(vm.toString(BaseAddresses.WETH), ",", vm.toString(BaseAddresses.USDC)));

        DeployPoincareBase.Params memory p = script.readParams();
        assertEq(p.deployer, deployer);
        assertEq(p.safe, safe);
        assertEq(p.seedUsdc, SEED_USDC);
        assertEq(p.minSliceUsdc, 1e6);
        assertEq(p.quotes.length, 2);

        // The whole run() path: no files are written outside a broadcast.
        DeployPoincareBase.Result memory r = script.run();
        assertEq(r.dca.pendingOwner(), safe);
        assertEq(r.hook.owner(), address(r.hookTimelock));
        assertFalse(vm.exists("./deployments/base.json"), "no deployments file outside a broadcast");
        assertFalse(vm.exists("./deployments/base-dca.json"));

        // wrong chain is refused before anything is read
        vm.chainId(1301);
        vm.expectRevert(bytes("DeployPoincareBase: Base mainnet (8453) only"));
        script.readParams();
    }

    // ------------------------------------------------------------------ Unichain Sepolia unchanged

    /// @dev The testnet script keeps its config (also pinned value by value in DeployedConfig.t.sol),
    ///      Base deploys that same config with Base's timing (sample interval, slack, LP lock) and fee floor, and
    ///      the testnet script refuses Base mainnet (it mints free demo tokens).
    function test_unichainScript_unchangedAndRefusesBase() public {
        DeployPoincareUnichain uni = new DeployPoincareUnichain();
        PoincareConfig memory u = uni.exposedConfig();
        assertEq(u.sampleInterval, 0, "Unichain samples every block");
        PoincareConfig memory b = script.exposedConfig();
        b.sampleInterval = u.sampleInterval;
        b.k = u.k;
        b.lpLockBlocks = u.lpLockBlocks;
        b.feeFloor = u.feeFloor;
        assertEq(keccak256(abi.encode(u)), keccak256(abi.encode(b)), "only the timing and the fee floor differ");
        vm.expectRevert(bytes("Base mainnet: use script/DeployPoincareBase.s.sol"));
        uni.run();
        // On 1301 it still resolves the canonical Unichain Sepolia PoolManager its run() uses.
        vm.chainId(1301);
        assertEq(AddressConstants.getPoolManagerAddress(block.chainid), 0x00B036B58a818B1BC34d502D3fE730Db729e62AC);
        string memory j = vm.readFile("./deployments/unichain-sepolia.json");
        assertEq(vm.parseJsonAddress(j, ".poolManager"), 0x00B036B58a818B1BC34d502D3fE730Db729e62AC);
    }

    // ------------------------------------------------------------------ Safe batch

    function test_safeBatch_acceptOwnership() public {
        SafeAcceptOwnershipBatch gen = new SafeAcceptOwnershipBatch();
        address dca = 0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1;
        string memory j = gen.batchJson(1301, 0x2f27C36B07577c7d3cA1AD15829F82eC8a805F9F, dca, 1);
        assertEq(vm.parseJsonString(j, ".chainId"), "1301");
        assertEq(vm.parseJsonString(j, ".version"), "1.0");
        assertEq(vm.parseJsonAddress(j, ".meta.createdFromSafeAddress"), 0x2f27C36B07577c7d3cA1AD15829F82eC8a805F9F);
        assertEq(vm.parseJsonAddress(j, ".transactions[0].to"), dca, "target is the DCA");
        assertEq(vm.parseJsonString(j, ".transactions[0].value"), "0");
        assertEq(vm.parseJsonBytes(j, ".transactions[0].data"), abi.encodeWithSignature("acceptOwnership()"));
        assertEq(bytes4(vm.parseJsonBytes(j, ".transactions[0].data")), bytes4(0x79ba5097), "acceptOwnership selector");
        assertEq(vm.parseJsonString(j, ".transactions[0].contractMethod.name"), "acceptOwnership");
        assertEq(vm.parseJsonBool(j, ".transactions[0].contractMethod.payable"), false);
        assertFalse(vm.keyExistsJson(j, ".transactions[1]"), "one transaction");
    }

    /// @dev The committed Unichain Sepolia file targets the DCA in deployments/unichain-sepolia-dca.json.
    function test_safeBatch_committedUnichainFile() public view {
        string memory j = vm.readFile("./deployments/safe/unichain-sepolia-dca-accept-ownership.json");
        string memory d = vm.readFile("./deployments/unichain-sepolia-dca.json");
        assertEq(vm.parseJsonAddress(j, ".transactions[0].to"), vm.parseJsonAddress(d, ".poincareDCA"));
        assertEq(vm.parseJsonString(j, ".chainId"), vm.toString(vm.parseJsonUint(d, ".chainId")));
        assertEq(bytes4(vm.parseJsonBytes(j, ".transactions[0].data")), bytes4(0x79ba5097));
    }

    // ------------------------------------------------------------------ helpers

    function _assertConfigIsProduction(PoincareHook h) internal {
        PoincareConfig memory c = script.exposedConfig();
        // Base's timing (0.2 s blocks); everything else is the Unichain configuration.
        assertEq(c.sampleInterval, 2, "Base samples every 2 s");
        assertEq(c.k, 14e14, "slack scaled for the 2 s sample");
        assertEq(c.lpLockBlocks, 25, "5 s of Base blocks");
        assertEq(h.sampleInterval(), c.sampleInterval);
        assertEq(h.k(), c.k);
        assertEq(h.thresholdH(), c.h);
        assertEq(h.sMax(), c.sMax);
        assertEq(h.lambda(), c.lambda);
        assertEq(h.dFloor(), c.dFloor);
        assertEq(h.adaptive(), c.adaptive);
        assertEq(h.clipWad(), c.clipWad);
        assertEq(h.kappaMin(), c.kappaMin);
        assertEq(h.kappaMax(), c.kappaMax);
        assertEq(h.dMax(), c.dMax);
        assertEq(h.feeGamma(), c.feeGamma);
        assertEq(h.feeCap(), c.feeCap);
        assertEq(h.alphaWad(), c.alphaWad);
        assertEq(h.dMaxDown(), c.dMaxDown);
        assertEq(h.feeFloor(), c.feeFloor);
        assertEq(h.feeFloor(), 9e14); // 0.09%, and no way to change it later
        assertEq(h.lpLockBlocks(), c.lpLockBlocks);
        assertEq(h.flipGuard(), c.flipGuard);
        assertEq(h.runGate(), c.runGate);
    }

    function _assertOnlySafe(TimelockController t) internal view {
        bytes32[3] memory roles = [t.PROPOSER_ROLE(), t.CANCELLER_ROLE(), t.EXECUTOR_ROLE()];
        for (uint256 i; i < 3; ++i) {
            assertTrue(t.hasRole(roles[i], safe));
            assertFalse(t.hasRole(roles[i], deployer));
        }
        assertFalse(t.hasRole(t.DEFAULT_ADMIN_ROLE(), deployer));
        assertFalse(t.hasRole(t.DEFAULT_ADMIN_ROLE(), safe));
    }
}
