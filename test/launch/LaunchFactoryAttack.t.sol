// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {Constants} from "@uniswap/v4-core/test/utils/Constants.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLaunchConfig} from "../../src/periphery/PoincareLaunchConfig.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

uint160 constant FLAGS = uint160(
    Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG
        | Hooks.BEFORE_SWAP_FLAG | Hooks.BEFORE_SWAP_RETURNS_DELTA_FLAG
);
int24 constant LO = -887220;
int24 constant HI = 887220;

/// @title LaunchAttackHandler: every role, honest and hostile, in random order
/// @notice Opens pools for every (token, quote) combination, including assets that are both a
///         token and a quote, trades, deposits, withdraws, donates, pauses and changes the cut,
///         while an attacker tries every admin path on the factory and the hooks. Records any
///         call that should have failed and did not, and any withdrawal that a pause blocked.
contract LaunchAttackHandler is Test {
    PoincareLaunchFactory immutable f;
    IUniswapV4Router04 immutable router;
    address immutable owner;
    address immutable guardian;
    address immutable attacker;

    address[] public tokens;
    Currency[] public quotes;
    mapping(uint256 => mapping(uint256 => bytes32)) public salt;

    bool public unauthorizedSucceeded;
    bool public exitBlockedByPause;
    uint256 public created;

    constructor(
        PoincareLaunchFactory f_,
        IUniswapV4Router04 router_,
        address owner_,
        address guardian_,
        address attacker_,
        address[] memory tokens_,
        Currency[] memory quotes_,
        bytes32[] memory salts
    ) {
        (f, router, owner, guardian, attacker) = (f_, router_, owner_, guardian_, attacker_);
        tokens = tokens_;
        quotes = quotes_;
        for (uint256 i; i < tokens_.length; ++i) {
            for (uint256 j; j < quotes_.length; ++j) {
                salt[i][j] = salts[i * quotes_.length + j];
            }
            MockERC20(tokens_[i]).approve(address(router_), type(uint256).max);
        }
    }

    receive() external payable {}

    // ------------------------------------------------------------------ helpers

    function _pool(uint256 seed) internal view returns (PoincareHook hook, PoolKey memory key, bool ok) {
        PoincareHook[] memory all = f.pools();
        if (all.length == 0) return (hook, key, false);
        hook = all[seed % all.length];
        key = hook.poolKey();
        ok = true;
    }

    function _fund(Currency c, uint256 amount, address spender) internal {
        if (c.isAddressZero()) {
            vm.deal(address(this), address(this).balance + amount);
        } else {
            MockERC20(Currency.unwrap(c)).mint(address(this), amount);
            MockERC20(Currency.unwrap(c)).approve(spender, type(uint256).max);
        }
    }

    function _who(uint256 seed, bool ownerAllowed) internal view returns (address) {
        uint256 r = seed % 3;
        return r == 0 ? attacker : r == 1 ? guardian : ownerAllowed ? owner : attacker;
    }

    /// @dev An attacker call that went through is the only bad outcome; legitimate callers may
    ///      fail for ordinary reasons (unlisted, duplicate, cap).
    function _expectGated(address who, bool ok) internal {
        if (ok && who == attacker) unauthorizedSucceeded = true;
    }

    // ------------------------------------------------------------------ actions

    function createPool(uint256 ti, uint256 qi, bool byAttacker) external {
        ti %= tokens.length;
        qi %= quotes.length;
        vm.prank(byAttacker ? attacker : guardian);
        try f.createPool(tokens[ti], quotes[qi], salt[ti][qi]) {
            ++created;
        } catch {}
    }

    function list(uint256 ti, bool on, uint256 whoSeed) external {
        address who = _who(whoSeed, true);
        vm.prank(who);
        try f.setListed(tokens[ti % tokens.length], on) {
            _expectGated(who, true);
        } catch {}
    }

    function setQuote(uint256 qi, bool on, uint256 whoSeed) external {
        address who = _who(whoSeed, true);
        vm.prank(who);
        try f.setQuote(quotes[qi % quotes.length], on) {
            _expectGated(who, true);
            if (who == guardian) unauthorizedSucceeded = true; // quotes are the owner's
        } catch {}
    }

    function setDefaultRevenue(uint16 spread, uint16 fee, bool byOwner) external {
        address who = byOwner ? owner : attacker;
        vm.prank(who);
        try f.setDefaultRevenue(who == owner ? owner : attacker, spread % 5_001, fee % 5_001) {
            _expectGated(who, true);
        } catch {}
    }

    function setRevenue(uint256 seed, uint16 spread, uint16 fee, bool byOwner) external {
        (PoincareHook hook,, bool ok) = _pool(seed);
        if (!ok) return;
        PoincareHook[] memory hooks = new PoincareHook[](1);
        hooks[0] = hook;
        address who = byOwner ? owner : attacker;
        vm.prank(who);
        try f.setRevenue(hooks, makeAddr("treasury2"), spread % 3_001, fee % 3_001) {
            _expectGated(who, true);
        } catch {}
    }

    function pause(uint256 seed, bool on, uint256 whoSeed) external {
        (PoincareHook hook,, bool ok) = _pool(seed);
        if (!ok) return;
        address who = _who(whoSeed, true);
        vm.prank(who);
        try f.setPaused(hook, on) {
            _expectGated(who, true);
        } catch {}
    }

    function deposit(uint256 seed, uint256 a0, uint256 a1) external {
        (PoincareHook hook, PoolKey memory key, bool ok) = _pool(seed);
        if (!ok) return;
        a0 = bound(a0, 1e12, 1e22);
        a1 = bound(a1, 1e12, 1e22);
        _fund(key.currency0, a0, address(hook));
        _fund(key.currency1, a1, address(hook));
        uint256 value = key.currency0.isAddressZero() ? a0 : 0;
        try hook.addLiquidity{value: value}(
            BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, block.timestamp + 1, LO, HI, 0)
        ) {}
            catch {}
    }

    /// @dev A withdrawal that fails while paused and succeeds unpaused means the pause blocked
    ///      an exit, which the hook promises never happens.
    function withdraw(uint256 seed, uint256 fraction) external {
        (PoincareHook hook,, bool ok) = _pool(seed);
        if (!ok) return;
        uint256 shares = hook.balanceOf(address(this)) * bound(fraction, 1, 100) / 100;
        if (shares == 0) return;
        BaseCustomAccounting.RemoveLiquidityParams memory p =
            BaseCustomAccounting.RemoveLiquidityParams(shares, 0, 0, block.timestamp + 1, LO, HI, 0);
        try hook.removeLiquidity(p) {}
        catch {
            if (!hook.paused()) return;
            vm.prank(owner);
            f.setPaused(hook, false);
            try hook.removeLiquidity(p) {
                exitBlockedByPause = true;
            } catch {}
        }
    }

    function swap(uint256 seed, uint256 amount, bool zeroForOne) external {
        (, PoolKey memory key, bool ok) = _pool(seed);
        if (!ok) return;
        amount = bound(amount, 1e9, 1e20);
        Currency input = zeroForOne ? key.currency0 : key.currency1;
        _fund(input, amount, address(router));
        uint256 value = input.isAddressZero() ? amount : 0;
        try router.swapExactTokensForTokens{value: value}(
            amount, 0, zeroForOne, key, "", address(this), block.timestamp + 1
        ) {}
            catch {}
    }

    /// @dev Tokens sent straight to a hook are not claims; they must change nothing.
    function donate(uint256 seed, uint256 amount, bool side) external {
        (PoincareHook hook, PoolKey memory key, bool ok) = _pool(seed);
        if (!ok) return;
        Currency c = side ? key.currency1 : key.currency0;
        if (c.isAddressZero()) return;
        MockERC20(Currency.unwrap(c)).mint(address(hook), bound(amount, 1, 1e24));
    }

    function collect(uint256 seed) external {
        (PoincareHook hook,, bool ok) = _pool(seed);
        if (!ok) return;
        try hook.collectProtocolRevenue() {} catch {}
    }

    /// @dev The attacker goes around the factory, straight at the hook's owner functions.
    function hookAdmin(uint256 seed, uint256 which) external {
        (PoincareHook hook,, bool ok) = _pool(seed);
        if (!ok) return;
        vm.startPrank(attacker);
        bool success;
        which %= 6;
        if (which == 0) (success,) = address(hook).call(abi.encodeCall(hook.setProtocolRecipient, (attacker)));
        if (which == 1) (success,) = address(hook).call(abi.encodeCall(hook.setProtocolShares, (2_500, 2_500)));
        if (which == 2) (success,) = address(hook).call(abi.encodeCall(hook.setGuardian, (attacker)));
        if (which == 3) (success,) = address(hook).call(abi.encodeCall(hook.setPaused, (true)));
        if (which == 4) (success,) = address(hook).call(abi.encodeCall(Ownable2Step.transferOwnership, (attacker)));
        if (which == 5) (success,) = address(hook).call(abi.encodeCall(Ownable2Step.acceptOwnership, ()));
        vm.stopPrank();
        if (success) unauthorizedSucceeded = true;
    }

    function roll(uint256 n) external {
        vm.roll(block.number + bound(n, 1, 12));
        vm.warp(block.timestamp + 2);
    }
}

