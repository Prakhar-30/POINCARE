// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";

import {PoincareHook, PoincareConfig} from "../src/PoincareHook.sol";
import {PoincareLens} from "../src/PoincareLens.sol";
import {PoincareRouter} from "../src/periphery/PoincareRouter.sol";
import {PoincareDCA} from "../src/periphery/PoincareDCA.sol";
import {PoincareLaunchFactory} from "../src/periphery/PoincareLaunchFactory.sol";

import {BaseAddresses} from "./BaseAddresses.sol";
import {PoincareHookDeployer} from "./DeployPoincareUnichain.s.sol";
import {PoincareLaunchFactoryDeployer} from "./DeployPoincareLaunchFactory.s.sol";

/// @dev The two Safe calls the script needs, to tell a real multisig from any other contract.
interface ISafeLike {
    function getThreshold() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
    function getOwners() external view returns (address[] memory);
}

/// @dev The Chainlink ETH / USD feed on Base, read only by this script's checks.
interface IPriceFeed {
    function latestRoundData() external view returns (uint80, int256 answer, uint256, uint256 updatedAt, uint80);
}

/// @title PoolOpener: opens the pool and makes the first deposit in one transaction
/// @notice The hook accepts `initialize` from this contract alone, so nobody can deposit between the
///         two calls and set the first price. The shares can only ever go to `receiver` (the Safe):
///         anyone may send them there once the hook's lock on fresh deposits has passed.
contract PoolOpener {
    address public immutable deployer;
    address public immutable receiver;

    constructor(address deployer_, address receiver_) {
        (deployer, receiver) = (deployer_, receiver_);
    }

    /// @dev Exact minimums. The curve prices off reserves, not slot0: the sqrtPrice is cosmetic.
    function open(PoincareHook hook, PoolKey calldata key, uint256 amount0, uint256 amount1) external {
        require(msg.sender == deployer, "PoolOpener: deployer only");
        hook.poolManager().initialize(key, Constants.SQRT_PRICE_1_1);
        if (amount0 == 0) return;
        _pull(key.currency0, hook, amount0);
        _pull(key.currency1, hook, amount1);
        int24 fullRange = 887220; // largest multiple of 60 inside the v4 tick range
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(
                amount0, amount1, amount0, amount1, block.timestamp, -fullRange, fullRange, bytes32(0)
            )
        );
    }

    function release(PoincareHook hook) external {
        require(hook.transfer(receiver, hook.balanceOf(address(this))), "PoolOpener: transfer");
    }

    function _pull(Currency currency, PoincareHook hook, uint256 amount) private {
        IERC20Metadata token = IERC20Metadata(Currency.unwrap(currency));
        require(token.transferFrom(msg.sender, address(this), amount) && token.approve(address(hook), amount), "PoolOpener: pull");
    }
}

