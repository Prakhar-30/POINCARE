// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

import {PoincareLens} from "../src/PoincareLens.sol";
import {PoincareDCA} from "../src/periphery/PoincareDCA.sol";
import {PoincareRouterLookup} from "./DeployPoincareRouter.s.sol";

/// @title DeployPoincareDCA: the spread-aware DCA periphery for the live Poincaré pool
/// @notice Reads the live hook / Lens from deployments/<NETWORK>.json (written by the hook's
///         deploy script; NETWORK defaults to unichain-sepolia), trades through PoincareRouter
///         (see `PoincareRouterLookup` in script/DeployPoincareRouter.s.sol), deploys PoincareDCA owned by the broadcaster, and allowlists the keeper.
///
///         Router (F-2): no longer hookmate's `getV4SwapRouterAddress` table, whose router checks
///         the payer at a fixed calldata offset (`test/attack/R6Router.t.sol`). In order:
///         `ROUTER=0x...` if set, else the address in deployments/<NETWORK>-router.json (written by
///         script/DeployPoincareRouter.s.sol, run first). Either must be PoincareRouter bytecode on
///         this PoolManager; with neither the script stops (it never deploys a router itself, so the
///         app, SDK and DCA always share the one router recorded in -router.json). PoincareDCA is
///         unchanged: it takes the router as an `IUniswapV4Router04` and PoincareRouter has the
///         same function it calls.
///
///         Touches nothing that is already deployed: the hook, Lens and pool are only read.
///
///   (after script/DeployPoincareRouter.s.sol has written deployments/<NETWORK>-router.json)
///   NETWORK=base KEEPER=0x... FOUNDRY_PROFILE=deploy forge script script/DeployPoincareDCA.s.sol \
///     --rpc-url $RPC --ledger --broadcast
///
///         (The deploy profile's optimizer brings the runtime to ~14 KB, under the EIP-170 limit.)
///
///         Writes deployments/<NETWORK>-dca.json for the app, API, keeper and SDK.
///
///         v2: the contract takes a minimum planned slice per input token, so no order can make
///         the keeper pay gas for dust. Defaults: 1 USDC and 0.0005 WETH (about $1 each), scaled
///         by each token's own `decimals()` (Base USDC has 6, the demo USDC 18), overridable with
///         MIN_SLICE_USDC / MIN_SLICE_WETH (raw units). The minimums are immutable.
contract DeployPoincareDCA is PoincareRouterLookup {
    function run() external returns (PoincareDCA dca) {
        string memory network = vm.envOr("NETWORK", string("unichain-sepolia"));
        string memory json = vm.readFile(string.concat("./deployments/", network, ".json"));
        require(vm.parseJsonUint(json, ".chainId") == block.chainid, "deployments file is for another chain");
        PoincareLens lens = PoincareLens(vm.parseJsonAddress(json, ".poincareLens"));
        require(address(lens.hook()) == vm.parseJsonAddress(json, ".poincareHook"), "lens is not bound to the live hook");

        address keeper = vm.envOr("KEEPER", address(0));

        (uint256 min0, uint256 min1) = _minSlices(json);
        IUniswapV4Router04 router = IUniswapV4Router04(payable(_poincareRouter(network, lens.hook().poolManager())));

        vm.startBroadcast();
        dca = new PoincareDCA(lens, router, msg.sender, min0, min1);
        if (keeper != address(0)) dca.setKeeper(keeper, true);
        vm.stopBroadcast();

        console2.log("PoincareDCA:", address(dca));
        console2.log("router     :", address(router));
        console2.log("keeper     :", keeper);
        console2.log("minSlice0  :", min0);
        console2.log("minSlice1  :", min1);
        console2.log("fill fee   :", dca.fillFeeBps(), "bps, paid to the hook's revenue recipient");

        string memory o = "dca";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "poincareDCA", address(dca));
        vm.serializeAddress(o, "poincareLens", address(lens));
        vm.serializeAddress(o, "poincareHook", address(lens.hook()));
        vm.serializeAddress(o, "router", address(router));
        vm.serializeAddress(o, "owner", msg.sender);
        vm.serializeAddress(o, "keeper", keeper);
        vm.serializeUint(o, "minSlice0", min0);
        vm.serializeUint(o, "minSlice1", min1);
        vm.serializeUint(o, "fillFeeBps", dca.fillFeeBps());
        string memory out = vm.serializeUint(o, "deployBlock", block.number);
        vm.writeJson(out, string.concat("./deployments/", network, "-dca.json"));
    }

    /// @dev The per-token minimums mapped onto the pool's sorted currencies. Its own function so
    ///      `run` stays within the stack limit without via-IR (CI's plain `forge build`).
    function _minSlices(string memory json) private view returns (uint256 min0, uint256 min1) {
        address usdc = vm.parseJsonAddress(json, ".usdc");
        address weth = vm.parseJsonAddress(json, ".weth");
        address c0 = vm.parseJsonAddress(json, ".currency0");
        require(c0 == usdc || c0 == weth, "deployments file: unknown currency0");
        uint256 minUsdc = vm.envOr("MIN_SLICE_USDC", 10 ** IERC20Metadata(usdc).decimals());
        uint256 minWeth = vm.envOr("MIN_SLICE_WETH", 10 ** IERC20Metadata(weth).decimals() / 2000);
        (min0, min1) = c0 == usdc ? (minUsdc, minWeth) : (minWeth, minUsdc);
    }
}
