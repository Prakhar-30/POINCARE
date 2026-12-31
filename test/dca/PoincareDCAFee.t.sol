// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {PoincareTestBase} from "../utils/PoincareTestBase.sol";

/// @dev Calls the DCA back on every transfer that involves it, once `aim` is set.
contract CallbackToken is ERC20("Callback", "CB") {
    address target;
    bytes data;
    uint256 public tried;
    uint256 public refused;

    constructor() {
        _mint(msg.sender, 1e30);
    }

    function aim(address target_, bytes calldata data_) external {
        (target, data) = (target_, data_);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        address t = target;
        if (t == address(0) || (from != t && to != t)) return;
        ++tried;
        (bool ok, bytes memory ret) = t.call(data);
        if (!ok && bytes4(ret) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector) ++refused;
    }
}

/// @title The DCA fill fee (v4): what it takes, who can move it, and that it never touches a budget
contract PoincareDCAFeeTest is PoincareTestBase {
    uint256 constant DEADLINE = type(uint256).max;
    uint32 constant H = 1 hours;

    PoincareHook hook;
    PoincareLens lens;
    PoincareDCA dca;
    IERC20 t0;
    IERC20 t1;

    address user = makeAddr("user");
    address other = makeAddr("other");
    address keeper = makeAddr("keeper");
    address safe = makeAddr("safe");
    address stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_700_000_000);
        deployArtifactsAndLabel();
        (Currency c0, Currency c1) = deployCurrencyPair();
        _deploy(c0, c1, 0x4444);
    }

    function _deploy(Currency c0, Currency c1, uint16 ns) internal {
        (t0, t1) = (IERC20(Currency.unwrap(c0)), IERC20(Currency.unwrap(c1)));
        hook = deployPoincare(defaultConfig(), ns, c0, c1);
        initPoincarePool(hook, c0, c1);
        t0.approve(address(hook), DEADLINE);
        t1.approve(address(hook), DEADLINE);
        hook.addLiquidity(
            BaseCustomAccounting.AddLiquidityParams(1000 ether, 1000 ether, 0, 0, DEADLINE, -887220, 887220, bytes32(0))
        );
        hook.setProtocolRecipient(safe);
        lens = new PoincareLens(hook);
        dca = new PoincareDCA(lens, swapRouter, address(this), 0, 0);
        dca.setKeeper(keeper, true);
        address[2] memory who = [user, other];
        for (uint256 i; i < 2; ++i) {
            t0.transfer(who[i], 100 ether);
            t1.transfer(who[i], 100 ether);
            vm.startPrank(who[i]);
            t0.approve(address(dca), DEADLINE);
            t1.approve(address(dca), DEADLINE);
            vm.stopPrank();
        }
    }

    function _params(bool zf1, uint256 amount, uint32 slices) internal view returns (PoincareDCA.OrderParams memory p) {
        p.zeroForOne = zf1;
        p.amountIn = uint128(amount);
        p.slices = slices;
        p.interval = H;
        p.deadline = uint64(block.timestamp + uint256(slices) * H);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 100;
        p.catchUp = true;
    }

    function _create(address who, PoincareDCA.OrderParams memory p) internal returns (uint256) {
        vm.prank(who);
        return dca.createOrder(p);
    }

    function _order(bool zf1, uint256 amount, uint32 slices) internal returns (uint256) {
        return _create(user, _params(zf1, amount, slices));
    }

    function _exec(uint256 id) internal returns (uint256) {
        vm.prank(keeper);
        return dca.executeSlice(id);
    }

    function _next() internal {
        vm.warp(block.timestamp + H);
        vm.roll(block.number + 1);
    }

    // ------------------------------------------------------------------ what a fill pays

    function test_fee_isATenthOfAPercentOfEachFill_bothSides() public {
        for (uint256 i; i < 2; ++i) {
            bool zf1 = i == 0;
            (IERC20 tin, IERC20 tout) = zf1 ? (t0, t1) : (t1, t0);
            uint256 id = _order(zf1, 4 ether, 4);
            uint256 quote = lens.quoteExactInput(zf1, 0.999 ether);
            uint256 before = tout.balanceOf(user);

            vm.expectEmit(address(dca));
            emit PoincareDCA.FillFeeCharged(id, address(tin), 0.001 ether);
            uint256 out = _exec(id);

            assertEq(out, quote, "the rest of the slice is swapped at the Lens quote");
            assertEq(tout.balanceOf(user) - before, out, "all the output goes to the user");
            assertEq(dca.feesOwed(tin), 0.001 ether);
            assertEq(dca.getOrder(id).remaining, 3 ether, "the order counts the whole slice");
            assertEq(tin.balanceOf(address(dca)), 3.001 ether);
            assertEq(tin.allowance(address(dca), address(swapRouter)), 0);
        }
    }

    /// @dev The smallest Base slice, 1 USDC at 6 decimals, pays 0.001 USDC; dust rounds in the
    ///      user's favour and still fills.
    function test_fee_smallAmountsRoundDown() public {
        uint256 id = _order(true, 1e6, 1);
        _exec(id);
        assertEq(dca.feesOwed(t0), 1000);

        PoincareDCA.OrderParams memory p = _params(true, 999, 1);
        p.maxSlippageBps = 10_000;
        id = _create(user, p);
        _exec(id);
        assertEq(dca.feesOwed(t0), 1000, "999 units pay nothing");
        assertEq(dca.getOrder(id).remaining, 0);
    }

    /// @dev Splitting an order cannot avoid the fee: rounding saves under one unit per fill.
    function testFuzz_fee_splittingSavesOnlyRounding(uint96 amount, uint8 slices) public {
        uint256 budget = bound(amount, 1e12, 10 ether);
        uint32 n = uint32(bound(slices, 1, 12));
        uint256 id = _order(true, budget, n);
        for (uint256 i; i < n; ++i) {
            _exec(id);
            _next();
        }
        assertEq(dca.getOrder(id).remaining, 0);
        assertLe(dca.feesOwed(t0), budget / 1000, "never above 0.10%");
        assertGt(dca.feesOwed(t0) + n, budget / 1000, "never below it by more than rounding");
    }

    /// @dev The limit is on everything the slice cost, fee included.
    function testFuzz_fee_limitPriceIsAllIn(uint256 limitWad, bool zf1) public {
        PoincareDCA.OrderParams memory p = _params(zf1, 4 ether, 4);
        p.minPriceWad = bound(limitWad, 0.95e18, 1.05e18);
        uint256 id = _create(user, p);
        if (dca.canExecute(id).status != PoincareDCA.Status.Ready) return;
        assertGe(_exec(id) * 1e18, 1 ether * p.minPriceWad, "worse than the limit after the fee");
    }

    function test_fee_limitBetweenGrossAndNetIsHeld() public {
        PoincareDCA.OrderParams memory p = _params(true, 1 ether, 1);
        // the pool alone would meet this limit; after the fee it does not
        p.minPriceWad = lens.quoteExactInput(true, 1 ether);
        uint256 id = _create(user, p);
        assertEq(uint8(dca.canExecute(id).status), uint8(PoincareDCA.Status.BelowLimit));
    }

    /// @dev The depth guard measures the pool, not the fee: a tight slippage still fills.
    function test_fee_doesNotEatTheUsersSlippage() public {
        PoincareDCA.OrderParams memory p = _params(true, 0.01 ether, 1);
        p.maxSlippageBps = 5; // half the fee
        assertGt(_exec(_create(user, p)), 0);
    }

    // ------------------------------------------------------------------ who can change it

    function test_setFillFee_ownerOnly_neverAboveTheCap() public {
        assertEq(dca.fillFeeBps(), 10);
        assertEq(dca.MAX_FILL_FEE_BPS(), 10);
        for (uint256 i; i < 3; ++i) {
            address who = [stranger, keeper, safe][i];
            vm.prank(who);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, who));
            dca.setFillFee(0);
        }
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "fee cap"));
        dca.setFillFee(11);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "fee cap"));
        dca.setFillFee(type(uint16).max);

        vm.expectEmit(address(dca));
        emit PoincareDCA.FillFeeSet(0);
        dca.setFillFee(0);
        uint256 id = _order(true, 2 ether, 2);
        assertEq(_exec(id), dca.getOrder(id).amountOut);
        assertEq(dca.feesOwed(t0), 0, "off means off");
        assertEq(t0.balanceOf(address(dca)), 1 ether);
    }

    /// @dev A change between the keeper's read and its fill cannot take the user below that read.
    function test_setFillFee_cannotUndercutTheKeepersRead() public {
        dca.setFillFee(0);
        PoincareDCA.OrderParams memory p = _params(true, 1 ether, 1);
        uint256 id = _create(user, p);
        uint256 quoted = dca.canExecute(id).quoteOut;
        dca.setFillFee(10);
        vm.prank(keeper);
        vm.expectRevert();
        dca.executeSliceMin(id, quoted);
    }

    // ------------------------------------------------------------------ refunds are whole

    function test_refunds_payNoFee() public {
        uint256 a = _order(true, 4 ether, 4);
        uint256 b = _order(true, 4 ether, 4);
        uint256 untouched = _order(true, 1 ether, 1);
        _exec(a);
        _exec(b);
        uint256 before = t0.balanceOf(user);
        vm.startPrank(user);
        assertEq(dca.cancel(a), 3 ether);
        assertEq(dca.cancel(untouched), 1 ether, "an order that never filled comes back whole");
        vm.stopPrank();
        vm.warp(block.timestamp + 5 * H);
        vm.prank(stranger);
        assertEq(dca.closeExpired(b), 3 ether);
        assertEq(t0.balanceOf(user) - before, 7 ether);
        assertEq(t0.balanceOf(address(dca)), 0.002 ether, "only the two fees are left");
    }

    // ------------------------------------------------------------------ collecting

    function test_collect_anyoneCalls_onlyTheRecipientIsPaid_once() public {
        uint256 id = _order(true, 4 ether, 4);
        _exec(id);
        vm.expectEmit(address(dca));
        emit PoincareDCA.FeesCollected(address(t0), safe, 0.001 ether);
        vm.startPrank(stranger);
        assertEq(dca.collectFees(t0), 0.001 ether);
        assertEq(dca.collectFees(t0), 0, "a second call pays nothing");
        assertEq(dca.collectFees(t1), 0, "nor does a token with no fees");
        vm.stopPrank();
        assertEq(t0.balanceOf(safe), 0.001 ether);
        assertEq(t0.balanceOf(stranger), 0);
        assertEq(t0.balanceOf(address(dca)), 3 ether, "the budget is untouched");
        vm.prank(user);
        assertEq(dca.cancel(id), 3 ether);
    }

    /// @dev Escrow in a token that owes no fees, and tokens sent by mistake, are not collectable.
    function test_collect_cannotReachEscrowOrDonations() public {
        _order(false, 5 ether, 5);
        t1.transfer(address(dca), 7 ether);
        assertEq(dca.collectFees(t1), 0);
        assertEq(t1.balanceOf(address(dca)), 12 ether);
        assertEq(t1.balanceOf(safe), 0);
    }

    function test_collect_withoutARecipientWaits_fillsGoOn() public {
        // a hook starts with no recipient; it cannot go back to none
        vm.mockCall(address(hook), abi.encodeCall(hook.protocolRecipient, ()), abi.encode(address(0)));
        uint256 id = _order(true, 2 ether, 2);
        _exec(id);
        vm.expectRevert(abi.encodeWithSelector(PoincareDCA.InvalidParams.selector, "recipient"));
        dca.collectFees(t0);
        vm.clearMockedCalls();
        hook.setProtocolRecipient(other);
        uint256 before = t0.balanceOf(other);
        dca.collectFees(t0);
        assertEq(t0.balanceOf(other) - before, 0.001 ether, "the recipient at collection time is paid");
    }

    /// @dev A token that refuses the fee recipient (a USDC blacklist) blocks only its own collection.
    function test_collect_blacklistedRecipient_blocksNothingElse() public {
        uint256 a = _order(true, 4 ether, 4);
        uint256 b = _order(false, 4 ether, 4);
        _exec(a);
        _exec(b);
        vm.mockCallRevert(address(t0), abi.encodeWithSelector(IERC20.transfer.selector, safe), "blacklisted");
        vm.expectRevert();
        dca.collectFees(t0);
        assertEq(dca.feesOwed(t0), 0.001 ether, "a failed collection loses nothing");
        assertEq(dca.collectFees(t1), 0.001 ether, "the other token still pays out");

        _next();
        _exec(a);
        vm.prank(user);
        assertEq(dca.cancel(a), 2 ether);
        hook.setProtocolRecipient(other);
        assertEq(dca.collectFees(t0), 0.002 ether);
    }

    /// @dev The emergency pauses stop fills, never a refund or a collection.
    function test_paused_refundsAndCollectionStillWork() public {
        uint256 id = _order(true, 4 ether, 4);
        _exec(id);
        _next();
        dca.setPaused(true);
        hook.setPaused(true);
        vm.prank(keeper);
        vm.expectRevert();
        dca.executeSlice(id);
        assertEq(dca.collectFees(t0), 0.001 ether);
        vm.prank(user);
        assertEq(dca.cancel(id), 3 ether);
        assertEq(t0.balanceOf(address(dca)), 0);
    }

    // ------------------------------------------------------------------ reentrancy

    /// @dev A pool token that calls back during a fill, a collection and a refund: each nested call
    ///      is refused and the outer one accounts exactly.
    function test_reentrancy_nestedCallsRefused() public {
        CallbackToken a = new CallbackToken();
        CallbackToken b = new CallbackToken();
        (a, b) = address(a) < address(b) ? (a, b) : (b, a);
        address[4] memory spenders = [address(permit2), address(poolManager), address(swapRouter), address(0)];
        for (uint256 i; i < 3; ++i) {
            a.approve(spenders[i], DEADLINE);
            b.approve(spenders[i], DEADLINE);
        }
        _deploy(Currency.wrap(address(a)), Currency.wrap(address(b)), 0x5555);
        dca.setKeeper(address(a), true); // the worst case: the token itself may fill
        uint256 id = _order(true, 4 ether, 4);
        bytes[4] memory calls = [
            abi.encodeCall(dca.collectFees, (t0)),
            abi.encodeCall(dca.executeSlice, (id)),
            abi.encodeCall(dca.cancel, (id)),
            abi.encodeCall(dca.closeExpired, (id))
        ];
        uint256 filled;
        for (uint256 i; i < 4; ++i) {
            a.aim(address(dca), calls[i]);
            uint256 tried = a.tried();
            _exec(id);
            ++filled;
            dca.collectFees(t0);
            assertGe(a.tried() - tried, 2, "called back in the fill and in the collection");
            assertEq(a.refused(), a.tried(), "every nested call was refused");
            assertEq(t0.balanceOf(safe), filled * 0.001 ether);
            assertEq(t0.balanceOf(address(dca)), dca.getOrder(id).remaining);
            _next();
        }
        assertEq(dca.getOrder(id).remaining, 0);
    }

    // ------------------------------------------------------------------ solvency

    /// @dev Random orders, fills, refunds, edits, fee changes and collections: after every step the
    ///      contract holds exactly the open budgets plus the fees it owes, in each token.
    function testFuzz_solvency(uint256 seed) public {
        uint256 paid0;
        uint256 paid1;
        for (uint256 i; i < 40; ++i) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            uint256 op = seed % 8;
            uint256 arg = seed >> 8;
            uint256 n = dca.nextOrderId() - 1;
            uint256 id = n == 0 ? 0 : 1 + arg % n;
            if (op < 2 || n == 0) {
                _create(arg % 2 == 0 ? user : other, _params(arg & 4 == 0, 1e4 + (arg >> 8) % 3 ether, uint32(1 + (arg >> 4) % 6)));
            } else if (op < 5) {
                vm.prank(keeper);
                try dca.executeSlice(id) {} catch {}
            } else if (op == 5) {
                vm.prank(dca.getOrder(id).owner);
                try dca.cancel(id) {} catch {}
                try dca.closeExpired(id) {} catch {}
            } else if (op == 6) {
                dca.setFillFee(uint16(arg % 11));
                _next();
            } else {
                paid0 += dca.collectFees(t0);
                paid1 += dca.collectFees(t1);
            }
            _assertSolvent();
        }
        assertEq(t0.balanceOf(safe), paid0);
        assertEq(t1.balanceOf(safe), paid1);
    }

    function _assertSolvent() internal view {
        uint256[] memory ids = dca.openOrders(0, DEADLINE);
        uint256 need0 = dca.feesOwed(t0);
        uint256 need1 = dca.feesOwed(t1);
        for (uint256 i; i < ids.length; ++i) {
            PoincareDCA.Order memory o = dca.getOrder(ids[i]);
            if (o.zeroForOne) need0 += o.remaining;
            else need1 += o.remaining;
        }
        assertEq(t0.balanceOf(address(dca)), need0, "token0: budgets + fees");
        assertEq(t1.balanceOf(address(dca)), need1, "token1: budgets + fees");
    }
}