/// @title DeployPoincareBase: the whole Poincaré set on Base mainnet, governed from the first block
/// @notice One run, from DEPLOYER, on chain 8453 only:
///           1. PoincareHook, salt-mined (same flags and pinned config as the testnet,
///              `test/DeployedConfig.t.sol`), bound to the USDC/WETH dynamic-fee pool (tick spacing
///              60) on the canonical Base PoolManager; protocol cut 0.3% of the spread, one sixth of the fee
///           2. PoincareLens on it
///           3. open the pool through a PoolOpener: initialize and the SEED_USDC / SEED_WETH deposit in
///              one transaction, so nobody can deposit first and set the price
///           4. PoincareRouter on the PoolManager (never hookmate's Base router: finding F-2)
///           5. PoincareDCA on that Lens and router, 6-decimal USDC minimums, optional KEEPER
///           6. governance: the hook to a TimelockController (Safe sole proposer/canceller/executor,
///              TIMELOCK_DELAY), the Safe as guardian, revenue to PROTOCOL_RECIPIENT; the DCA offered
///              to the Safe (Ownable2Step: the Safe must call acceptOwnership, see MAINNET.md)
///           7. PoincareLaunchFactory (unless DEPLOY_LAUNCH_FACTORY=false), handed to its own
///              timelock in the same way, the Safe as guardian
///         The deployer keeps no role anywhere and never holds the seed's LP shares: the PoolOpener
///         does, and can only send them to the Safe (`release`, 25 blocks after the deposit).
///
///         Env (addresses checksummed or not; amounts in base units):
///           required  CONFIRM_MAINNET=1, DEPLOYER, SAFE, SEED_USDC, SEED_WETH
///                     (or ALLOW_UNSEEDED=1 and no seed: the first depositor then sets the price)
///           optional  PROTOCOL_RECIPIENT (default SAFE), KEEPER (default none),
///                     TIMELOCK_DELAY (seconds, default 2 days, at least 1 day),
///                     MIN_SLICE_USDC (default 1 USDC), MIN_SLICE_WETH (default 0.0005 WETH),
///                     DEPLOY_LAUNCH_FACTORY (default true), QUOTES (default WETH,USDC; native ETH
///                     is always a quote)
///
///         Dry run against Base (simulation only; nothing is sent without --broadcast, and the
///         deployer needs no key for it):
///           CONFIRM_MAINNET=1 DEPLOYER=0x... SAFE=0x... SEED_USDC=... SEED_WETH=... \
///           FOUNDRY_PROFILE=deploy forge script script/DeployPoincareBase.s.sol:DeployPoincareBase \
///             --rpc-url $BASE_RPC
///
///         Writes deployments/base.json, base-router.json, base-dca.json and base-governance.json
///         only when broadcasting (same layout as the unichain-sepolia files, plus the governance
///         record), so script/DeployPoincareRouter.s.sol and DeployPoincareDCA.s.sol keep working
///         with NETWORK=base.
contract DeployPoincareBase is PoincareHookDeployer, PoincareLaunchFactoryDeployer {
    using PoolIdLibrary for PoolKey;

    uint24 internal constant FEE = LPFeeLibrary.DYNAMIC_FEE_FLAG;
    int24 internal constant TICK_SPACING = 60;
    uint256 internal constant DEFAULT_DELAY = 2 days;
    uint256 internal constant MIN_DELAY = 1 days;
    uint256 internal constant MAX_DELAY = 30 days; // milliseconds by mistake would lock a pause in for years
    /// @dev Chainlink ETH / USD on Base, 8 decimals. The seed must be within 3% of it, and the open pool within 5%.
    IPriceFeed internal constant ETH_USD = IPriceFeed(0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70);
    /// @dev Seed sanity band, USDC per WETH. Catches a decimals slip (18-decimal USDC amounts on a
    ///      6-decimal token are off by 1e12), not a stale price.
    uint256 internal constant MIN_SEED_PRICE = 500;
    uint256 internal constant MAX_SEED_PRICE = 100_000;

    // Base timing (2026-12). Base makes a block every 0.2 s; the detector's per-sample
    // parameters were calibrated on 1 s blocks, so sampling every block on Base reads one trend
    // as five samples of a fifth of the move and the pool almost never leans. Swept in
    // test/mc/McBaseTiming.t.sol over 150 paths of 600 s each (analysis/simulation/mc/T1.csv,
    // analysis/simulation/mc/BASE-TIMING.md) and against JIT in S6 at 0.2 s blocks
    // (analysis/simulation/mc/base200ms/):
    //   SAMPLE_INTERVAL 2 s  statistics advance at most once per 2 s (block-open mid still
    //                        recorded each block). Every block or every 1 s, the pool leaned
    //                        into 0.1% / 4.9% of trend flow; 2 s with the slack below, 34%.
    //   K 1.4e-3             the slack scaled by ~sqrt(2) with the interval. Unscaled, 2 s
    //                        leaned into 57% of trend flow but also into 25% of flat-market
    //                        flow; scaled, 7%. Longer intervals with the same false-alarm
    //                        rate captured less (3 s: 31%, 5 s: 27%). On real ETH prices the spread
    //                        comes on only in turbulent months: BASE-TIMING.md section 4.
    //   LP_LOCK 25 blocks    5 s on Base, the 5 s band at which the swept JIT attacker was
    //                        profitable in the fewest episodes (37%; 47% at 10 blocks = 2 s).
    uint256 internal constant BASE_SAMPLE_INTERVAL = 2;
    int256 internal constant BASE_K = 14e14;
    uint256 internal constant BASE_LP_LOCK_BLOCKS = 25;
    /// @dev The fee never drops below 0.09% (testnet: 0.05%). On real ETH prices it earned LPs
    ///      more in every month tested, except one of eight when traders were very price-sensitive:
    ///      analysis/simulation/mc/BASE-TIMING.md section 4.
    uint256 internal constant BASE_FEE_FLOOR = 9e14;

    /// @dev The Unichain configuration with Base's timing and fee floor. Everything else stays as deployed.
    function _config() internal pure override returns (PoincareConfig memory cfg) {
        cfg = super._config();
        cfg.sampleInterval = BASE_SAMPLE_INTERVAL;
        cfg.k = BASE_K;
        cfg.lpLockBlocks = BASE_LP_LOCK_BLOCKS;
        cfg.feeFloor = BASE_FEE_FLOOR;
    }

    struct Params {
        address deployer;
        address safe;
        address recipient;
        address keeper;
        uint256 delay;
        uint256 seedUsdc;
        uint256 seedWeth;
        uint256 minSliceUsdc;
        uint256 minSliceWeth;
        bool withFactory;
        address[] quotes;
    }

    struct Result {
        IPoolManager poolManager;
        PoincareHook hook;
        PoincareLens lens;
        PoincareRouter router;
        PoincareDCA dca;
        TimelockController hookTimelock;
        PoincareLaunchFactory factory;
        TimelockController factoryTimelock;
        PoolOpener opener;
        PoolKey key;
        uint256 minSlice0;
        uint256 minSlice1;
        uint256 deployBlock;
    }

    function run() external returns (Result memory r) {
        Params memory p = readParams();
        r = deploy(p);
        _log(r, p);
        if (vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume)) {
            _persist(r, p);
        } else {
            console2.log("Not broadcasting: deployments/base*.json left untouched.");
        }
    }

    /// @notice The deploy itself, from explicit inputs: checks, broadcast from `p.deployer`,
    ///         read-back. `run` feeds it from env; tests call it directly.
    function deploy(Params memory p) public returns (Result memory r) {
        preflight(p);
        vm.startBroadcast(p.deployer);
        r = _deployAll(p);
        vm.stopBroadcast();
        verify(r, p);
    }

    // ------------------------------------------------------------------ inputs and guards

    /// @notice Every input, from env. Stops on a wrong chain, a missing confirmation or a missing
    ///         required value; `preflight` then checks the values against the chain.
    function readParams() public view returns (Params memory p) {
        require(block.chainid == BaseAddresses.CHAIN_ID, "DeployPoincareBase: Base mainnet (8453) only");
        require(vm.envOr("CONFIRM_MAINNET", uint256(0)) == 1, "Base mainnet: set CONFIRM_MAINNET=1 to run");

        p.deployer = vm.envOr("DEPLOYER", address(0));
        require(p.deployer != address(0), "DEPLOYER is required (the broadcasting address)");
        p.safe = vm.envOr("SAFE", address(0));
        require(p.safe != address(0), "SAFE is required");

        p.recipient = vm.envOr("PROTOCOL_RECIPIENT", p.safe);
        p.keeper = vm.envOr("KEEPER", address(0));
        p.delay = vm.envOr("TIMELOCK_DELAY", DEFAULT_DELAY);

        p.seedUsdc = vm.envOr("SEED_USDC", uint256(0));
        p.seedWeth = vm.envOr("SEED_WETH", uint256(0));
        if (p.seedUsdc == 0 && p.seedWeth == 0) {
            require(vm.envOr("ALLOW_UNSEEDED", uint256(0)) == 1, "SEED_USDC and SEED_WETH are required");
        } else if (p.seedWeth > 0) {
            // the 500..100000 band only catches a decimals slip: pin today's market price as well,
            // since a seed 2x off hands half its value to the first arbitrageur
            uint256 expected = vm.envUint("SEED_PRICE_USDC"); // whole USDC per WETH, e.g. 3412
            uint256 price = p.seedUsdc * 1e12 / p.seedWeth;
            require(price * 100 >= expected * 98 && price * 100 <= expected * 102, "seed ratio more than 2% from SEED_PRICE_USDC");
        }

        p.minSliceUsdc = vm.envOr("MIN_SLICE_USDC", 10 ** IERC20Metadata(BaseAddresses.USDC).decimals());
        p.minSliceWeth = vm.envOr("MIN_SLICE_WETH", 10 ** IERC20Metadata(BaseAddresses.WETH).decimals() / 2000);

        p.withFactory = vm.envOr("DEPLOY_LAUNCH_FACTORY", true);
        address[] memory defaultQuotes = new address[](2);
        (defaultQuotes[0], defaultQuotes[1]) = (BaseAddresses.WETH, BaseAddresses.USDC);
        p.quotes = vm.envOr("QUOTES", ",", defaultQuotes);
    }

    /// @notice Read-only checks before the broadcast: the chain, the Safe, the inputs, the
    ///         canonical contracts, and that the deployer can pay the seed.
    function preflight(Params memory p) public view {
        require(block.chainid == BaseAddresses.CHAIN_ID, "DeployPoincareBase: Base mainnet (8453) only");
        require(p.deployer != address(0), "DEPLOYER is required (the broadcasting address)");
        require(p.safe != address(0), "SAFE is required");
        require(p.safe != p.deployer, "SAFE must not be the deployer");
        require(p.safe.code.length > 0, "SAFE has no code on this chain");
        (bool ok, bytes memory ret) = p.safe.staticcall(abi.encodeCall(ISafeLike.getThreshold, ()));
        require(ok && ret.length == 32, "SAFE does not answer getThreshold()");
        require(abi.decode(ret, (uint256)) >= 2, "SAFE must need at least 2 signatures");
        require(!ISafeLike(p.safe).isOwner(p.deployer), "DEPLOYER must not be a SAFE owner");
        require(p.recipient != address(0), "PROTOCOL_RECIPIENT is zero");
        require(p.recipient != p.deployer && p.recipient != BaseAddresses.USDC && p.recipient != BaseAddresses.WETH, "PROTOCOL_RECIPIENT is the deployer or a token");
        require(p.delay >= MIN_DELAY, "TIMELOCK_DELAY below 1 day");
        require(p.delay <= MAX_DELAY, "TIMELOCK_DELAY above 30 days (it is in seconds)");
        require(p.minSliceUsdc >= 1e5 && p.minSliceUsdc <= 1e9, "MIN_SLICE_USDC outside 0.1..1000 USDC (6 decimals)");
        require(p.minSliceWeth >= 1e13 && p.minSliceWeth <= 1e18, "MIN_SLICE_WETH outside 0.00001..1 WETH (18 decimals)");

        require(BaseAddresses.POOL_MANAGER.code.length > 0, "no PoolManager at the Base address");
        require(IERC20Metadata(BaseAddresses.USDC).decimals() == 6, "USDC is not 6 decimals");
        require(IERC20Metadata(BaseAddresses.WETH).decimals() == 18, "WETH is not 18 decimals");
        _checkSeed(p.seedUsdc, p.seedWeth);
        require(IERC20Metadata(BaseAddresses.USDC).balanceOf(p.deployer) >= p.seedUsdc, "DEPLOYER: USDC below SEED_USDC");
        require(IERC20Metadata(BaseAddresses.WETH).balanceOf(p.deployer) >= p.seedWeth, "DEPLOYER: WETH below SEED_WETH");
    }

    function _checkSeed(uint256 seedUsdc, uint256 seedWeth) internal view {
        if (seedUsdc == 0 && seedWeth == 0) return; // unseeded: readParams required ALLOW_UNSEEDED=1
        require(seedUsdc > 0 && seedWeth > 0, "set both SEED_USDC and SEED_WETH, or neither");
        // USDC per WETH from base units: USDC has 6 decimals, WETH 18 (checked above).
        uint256 price = seedUsdc * 1e12 / seedWeth;
        require(price >= MIN_SEED_PRICE && price <= MAX_SEED_PRICE, "seed price outside 500..100000 USDC/WETH");
        require(_offMarketBps(seedUsdc, seedWeth) <= 300, "seed price more than 3% from Chainlink");
    }

    /// @dev How far USDC per WETH in these base units is from Chainlink's ETH / USD, in bps.
    function _offMarketBps(uint256 usdc, uint256 weth) internal view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = ETH_USD.latestRoundData();
        require(answer > 0 && updatedAt + 3 hours > block.timestamp, "Chainlink ETH / USD is stale");
        uint256 market = uint256(answer);
        uint256 price = usdc * 1e20 / weth; // 6 decimals and 18, to the feed's 8
        return (price > market ? price - market : market - price) * 10_000 / market;
    }

    // ------------------------------------------------------------------ check a finished deploy

    /// @notice Reads deployments/base*.json and checks the live contracts against them. Sends nothing:
    ///           forge script script/DeployPoincareBase.s.sol:DeployPoincareBase --sig "check()" --rpc-url $BASE_RPC
    function check() external view {
        require(block.chainid == BaseAddresses.CHAIN_ID, "DeployPoincareBase: Base mainnet (8453) only");
        string memory b = vm.readFile("./deployments/base.json");
        string memory d = vm.readFile("./deployments/base-dca.json");
        string memory g = vm.readFile("./deployments/base-governance.json");
        Result memory r;
        Params memory p;
        r.poolManager = IPoolManager(BaseAddresses.POOL_MANAGER);
        r.hook = PoincareHook(payable(vm.parseJsonAddress(b, ".poincareHook")));
        r.lens = PoincareLens(vm.parseJsonAddress(b, ".poincareLens"));
        r.router = PoincareRouter(payable(vm.parseJsonAddress(d, ".router")));
        r.dca = PoincareDCA(vm.parseJsonAddress(d, ".poincareDCA"));
        r.hookTimelock = TimelockController(payable(vm.parseJsonAddress(g, ".hookTimelock")));
        r.factory = PoincareLaunchFactory(vm.parseJsonAddress(g, ".launchFactory"));
        r.factoryTimelock = TimelockController(payable(vm.parseJsonAddress(g, ".factoryTimelock")));
        p.deployer = vm.parseJsonAddress(d, ".owner"); // the owner at deploy time
        p.safe = vm.parseJsonAddress(g, ".safe");
        p.recipient = vm.parseJsonAddress(g, ".protocolRecipient");
        p.keeper = vm.parseJsonAddress(d, ".keeper");
        p.delay = vm.parseJsonUint(g, ".timelockDelay");
        r.opener = PoolOpener(vm.parseJsonAddress(g, ".poolOpener"));
        p.withFactory = address(r.factory) != address(0);

        verify(r, p);
        require(r.dca.owner() == p.safe, "the Safe has not accepted the DCA yet");
        require(!r.hook.paused() && !r.dca.paused(), "something is paused");
        require(p.keeper == p.deployer || !r.dca.isKeeper(p.deployer), "the deployer is a DCA keeper");
        _checkPool(r, p);
        console2.log("Every contract, owner and role matches deployments/base*.json, and the pool is funded at the market price");
    }

    /// @dev The pool holds real money at the market price, and no launch-time address still holds its shares.
    function _checkPool(Result memory r, Params memory p) internal view {
        (uint256 r0, uint256 r1) = r.hook.reserves();
        (uint256 usdc, uint256 weth) = Currency.unwrap(r.hook.poolKey().currency0) == BaseAddresses.USDC ? (r0, r1) : (r1, r0);
        require(usdc >= 100e6 && weth > 0, "the pool holds less than 100 USDC");
        require(_offMarketBps(usdc, weth) <= 500, "the pool price is more than 5% from Chainlink");
        require(r.hook.balanceOf(address(r.opener)) == 0, "the seed's LP shares are still in the PoolOpener: call release()");
        require(r.hook.balanceOf(p.deployer) == 0, "the deployer still holds LP shares: send them to the Safe");
    }

    // ------------------------------------------------------------------ deploy

    function _deployAll(Params memory p) internal returns (Result memory r) {
        r.poolManager = IPoolManager(BaseAddresses.POOL_MANAGER);
        r.deployBlock = block.number;

        // ERC-20 WETH, not native ETH: the app, the SDK and PoincareDCA model the pool as two
        // ERC-20s (frontend/src/config/contracts.ts: usdc + weth 0x4200..0006). v4 sorts by address.
        (Currency c0, Currency c1) = BaseAddresses.WETH < BaseAddresses.USDC
            ? (Currency.wrap(BaseAddresses.WETH), Currency.wrap(BaseAddresses.USDC))
            : (Currency.wrap(BaseAddresses.USDC), Currency.wrap(BaseAddresses.WETH));
        r.key = PoolKey(c0, c1, FEE, TICK_SPACING, IHooks(address(0)));

        // The opener alone can initialize; the deployer owns the hook until the handover below, in this run.
        r.opener = new PoolOpener(p.deployer, p.safe);
        r.hook = _deployHookFor(r.poolManager, r.key, address(r.opener), p.deployer);
        r.lens = new PoincareLens(r.hook);
        r.hook.setProtocolShares(PROTOCOL_SPREAD_SHARE_BPS, PROTOCOL_FEE_SHARE_BPS);

        r.key.hooks = IHooks(r.hook);
        _open(r, p);
        require(
            PoolId.unwrap(r.hook.poolKey().toId()) == PoolId.unwrap(r.hook.expectedPoolId()), "hook bound to wrong pool"
        );

        r.router = new PoincareRouter(r.poolManager);
        (r.minSlice0, r.minSlice1) = Currency.unwrap(c0) == BaseAddresses.USDC
            ? (p.minSliceUsdc, p.minSliceWeth)
            : (p.minSliceWeth, p.minSliceUsdc);
        r.dca = new PoincareDCA(r.lens, IUniswapV4Router04(payable(address(r.router))), p.deployer, r.minSlice0, r.minSlice1);
        if (p.keeper != address(0)) r.dca.setKeeper(p.keeper, true);

        r.hookTimelock = _handOver(r.hook, r.dca, p.safe, p.recipient, p.delay, p.deployer);
        if (p.withFactory) {
            (r.factory, r.factoryTimelock) =
                _deployFactory(r.poolManager, p.safe, p.quotes, p.recipient, p.delay, p.deployer);
        }
    }

    /// @dev Exact approvals to the opener, amounts in the pool's sorted order.
    function _open(Result memory r, Params memory p) internal {
        bool usdcIs0 = Currency.unwrap(r.key.currency0) == BaseAddresses.USDC;
        (uint256 amt0, uint256 amt1) = usdcIs0 ? (p.seedUsdc, p.seedWeth) : (p.seedWeth, p.seedUsdc);
        if (p.seedUsdc > 0) {
            IERC20Metadata(BaseAddresses.USDC).approve(address(r.opener), p.seedUsdc);
            IERC20Metadata(BaseAddresses.WETH).approve(address(r.opener), p.seedWeth);
        }
        r.opener.open(r.hook, r.key, amt0, amt1);
    }

    // ------------------------------------------------------------------ read-back

    /// @notice The end state, read back after the broadcast; a mismatch fails the run.
    function verify(Result memory r, Params memory p) public view {
        uint160 hookBits = uint160(address(r.hook)) & Hooks.ALL_HOOK_MASK;
        require(hookBits == HOOK_FLAGS, "hook address flags");
        require(r.hook.initializer() == address(r.opener) && r.opener.receiver() == p.safe, "pool opener");
        require(address(r.hook.poolManager()) == address(r.poolManager), "hook PoolManager");
        require(address(r.lens.hook()) == address(r.hook), "lens hook");
        require(address(r.router.poolManager()) == address(r.poolManager), "router PoolManager");
        require(address(r.dca.router()) == address(r.router), "DCA router");
        require(address(r.dca.router()) != BaseAddresses.HOOKMATE_V4_ROUTER_DO_NOT_USE, "DCA on hookmate router");
        require(address(r.dca.lens()) == address(r.lens), "DCA lens");
        require(r.dca.fillFeeBps() == r.dca.MAX_FILL_FEE_BPS(), "DCA fill fee");

        require(r.hook.owner() == address(r.hookTimelock), "hook owner");
        require(r.hook.pendingOwner() == address(0), "hook pending owner");
        require(r.hook.guardian() == p.safe, "hook guardian");
        require(r.hook.protocolRecipient() == p.recipient, "hook recipient");
        require(r.hook.protocolSpreadShareBps() == PROTOCOL_SPREAD_SHARE_BPS, "hook spread share");
        require(r.hook.protocolFeeShareBps() == PROTOCOL_FEE_SHARE_BPS, "hook platform fee");
        require(r.hookTimelock.getMinDelay() == p.delay, "hook timelock delay");
        _checkTimelock(r.hookTimelock, p);

        require(
            r.dca.owner() == p.safe || (r.dca.owner() == p.deployer && r.dca.pendingOwner() == p.safe),
            "DCA must be offered to the Safe"
        );
        if (p.keeper != address(0)) require(r.dca.isKeeper(p.keeper), "DCA keeper");

        if (p.withFactory) {
            require(r.factory.owner() == address(r.factoryTimelock), "factory owner");
            require(r.factory.guardian() == p.safe, "factory guardian");
            require(r.factoryTimelock.getMinDelay() == p.delay, "factory timelock delay");
            _checkTimelock(r.factoryTimelock, p);
        }
    }

    function _checkTimelock(TimelockController t, Params memory p) internal view {
        bytes32[3] memory roles = [t.PROPOSER_ROLE(), t.CANCELLER_ROLE(), t.EXECUTOR_ROLE()];
        for (uint256 i; i < 3; ++i) {
            require(t.hasRole(roles[i], p.safe), "timelock: Safe role");
            require(!t.hasRole(roles[i], p.deployer), "timelock: deployer kept a role");
        }
        require(!t.hasRole(t.DEFAULT_ADMIN_ROLE(), p.deployer), "timelock: deployer is admin");
        require(!t.hasRole(t.DEFAULT_ADMIN_ROLE(), p.safe), "timelock: Safe is admin");
    }

    // ------------------------------------------------------------------ output

    function _log(Result memory r, Params memory p) internal view {
        console2.log("PoolManager       ", address(r.poolManager));
        console2.log("PoincareHook      ", address(r.hook));
        console2.log("PoincareLens      ", address(r.lens));
        console2.log("PoincareRouter    ", address(r.router));
        console2.log("PoincareDCA       ", address(r.dca));
        console2.log("DCA fill fee (bps)", r.dca.fillFeeBps());
        console2.log("hook timelock     ", address(r.hookTimelock));
        console2.log("launch factory    ", address(r.factory));
        console2.log("factory timelock  ", address(r.factoryTimelock));
        console2.log("currency0         ", Currency.unwrap(r.key.currency0));
        console2.log("currency1         ", Currency.unwrap(r.key.currency1));
        console2.log("pool opener       ", address(r.opener));
        console2.log("Safe (guardian)   ", p.safe);
        address[] memory owners = ISafeLike(p.safe).getOwners();
        for (uint256 i; i < owners.length; ++i) console2.log("  Safe owner      ", owners[i]);
        console2.log("revenue recipient ", p.recipient);
        console2.log("NEXT: the Safe calls PoincareDCA.acceptOwnership(), anyone calls PoolOpener.release(hook), then run check() (MAINNET.md)");
    }

    function _persist(Result memory r, Params memory p) internal {
        string memory o = "base";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "poolManager", address(r.poolManager));
        vm.serializeAddress(o, "poincareHook", address(r.hook));
        vm.serializeAddress(o, "poincareLens", address(r.lens));
        vm.serializeAddress(o, "faucet", address(0)); // no faucet on mainnet; key kept for the layout
        vm.serializeAddress(o, "weth", BaseAddresses.WETH);
        vm.serializeAddress(o, "usdc", BaseAddresses.USDC);
        vm.serializeAddress(o, "currency0", Currency.unwrap(r.key.currency0));
        vm.serializeAddress(o, "currency1", Currency.unwrap(r.key.currency1));
        vm.serializeUint(o, "tickSpacing", uint256(uint24(TICK_SPACING)));
        vm.serializeUint(o, "fee", uint256(FEE));
        vm.writeJson(vm.serializeUint(o, "deployBlock", r.deployBlock), "./deployments/base.json");

        o = "base-router";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "poolManager", address(r.poolManager));
        vm.serializeAddress(o, "router", address(r.router));
        vm.writeJson(vm.serializeUint(o, "deployBlock", r.deployBlock), "./deployments/base-router.json");

        o = "base-dca";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "poincareDCA", address(r.dca));
        vm.serializeAddress(o, "poincareLens", address(r.lens));
        vm.serializeAddress(o, "poincareHook", address(r.hook));
        vm.serializeAddress(o, "router", address(r.router));
        vm.serializeAddress(o, "owner", p.deployer);
        vm.serializeAddress(o, "pendingOwner", p.safe);
        vm.serializeAddress(o, "keeper", p.keeper);
        vm.serializeUint(o, "minSlice0", r.minSlice0);
        vm.serializeUint(o, "minSlice1", r.minSlice1);
        vm.serializeUint(o, "fillFeeBps", r.dca.fillFeeBps());
        vm.writeJson(vm.serializeUint(o, "deployBlock", r.deployBlock), "./deployments/base-dca.json");

        o = "base-governance";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "safe", p.safe);
        vm.serializeAddress(o, "protocolRecipient", p.recipient);
        vm.serializeAddress(o, "hookTimelock", address(r.hookTimelock));
        vm.serializeAddress(o, "launchFactory", address(r.factory));
        vm.serializeAddress(o, "factoryTimelock", address(r.factoryTimelock));
        vm.serializeAddress(o, "poolOpener", address(r.opener));
        vm.serializeUint(o, "timelockDelay", p.delay);
        vm.writeJson(vm.serializeUint(o, "deployBlock", r.deployBlock), "./deployments/base-governance.json");
    }
}