/// @title LaunchFactoryAttack: invariant run plus targeted exploits against launch pools
contract LaunchFactoryAttackTest is PoincareTestBase {
    PoincareLaunchFactory factory;
    LaunchAttackHandler handler;
    MockERC20 launched;
    MockERC20 dualA; // listed token and quote at once: the duplicate-pair shape
    MockERC20 dualB;

    address guardian = makeAddr("guardian");
    address attacker = makeAddr("attacker");
    address partner = makeAddr("partner");

    address[] tokenList;
    Currency[] quoteList;

    function setUp() public {
        vm.roll(100);
        deployArtifactsAndLabel();
        launched = deployToken();
        dualA = deployToken();
        dualB = deployToken();
        factory = new PoincareLaunchFactory(poolManager, address(this));
        factory.setGuardian(guardian);
        factory.setDefaultRevenue(makeAddr("treasury"), 1_000, 1_000);

        tokenList = [address(launched), address(dualA), address(dualB)];
        quoteList = [Currency.wrap(address(dualA)), Currency.wrap(address(dualB)), CurrencyLibrary.ADDRESS_ZERO];
        bytes32[] memory salts = new bytes32[](9);
        for (uint256 i; i < 3; ++i) {
            factory.setListed(tokenList[i], true);
            factory.setQuote(quoteList[i], true);
            for (uint256 j; j < 3; ++j) {
                salts[i * 3 + j] = _salt(tokenList[i], quoteList[j]);
            }
        }

        handler = new LaunchAttackHandler(
            factory, swapRouter, address(this), guardian, attacker, tokenList, quoteList, salts
        );
        targetContract(address(handler));
    }

    function _salt(address t, Currency q) internal view returns (bytes32 s) {
        bytes32 h = factory.initCodeHash(t, q);
        for (uint256 i;; ++i) {
            s = bytes32(i);
            if (uint160(vm.computeCreate2Address(s, h, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) return s;
        }
    }

    // ------------------------------------------------------------------ invariants

    function invariant_noUnauthorizedCallEverSucceeds() public view {
        assertFalse(handler.unauthorizedSucceeded());
    }

    function invariant_pauseNeverBlocksAnExit() public view {
        assertFalse(handler.exitBlockedByPause());
    }

    /// @dev Every pool is the factory's, runs the launch config, is the only pool of its pair
    ///      in either order, and its claims cover its LP reserves.
    function invariant_everyPoolIsSoundAndUniquePerPair() public view {
        PoincareHook[] memory all = factory.pools();
        assertEq(all.length, handler.created(), "every success is recorded");
        for (uint256 i; i < all.length; ++i) {
            PoincareHook hook = all[i];
            PoolKey memory key = hook.poolKey();
            address c0 = Currency.unwrap(key.currency0);
            address c1 = Currency.unwrap(key.currency1);
            assertEq(hook.owner(), address(factory));
            assertEq(hook.pendingOwner(), address(0));
            assertEq(hook.guardian(), address(0), "pausing goes through the factory only");
            assertTrue(factory.isPool(hook));
            assertEq(address(factory.poolOf(c0, key.currency1)), address(hook));
            assertEq(address(factory.poolOf(c1, key.currency0)), address(hook));
            assertEq(hook.feeFloor(), PoincareLaunchConfig.get().feeFloor);
            assertEq(hook.kappaMax(), PoincareLaunchConfig.get().kappaMax);
            assertLe(hook.protocolSpreadShareBps(), 2_500);
            assertLe(hook.protocolFeeShareBps(), 2_500);
            hook.protocolRevenue(); // reverts if a reserve ever exceeded its claims
            for (uint256 j = i + 1; j < all.length; ++j) {
                PoolKey memory other = all[j].poolKey();
                assertFalse(
                    Currency.unwrap(other.currency0) == c0 && Currency.unwrap(other.currency1) == c1,
                    "one pool per pair"
                );
            }
        }
    }

    function invariant_factoryHoldsNothing() public view {
        assertEq(address(factory).balance, 0);
        for (uint256 i; i < tokenList.length; ++i) {
            assertEq(MockERC20(tokenList[i]).balanceOf(address(factory)), 0);
        }
        assertLe(factory.spreadShareBps(), 2_500);
        assertLe(factory.feeShareBps(), 2_500);
    }

    // ------------------------------------------------------------------ targeted

    function _create(address t, Currency q) internal returns (PoincareHook hook) {
        vm.prank(partner);
        hook = factory.createPool(t, q, _salt(t, q));
    }

    /// @dev The fix for the duplicate-pair finding: a pair is one pool whichever asset is
    ///      passed as the token.
    function test_attack_reversedPairCannotOpenASecondPool() public {
        PoincareHook first = _create(address(dualA), Currency.wrap(address(dualB)));
        bytes32 s = _salt(address(dualB), Currency.wrap(address(dualA)));
        vm.expectRevert(bytes("pool exists"));
        factory.createPool(address(dualB), Currency.wrap(address(dualA)), s);
        assertEq(address(factory.poolOf(address(dualB), Currency.wrap(address(dualA)))), address(first));
    }

    /// @dev Initializing the future key on the PoolManager before the factory does: the hook
    ///      address has no code yet, so the manager rejects it.
    function test_attack_preInitializeFutureKey() public {
        bytes32 s = _salt(address(launched), CurrencyLibrary.ADDRESS_ZERO);
        address predicted = vm.computeCreate2Address(
            s, factory.initCodeHash(address(launched), CurrencyLibrary.ADDRESS_ZERO), address(factory)
        );
        PoolKey memory key = PoolKey(
            CurrencyLibrary.ADDRESS_ZERO,
            Currency.wrap(address(launched)),
            LPFeeLibrary.DYNAMIC_FEE_FLAG,
            60,
            IHooks(predicted)
        );
        vm.prank(attacker);
        vm.expectRevert();
        poolManager.initialize(key, Constants.SQRT_PRICE_1_1);

        vm.prank(partner);
        PoincareHook hook = factory.createPool(address(launched), CurrencyLibrary.ADDRESS_ZERO, s);
        assertEq(address(hook), predicted);
    }

    /// @dev Front-running the partner's createPool with the partner's own salt only opens the
    ///      same pool, with the same config and owner.
    function test_attack_frontRunCreateGivesTheSamePool() public {
        bytes32 s = _salt(address(launched), Currency.wrap(address(dualA)));
        vm.prank(attacker);
        PoincareHook hook = factory.createPool(address(launched), Currency.wrap(address(dualA)), s);
        vm.prank(partner);
        vm.expectRevert(bytes("pool exists"));
        factory.createPool(address(launched), Currency.wrap(address(dualA)), s);
        assertEq(hook.owner(), address(factory));
        assertEq(hook.protocolRecipient(), makeAddr("treasury"));
    }

    /// @dev Calling a blueprint does nothing, and a salt mined for another pair deploys a
    ///      different hook without the flags, so it reverts.
    function test_attack_blueprintsInertAndSaltsBoundToPair() public {
        (bool ok, bytes memory ret) = factory.blueprints(0).call(abi.encodeWithSignature("owner()"));
        assertTrue(ok);
        assertEq(ret.length, 0);

        bytes32 other = _salt(address(launched), Currency.wrap(address(dualB)));
        address wouldBe = vm.computeCreate2Address(
            other, factory.initCodeHash(address(launched), Currency.wrap(address(dualA))), address(factory)
        );
        vm.assume(uint160(wouldBe) & Hooks.ALL_HOOK_MASK != FLAGS);
        vm.expectRevert(bytes("deploy"));
        factory.createPool(address(launched), Currency.wrap(address(dualA)), other);
    }

    function test_attack_tokenAgainstItselfReverts() public {
        bytes32 s = _salt(address(dualA), Currency.wrap(address(dualA)));
        vm.expectRevert();
        factory.createPool(address(dualA), Currency.wrap(address(dualA)), s);
    }

    /// @dev The fix for the default-cut finding: a share above the hook's cap is refused where
    ///      it is set, so createPool keeps working.
    function test_attack_defaultCutAboveCapRefused() public {
        vm.expectRevert(bytes("share cap"));
        factory.setDefaultRevenue(attacker, 2_501, 0);
        vm.expectRevert(bytes("share cap"));
        factory.setDefaultRevenue(attacker, 0, 2_501);
        _create(address(launched), CurrencyLibrary.ADDRESS_ZERO);
    }

    /// @dev Changing the recipient pays the old one what it earned first, and a recipient that
    ///      rejects payment cannot block its own replacement.
    function test_attack_recipientChangePaysOldRecipientFirst() public {
        PoincareHook hook = _seeded();
        _trade(hook);
        (uint256 owed0, uint256 owed1) = hook.protocolRevenue();
        assertGt(owed0 + owed1, 0);
        PoincareHook[] memory hooks = new PoincareHook[](1);
        hooks[0] = hook;
        address treasury = makeAddr("treasury");
        uint256 before = treasury.balance + dualA.balanceOf(treasury);

        Rejecter rejecter = new Rejecter();
        factory.setRevenue(hooks, address(rejecter), 1_000, 1_000);
        assertEq(treasury.balance + dualA.balanceOf(treasury) - before, owed0 + owed1, "old recipient paid");

        _trade(hook);
        factory.setRevenue(hooks, treasury, 1_000, 1_000);
        assertEq(hook.protocolRecipient(), treasury, "rejecting recipient replaced");
    }

    /// @dev The fix for the nested-lock lead: an LP whose refund reenters through a second,
    ///      aged position cannot clear the lock and swap mid-deposit.
    function test_attack_nestedRemoveCannotReleaseTheLock() public {
        PoincareHook hook = _seeded();
        Reenterer r = new Reenterer(hook, swapRouter);
        vm.deal(address(r), 100 ether);
        dualA.transfer(address(r), 1_000e18);
        r.prime();
        vm.roll(block.number + 20);
        r.attack();
        assertFalse(r.swapped(), "no swap while the outer deposit holds the lock");
    }

    function test_attack_donationChangesNothing() public {
        PoincareHook hook = _seeded();
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 p0, uint256 p1) = hook.protocolRevenue();
        dualA.transfer(address(hook), 1_000e18);
        vm.deal(address(hook), 1 ether);
        (uint256 s0, uint256 s1) = hook.reserves();
        (uint256 q0, uint256 q1) = hook.protocolRevenue();
        assertEq(r0, s0);
        assertEq(r1, s1);
        assertEq(p0, q0);
        assertEq(p1, q1);
    }

    function _seeded() internal returns (PoincareHook hook) {
        hook = _create(address(dualA), CurrencyLibrary.ADDRESS_ZERO);
        dualA.approve(address(hook), type(uint256).max);
        hook.addLiquidity{value: 10 ether}(
            BaseCustomAccounting.AddLiquidityParams(10 ether, 10_000e18, 0, 0, type(uint256).max, LO, HI, 0)
        );
    }

    function _trade(PoincareHook hook) internal {
        PoolKey memory key = hook.poolKey();
        for (uint256 i; i < 6; ++i) {
            vm.roll(block.number + 1);
            swapRouter.swapExactTokensForTokens{value: 0.2 ether}(
                0.2 ether, 0, true, key, "", address(this), type(uint256).max
            );
        }
        swapRouter.swapExactTokensForTokens(300e18, 0, false, key, "", address(this), type(uint256).max);
    }

    receive() external payable {}
}

contract Rejecter {
    receive() external payable {
        revert("no");
    }
}

/// @dev Holds an aged position in a helper; on its own deposit refund it withdraws the helper's
///      position (a nested liquidity call) and then tries to swap while the deposit is open.
contract Reenterer {
    PoincareHook immutable hook;
    IUniswapV4Router04 immutable router;
    Helper immutable helper;
    bool armed;
    bool public swapped;

    constructor(PoincareHook hook_, IUniswapV4Router04 router_) {
        hook = hook_;
        router = router_;
        helper = new Helper(hook_);
    }

    function prime() external {
        MockERC20 t = MockERC20(Currency.unwrap(hook.poolKey().currency1));
        t.transfer(address(helper), 100e18);
        helper.deposit{value: 0.1 ether}();
        t.approve(address(hook), type(uint256).max);
        t.approve(address(router), type(uint256).max);
    }

    function attack() external {
        armed = true;
        hook.addLiquidity{value: 2 ether}(
            BaseCustomAccounting.AddLiquidityParams(0.5 ether, 500e18, 0, 0, type(uint256).max, LO, HI, 0)
        );
    }

    receive() external payable {
        if (!armed) return;
        armed = false;
        helper.exit();
        try router.swapExactTokensForTokens{value: 0.1 ether}(
            0.1 ether, 0, true, hook.poolKey(), "", address(this), type(uint256).max
        ) {
            swapped = true;
        } catch {}
    }
}

contract Helper {
    PoincareHook immutable hook;

    constructor(PoincareHook hook_) {
        hook = hook_;
    }

    function deposit() external payable {
        MockERC20(Currency.unwrap(hook.poolKey().currency1)).approve(address(hook), type(uint256).max);
        hook.addLiquidity{value: msg.value}(
            BaseCustomAccounting.AddLiquidityParams(msg.value, 100e18, 0, 0, type(uint256).max, LO, HI, 0)
        );
    }

    function exit() external {
        hook.removeLiquidity(
            BaseCustomAccounting.RemoveLiquidityParams(
                hook.balanceOf(address(this)), 0, 0, type(uint256).max, LO, HI, 0
            )
        );
    }

    receive() external payable {}
}
