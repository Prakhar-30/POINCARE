// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title SafeAcceptOwnershipBatch: a Safe Transaction Builder file for PoincareDCA.acceptOwnership()
/// @notice The governance handover (SetupPoincareGovernance / DeployPoincareBase) offers the DCA to
///         the Safe with Ownable2Step; it is the Safe's until the Safe calls `acceptOwnership()`.
///         This writes that call as a batch the Safe{Wallet} Transaction Builder imports
///         ("Transaction Builder" app -> drag the file in), to deployments/safe/<network>-dca-accept-ownership.json.
///
///         The hook and the launch factory need no Safe step: their TimelockController accepts
///         ownership inside the deploy run (`PoincareGovernance._toTimelock`).
///
///         Sends nothing: it only writes a file. For Base it first checks on chain that the DCA is
///         really offered to SAFE, so it needs --rpc-url there. Inputs, from env:
///           NETWORK   deployments/<NETWORK>-dca.json to read `poincareDCA` and `chainId` from
///                     (default unichain-sepolia)
///           DCA       overrides the DCA address from that file
///           CHAIN_ID  overrides the chain id from that file
///           SAFE      optional, recorded as meta.createdFromSafeAddress (the Safe that must sign)
///
///   NETWORK=unichain-sepolia SAFE=0x... forge script script/SafeAcceptOwnershipBatch.s.sol
///   NETWORK=base SAFE=0x... forge script script/SafeAcceptOwnershipBatch.s.sol --rpc-url $BASE_RPC   (after the Base deploy)
contract SafeAcceptOwnershipBatch is Script {
    function run() external returns (string memory path, string memory json) {
        string memory network = vm.envOr("NETWORK", string("unichain-sepolia"));
        (address dca, uint256 chainId) = _inputs(network);
        address safe = vm.envOr("SAFE", address(0));
        // the JSON files can come from a run that never finished: a call to an address without code "succeeds"
        if (chainId == 8453) {
            require(dca.code.length > 0, "no DCA at that address: pass --rpc-url $BASE_RPC, and check the deploy finished");
            require(Ownable2Step(dca).pendingOwner() == safe, "this DCA is not offered to SAFE");
        }
        json = batchJson(chainId, safe, dca, vm.unixTime());
        path = string.concat("./deployments/safe/", network, "-dca-accept-ownership.json");
        vm.writeFile(path, json);
        console2.log("Safe batch written:", path);
        console2.log("target (PoincareDCA):", dca);
        console2.log("chainId:", chainId);
    }

    function _inputs(string memory network) internal view returns (address dca, uint256 chainId) {
        dca = vm.envOr("DCA", address(0));
        chainId = vm.envOr("CHAIN_ID", uint256(0));
        string memory file = string.concat("./deployments/", network, "-dca.json");
        if ((dca == address(0) || chainId == 0) && vm.exists(file)) {
            string memory j = vm.readFile(file);
            if (dca == address(0)) dca = vm.parseJsonAddress(j, ".poincareDCA");
            if (chainId == 0) chainId = vm.parseJsonUint(j, ".chainId");
        }
        require(dca != address(0), "no DCA: set DCA or provide deployments/<NETWORK>-dca.json");
        require(chainId != 0, "no chain id: set CHAIN_ID or provide deployments/<NETWORK>-dca.json");
    }

    /// @notice The Transaction Builder batch: one call, `dca.acceptOwnership()`, value 0.
    /// @param createdAtMs Milliseconds since the epoch, for meta only.
    function batchJson(uint256 chainId, address safe, address dca, uint256 createdAtMs)
        public
        pure
        returns (string memory)
    {
        string memory data = vm.toString(abi.encodeCall(Ownable2Step.acceptOwnership, ()));
        string memory safeStr = safe == address(0) ? "" : vm.toString(safe);
        string memory meta = string.concat(
            '{"name":"Poincare: accept PoincareDCA ownership",',
            '"description":"PoincareDCA.acceptOwnership() on ',
            vm.toString(dca),
            '. Completes the Ownable2Step handover started by the deployer (transferOwnership to this Safe). Value 0. Only the pending owner can execute it.",',
            '"txBuilderVersion":"1.18.0",',
            '"createdFromSafeAddress":"',
            safeStr,
            '","createdFromOwnerAddress":""}'
        );
        string memory tx0 = string.concat(
            '{"to":"',
            vm.toString(dca),
            '","value":"0","data":"',
            data,
            '","contractMethod":{"inputs":[],"name":"acceptOwnership","payable":false},"contractInputsValues":{}}'
        );
        return string.concat(
            '{"version":"1.0","chainId":"',
            vm.toString(chainId),
            '","createdAt":',
            vm.toString(createdAtMs),
            ',"meta":',
            meta,
            ',"transactions":[',
            tx0,
            "]}\n"
        );
    }
}
