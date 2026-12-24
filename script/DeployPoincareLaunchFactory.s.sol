// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {AddressConstants} from "hookmate/constants/AddressConstants.sol";

import {PoincareLaunchFactory} from "../src/periphery/PoincareLaunchFactory.sol";
import {PoincareGovernance} from "./SetupPoincareGovernance.s.sol";

/// @notice The factory deploy and handover, shared with script/DeployPoincareBase.s.sol. The caller
///         (`self`) is the deployer: it owns the factory until the timelock takes it, in this call.
abstract contract PoincareLaunchFactoryDeployer is PoincareGovernance {
    uint16 internal constant SPREAD_SHARE_BPS = 30;
    uint16 internal constant FEE_SHARE_BPS = 0;

    function _deployFactory(
        IPoolManager pm,
        address safe,
        address[] memory quotes,
        address recipient,
        uint256 delay,
        address self
    ) internal returns (PoincareLaunchFactory factory, TimelockController timelock) {
        factory = new PoincareLaunchFactory(pm, self);
        factory.setQuote(CurrencyLibrary.ADDRESS_ZERO, true);
        for (uint256 i; i < quotes.length; ++i) {
            factory.setQuote(Currency.wrap(quotes[i]), true);
        }
        factory.setDefaultRevenue(recipient, SPREAD_SHARE_BPS, FEE_SHARE_BPS);
        factory.setGuardian(safe);
        timelock = _toTimelock(factory, safe, delay, self);
        require(factory.owner() == address(timelock), "handover");
    }
}

/// @title DeployPoincareLaunchFactory: the launch factory, governed from the start
/// @notice Deploys the factory and hands it over in the same run, so the deployer keeps no role:
///         - native ETH plus every address in QUOTES (WETH, USDC, ...) can be paired against;
///         - new pools send 0.3% of the spread, and none of the fee, to PROTOCOL_RECIPIENT (the
///           Safe by default);
///         - the Safe is the guardian: it lists tokens and can pause a pool at once;
///         - a timelock run by the Safe owns the factory, so a change to the cut, the recipient,
///           the quotes or the guardian is public for TIMELOCK_DELAY before it applies.
///
///   The deploy profile is required: the default build's init code is over the EIP-3860 limit.
///
///   SAFE=0x... [QUOTES=0x...,0x...] [PROTOCOL_RECIPIENT=0x...] [TIMELOCK_DELAY=seconds] \
///   FOUNDRY_PROFILE=deploy forge script script/DeployPoincareLaunchFactory.s.sol \
///     --rpc-url unichain_sepolia --private-key $PK --broadcast
contract DeployPoincareLaunchFactory is Script, PoincareLaunchFactoryDeployer {
    function run() external returns (PoincareLaunchFactory factory, TimelockController timelock) {
        address safe = vm.envAddress("SAFE");
        address[] memory quotes = vm.envOr("QUOTES", ",", new address[](0));
        IPoolManager pm = IPoolManager(AddressConstants.getPoolManagerAddress(block.chainid));
        vm.startBroadcast();
        (factory, timelock) = deploy(
            pm,
            safe,
            quotes,
            vm.envOr("PROTOCOL_RECIPIENT", safe),
            vm.envOr("TIMELOCK_DELAY", uint256(2 days)),
            msg.sender
        );
        vm.stopBroadcast();
        console2.log("PoincareLaunchFactory:", address(factory));
        console2.log("TimelockController:   ", address(timelock));
    }

    function deploy(
        IPoolManager pm,
        address safe,
        address[] memory quotes,
        address recipient,
        uint256 delay,
        address self
    ) public returns (PoincareLaunchFactory factory, TimelockController timelock) {
        return _deployFactory(pm, safe, quotes, recipient, delay, self);
    }
}
