// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {PoincareHook} from "../src/PoincareHook.sol";
import {SafeBatch} from "./SafeBatch.sol";

/// @title SafeSetPlatformFee: change our share of the main pool's trading fee and trend spread
/// @notice The hook belongs to a timelock that only the Safe can use, so a change is two Safe
///         transactions: schedule it, then execute it once the delay (2 days) has passed. This checks
///         the change on chain and writes both as Safe{Wallet} Transaction Builder files:
///           deployments/safe/<network>-platform-fee-1-schedule.json
///           deployments/safe/<network>-platform-fee-2-execute.json
///         It sends nothing. Traders' prices do not change: the share comes out of what they already pay.
///
///           NETWORK     reads deployments/<NETWORK>.json and <NETWORK>-governance.json (default base)
///           FEE_BPS     our share of the trading fee, 0 to 2500 (1667 = one sixth)
///           SPREAD_BPS  our share of the trend spread, 0 to 2500 (default: unchanged)
///
///   FEE_BPS=1667 forge script script/SafeSetPlatformFee.s.sol --rpc-url $BASE_RPC
contract SafeSetPlatformFee is Script {
    function run() external returns (string memory schedule, string memory execute) {
        string memory network = vm.envOr("NETWORK", string("base"));
        string memory file = string.concat("./deployments/", network);
        PoincareHook hook = PoincareHook(payable(vm.parseJsonAddress(vm.readFile(string.concat(file, ".json")), ".poincareHook")));
        address safe = vm.parseJsonAddress(vm.readFile(string.concat(file, "-governance.json")), ".safe");
        uint256 feeBps = vm.envUint("FEE_BPS");
        uint256 spreadBps = vm.envOr("SPREAD_BPS", uint256(hook.protocolSpreadShareBps()));

        (schedule, execute) = batches(hook, safe, spreadBps, feeBps, vm.unixTime());

        string memory out = string.concat("./deployments/safe/", network, "-platform-fee-");
        vm.writeFile(string.concat(out, "1-schedule.json"), schedule);
        vm.writeFile(string.concat(out, "2-execute.json"), execute);
        console2.log("our share of the trading fee, bps: now", hook.protocolFeeShareBps(), "-> next", feeBps);
        console2.log("our share of the trend spread, bps: now", hook.protocolSpreadShareBps(), "-> next", spreadBps);
        console2.log("written:", out);
    }

    /// @notice The two files' contents. `nowMs` also salts the operation, so the same change can be made again later.
    function batches(PoincareHook hook, address safe, uint256 spreadBps, uint256 feeBps, uint256 nowMs)
        public
        view
        returns (string memory schedule, string memory execute)
    {
        uint256 cap = hook.MAX_PROTOCOL_SHARE_BPS();
        require(feeBps <= cap && spreadBps <= cap, "above the hook's 25% cap");
        TimelockController timelock = TimelockController(payable(hook.owner()));
        require(timelock.hasRole(timelock.PROPOSER_ROLE(), safe), "the Safe does not run the hook's timelock");

        bytes memory change = abi.encodeCall(hook.setProtocolShares, (uint16(spreadBps), uint16(feeBps)));
        SafeBatch.Call memory c;
        c.to = address(timelock);
        string memory what =
            string.concat("platform fee ", vm.toString(feeBps), " bps, spread share ", vm.toString(spreadBps), " bps");

        c.name = "Poincare: schedule the platform fee";
        c.description = string.concat("Step 1 of 2: ", what, ". Starts the timelock's delay.");
        c.data = abi.encodeCall(
            timelock.schedule, (address(hook), 0, change, bytes32(0), bytes32(nowMs), timelock.getMinDelay())
        );
        schedule = SafeBatch.json(block.chainid, safe, nowMs, c);

        c.name = "Poincare: apply the platform fee";
        c.description = string.concat("Step 2 of 2: ", what, ". Works once the delay has passed.");
        c.data = abi.encodeCall(timelock.execute, (address(hook), 0, change, bytes32(0), bytes32(nowMs)));
        execute = SafeBatch.json(block.chainid, safe, nowMs, c);
    }
}
