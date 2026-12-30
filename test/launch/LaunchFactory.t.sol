// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IERC20Minimal} from "@uniswap/v4-core/src/interfaces/external/IERC20Minimal.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareConfig} from "../../src/PoincareHook.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";
import {DeployPoincareLaunchFactory} from "../../script/DeployPoincareLaunchFactory.s.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {wrappedSwapRevert} from "../V3RevenueAndPause.t.sol";

/// @title PoincareLaunchFactory: listing, pool creation, and what each role can and cannot do
contract LaunchFactoryTest is PoincareTestBase {
    PoincareLaunchFactory factory;
    MockERC20 token;
    Currency quote;

    address guardian = makeAddr("guardian");
    address treasury = makeAddr("treasury");
    address partner = makeAddr("partner");
    address stranger = makeAddr("stranger");

    uint160 constant FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
            | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
    );

    function setUp() public {
        vm.roll(100);
        deployArtifactsAndLabel();
        (Currency a, Currency b) = deployCurrencyPair();
        token = MockERC20(Currency.unwrap(a));
        quote = b;
        factory = new PoincareLaunchFactory(poolManager, address(this));
        factory.setGuardian(guardian);
        factory.setQuote(quote, true);
        vm.prank(guardian);
        factory.setListed(address(token), true);
        token.transfer(partner, 1_000_000e18);
        _quote().transfer(partner, 1_000_000e18);
    }

    // ------------------------------------------------------------------ helpers

    function _quote() internal view returns (MockERC20) {
        return MockERC20(Currency.unwrap(quote));
    }

    /// @dev What the app does: search salts against `initCodeHash` for an address with the flags.
    function _salt(address t, Currency q) internal view returns (bytes32 salt) {
        bytes32 h = factory.initCodeHash(t, q);
        for (uint256 i;; ++i) {
            salt = bytes32(i);
            if (uint160(vm.computeCreate2Address(salt, h, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) {
                return salt;
            }
        }
    }

    function _create() internal returns (PoincareHook hook, PoolKey memory key) {
        vm.prank(partner);
        hook = factory.createPool(address(token), quote, _salt(address(token), quote));
        key = hook.poolKey();
    }

    function _seed(PoincareHook hook, uint256 amount) internal {
        vm.startPrank(partner);
        token.approve(address(hook), type(uint256).max);
        _quote().approve(address(hook), type(uint256).max);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(amount, amount, 0, 0, type(uint256).max, -887220, 887220, 0)
        );
        vm.stopPrank();
    }

    function _swap(PoolKey memory key, uint256 amountIn, bool zeroForOne) internal returns (uint256 out) {
        IERC20Minimal o = IERC20Minimal(Currency.unwrap(zeroForOne ? key.currency1 : key.currency0));
        uint256 b = o.balanceOf(address(this));
        swapRouter.swapExactTokensForTokens(amountIn, 0, zeroForOne, key, "", address(this), type(uint256).max);
        out = o.balanceOf(address(this)) - b;
    }

    // ------------------------------------------------------------------ creation

    /// @dev On Base the launch pool samples once per second and locks LP shares for 25 blocks
    ///      (5 s); everywhere else it is `PoincareLaunchConfig.get()` unchanged.
    function test_create_baseTiming() public {
        PoincareConfig memory g = PoincareLaunchConfig.get();
        PoincareConfig memory b = PoincareLaunchConfig.forChain(8453);
        assertEq(keccak256(abi.encode(PoincareLaunchConfig.forChain(1301))), keccak256(abi.encode(g)));
        assertEq(keccak256(abi.encode(PoincareLaunchConfig.forChain(block.chainid))), keccak256(abi.encode(g)));
        assertEq(b.sampleInterval, 1);
        assertEq(b.lpLockBlocks, 25);
        b.sampleInterval = g.sampleInterval;
        b.lpLockBlocks = g.lpLockBlocks;
        assertEq(keccak256(abi.encode(b)), keccak256(abi.encode(g)), "only the timing differs");

        (PoincareHook local,) = _create();
        assertEq(local.sampleInterval(), 0);
        assertEq(local.lpLockBlocks(), g.lpLockBlocks);
    }

    function test_create_launchConfigPoolOwnedByFactory() public {
        (PoincareHook hook, PoolKey memory key) = _create();
        assertEq(address(factory.poolOf(address(token), quote)), address(hook));
        assertTrue(factory.isPool(hook));
        assertEq(factory.pools().length, 1);
        assertEq(address(factory.pools()[0]), address(hook));
        assertEq(Ownable(address(hook)).owner(), address(factory), "factory owns the hook");
        assertEq(hook.feeFloor(), PoincareLaunchConfig.get().feeFloor, "launch fee");
        assertEq(hook.kappaMax(), PoincareLaunchConfig.get().kappaMax, "launch spread cap");
        assertTrue(hook.adaptive(), "launch detector");
        assertEq(address(key.hooks), address(hook));

        _seed(hook, 1_000e18);
        assertGt(_swap(key, 1e18, true), 0, "trades like any Poincare pool");
        assertEq(hook.protocolRecipient(), address(0), "no cut unless governance sets one");
    }

    function test_create_nativeEth() public {
        factory.setQuote(CurrencyLibrary.ADDRESS_ZERO, true);
        vm.prank(partner);
        PoincareHook hook = factory.createPool(
            address(token), CurrencyLibrary.ADDRESS_ZERO, _salt(address(token), CurrencyLibrary.ADDRESS_ZERO)
        );
        PoolKey memory key = hook.poolKey();
        assertTrue(key.currency0.isAddressZero(), "ETH sorts first");
        vm.deal(partner, 10 ether);
        vm.startPrank(partner);
        token.approve(address(hook), type(uint256).max);
        hook.addLiquidity{value: 10 ether}(
            BaseCustomAccounting.AddLiquidityParams(10 ether, 10_000e18, 0, 0, type(uint256).max, -887220, 887220, 0)
        );
        vm.stopPrank();
        (uint256 r0, uint256 r1) = hook.reserves();
        assertEq(r0, 10 ether);
        assertEq(r1, 10_000e18);
    }

    function test_create_onlyListedPairsOncePerPair() public {
        MockERC20 other = deployToken();
        bytes32 s = _salt(address(other), quote);
        vm.expectRevert(bytes("not listed"));
        factory.createPool(address(other), quote, s);

        Currency unlisted = Currency.wrap(address(other));
        s = _salt(address(token), unlisted);
        vm.expectRevert(bytes("not listed"));
        factory.createPool(address(token), unlisted, s);

        _create();
        s = _salt(address(token), quote);
        vm.expectRevert(bytes("pool exists"));
        factory.createPool(address(token), quote, s);
    }

    function test_create_saltWithoutFlagsReverts() public {
        bytes32 h = factory.initCodeHash(address(token), quote);
        bytes32 bad;
        while (uint160(vm.computeCreate2Address(bad, h, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) {
            bad = bytes32(uint256(bad) + 1);
        }
        vm.expectRevert(bytes("deploy"));
        factory.createPool(address(token), quote, bad);
    }

    /// @dev The factory initializes in the same transaction, and the hook accepts no other
    ///      initializer or key, so a created pool cannot be hijacked or duplicated on the manager.
    function test_create_poolCannotBeReinitialized() public {
        (, PoolKey memory key) = _create();
        vm.expectRevert();
        poolManager.initialize(key, Constants.SQRT_PRICE_1_1);
    }

    /// @dev Each piece fits the 24,576-byte contract limit (EIP-170) a real chain enforces and this
    ///      test EVM does not, calling one does nothing, and together they are the hook's code.
    function test_blueprints_underSizeLimitAndInert() public {
        uint256 total;
        for (uint256 i; i < 3; ++i) {
            address b;
            try factory.blueprints(i) returns (address got) {
                b = got;
            } catch {
                break;
            }
            assertLe(b.code.length, 24_576, "EIP-170");
            assertEq(uint8(b.code[0]), 0, "STOP first");
            (bool ok, bytes memory ret) = b.call("");
            assertTrue(ok);
            assertEq(ret.length, 0);
            total += b.code.length - 1;
        }
        assertEq(total, type(PoincareHook).creationCode.length);
    }

    // ------------------------------------------------------------------ roles

    function test_revenue_defaultsApplyToNewPools_ownerSetsExisting() public {
        (PoincareHook first,) = _create();
        factory.setDefaultRevenue(treasury, 1_000, 1_000);

        MockERC20 next = deployToken();
        vm.prank(guardian);
        factory.setListed(address(next), true);
        PoincareHook second = factory.createPool(address(next), quote, _salt(address(next), quote));
        assertEq(second.protocolRecipient(), treasury);
        assertEq(second.protocolSpreadShareBps(), 1_000);
        assertEq(first.protocolRecipient(), address(0), "existing pools keep theirs");

        PoincareHook[] memory hooks = new PoincareHook[](1);
        hooks[0] = first;
        factory.setRevenue(hooks, treasury, 500, 500);
        assertEq(first.protocolFeeShareBps(), 500);

        vm.expectRevert(bytes("share cap"));
        factory.setRevenue(hooks, treasury, 2_501, 0);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, guardian));
        factory.setRevenue(hooks, guardian, 0, 0);
    }

    function test_pause_guardianStopsSwapsAndDeposits_neverExits() public {
        (PoincareHook hook, PoolKey memory key) = _create();
        _seed(hook, 1_000e18);
        vm.roll(block.number + 10);

        vm.prank(guardian);
        factory.setPaused(hook, true);
        vm.expectRevert(wrappedSwapRevert(address(hook), "paused"));
        swapRouter.swapExactTokensForTokens(1e18, 0, true, key, "", address(this), type(uint256).max);

        uint256 shares = hook.balanceOf(partner);
        vm.prank(partner);
        hook.removeLiquidity(
            BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, type(uint256).max, -887220, 887220, 0)
        );
        assertEq(hook.balanceOf(partner), 0, "LP leaves while paused");

        vm.prank(guardian);
        vm.expectRevert(bytes("not guardian"));
        factory.setPaused(hook, false); // only governance resumes
        factory.setPaused(hook, false);
        _seed(hook, 1e18);
    }

    function test_roles_strangerCanDoNothing() public {
        (PoincareHook hook,) = _create();
        vm.startPrank(stranger);
        vm.expectRevert(bytes("not guardian"));
        factory.setListed(stranger, true);
        vm.expectRevert(bytes("not guardian"));
        factory.setPaused(hook, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.setQuote(quote, false);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.setGuardian(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        factory.setDefaultRevenue(stranger, 0, 0);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        hook.setProtocolRecipient(stranger);
        vm.stopPrank();

        vm.expectRevert(bytes("not a pool"));
        factory.setPaused(PoincareHook(payable(stranger)), true);
        vm.expectRevert(bytes("renounce disabled"));
        factory.renounceOwnership();
    }

    /// @dev Delisting stops new pools only; a live pool keeps trading and its LPs keep their exit.
    function test_delist_leavesLivePoolsAlone() public {
        (PoincareHook hook, PoolKey memory key) = _create();
        _seed(hook, 1_000e18);
        vm.prank(guardian);
        factory.setListed(address(token), false);
        assertGt(_swap(key, 1e18, true), 0);
    }

    /// @dev Clients enumerate tokens and quotes from the factory; a repeat listing adds no entry.
    function test_tokensAndQuotesAreEnumerable() public {
        vm.startPrank(guardian);
        factory.setListed(address(token), true);
        factory.setListed(address(token), false);
        vm.stopPrank();
        factory.setQuote(quote, true);
        assertEq(factory.tokens().length, 1);
        assertEq(factory.tokens()[0], address(token));
        assertFalse(factory.listed(address(token)), "delisted");
        assertEq(factory.quotes().length, 1);
        assertEq(Currency.unwrap(factory.quotes()[0]), Currency.unwrap(quote));
    }

    // ------------------------------------------------------------------ deploy script

    /// @dev The script's end state: the deployer holds nothing, the Safe lists and pauses at
    ///      once, and anything touching revenue waits out the timelock.
    function test_deployScript_handsEverythingToTheSafe() public {
        address safe = makeAddr("safe");
        vm.etch(safe, hex"00"); // any contract account stands in for the Safe
        vm.warp(1_000); // a timelock operation stamped at timestamp 1 reads as already done
        DeployPoincareLaunchFactory script = new DeployPoincareLaunchFactory();
        address[] memory quotes = new address[](1);
        quotes[0] = Currency.unwrap(quote);
        (PoincareLaunchFactory f, TimelockController timelock) =
            script.deploy(poolManager, safe, quotes, treasury, 2 days, address(script));

        assertEq(f.owner(), address(timelock));
        assertEq(f.pendingOwner(), address(0));
        assertEq(f.guardian(), safe);
        assertTrue(f.isQuote(CurrencyLibrary.ADDRESS_ZERO) && f.isQuote(quote));
        assertEq(f.protocolRecipient(), treasury);
        assertEq(timelock.getMinDelay(), 2 days);
        assertFalse(timelock.hasRole(timelock.PROPOSER_ROLE(), address(script)), "deployer keeps no role");
        assertFalse(timelock.hasRole(timelock.EXECUTOR_ROLE(), address(script)));

        vm.prank(safe);
        f.setListed(address(token), true);
        factory = f;
        PoincareHook hook = factory.createPool(address(token), quote, _salt(address(token), quote));
        assertEq(hook.protocolSpreadShareBps(), 30, "0.3% of the spread from the first swap");
        assertEq(hook.protocolFeeShareBps(), 0, "none of the fee");

        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, safe));
        f.setDefaultRevenue(safe, 2_500, 2_500);
    }
}
