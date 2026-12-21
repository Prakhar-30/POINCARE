// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {DeployPoincareUnichain} from "../../script/DeployPoincareUnichain.s.sol";
import {McBase} from "./McBase.sol";

/// @notice A USDC-style token whose issuer can blacklist addresses (both directions blocked).
contract McBlacklistToken is MockERC20 {
    mapping(address => bool) public blacklisted;

    constructor() MockERC20("Blacklistable", "BLK", 18) {}

    function setBlacklisted(address a, bool b) external {
        blacklisted[a] = b;
    }

    function transfer(address to, uint256 amt) public override returns (bool) {
        require(!blacklisted[msg.sender] && !blacklisted[to], "blacklisted");
        return super.transfer(to, amt);
    }

    function transferFrom(address from, address to, uint256 amt) public override returns (bool) {
        require(!blacklisted[from] && !blacklisted[to], "blacklisted");
        return super.transferFrom(from, to, amt);
    }
}

/// @notice A revenue recipient that rejects native ETH.
contract McEthRejecter {
    receive() external payable {
        revert("no ETH");
    }
}

/// @title S15 - griefing and liveness (DESIGN.md §5.4, family F12, weight 3.0%)
/// @notice One fuzz entry; each episode runs one of six griefing modes:
///         0 dust LP deposits every block + dust share gifts to the victim (only the depositor
///           relocks; the victim's lock never moves; the victim can always exit);
///         1 open-order spam at the production minimum slice, priced to stay BelowLimit (the
///           most expensive keeper scan path): keeper scan gas vs open orders, the honest order
///           still fills, the spammer gets every unit back;
///         2 spread pushed toward kappaMax by repeated same-side sells to stall an honest DCA
///           order (SpreadTooHigh / TrendAgainst): attacker cost vs stalled slots and the unfilled
///           budget at the deadline; expiry refunds the rest exactly;
///         3 owner-set revenue recipient that reverts on native ETH (C2 via the factory, C4
///           direct): collect fails, LP exits and swaps continue, a replacement recipient gets
///           every unit that accrued;
///         4 guardian pause loop (re-pause in the unpause block or after a window): exits and
///           revenue collection always succeed while paused, swaps and deposits never do, the
///           guardian can never resume;
///         5 (research add) blacklisted DCA recipients among many orders on a USDC-style
///           blacklistable output token: a try/catch keeper loop keeps filling every other
///           order; blacklisted orders read Ready but revert (R5, known); their owners get a
///           full refund on cancel.
///         Every swap goes through McBase._swap (I1, I3-I6). I7 is asserted wherever an exit runs.
contract McS15GriefingTest is McBase {
    using CurrencyLibrary for Currency;

    uint256 internal constant MODES = 6;

    struct R {
        uint256 mode;
        uint256 n;
        uint256 gasA;
        uint256 gasB;
        int256 pi; // griefer's P&L in quote units at p36 (flow based)
        uint256 damage; // victim value lost (quote units); 0 = none
        uint256 stalled;
        bool exitOk;
        uint256 extra;
        uint256 extra2;
        uint256 tvl;
    }

    function setUp() public {
        _mcSetUp();
        _csvHeader("S15", "seed,config,BT,mode,n,gasA,gasB,pi,piBpsE4,damage,stalled,exitOk,extra,extra2,tvl");
    }

    function _mask(uint256 mode) internal pure returns (uint256) {
        if (mode == 1 || mode == 2) return 0x05; // C1, C3 (DCA pools)
        if (mode == 3) return 0x0a; // C2, C4 (native ETH)
        return 0x0f;
    }

    function testFuzz_S15_grief(uint256 seed) public {
        uint256 mode = uint256(keccak256(abi.encode(seed, "s15mode"))) % MODES;
        _episode(seed, _mask(mode));
        R memory r;
        r.mode = mode;
        r.exitOk = true;
        if (mode == 0) _dustRelock(r);
        else if (mode == 1) _orderSpam(r);
        else if (mode == 2) _spreadPush(r);
        else if (mode == 3) _rejectingRecipient(r);
        else if (mode == 4) _pauseLoop(r);
        else _blacklistDca(r);
        r.tvl = _tvl();
        _row(seed, r);
    }

    function _row(uint256 seed, R memory r) internal {
        string memory a = string.concat(
            _pre(), ",", vm.toString(r.mode), ",", vm.toString(r.n), ",", vm.toString(r.gasA), ",",
            vm.toString(r.gasB), ",", vm.toString(r.pi), ",", vm.toString(_bps(r.pi, r.tvl)), ","
        );
        string memory b = string.concat(
            vm.toString(r.damage), ",", vm.toString(r.stalled), ",", r.exitOk ? "1" : "0", ",",
            vm.toString(r.extra), ",", vm.toString(r.extra2), ",", vm.toString(r.tvl)
        );
        seed;
        _csv("S15", string.concat(a, b));
    }

    // ================================================================ helpers

    function _flow(address who, uint256 b0, uint256 b1) internal view returns (int256) {
        return _val(int256(_bal(key.currency0, who)) - int256(b0), int256(_bal(key.currency1, who)) - int256(b1), p36);
    }

    /// @dev Exit check without changing state: the whole position of `who` can be burned now.
    function _canExit(address who) internal returns (bool ok) {
        uint256 sh = hook.balanceOf(who);
        if (sh == 0) return true;
        uint256 snap = vm.snapshotState();
        (ok,,) = _remove(who, sh);
        vm.revertToState(snap);
    }

    function _addFrac(address who, uint256 bps) internal returns (bool ok) {
        (uint256 r0, uint256 r1) = hook.reserves();
        (ok,,,) = _add(who, r0 * bps / 10_000 + 1, r1 * bps / 10_000 + 1);
    }

    function _age() internal {
        _next(hook.lpLockBlocks() + 1);
    }

    function _pause(bool on) internal {
        if (cfg == 1) {
            vm.prank(on ? guardianAddr : address(this));
            factory.setPaused(hook, on);
        } else {
            vm.prank(on ? guardianAddr : hook.owner());
            hook.setPaused(on);
        }
    }

    // ================================================================ 0: dust relock

    function _dustRelock(R memory r) internal {
        uint256 vBps = _u(100, 2000);
        assertTrue(_addFrac(lpA, vBps), "victim deposit");
        assertTrue(_addFrac(atk2, 1), "gifter deposit");
        _age();
        uint256 vLock = hook.lpUnlockBlock(lpA);
        uint256 b0 = _bal(key.currency0, atk);
        uint256 b1 = _bal(key.currency1, atk);
        r.n = _u(1, 30);
        for (uint256 i; i < r.n; ++i) {
            _next(1);
            (bool ok, uint256 sh, uint256 g) = _dustAdd();
            r.gasA += g;
            assertTrue(ok && sh > 0, "dust add");
            assertEq(hook.lpUnlockBlock(atk), block.number + hook.lpLockBlocks(), "griefer relocks itself");
            if (hook.balanceOf(atk2) > 0) {
                vm.prank(atk2);
                hook.transfer(lpA, 1); // a gift never locks the recipient
            }
            assertEq(hook.lpUnlockBlock(lpA), vLock, "I8: grief moved the victim's lock");
            if (!_canExit(lpA)) r.exitOk = false;
        }
        r.gasA /= r.n;
        uint256 g2 = gasleft();
        (bool vOk,,) = _remove(lpA, hook.balanceOf(lpA));
        r.gasB = g2 - gasleft();
        r.exitOk = r.exitOk && vOk;
        assertTrue(r.exitOk, "I7: victim exit blocked by dust grief");
        _age();
        (bool gOk,,) = _remove(atk, hook.balanceOf(atk));
        assertTrue(gOk, "griefer exit");
        r.pi = _flow(atk, b0, b1);
        r.extra = vBps;
    }

    /// @dev The smallest add at the pool ratio that mints a share (doubling from the 1-share size).
    function _dustAdd() internal returns (bool ok, uint256 sh, uint256 gasUsed) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 a0 = r0 / hook.totalSupply() + 1;
        for (uint256 j; j < 64 && !ok; ++j) {
            uint256 a1 = FullMath.mulDiv(a0, r1, r0) + 2;
            uint256 g = gasleft();
            (ok, sh,,) = _add(atk, a0, a1);
            gasUsed = g - gasleft();
            a0 *= 2;
        }
    }

    // ================================================================ 1: order spam

    function _orderSpam(R memory r) internal {
        bool usdc0 = Currency.unwrap(key.currency0) == address(usdc);
        uint256 m0 = usdc0 ? 1e6 : 5e14;
        uint256 m1 = usdc0 ? 5e14 : 1e6;
        PoincareDCA d = new PoincareDCA(lens, swapRouter, address(this), m0, m1);
        d.setKeeper(keeper, true);
        _approveDca(d, atk);
        _approveDca(d, user);
        r.n = _lu(1, 300);
        uint256 b0 = _bal(key.currency0, atk);
        uint256 b1 = _bal(key.currency1, atk);
        uint256 g = gasleft();
        for (uint256 i; i < r.n; ++i) {
            bool zf1 = _coin(5000);
            uint32 sl = uint32(_u(1, 4));
            vm.prank(atk);
            d.createOrder(_params(zf1, (zf1 ? m0 : m1) * sl, sl, type(uint128).max));
        }
        r.gasB = g - gasleft(); // spammer's creation gas
        // the honest order
        bool hz = _coin(5000);
        vm.prank(user);
        uint256 hid = d.createOrder(_params(hz, (hz ? m0 : m1) * 5000, 5, 0));
        // keeper full scan
        uint256 cnt = d.openOrderCount();
        assertEq(cnt, r.n + 1, "open count");
        g = gasleft();
        uint256 ready;
        uint256[] memory ids = d.openOrders(0, cnt);
        for (uint256 i; i < ids.length; ++i) {
            if (d.canExecute(ids[i]).status == PoincareDCA.Status.Ready) ++ready;
        }
        r.gasA = g - gasleft();
        r.extra = r.gasA / cnt; // scan gas per open order
        // paginated scan sees every id once
        uint256 seen;
        for (uint256 off; off < cnt; off += 50) {
            seen += d.openOrders(off, 50).length;
        }
        assertEq(seen, cnt, "pagination lost orders");
        // liveness: the honest order fills despite the spam
        PoincareDCA.Status st = d.canExecute(hid).status;
        r.extra2 = uint256(st);
        if (st == PoincareDCA.Status.Ready) {
            vm.prank(keeper);
            d.executeSlice(hid);
            _checkDetector();
        } else {
            r.stalled = 1;
        }
        assertLe(ready, 1, "a BelowLimit spam order read Ready");
        // spammer cancels everything and gets every unit back
        for (uint256 i; i < ids.length; ++i) {
            if (ids[i] == hid) continue;
            vm.prank(atk);
            d.cancel(ids[i]);
        }
        r.pi = _flow(atk, b0, b1);
        assertEq(r.pi, 0, "spam refund incomplete");
    }

    function _approveDca(PoincareDCA d, address who) internal {
        vm.startPrank(who);
        MockERC20(Currency.unwrap(key.currency0)).approve(address(d), type(uint256).max);
        MockERC20(Currency.unwrap(key.currency1)).approve(address(d), type(uint256).max);
        vm.stopPrank();
    }

    function _params(bool zf1, uint256 amt, uint32 slices, uint256 minPrice)
        internal
        view
        returns (PoincareDCA.OrderParams memory p)
    {
        p.zeroForOne = zf1;
        p.amountIn = uint128(amt);
        p.slices = slices;
        p.interval = 60;
        p.startTime = 0;
        p.deadline = uint64(block.timestamp + uint256(slices) * 60 + 1 days);
        p.maxSpreadBps = 10_000;
        p.maxSlippageBps = 50;
        p.minPriceWad = minPrice;
    }

    // ================================================================ 2: spread push vs DCA

    struct Push {
        uint256 id;
        bool zf1;
        uint256 size;
        uint256 hold;
        uint256 a0;
        uint256 a1;
        uint256 open;
    }

    function _spreadPush(R memory r) internal {
        bgOn = true;
        Push memory q;
        q.zf1 = _coin(5000);
        PoincareDCA.OrderParams memory p;
        {
            (uint256 r0, uint256 r1) = hook.reserves();
            uint32 sl = uint32(_u(3, 8));
            p = _params(q.zf1, (q.zf1 ? r0 : r1) * _u(10, 100) / 10_000, sl, 0);
            p.deadline = uint64(block.timestamp + uint256(sl) * 60 + _u(0, uint256(sl) * 30));
            p.maxSpreadBps = uint16(_u(10, 500));
            p.pauseOnTrend = _coin(5000);
            p.catchUp = _coin(5000);
            q.size = _u(20, 300); // bps of the input reserve per push
            q.hold = _u(5, 120); // blocks of pushing
            r.extra = q.size;
            r.extra2 = p.maxSpreadBps;
        }
        vm.prank(user);
        q.id = dca.createOrder(p);
        q.a0 = _bal(key.currency0, atk);
        q.a1 = _bal(key.currency1, atk);
        uint256 blk;
        while (block.timestamp <= p.deadline) {
            _next(1);
            ++blk;
            _world(false); // arb toward the constant p36 (first swap samples the detector) + noise
            if (blk <= q.hold) {
                (uint256 r0, uint256 r1) = hook.reserves();
                _swap(atk, q.zf1, true, (q.zf1 ? r0 : r1) * q.size / 10_000 + 1);
                ++r.n;
            }
            _keeperTry(q, r);
        }
        // unwind: attacker sells back what it holds at the constant external price (marked at p36)
        r.pi = _flow(atk, q.a0, q.a1);
        PoincareDCA.Order memory o = dca.getOrder(q.id);
        if (o.remaining > 0) {
            vm.prank(user);
            uint256 ref = dca.closeExpired(q.id);
            assertEq(ref, o.remaining, "expiry refund != remaining");
        }
        o = dca.getOrder(q.id);
        assertEq(uint256(o.amountIn), uint256(o.refunded) + _spent(q.id), "I10: budget not conserved");
        r.damage = 0; // no principal is lost: the unfilled budget is refunded (reported as gasB, bps)
        r.gasB = uint256(o.refunded) * 10_000 / o.amountIn; // unfilled budget, bps
        r.gasA = o.filled;
    }

    function _spent(uint256 id) internal view returns (uint256) {
        PoincareDCA.Order memory o = dca.getOrder(id);
        return o.amountIn - o.remaining - o.refunded;
    }

    function _keeperTry(Push memory q, R memory r) internal {
        PoincareDCA.Preview memory pv = dca.canExecute(q.id);
        if (pv.status == PoincareDCA.Status.Ready) {
            vm.prank(keeper);
            dca.executeSlice(q.id);
            _checkDetector();
        } else if (
            pv.status == PoincareDCA.Status.SpreadTooHigh || pv.status == PoincareDCA.Status.TrendAgainst
                || pv.status == PoincareDCA.Status.PriceMoved
        ) {
            ++r.stalled; // blocks in which an open slot could not fill
        }
    }

    // ================================================================ 3: recipient rejects ETH

    function _rejectingRecipient(R memory r) internal {
        McEthRejecter rej = new McEthRejecter();
        _setRecipient(address(rej));
        assertTrue(_addFrac(lpA, _u(100, 2000)), "victim deposit");
        _age();
        r.n = _u(2, 12);
        for (uint256 i; i < r.n; ++i) {
            if (_coin(5000)) _next(1);
            (uint256 r0, uint256 r1) = hook.reserves();
            bool zf1 = _coin(5000);
            (bool ok,,) = _swap(atk, zf1, true, (zf1 ? r0 : r1) * _u(1, 300) / 10_000 + 1);
            assertTrue(ok, "swap blocked by a rejecting recipient");
        }
        (uint256 v0, uint256 v1) = hook.protocolRevenue();
        (bool cOk,) = address(hook).call(abi.encodeCall(PoincareHook.collectProtocolRevenue, ()));
        if (v0 > 0) assertFalse(cOk, "collect to an ETH-rejecting recipient succeeded");
        r.stalled = cOk ? 0 : 1;
        // LPs still exit (I7)
        (bool vOk,,) = _remove(lpA, hook.balanceOf(lpA));
        r.exitOk = vOk;
        assertTrue(vOk, "I7: exit blocked by a rejecting recipient");
        // the owner replaces the recipient; nothing that accrued is lost
        (v0, v1) = hook.protocolRevenue();
        address fresh = makeAddr("mc.s15.newRev");
        uint256 f0 = _bal(key.currency0, fresh);
        uint256 f1 = _bal(key.currency1, fresh);
        _setRecipient(fresh);
        hook.collectProtocolRevenue();
        assertEq(_bal(key.currency0, fresh) - f0, v0, "revenue0 lost across the recipient swap");
        assertEq(_bal(key.currency1, fresh) - f1, v1, "revenue1 lost across the recipient swap");
        r.extra = uint256(_val(int256(v0), int256(v1), p36));
    }

    function _setRecipient(address a) internal {
        if (cfg == 1) {
            PoincareHook[] memory hs = new PoincareHook[](1);
            hs[0] = hook;
            factory.setRevenue(hs, a, hook.protocolSpreadShareBps(), hook.protocolFeeShareBps());
        } else {
            vm.prank(hook.owner());
            hook.setProtocolRecipient(a);
        }
        assertEq(hook.protocolRecipient(), a, "recipient not set");
    }

    // ================================================================ 4: guardian pause loop

    function _pauseLoop(R memory r) internal {
        bgOn = true;
        assertTrue(_addFrac(lpA, _u(100, 2000)), "victim deposit");
        _age();
        uint256 cycles = _u(1, 10);
        uint256 down;
        uint256 total;
        for (uint256 c; c < cycles; ++c) {
            _pause(true);
            r.n++;
            uint256 pb = _u(1, 30);
            for (uint256 i; i < pb; ++i) {
                _next(1);
                ++down;
                ++total;
                _pausedChecks(r);
            }
            // the guardian can never resume
            vm.prank(guardianAddr);
            (bool g,) = cfg == 1
                ? address(factory).call(abi.encodeCall(factory.setPaused, (hook, false)))
                : address(hook).call(abi.encodeCall(PoincareHook.setPaused, (false)));
            assertFalse(g, "guardian resumed");
            _pause(false);
            if (_coin(5000)) continue; // guardian re-pauses in the same block as the unpause
            uint256 w = _u(1, 10);
            for (uint256 i; i < w; ++i) {
                _next(1);
                ++total;
                _world(false);
            }
        }
        if (hook.paused()) _pause(false);
        r.gasA = total;
        r.gasB = down;
        r.extra = total == 0 ? 0 : down * 10_000 / total; // downtime, bps of blocks
        (bool vOk,,) = _remove(lpA, hook.balanceOf(lpA));
        assertTrue(vOk, "I7: final exit");
        r.exitOk = r.exitOk && vOk;
    }

    function _pausedChecks(R memory r) internal {
        (uint256 r0,) = hook.reserves();
        (bool sOk,,) = _swap(atk, true, true, r0 / 1000 + 1);
        assertFalse(sOk, "swap while paused");
        (bool aOk,,,) = _add(atk2, 1e18, 1e18);
        assertFalse(aOk, "deposit while paused");
        if (_coin(3000)) {
            (bool ok,) = address(hook).call(abi.encodeCall(PoincareHook.collectProtocolRevenue, ()));
            assertTrue(ok, "I7: collect while paused");
        }
        if (_coin(2000)) {
            uint256 sh = hook.balanceOf(lpA) / 10;
            if (sh > 0) {
                (bool ok,,) = _remove(lpA, sh);
                assertTrue(ok, "I7: exit while paused");
                ++r.extra2; // exits made while paused
            }
        }
    }

    // ================================================================ 5: blacklisted DCA recipients

    struct Bl {
        McBlacklistToken blk;
        bool blkIs1;
        uint256[] ids;
        bool[] bad;
        uint32 slices;
    }

    function _blacklistDca(R memory r) internal {
        Bl memory b;
        _blPool(b);
        r.n = _u(3, 20);
        r.extra = _u(1, r.n - 1 < 3 ? r.n - 1 : 3); // blacklisted recipients
        b.ids = new uint256[](r.n);
        b.bad = new bool[](r.n);
        b.slices = uint32(_u(3, 6));
        bool zf1 = b.blkIs1; // output is the blacklistable token
        address[5] memory owners = [user, lpA, noise, atk, atk2];
        for (uint256 i; i < r.n; ++i) {
            address rc = makeAddr(string.concat("mc.s15.rcpt", vm.toString(i)));
            PoincareDCA.OrderParams memory p = _params(zf1, _u(1e18, 1e20), b.slices, 0);
            p.deadline = uint64(block.timestamp + uint256(b.slices) * 60 + 30);
            p.maxSlippageBps = 10_000;
            p.recipient = rc;
            vm.prank(owners[i % 5]);
            b.ids[i] = dca.createOrder(p);
            b.bad[i] = i < r.extra;
        }
        for (uint256 i; i < r.extra; ++i) {
            b.blk.setBlacklisted(dca.getOrder(b.ids[i]).recipient, true);
        }
        for (uint256 s; s < b.slices; ++s) {
            if (s > 0) _next((60 + BT - 1) / BT);
            _keeperRound(b, r);
        }
        // every clean order filled completely; blacklisted owners get a full refund on cancel
        for (uint256 i; i < r.n; ++i) {
            PoincareDCA.Order memory o = dca.getOrder(b.ids[i]);
            if (!b.bad[i]) {
                if (o.remaining != 0) r.damage += o.remaining;
                continue;
            }
            address ow = o.owner;
            Currency inC = zf1 ? key.currency0 : key.currency1;
            uint256 before = _bal(inC, ow);
            vm.prank(ow);
            dca.cancel(b.ids[i]);
            assertEq(_bal(inC, ow) - before, o.remaining, "blacklisted order refund");
        }
        assertEq(r.damage, 0, "a clean order was starved by a blacklisted one");
        r.exitOk = r.damage == 0;
    }

    function _keeperRound(Bl memory b, R memory r) internal {
        for (uint256 i; i < b.ids.length; ++i) {
            PoincareDCA.Preview memory pv = dca.canExecute(b.ids[i]);
            if (pv.status != PoincareDCA.Status.Ready) continue;
            uint256 g = gasleft();
            vm.prank(keeper);
            try dca.executeSlice(b.ids[i]) {
                r.gasB += g - gasleft();
                assertFalse(b.bad[i], "a blacklisted recipient was paid");
            } catch {
                r.gasA += g - gasleft(); // keeper gas wasted on a Ready-but-reverting order (R5)
                ++r.stalled;
                assertTrue(b.bad[i], "a clean Ready order reverted");
            }
            _checkDetector();
        }
    }

    /// @dev Fresh C1-config pool on (plain 18-dec token, blacklistable 18-dec token) with a DCA.
    function _blPool(Bl memory b) internal {
        b.blk = new McBlacklistToken();
        MockERC20 other = new MockERC20("Other", "OTH", 18);
        b.blkIs1 = address(b.blk) > address(other);
        (Currency c0, Currency c1) = _sorted(address(b.blk), address(other));
        PoincareHook h = deployPoincare(new DeployPoincareUnichain().exposedConfig(), 0x4515, c0, c1);
        PoolKey memory k = initPoincarePool(h, c0, c1);
        h.setProtocolRecipient(treasury);
        h.setGuardian(guardianAddr);
        uint256 idx = _register(h, k, false, true);
        h.addLiquidity(BaseCustomAccounting.AddLiquidityParams(1e25, 1e25, 0, 0, DL, LO, HI, bytes32(0)));
        _next(h.lpLockBlocks() + 1);
        _use(idx);
    }
}
