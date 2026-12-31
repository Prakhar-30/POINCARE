// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {PoincareHook} from "../src/PoincareHook.sol";
import {PoincareLens} from "../src/PoincareLens.sol";
import {PoincareDCA} from "../src/periphery/PoincareDCA.sol";
import {PoincareGovernance} from "../script/SetupPoincareGovernance.s.sol";
import {SafeSetPlatformFee} from "../script/SafeSetPlatformFee.s.sol";
import {PoincareTestBase} from "./utils/PoincareTestBase.sol";

/// @title GovernanceSetupTest: rehearsal of the Safe + timelock handover
/// @notice Runs the script's own handover against a fresh hook and DCA, then checks who can
///         do what: the Safe pauses at once, a split change waits out the delay, and the
///         deployer is left with nothing.
contract GovernanceSetupTest is PoincareTestBase, PoincareGovernance {
    uint256 constant DELAY = 2 days;

    address safe = makeAddr("safe");
    Currency c0;
    Currency c1;
    PoincareHook hook;
    PoincareDCA dca;
    TimelockController timelock;

    function setUp() public {
        // A test chain starts at timestamp 1, which the timelock reads as "done": a zero-delay
        // operation scheduled then would look executed already. No real chain is at 1.
        vm.warp(1_700_000_000);
        deployArtifactsAndLabel();
        (c0, c1) = deployCurrencyPair();
        hook = deployPoincare(defaultConfig(), 0x7500, c0, c1);
        initPoincarePool(hook, c0, c1);
        dca = new PoincareDCA(new PoincareLens(hook), swapRouter, address(this), 0, 0);
        vm.etch(safe, hex"00"); // stands in for the Safe: any contract account
        timelock = _handOver(hook, dca, safe, safe, DELAY, address(this));
    }

    function handOver(PoincareHook h, address safe_) external {
        _handOver(h, PoincareDCA(address(0)), safe_, safe_, DELAY, address(this));
    }

    function test_handover_endState() public {
        assertEq(hook.owner(), address(timelock), "hook owned by the timelock");
        assertEq(hook.guardian(), safe, "Safe is guardian");
        assertEq(hook.protocolRecipient(), safe, "revenue to the Safe");
        assertEq(timelock.getMinDelay(), DELAY, "delay set");

        bytes32[3] memory memberRoles = [timelock.PROPOSER_ROLE(), timelock.CANCELLER_ROLE(), timelock.EXECUTOR_ROLE()];
        for (uint256 i; i < 3; i++) {
            assertTrue(timelock.hasRole(memberRoles[i], safe), "Safe holds the role");
            assertFalse(timelock.hasRole(memberRoles[i], address(this)), "deployer holds nothing");
        }
        bytes32 admin = timelock.DEFAULT_ADMIN_ROLE();
        assertTrue(timelock.hasRole(admin, address(timelock)), "timelock administers itself");
        assertFalse(timelock.hasRole(admin, safe), "no admin bypass");
        assertFalse(timelock.hasRole(admin, address(this)), "no admin bypass");

        assertEq(dca.pendingOwner(), safe, "DCA offered to the Safe");
        vm.prank(safe);
        dca.acceptOwnership();
        assertEq(dca.owner(), safe, "Safe owns the DCA");
    }

    function test_safe_pausesAtOnce() public {
        vm.prank(safe);
        hook.setPaused(true);
        assertTrue(hook.paused(), "no delay on a pause");
    }

    function test_splitChange_waitsOutTheDelay() public {
        bytes memory call = abi.encodeCall(hook.setProtocolShares, (2_000, 2_000));

        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, safe));
        hook.setProtocolShares(2_000, 2_000);
        vm.expectRevert(); // the deployer cannot propose
        timelock.schedule(address(hook), 0, call, 0, 0, DELAY);

        vm.startPrank(safe);
        vm.expectRevert(); // shorter than the delay
        timelock.schedule(address(hook), 0, call, 0, 0, DELAY - 1);
        timelock.schedule(address(hook), 0, call, 0, 0, DELAY);
        vm.warp(block.timestamp + DELAY - 1);
        vm.expectRevert(); // not ready yet
        timelock.execute(address(hook), 0, call, 0, 0);
        vm.warp(block.timestamp + 1);
        timelock.execute(address(hook), 0, call, 0, 0);
        vm.stopPrank();

        assertEq(hook.protocolSpreadShareBps(), 2_000, "applied after the delay");
        assertEq(hook.protocolFeeShareBps(), 2_000, "applied after the delay");
    }

    /// @dev The two Safe files `SafeSetPlatformFee` writes, sent as the Safe would send them.
    function testFuzz_platformFeeFiles_changeItAfterTheDelay(uint16 spreadBps, uint16 feeBps) public {
        spreadBps = uint16(bound(spreadBps, 0, 2_500));
        feeBps = uint16(bound(feeBps, 0, 2_500));
        (string memory schedule, string memory execute) =
            new SafeSetPlatformFee().batches(hook, safe, spreadBps, feeBps, 1_800_000_000_000);

        assertEq(vm.parseJsonAddress(schedule, ".meta.createdFromSafeAddress"), safe);
        (bool early,) = _send(safe, execute);
        assertFalse(early, "nothing to execute yet");
        (bool byOther,) = _send(makeAddr("stranger"), schedule);
        assertFalse(byOther, "only the Safe can schedule");
        (bool ok,) = _send(safe, schedule);
        assertTrue(ok, "scheduled");
        (early,) = _send(safe, execute);
        assertFalse(early, "the delay holds");
        vm.warp(block.timestamp + DELAY);
        (byOther,) = _send(makeAddr("stranger"), execute);
        assertFalse(byOther, "only the Safe can execute");
        (ok,) = _send(safe, execute);
        assertTrue(ok, "applied");
        assertEq(hook.protocolSpreadShareBps(), spreadBps);
        assertEq(hook.protocolFeeShareBps(), feeBps);
    }

    function test_platformFeeFiles_refuseBadInputs() public {
        SafeSetPlatformFee gen = new SafeSetPlatformFee();
        vm.expectRevert(bytes("above the hook's 25% cap"));
        gen.batches(hook, safe, 30, 2_501, 1);
        vm.expectRevert(bytes("above the hook's 25% cap"));
        gen.batches(hook, safe, 65_566, 0, 1); // would wrap to 30
        address other = makeAddr("other safe");
        vm.expectRevert(bytes("the Safe does not run the hook's timelock"));
        gen.batches(hook, other, 30, 1_667, 1);
    }

    function _send(address from, string memory file) internal returns (bool, bytes memory) {
        assertEq(vm.parseJsonAddress(file, ".transactions[0].to"), address(timelock));
        bytes memory data = vm.parseJsonBytes(file, ".transactions[0].data");
        vm.prank(from);
        return address(timelock).call(data);
    }

    function test_handover_refusesAnEoaSafe() public {
        PoincareHook other = deployPoincare(defaultConfig(), 0x7600, c0, c1);
        vm.expectRevert(bytes("safe is not a contract"));
        this.handOver(other, makeAddr("eoa"));
    }
}
