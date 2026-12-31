// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";

/// @title SafeBatch: a one-call file for the Safe{Wallet} Transaction Builder
library SafeBatch {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Call {
        string name;
        string description;
        address to;
        bytes data;
        /// @dev The Transaction Builder's `contractMethod` JSON, or empty for raw calldata.
        string method;
    }

    /// @param safe Recorded as the Safe that must sign; zero leaves it blank.
    /// @param createdAtMs Milliseconds since the epoch, for meta only.
    function json(uint256 chainId, address safe, uint256 createdAtMs, Call memory c) internal pure returns (string memory) {
        bool raw = bytes(c.method).length == 0;
        string memory meta = string.concat(
            '{"name":"', c.name, '","description":"', c.description,
            '","txBuilderVersion":"1.18.0","createdFromSafeAddress":"', safe == address(0) ? "" : vm.toString(safe),
            '","createdFromOwnerAddress":""}'
        );
        string memory tx0 = string.concat(
            '{"to":"', vm.toString(c.to), '","value":"0","data":"', vm.toString(c.data),
            '","contractMethod":', raw ? "null" : c.method, ',"contractInputsValues":', raw ? "null}" : "{}}"
        );
        return string.concat(
            '{"version":"1.0","chainId":"', vm.toString(chainId), '","createdAt":', vm.toString(createdAtMs),
            ',"meta":', meta, ',"transactions":[', tx0, "]}\n"
        );
    }
}
