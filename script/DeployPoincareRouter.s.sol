// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";

import {PoincareRouter} from "../src/periphery/PoincareRouter.sol";

/// @title DeployPoincareRouter: the minimal swap router the app, SDK and PoincareDCA trade through
/// @notice Reads the PoolManager from deployments/<NETWORK>.json (written by the hook's deploy
///         script; NETWORK defaults to unichain-sepolia), deploys PoincareRouter bound to it, and
///         writes deployments/<NETWORK>-router.json. The router has no owner and no settings, so
///         there is nothing to configure after this.
///
///         Why not the hookmate router: its `swap(bytes,uint256)` checks the payer at a fixed
///         calldata offset, so a non-canonical encoding spends any user's router allowance
///         (finding F-2, `test/attack/R6Router.t.sol`). PoincareRouter's payer is always msg.sender.
///
///   Dry run (no broadcast):
///     NETWORK=base FOUNDRY_PROFILE=deploy forge script script/DeployPoincareRouter.s.sol --rpc-url $RPC
///
///         Then put the address in frontend/src/config/contracts.ts (`router`) and the SDK
///         deployment (`router`); DeployPoincareDCA.s.sol picks up the -router.json file.
/// @notice How the scripts that bind to the router (DeployPoincareDCA) find it: ROUTER env, else
///         deployments/<NETWORK>-router.json (written by DeployPoincareRouter below); reverts with
///         neither, so no script deploys a second router by accident. Read-only, called before any
///         broadcast: the router must be PoincareRouter bytecode bound to `pm`, so hookmate's router
///         (or anything else) cannot be passed in by mistake.
abstract contract PoincareRouterLookup is Script {
    function _poincareRouter(string memory network, IPoolManager pm) internal returns (address r) {
        r = vm.envOr("ROUTER", address(0));
        string memory file = string.concat("./deployments/", network, "-router.json");
        if (r == address(0) && vm.exists(file)) {
            string memory rj = vm.readFile(file);
            require(vm.parseJsonUint(rj, ".chainId") == block.chainid, "router file is for another chain");
            r = vm.parseJsonAddress(rj, ".router");
        }
        require(r != address(0), "no router: run script/DeployPoincareRouter.s.sol first, or set ROUTER");
        require(r.code.length > 0, "no router at that address");
        require(address(PoincareRouter(r).poolManager()) == address(pm), "router is bound to another PoolManager");
        // Same runtime code as a PoincareRouter on this PoolManager built with this profile (deploy
        // both with FOUNDRY_PROFILE=deploy). The reference copy is local simulation only: this runs
        // before vm.startBroadcast, so it is never sent.
        address ref = address(new PoincareRouter(pm));
        require(r.codehash == ref.codehash, "router is not PoincareRouter bytecode");
    }
}

contract DeployPoincareRouter is Script {
    function run() external returns (PoincareRouter router) {
        string memory network = vm.envOr("NETWORK", string("unichain-sepolia"));
        string memory json = vm.readFile(string.concat("./deployments/", network, ".json"));
        require(vm.parseJsonUint(json, ".chainId") == block.chainid, "deployments file is for another chain");
        IPoolManager pm = IPoolManager(vm.parseJsonAddress(json, ".poolManager"));
        require(address(pm).code.length > 0, "no PoolManager at the deployments address");

        vm.startBroadcast();
        router = new PoincareRouter(pm);
        vm.stopBroadcast();

        console2.log("PoincareRouter:", address(router));
        console2.log("poolManager   :", address(pm));

        string memory o = "router";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.serializeAddress(o, "poolManager", address(pm));
        vm.serializeAddress(o, "router", address(router));
        string memory out = vm.serializeUint(o, "deployBlock", block.number);
        vm.writeJson(out, string.concat("./deployments/", network, "-router.json"));
    }
}
