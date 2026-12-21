// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {PoincareRouter} from "../../src/periphery/PoincareRouter.sol";
import {DeployPoincareRouter, PoincareRouterLookup} from "../../script/DeployPoincareRouter.s.sol";
import {AttackBase} from "../attack/AttackBase.sol";

/// @dev The lookup DeployPoincareDCA inherits (that script itself only compiles under the deploy
///      profile, so the default suite tests the lookup through this wrapper).
contract ExposedRouterLookup is PoincareRouterLookup {
    function lookup(string memory network, IPoolManager pm) external returns (address) {
        return _poincareRouter(network, pm);
    }
}

/// @title The F-2 deploy wiring, run locally (no RPC, no broadcast): DeployPoincareRouter writes
///        deployments/<NETWORK>-router.json, and DeployPoincareDCA (via PoincareRouterLookup) takes its router only from
///        there (or ROUTER), refusing hookmate's router, a router on another PoolManager, or none.
/// @dev Uses throwaway network names under deployments/ and removes the files it writes. Assumes
///      ROUTER is not set in the environment (the file path is what is tested).
contract DeployRouterScriptsTest is AttackBase {
    function setUp() public {
        _baseSetUp();
        _deploy(prodConfig(), 3_000_000e18, 1_000e18, 0x9007);
    }

    function _file(string memory network) internal pure returns (string memory) {
        return string.concat("./deployments/", network, ".json");
    }

    function _writeRouterFile(string memory network, address r) internal {
        string memory o = network;
        vm.serializeUint(o, "chainId", block.chainid);
        string memory out = vm.serializeAddress(o, "router", r);
        vm.writeJson(out, _file(string.concat(network, "-router")));
    }

    function test_deployRouterScript_writesRouterBoundToPoolManager() public {
        string memory network = "f2-test-router-script";
        string memory o = "net";
        vm.serializeUint(o, "chainId", block.chainid);
        vm.writeJson(vm.serializeAddress(o, "poolManager", address(poolManager)), _file(network));
        vm.setEnv("NETWORK", network);

        PoincareRouter r = new DeployPoincareRouter().run();
        assertEq(address(r.poolManager()), address(poolManager));
        string memory rj = vm.readFile(_file(string.concat(network, "-router")));
        assertEq(vm.parseJsonAddress(rj, ".router"), address(r));
        assertEq(vm.parseJsonUint(rj, ".chainId"), block.chainid);

        vm.removeFile(_file(network));
        vm.removeFile(_file(string.concat(network, "-router")));
    }

    function test_dcaScript_takesPoincareRouterFromFile() public {
        assertEq(vm.envOr("ROUTER", address(0)), address(0), "unset ROUTER to run this test");
        ExposedRouterLookup s = new ExposedRouterLookup();
        string memory network = "f2-test-dca-ok";
        PoincareRouter pr = new PoincareRouter(poolManager);
        _writeRouterFile(network, address(pr));
        assertEq(s.lookup(network, poolManager), address(pr));
        vm.removeFile(_file(string.concat(network, "-router")));
    }

    function test_dcaScript_refusesHookmateRouter() public {
        ExposedRouterLookup s = new ExposedRouterLookup();
        string memory network = "f2-test-dca-hookmate";
        _writeRouterFile(network, address(swapRouter)); // hookmate V4Router, same PoolManager
        vm.expectRevert(bytes("router is not PoincareRouter bytecode"));
        s.lookup(network, poolManager);
        vm.removeFile(_file(string.concat(network, "-router")));
    }

    function test_dcaScript_refusesRouterOnAnotherPoolManager() public {
        ExposedRouterLookup s = new ExposedRouterLookup();
        string memory network = "f2-test-dca-otherpm";
        _writeRouterFile(network, address(new PoincareRouter(IPoolManager(makeAddr("otherPM")))));
        vm.expectRevert(bytes("router is bound to another PoolManager"));
        s.lookup(network, poolManager);
        vm.removeFile(_file(string.concat(network, "-router")));
    }

    function test_dcaScript_refusesNoRouter() public {
        ExposedRouterLookup s = new ExposedRouterLookup();
        vm.expectRevert(bytes("no router: run script/DeployPoincareRouter.s.sol first, or set ROUTER"));
        s.lookup("f2-test-dca-none", poolManager);
    }
}
