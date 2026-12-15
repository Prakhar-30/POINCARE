// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {PoincareHook} from "../src/PoincareHook.sol";
import {PoincareDCA} from "../src/periphery/PoincareDCA.sol";

/// @notice Moves a v3 hook, and optionally its DCA, from the deployer to a Safe:
///         - the hook's owner becomes a TimelockController whose only proposer, canceller and
///           executor is the Safe, so a change to the revenue split, recipient or guardian is
///           public for `delay` before it can apply;
///         - the Safe becomes the hook's guardian, so it can pause at once;
///         - the DCA is offered to the Safe directly (its owner powers, pause and the keeper
///           list, must act at once); the Safe completes it with `acceptOwnership`;
///         - the deployer keeps no role anywhere.
///         The caller (`self`) must own the hook and the DCA.
abstract contract PoincareGovernance {
    function _handOver(
        PoincareHook hook,
        PoincareDCA dca,
        address safe,
        address recipient,
        uint256 delay,
        address self
    ) internal returns (TimelockController timelock) {
        hook.setProtocolRecipient(recipient);
        hook.setGuardian(safe);
        timelock = _toTimelock(hook, safe, delay, self);

        if (address(dca) != address(0)) dca.transferOwnership(safe);

        require(hook.owner() == address(timelock) && timelock.getMinDelay() == delay, "handover");
    }

    /// @dev Give `target` to a new TimelockController whose only proposer, canceller and executor
    ///      is `safe`, with `delay`. The caller (`self`) must own `target`.
    function _toTimelock(Ownable2Step target, address safe, uint256 delay, address self)
        internal
        returns (TimelockController timelock)
    {
        require(safe.code.length > 0, "safe is not a contract");

        // Zero delay and the deployer as a temporary member, so the timelock can accept the
        // target and then set its real delay within this run.
        address[] memory members = new address[](2);
        (members[0], members[1]) = (safe, self);
        timelock = new TimelockController(0, members, members, address(0));

        target.transferOwnership(address(timelock));
        address[] memory targets = new address[](2);
        (targets[0], targets[1]) = (address(target), address(timelock));
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(target.acceptOwnership, ());
        calls[1] = abi.encodeCall(timelock.updateDelay, (delay));
        uint256[] memory values = new uint256[](2);
        timelock.scheduleBatch(targets, values, calls, 0, 0, 0);
        timelock.executeBatch(targets, values, calls, 0, 0);

        timelock.renounceRole(timelock.PROPOSER_ROLE(), self);
        timelock.renounceRole(timelock.CANCELLER_ROLE(), self);
        timelock.renounceRole(timelock.EXECUTOR_ROLE(), self);
    }
}

/// @title SetupPoincareGovernance: hand a deployed v3 hook and DCA to a Safe behind a timelock
/// @notice Run once, by the deployer, after the deploy scripts:
///
///   SAFE=0x... HOOK=0x... [DCA=0x...] [PROTOCOL_RECIPIENT=0x...] [TIMELOCK_DELAY=seconds] \
///   forge script script/SetupPoincareGovernance.s.sol --rpc-url unichain_sepolia \
///     --private-key $PK --broadcast
///
///         Then, from the Safe: `PoincareDCA.acceptOwnership()`. Revenue goes to the Safe unless
///         PROTOCOL_RECIPIENT says otherwise. The default delay matches Uniswap governance's.
contract SetupPoincareGovernance is Script, PoincareGovernance {
    uint256 internal constant DEFAULT_DELAY = 2 days;

    function run() external returns (TimelockController timelock) {
        address safe = vm.envAddress("SAFE");
        vm.startBroadcast();
        timelock = _handOver(
            PoincareHook(vm.envAddress("HOOK")),
            PoincareDCA(vm.envOr("DCA", address(0))),
            safe,
            vm.envOr("PROTOCOL_RECIPIENT", safe),
            vm.envOr("TIMELOCK_DELAY", DEFAULT_DELAY),
            msg.sender
        );
        vm.stopBroadcast();
        console2.log("TimelockController:", address(timelock));
    }
}
