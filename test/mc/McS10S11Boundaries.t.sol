// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {McBase} from "./McBase.sol";

/// @dev GoldPesa-shape attacker: runs one hook or PoolManager operation inside its OWN
///      PoolManager.unlock and never settles. Every op must make the outer unlock revert.
contract McUnlocker is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable pm;
    PoincareHook public immutable hook;

    constructor(IPoolManager pm_, PoincareHook hook_) {
        pm = pm_;
        hook = hook_;
    }

    receive() external payable {}

    function run(uint256 op, uint256 amt) external {
        pm.unlock(abi.encode(op, amt));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm only");
        (uint256 op, uint256 amt) = abi.decode(data, (uint256, uint256));
        PoolKey memory k = hook.poolKey();
        if (op == 0) {
            hook.addLiquidity(
                BaseCustomAccounting.AddLiquidityParams(amt, amt, 0, 0, type(uint256).max, -887220, 887220, bytes32(0))
            );
        } else if (op == 1) {
            hook.removeLiquidity(
                BaseCustomAccounting.RemoveLiquidityParams(amt, 0, 0, type(uint256).max, -887220, 887220, bytes32(0))
            );
        } else if (op == 2) {
            hook.collectProtocolRevenue();
        } else if (op == 3) {
            hook.unlockCallback(""); // not the PoolManager
        } else if (op == 4) {
            // swap and leave the delta unsettled
            pm.swap(k, SwapParams(amt % 2 == 0, -int256(amt % 1e18 + 1), amt % 2 == 0 ? 4295128740 : 1461446703485210103287273052203988822378723970341), "");
        } else if (op == 5) {
            pm.take(k.currency1, address(this), amt % 1e15 + 1); // unsettled take
        } else if (op == 6) {
            pm.burn(address(hook), k.currency1.toId(), amt % 1e15 + 1); // burn the hook's claims
        } else if (op == 7) {
            pm.modifyLiquidity(k, ModifyLiquidityParams(-887220, 887220, int256(amt % 1e18 + 1), bytes32(0)), "");
        } else if (op == 8) {
            pm.transferFrom(address(hook), address(this), k.currency1.toId(), amt % 1e15 + 1);
        } else {
            // forge the hook's liquidity callback with this contract's own sender field
            hook.unlockCallback(
                abi.encode(
                    BaseCustomAccounting.CallbackData(
                        address(this), ModifyLiquidityParams(-887220, 887220, -int256(amt % 1e18 + 1), bytes32(0))
                    )
                )
            );
        }
        return "";
    }
}

/// @title S10 parameter boundaries and S11 access control / v4 callbacks (DESIGN.md §5.4, F4/F3)
contract McS10S11BoundariesTest is McBase {
    using CurrencyLibrary for Currency;

    function setUp() public {
        _mcSetUp();
        _csvHeader("S10", "seed,config,BT,mode,checks,okOps,expectedReverts,pagOverflow");
        _csvHeader("S11", "seed,config,BT,callsAllReverted,unlockOps,adminCalls,callbackCalls,initCalls");
    }

    // ================================================================== S10

    struct S10 {
        uint256 mode;
        uint256 checks;
        uint256 okOps;
        uint256 expRev;
        uint256 pagOverflow;
    }

    function testFuzz_S10_boundaries(uint256 seed) public {
        S10 memory s;
        s.mode = seed % 4;
        if (s.mode == 0) {
            _episode(seed, 0x05); // C1, C3: the pools with a DCA
            _dcaMode(s);
        } else {
            _episode(seed, 0x0f);
            if (s.mode == 1) _liqMode(s);
            else if (s.mode == 2) _swapMode(s);
            else _factoryMode(s);
        }
        _csv(
            "S10",
            string.concat(
                _pre(),
                ",",
                vm.toString(s.mode),
                ",",
                vm.toString(s.checks),
                ",",
                vm.toString(s.okOps),
                ",",
                vm.toString(s.expRev),
                ",",
                vm.toString(s.pagOverflow)
            )
        );
    }

    // ------------------------------------------------------------------ DCA

    function _pick4(uint256 a, uint256 b, uint256 c, uint256 d) internal returns (uint256) {
        uint256 i = _u(0, 3);
        return i == 0 ? a : i == 1 ? b : i == 2 ? c : d;
    }

    function _edgeOrder() internal returns (PoincareDCA.OrderParams memory p) {
        p.zeroForOne = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 rIn = p.zeroForOne ? r0 : r1;
        p.slices = uint32(_u(1, 12));
        p.interval = uint32(_u(60, 900));
        p.amountIn = uint128(rIn * _lu(1, 200) / 1e5 + p.slices);
        p.startTime = _coin(5000) ? 0 : uint64(block.timestamp + _u(0, 600));
        uint64 st = p.startTime == 0 ? uint64(block.timestamp) : p.startTime;
        p.deadline = uint64(st + uint256(p.slices - 1) * p.interval + _u(1, 1800));
        p.maxSpreadBps = uint16(_coin(5000) ? 10_000 : _u(50, 10_000));
        p.pauseOnTrend = _coin(3000);
        p.catchUp = _coin(5000);
        p.maxSlippageBps = uint16(_coin(5000) ? 10_000 : _u(10, 1000));
        p.recipient = _coin(5000) ? address(0) : user;
        uint256 ep = _coin(4000) ? 0 : 1200; // 40% fully valid draws, else each field at an edge w.p. 12%
        if (_coin(ep)) p.amountIn = uint128(_pick4(0, 1, p.slices > 1 ? p.slices - 1 : 0, type(uint128).max));
        if (_coin(ep)) p.slices = uint32(_pick4(0, 1, dca.MAX_SLICES(), uint256(dca.MAX_SLICES()) + 1));
        if (_coin(ep)) p.interval = uint32(_pick4(0, 59, 60, type(uint32).max));
        if (_coin(ep)) p.startTime = uint64(_pick4(block.timestamp - 1, block.timestamp, block.timestamp + 1, type(uint64).max));
        if (_coin(ep)) {
            uint256 s0 = p.startTime == 0 ? block.timestamp : p.startTime;
            uint256 lp = p.slices == 0 ? s0 : s0 + uint256(p.slices - 1) * p.interval;
            uint256 dl = _pick4(lp, lp + 1, 0, type(uint64).max);
            p.deadline = dl > type(uint64).max ? type(uint64).max : uint64(dl);
        }
        if (_coin(ep)) p.maxSpreadBps = uint16(_pick4(0, 10_000, 10_001, type(uint16).max));
        if (_coin(ep)) p.maxSlippageBps = uint16(_pick4(0, 10_000, 10_001, type(uint16).max));
        if (_coin(ep)) p.minPriceWad = _pick4(1, type(uint128).max, uint256(type(uint128).max) + 1, type(uint256).max);
        if (_coin(ep / 2)) p.recipient = address(dca);
    }

    /// @dev Reference model of createOrder (minSlice 0/0, the DCA unpaused, allowance unlimited).
    function _validOrder(PoincareDCA.OrderParams memory p) internal view returns (bool) {
        if (p.recipient == address(dca)) return false;
        uint256 start = p.startTime == 0 ? block.timestamp : p.startTime;
        if (!_validSchedule(p.amountIn, p.slices, p.interval, start, p.deadline, p.maxSpreadBps, p.maxSlippageBps)) {
            return false;
        }
        if (p.minPriceWad > type(uint128).max) return false;
        Currency inC = p.zeroForOne ? key.currency0 : key.currency1;
        return _bal(inC, user) >= p.amountIn;
    }

    function _validSchedule(
        uint256 budget,
        uint256 slices,
        uint256 interval,
        uint256 start,
        uint256 deadline,
        uint256 spr,
        uint256 slip
    ) internal view returns (bool) {
        if (budget == 0 || slices == 0 || slices > dca.MAX_SLICES() || budget < slices) return false;
        if (interval < dca.MIN_INTERVAL() || start < block.timestamp) return false;
        if (spr > 10_000 || slip > 10_000) return false;
        return deadline > start + (slices - 1) * interval;
    }

    function _dcaMode(S10 memory s) internal {
        // a few honest background orders, for pagination and the escrow invariant
        uint256 extra = _u(0, 4);
        for (uint256 i; i < extra; ++i) {
            PoincareDCA.OrderParams memory q = _edgeOrderValid();
            vm.prank(lpA);
            dca.createOrder(q);
        }
        PoincareDCA.OrderParams memory p = _edgeOrder();
        bool want = _validOrder(p);
        vm.prank(user);
        uint256 id;
        bool ok;
        try dca.createOrder(p) returns (uint256 id_) {
            ok = true;
            id = id_;
        } catch {}
        ++s.checks;
        assertEq(ok, want, "S10: createOrder outcome differs from the reference model");
        if (!ok) ++s.expRev;
        _checkEscrow();
        s.pagOverflow += _checkPagination(s);
        if (!ok) return;
        ++s.okOps;
        _walk(s, id);
        _closeOut(s, id);
        _checkEscrow();
        s.pagOverflow += _checkPagination(s);
    }

    function _edgeOrderValid() internal returns (PoincareDCA.OrderParams memory q) {
        q.zeroForOne = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        q.slices = uint32(_u(1, 5));
        q.interval = 60;
        q.amountIn = uint128((q.zeroForOne ? r0 : r1) / 1e5 + q.slices);
        q.deadline = uint64(block.timestamp + uint256(q.slices) * 60 + 600);
        q.maxSpreadBps = 10_000;
        q.maxSlippageBps = 10_000;
    }

    /// @dev Walk the clock across the order's edges: canExecute never reverts; a Ready slice is
    ///      filled by the keeper at >= minOut and >= the limit; a second fill in the slot reverts;
    ///      sometimes an edge edit (reference model) or a stranger's fill (must revert).
    function _walk(S10 memory s, uint256 id) internal {
        PoincareDCA.Order memory o = dca.getOrder(id);
        uint256 steps = _u(3, 12);
        bool edited;
        for (uint256 i; i < steps; ++i) {
            o = dca.getOrder(id);
            if (o.remaining == 0 || o.cancelled) break;
            uint256 t = _nextEdge(o);
            if (t > block.timestamp) {
                uint256 dt = t - block.timestamp;
                vm.roll(block.number + (dt / BT == 0 ? 1 : dt / BT));
                vm.warp(t);
            }
            _resetTrace();
            PoincareDCA.Preview memory pv;
            try dca.canExecute(id) returns (PoincareDCA.Preview memory v) {
                pv = v;
            } catch {
                fail("S10: canExecute reverted");
            }
            ++s.checks;
            if (block.timestamp > o.deadline) {
                assertEq(uint256(pv.status), uint256(PoincareDCA.Status.Expired), "S10: past deadline but not Expired");
            } else if (block.timestamp < o.startTime) {
                assertEq(uint256(pv.status), uint256(PoincareDCA.Status.NotStarted), "S10: before start but not NotStarted");
            }
            if (pv.status == PoincareDCA.Status.Ready) _fill(s, id, pv, edited);
            if (_coin(2000)) {
                vm.prank(atk);
                try dca.executeSlice(id) {
                    fail("S10: a stranger filled a slice");
                } catch {}
            }
            if (!edited && _coin(2500)) edited = _edgeEdit(s, id);
        }
    }

    function _nextEdge(PoincareDCA.Order memory o) internal returns (uint256 t) {
        uint256 k = _u(0, 5);
        uint256 lastSlotAt = o.startTime + uint256(o.slices - 1) * o.interval;
        if (k == 0) t = o.startTime > 0 ? o.startTime - 1 : 0;
        else if (k == 1) t = o.startTime;
        else if (k == 2) t = o.startTime + _u(0, o.slices) * o.interval + _u(0, 2) - 1;
        else if (k == 3) t = lastSlotAt;
        else if (k == 4) t = uint256(o.deadline) + _u(0, 2) - 1;
        else t = block.timestamp + _u(1, o.interval);
        if (t < block.timestamp) t = block.timestamp + _u(0, 3);
    }

    function _fill(S10 memory s, uint256 id, PoincareDCA.Preview memory pv, bool edited) internal {
        PoincareDCA.Order memory o = dca.getOrder(id);
        address rcpt = o.recipient;
        Currency outC = o.zeroForOne ? key.currency1 : key.currency0;
        uint256 b = _bal(outC, rcpt);
        vm.prank(keeper);
        try dca.executeSlice(id) returns (uint256) {}
        catch {
            fail("S10: canExecute said Ready but the keeper's executeSlice reverted");
        }
        _checkDetector();
        uint256 got = _bal(outC, rcpt) - b;
        ++s.okOps;
        assertGe(got, pv.minOut, "I10: fill below minOut");
        if (o.minPriceWad != 0) {
            assertGe(got * 1e18, pv.amountIn * o.minPriceWad, "I10: fill below the limit price");
        }
        vm.prank(keeper);
        try dca.executeSlice(id) {
            fail("I10: two fills in one slot");
        } catch {}
        if (!edited) {
            PoincareDCA.Order memory o2 = dca.getOrder(id);
            uint256 slot = (block.timestamp - o2.startTime) / o2.interval;
            assertLe(o2.filled, slot + 1, "I10: more fills than slots elapsed");
        }
    }

    function _edgeEdit(S10 memory s, uint256 id) internal returns (bool ok) {
        PoincareDCA.Order memory o = dca.getOrder(id);
        PoincareDCA.EditParams memory p;
        p.slices = uint32(_coin(6000) ? _u(1, 8) : _pick4(0, 1, dca.MAX_SLICES(), uint256(dca.MAX_SLICES()) + 1));
        p.interval = uint32(_coin(6000) ? _u(60, 600) : _pick4(0, 59, 60, type(uint32).max));
        p.startTime = _coin(5000) ? 0 : uint64(_pick4(block.timestamp - 1, block.timestamp, block.timestamp + 1, block.timestamp + 120));
        uint256 st = p.startTime == 0 ? block.timestamp : p.startTime;
        uint256 lp = p.slices == 0 ? st : st + uint256(p.slices - 1) * p.interval;
        uint256 dl = _coin(6000) ? lp + _u(1, 900) : _pick4(lp, lp + 1, 0, type(uint64).max);
        p.deadline = dl > type(uint64).max ? type(uint64).max : uint64(dl);
        p.maxSpreadBps = uint16(_coin(7000) ? 10_000 : _pick4(0, 10_000, 10_001, type(uint16).max));
        p.maxSlippageBps = uint16(_coin(7000) ? 10_000 : _pick4(0, 10, 10_001, type(uint16).max));
        p.minPriceWad = _coin(7000) ? 0 : _pick4(1, type(uint128).max, uint256(type(uint128).max) + 1, type(uint256).max);
        p.catchUp = _coin(5000);
        bool want = _validSchedule(o.remaining, p.slices, p.interval, st, p.deadline, p.maxSpreadBps, p.maxSlippageBps)
            && p.minPriceWad <= type(uint128).max;
        vm.prank(user);
        try dca.editOrder(id, p) {
            ok = true;
        } catch {}
        ++s.checks;
        assertEq(ok, want, "S10: editOrder outcome differs from the reference model");
        if (ok) ++s.okOps;
        else ++s.expRev;
        vm.prank(atk);
        try dca.editOrder(id, p) {
            fail("S10: a stranger edited an order");
        } catch {}
    }

    function _closeOut(S10 memory s, uint256 id) internal {
        PoincareDCA.Order memory o = dca.getOrder(id);
        if (o.remaining == 0 || o.cancelled) return;
        Currency inC = o.zeroForOne ? key.currency0 : key.currency1;
        uint256 b = _bal(inC, user);
        if (block.timestamp <= o.deadline) {
            vm.prank(atk);
            try dca.closeExpired(id) {
                fail("S10: closeExpired before the deadline");
            } catch {}
        }
        if (_coin(5000)) {
            vm.prank(atk);
            try dca.cancel(id) {
                fail("S10: a stranger cancelled an order");
            } catch {}
            vm.prank(user);
            dca.cancel(id);
        } else {
            if (block.timestamp <= o.deadline) {
                vm.warp(uint256(o.deadline) + 1);
                vm.roll(block.number + 1);
            }
            vm.prank(atk);
            dca.closeExpired(id);
        }
        ++s.okOps;
        ++s.checks;
        assertEq(_bal(inC, user) - b, o.remaining, "I10: cancel/expiry did not refund the remaining budget to the owner");
    }

    /// @dev I10 escrow: Σ remaining over open orders <= the DCA's balance, per token.
    function _checkEscrow() internal view {
        uint256 n = dca.openOrderCount();
        uint256[] memory ids = dca.openOrders(0, n);
        uint256 need0;
        uint256 need1;
        for (uint256 i; i < ids.length; ++i) {
            PoincareDCA.Order memory o = dca.getOrder(ids[i]);
            if (o.zeroForOne) need0 += o.remaining;
            else need1 += o.remaining;
        }
        assertLe(need0 + _feesOwed(dca, key.currency0), _bal(key.currency0, address(dca)), "I10: open orders exceed the DCA's token0");
        assertLe(need1 + _feesOwed(dca, key.currency1), _bal(key.currency1, address(dca)), "I10: open orders exceed the DCA's token1");
    }

    /// @dev Pages of random size concatenate to the whole list with no duplicates; offsets at or
    ///      past the end return nothing. Returns 1 when an extreme limit made the view revert
    ///      (offset + limit overflows; recorded, see the repro).
    function _checkPagination(S10 memory s) internal returns (uint256 overflowRevert) {
        uint256 n = dca.openOrderCount();
        uint256[] memory all = dca.openOrders(0, n);
        assertEq(all.length, n, "S10: openOrders(0, n) length");
        uint256 lim = _u(1, n + 2);
        uint256 got;
        for (uint256 off; off < n; off += lim) {
            uint256[] memory pg = dca.openOrders(off, lim);
            for (uint256 j; j < pg.length; ++j) {
                assertEq(pg[j], all[got + j], "S10: page content differs from the full list");
                for (uint256 q; q < got + j; ++q) {
                    assertTrue(all[q] != pg[j], "S10: duplicate id across pages");
                }
            }
            got += pg.length;
        }
        assertEq(got, n, "S10: pages do not cover the open list");
        assertEq(dca.openOrders(n, 5).length, 0, "S10: offset == n returned ids");
        assertEq(dca.openOrders(type(uint256).max, type(uint256).max).length, 0, "S10: huge offset returned ids");
        assertEq(dca.openOrders(0, 0).length, 0, "S10: limit 0 returned ids");
        ++s.checks;
        if (n > 1) {
            try dca.openOrders(1, type(uint256).max) returns (uint256[] memory) {}
            catch {
                overflowRevert = 1;
            }
        }
    }

    // ------------------------------------------------------------------ liquidity add/remove model

    struct LM {
        bool ok;
        uint256 a0;
        uint256 a1;
        uint256 sh;
    }

    function _edgeAmt(uint256 r) internal returns (uint256) {
        uint256 k = _u(0, 6);
        if (k == 0) return 0;
        if (k == 1) return _u(1, 2);
        if (k == 2) return type(uint128).max;
        if (k == 3) return uint256(uint128(type(int128).max)) + 1;
        return _lu(1, r * 2 + 1);
    }

    function _addModel(BaseCustomAccounting.AddLiquidityParams memory p, address who)
        internal
        view
        returns (LM memory m)
    {
        if (p.deadline < block.timestamp) return m;
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 sup = hook.totalSupply();
        uint256 opt = FullMath.mulDiv(p.amount0Desired, r1, r0);
        if (opt <= p.amount1Desired) {
            m.a0 = p.amount0Desired;
            m.a1 = opt;
        } else {
            m.a0 = FullMath.mulDiv(p.amount1Desired, r0, r1);
            m.a1 = p.amount1Desired;
        }
        if (m.a0 == 0 || m.a1 == 0) return m;
        uint256 x = FullMath.mulDiv(m.a0, sup, r0);
        uint256 y = FullMath.mulDiv(m.a1, sup, r1);
        m.sh = x < y ? x : y;
        if (m.sh == 0) return m;
        if (m.a0 > uint256(uint128(type(int128).max)) || m.a1 > uint256(uint128(type(int128).max))) return m;
        if (r0 + m.a0 > type(uint128).max || r1 + m.a1 > type(uint128).max) return m;
        uint256 need0 = key.currency0.isAddressZero() ? p.amount0Desired : m.a0;
        if (_bal(key.currency0, who) < need0 || _bal(key.currency1, who) < m.a1) return m;
        if (m.a0 < p.amount0Min || m.a1 < p.amount1Min) return m;
        m.ok = true;
    }

    function _liqMode(S10 memory s) internal {
        uint256 n = _u(2, 8);
        for (uint256 i; i < n; ++i) {
            if (_coin(5000)) _liqAdd(s);
            else _liqRemove(s);
            if (_coin(3000)) _next(_u(1, 12));
        }
    }

    function _liqAdd(S10 memory s) internal {
        (uint256 r0, uint256 r1) = hook.reserves();
        BaseCustomAccounting.AddLiquidityParams memory p;
        p.amount0Desired = _coin(2500) ? _edgeAmt(r0) : r0 * _lu(1, 10_000) / 10_000 + 1;
        p.amount1Desired = _coin(2500) ? _edgeAmt(r1) : FullMath.mulDiv(p.amount0Desired, r1, r0) + _u(0, 2);
        p.deadline = _coin(5000) ? DL : _pick4(block.timestamp - 1, block.timestamp, DL, block.timestamp + 1);
        p.tickLower = LO;
        p.tickUpper = HI;
        LM memory m = _addModel(p, lpA);
        if (_coin(3000)) {
            p.amount0Min = _coin(5000) ? m.a0 : m.a0 + 1;
            p.amount1Min = _coin(5000) ? m.a1 : m.a1 + 1;
            m = _addModel(p, lpA);
        }
        uint256 sh0 = hook.balanceOf(lpA);
        uint256 b0 = _bal(key.currency0, lpA);
        uint256 b1 = _bal(key.currency1, lpA);
        bool ok;
        uint256 v = key.currency0.isAddressZero() ? p.amount0Desired : 0;
        if (v > lpA.balance) v = lpA.balance + 1; // cannot fund: the call itself fails
        vm.prank(lpA);
        try hook.addLiquidity{value: v}(p) {
            ok = true;
        } catch {}
        ++s.checks;
        assertEq(ok, m.ok, "S10: addLiquidity outcome differs from the reference model");
        if (!ok) {
            ++s.expRev;
            return;
        }
        ++s.okOps;
        assertEq(hook.balanceOf(lpA) - sh0, m.sh, "S10: shares minted differ from the model");
        assertEq(b0 - _bal(key.currency0, lpA), m.a0, "S10: token0 paid differs from the model");
        assertEq(b1 - _bal(key.currency1, lpA), m.a1, "S10: token1 paid differs from the model");
        _checkClaims();
    }

    function _liqRemove(S10 memory s) internal {
        uint256 bal = hook.balanceOf(lpA);
        BaseCustomAccounting.RemoveLiquidityParams memory p;
        uint256 k = _u(0, 5);
        p.liquidity = k == 0 ? 0 : k == 1 ? 1 : k == 2 ? bal : k == 3 ? bal + 1 : k == 4 ? type(uint256).max : _u(1, bal + 1);
        p.deadline = _pick4(block.timestamp - 1, block.timestamp, DL, block.timestamp + 1);
        p.tickLower = LO;
        p.tickUpper = HI;
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 sup = hook.totalSupply();
        bool want = p.deadline >= block.timestamp && p.liquidity <= bal && p.liquidity > 0;
        uint256 e0;
        uint256 e1;
        if (want) {
            e0 = FullMath.mulDiv(p.liquidity, r0, sup);
            e1 = FullMath.mulDiv(p.liquidity, r1, sup);
            if (_coin(3000)) {
                p.amount0Min = _coin(5000) ? e0 : e0 + 1;
                p.amount1Min = _coin(5000) ? e1 : e1 + 1;
            }
            want = (e0 > 0 || e1 > 0) && block.number >= hook.lpUnlockBlock(lpA) && e0 >= p.amount0Min
                && e1 >= p.amount1Min;
        }
        uint256 b0 = _bal(key.currency0, lpA);
        uint256 b1 = _bal(key.currency1, lpA);
        bool ok;
        vm.prank(lpA);
        try hook.removeLiquidity(p) {
            ok = true;
        } catch {}
        ++s.checks;
        assertEq(ok, want, "S10: removeLiquidity outcome differs from the reference model");
        if (!ok) {
            ++s.expRev;
            return;
        }
        ++s.okOps;
        assertEq(_bal(key.currency0, lpA) - b0, e0, "S10: token0 out differs from the model");
        assertEq(_bal(key.currency1, lpA) - b1, e1, "S10: token1 out differs from the model");
        _checkClaims();
    }

    // ------------------------------------------------------------------ swap edges

    function _swapMode(S10 memory s) internal {
        uint256 n = _u(3, 10);
        for (uint256 i; i < n; ++i) {
            bool zf1 = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 rOut = zf1 ? r1 : r0;
            uint256 k = _u(0, 5);
            ++s.checks;
            if (k == 0) {
                // exact-out at or above the whole reserve: must revert
                (bool ok,,) = _swap(atk, zf1, false, rOut + _u(0, 1));
                assertFalse(ok, "S10: exact-out >= reserve executed");
                ++s.expRev;
            } else if (k == 1) {
                (bool ok,,) = _swap(atk, zf1, true, _u(1, 2));
                assertTrue(ok, "S10: a 1-2 wei exact-in reverted");
                ++s.okOps;
            } else if (k == 2) {
                // zero amount and an amount whose int256 negation does not fit: must revert
                assertFalse(_rawSwap(zf1, true, 0), "S10: zero-amount swap executed");
                assertFalse(_rawSwap(zf1, true, uint256(type(int256).max) + 1), "S10: 2^255 swap executed");
                s.expRev += 2;
            } else if (k == 3) {
                // int128.max in: above the attacker's balance (1e36), must revert
                (bool ok,,) = _swap(atk, zf1, true, uint256(uint128(type(int128).max)));
                assertFalse(ok, "S10: int128.max exact-in executed");
                ++s.expRev;
            } else {
                (bool ok,,) = _swap(atk, zf1, _coin(5000), _lu(1, rOut / 2));
                if (ok) ++s.okOps;
            }
            if (_coin(3000)) _next(1);
        }
    }

    function _rawSwap(bool zf1, bool exactIn, uint256 amt) internal returns (bool ok) {
        PoolKey memory k = key;
        uint256 v = (zf1 && k.currency0.isAddressZero() && amt <= atk.balance) ? amt : 0;
        vm.prank(atk);
        if (exactIn) {
            try swapRouter.swapExactTokensForTokens{value: v}(amt, 0, zf1, k, "", atk, DL) {
                ok = true;
            } catch {}
        }
        _resetTrace();
    }

    // ------------------------------------------------------------------ factory createPool

    function _factoryMode(S10 memory s) internal {
        uint256 k = _u(0, 4);
        address sender = _coin(5000) ? atk : address(this);
        if (k == 0) {
            // random salt for a newly listed token: succeeds only if the address carries the flags
            MockERC20 t = new MockERC20("N", "N", 18);
            factory.setListed(address(t), true);
            bytes32 salt = bytes32(_r());
            address at = vm.computeCreate2Address(salt, factory.initCodeHash(address(t), CurrencyLibrary.ADDRESS_ZERO), address(factory));
            bool want = uint160(at) & Hooks.ALL_HOOK_MASK == FLAGS;
            bool ok = _create(sender, address(t), CurrencyLibrary.ADDRESS_ZERO, salt);
            assertEq(ok, want, "S10: createPool with a random salt: outcome differs from the flag oracle");
            if (ok) ++s.okOps;
            else ++s.expRev;
        } else if (k == 1) {
            // mined salt, newly listed token: must succeed, one pool per sorted pair
            MockERC20 t = new MockERC20("M", "M", _coin(5000) ? 18 : 6);
            factory.setListed(address(t), true);
            bytes32 salt = _salt(address(t), CurrencyLibrary.ADDRESS_ZERO);
            assertTrue(_create(sender, address(t), CurrencyLibrary.ADDRESS_ZERO, salt), "S10: mined createPool reverted");
            ++s.okOps;
            assertTrue(
                !_create(sender, address(t), CurrencyLibrary.ADDRESS_ZERO, bytes32(uint256(salt) + 1)),
                "S10: second pool for the same pair"
            );
            ++s.expRev;
        } else if (k == 2) {
            // the existing launch pair, whichever side is passed as the token
            bool ok = _create(sender, address(launchToken), CurrencyLibrary.ADDRESS_ZERO, bytes32(_r()));
            assertFalse(ok, "S10: createPool for an existing pair executed");
            ++s.expRev;
        } else if (k == 3) {
            // token == quote, even when the owner allows it as a quote
            MockERC20 t = new MockERC20("Q", "Q", 18);
            factory.setListed(address(t), true);
            factory.setQuote(Currency.wrap(address(t)), true);
            bool ok = _create(sender, address(t), Currency.wrap(address(t)), bytes32(_r()));
            assertFalse(ok, "S10: createPool with token == quote executed");
            ++s.expRev;
        } else {
            // unlisted token or unlisted quote
            MockERC20 t = new MockERC20("U", "U", 18);
            bool ok = _create(sender, address(t), CurrencyLibrary.ADDRESS_ZERO, bytes32(_r()));
            assertFalse(ok, "S10: createPool for an unlisted token executed");
            ok = _create(sender, address(launchToken), Currency.wrap(address(t)), bytes32(_r()));
            assertFalse(ok, "S10: createPool against an unlisted quote executed");
            s.expRev += 2;
        }
        ++s.checks;
        _checkFactoryHoldsNothing();
    }

    function _create(address sender, address t, Currency q, bytes32 salt) internal returns (bool ok) {
        vm.prank(sender);
        try factory.createPool(t, q, salt) returns (PoincareHook h) {
            ok = true;
            assertEq(address(factory.poolOf(t, q)), address(h), "I11: poolOf(token, quote)");
            if (!q.isAddressZero()) assertEq(address(factory.poolOf(Currency.unwrap(q), Currency.wrap(t))), address(h), "I11: poolOf swapped");
            assertEq(h.owner(), address(factory), "I11: the factory must own its hooks");
        } catch {}
    }

    /// @dev I11: the factory holds no ETH, no tokens of its pools and no PoolManager claims.
    function _checkFactoryHoldsNothing() internal view {
        assertEq(address(factory).balance, 0, "I11: factory holds ETH");
        assertEq(launchToken.balanceOf(address(factory)), 0, "I11: factory holds tokens");
        assertEq(poolManager.balanceOf(address(factory), 0), 0, "I11: factory holds ETH claims");
        assertEq(
            poolManager.balanceOf(address(factory), uint256(uint160(address(launchToken)))),
            0,
            "I11: factory holds token claims"
        );
    }

    // ================================================================== S11

    struct S11 {
        uint256 unlockOps;
        uint256 admin;
        uint256 callbacks;
        uint256 inits;
        address stranger;
    }

    function testFuzz_S11_accessControl(uint256 seed, bytes calldata junk) public {
        _episode(seed, 0x0f);
        S11 memory s;
        s.stranger = address(uint160(_u(1, type(uint160).max)));
        if (
            s.stranger == address(this) || s.stranger == guardianAddr || s.stranger == address(poolManager)
                || s.stranger == address(factory) || s.stranger.code.length > 0
        ) s.stranger = atk;
        bytes32 h0 = _stateHash();
        _directCallbacks(s, junk);
        _unlockOps(s);
        _inits(s);
        _strangerAdmin(s);
        _guardianLimits(s);
        _ownerOnlyViaFactory(s);
        assertEq(_stateHash(), h0, "S11: a reverted-only sequence changed protected state");
        _checkFactoryHoldsNothing();
        _csv(
            "S11",
            string.concat(
                _pre(),
                ",1,",
                vm.toString(s.unlockOps),
                ",",
                vm.toString(s.admin),
                ",",
                vm.toString(s.callbacks),
                ",",
                vm.toString(s.inits)
            )
        );
    }

    /// @dev Everything the S11 calls could touch: reserves, claims, supply, owners, guardians,
    ///      shares, recipients and pause flags of every env, plus the DCA and factory admin state.
    function _stateHash() internal view returns (bytes32 h) {
        for (uint256 i; i < envs.length; ++i) {
            h = keccak256(abi.encode(h, _hookState(envs[i].hook), _hookAdmin(envs[i].hook)));
            PoincareDCA d = envs[i].dca;
            if (address(d) != address(0)) {
                h = keccak256(abi.encode(h, d.owner(), d.pendingOwner(), d.paused(), d.isKeeper(atk), d.isKeeper(s_())));
            }
        }
        h = keccak256(
            abi.encode(
                h,
                factory.owner(),
                factory.pendingOwner(),
                factory.guardian(),
                factory.protocolRecipient(),
                factory.spreadShareBps(),
                factory.feeShareBps()
            )
        );
    }

    function _hookState(PoincareHook x) internal view returns (bytes32) {
        (uint256 r0, uint256 r1) = x.reserves();
        (uint256 c0, uint256 c1) = x.claimReserves();
        return keccak256(abi.encode(r0, r1, c0, c1, x.totalSupply()));
    }

    function _hookAdmin(PoincareHook x) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                x.owner(),
                x.pendingOwner(),
                x.guardian(),
                x.protocolRecipient(),
                x.protocolSpreadShareBps(),
                x.protocolFeeShareBps(),
                x.paused()
            )
        );
    }

    function s_() internal view returns (address) {
        return keeper;
    }

    function _expectRevert(address from, address target, bytes memory data, string memory what) internal {
        vm.prank(from);
        (bool ok,) = target.call(data);
        assertFalse(ok, string.concat("S11: ", what, " succeeded"));
    }

    function _directCallbacks(S11 memory s, bytes calldata junk) internal {
        address[2] memory callers = [s.stranger, address(new McUnlocker(poolManager, hook))];
        PoolKey memory k = key;
        SwapParams memory sp = SwapParams(_coin(5000), -int256(_u(1, 1e18)), 4295128740);
        ModifyLiquidityParams memory mp = ModifyLiquidityParams(LO, HI, int256(_u(1, 1e18)), bytes32(_r()));
        bytes[8] memory calls = [
            abi.encodeWithSelector(IHooks.beforeInitialize.selector, callers[0], k, uint160(2 ** 96)),
            abi.encodeWithSelector(IHooks.beforeAddLiquidity.selector, callers[0], k, mp, junk),
            abi.encodeWithSelector(IHooks.beforeRemoveLiquidity.selector, callers[0], k, mp, junk),
            abi.encodeWithSelector(IHooks.beforeSwap.selector, callers[0], k, sp, junk),
            abi.encodeWithSignature("unlockCallback(bytes)", bytes("")),
            abi.encodeWithSignature("unlockCallback(bytes)", junk),
            abi.encodeWithSignature(
                "unlockCallback(bytes)",
                abi.encode(BaseCustomAccounting.CallbackData(callers[0], ModifyLiquidityParams(LO, HI, -int256(_u(1, 1e18)), bytes32(0))))
            ),
            bytes.concat(IHooks.beforeSwap.selector, junk)
        ];
        for (uint256 c; c < 2; ++c) {
            for (uint256 i; i < calls.length; ++i) {
                _expectRevert(callers[c], address(hook), calls[i], "direct hook callback");
                ++s.callbacks;
            }
        }
    }

    function _unlockOps(S11 memory s) internal {
        McUnlocker u = new McUnlocker(poolManager, hook);
        uint256 n = _u(3, 10);
        for (uint256 i; i < n; ++i) {
            uint256 op = _u(0, 9);
            uint256 amt = _u(1, 1e30);
            try u.run(op, amt) {
                fail(string.concat("S11: attacker unlock op ", vm.toString(op), " succeeded"));
            } catch {}
            ++s.unlockOps;
        }
    }

    function _inits(S11 memory s) internal {
        PoolKey memory k = key;
        // the bound key again, by a stranger and by the initializer
        _expectRevert(s.stranger, address(poolManager), abi.encodeCall(IPoolManager.initialize, (k, uint160(2 ** 96))), "re-initialize");
        _expectRevert(address(this), address(poolManager), abi.encodeCall(IPoolManager.initialize, (k, uint160(2 ** 96))), "re-initialize by initializer");
        // another key naming this hook (other fee/tick spacing/currencies)
        PoolKey memory k2 = k;
        k2.tickSpacing = int24(int256(_u(1, 200)));
        if (k2.tickSpacing == k.tickSpacing) k2.tickSpacing += 1;
        _expectRevert(s.stranger, address(poolManager), abi.encodeCall(IPoolManager.initialize, (k2, uint160(2 ** 96))), "second key init (stranger)");
        _expectRevert(address(this), address(poolManager), abi.encodeCall(IPoolManager.initialize, (k2, uint160(2 ** 96))), "second key init (initializer)");
        s.inits += 4;
    }

    function _strangerAdmin(S11 memory s) internal {
        address x = s.stranger;
        uint16 a = uint16(_u(0, 2500));
        uint16 b = uint16(_u(0, 2500));
        address r = address(uint160(_r()));
        PoincareHook h = hook;
        bytes[9] memory hc = [
            abi.encodeCall(PoincareHook.setProtocolShares, (a, b)),
            abi.encodeCall(PoincareHook.setProtocolRecipient, (x)),
            abi.encodeCall(PoincareHook.setGuardian, (x)),
            abi.encodeCall(PoincareHook.setPaused, (true)),
            abi.encodeCall(PoincareHook.setPaused, (false)),
            abi.encodeWithSignature("transferOwnership(address)", x),
            abi.encodeWithSignature("acceptOwnership()"),
            abi.encodeWithSignature("renounceOwnership()"),
            abi.encodeWithSignature("setProtocolShares(uint16,uint16)", a, b)
        ];
        for (uint256 i; i < hc.length; ++i) {
            _expectRevert(x, address(h), hc[i], "stranger hook admin call");
            ++s.admin;
        }
        // renounce is disabled even for the owner
        _expectRevert(h.owner(), address(h), abi.encodeWithSignature("renounceOwnership()"), "owner renounce (hook)");
        PoincareHook[] memory hs = new PoincareHook[](1);
        hs[0] = envs[1].hook;
        bytes[9] memory fc = [
            abi.encodeCall(PoincareLaunchFactory.setListed, (r, true)),
            abi.encodeCall(PoincareLaunchFactory.setPaused, (envs[1].hook, true)),
            abi.encodeCall(PoincareLaunchFactory.setPaused, (envs[1].hook, false)),
            abi.encodeCall(PoincareLaunchFactory.setQuote, (Currency.wrap(r), true)),
            abi.encodeCall(PoincareLaunchFactory.setGuardian, (x)),
            abi.encodeCall(PoincareLaunchFactory.setDefaultRevenue, (x, a, b)),
            abi.encodeCall(PoincareLaunchFactory.setRevenue, (hs, x, a, b)),
            abi.encodeWithSignature("transferOwnership(address)", x),
            abi.encodeWithSignature("acceptOwnership()")
        ];
        for (uint256 i; i < fc.length; ++i) {
            _expectRevert(x, address(factory), fc[i], "stranger factory admin call");
            ++s.admin;
        }
        _expectRevert(address(this), address(factory), abi.encodeWithSignature("renounceOwnership()"), "owner renounce (factory)");
        PoincareDCA d = envs[0].dca;
        bytes[6] memory dc = [
            abi.encodeCall(PoincareDCA.setKeeper, (x, true)),
            abi.encodeCall(PoincareDCA.setKeeper, (keeper, false)),
            abi.encodeCall(PoincareDCA.setPaused, (true)),
            abi.encodeWithSignature("transferOwnership(address)", x),
            abi.encodeWithSignature("acceptOwnership()"),
            abi.encodeWithSignature("renounceOwnership()")
        ];
        for (uint256 i; i < dc.length; ++i) {
            _expectRevert(x, address(d), dc[i], "stranger DCA admin call");
            ++s.admin;
        }
        s.admin += 3;
        _orderControls(s, d);
    }

    /// @dev Order controls by a non-owner (and a non-keeper fill) must revert.
    function _orderControls(S11 memory s, PoincareDCA d) internal {
        PoincareDCA.OrderParams memory q;
        q.zeroForOne = _coin(5000);
        q.slices = 2;
        q.interval = 60;
        q.amountIn = 1e6;
        q.deadline = uint64(block.timestamp + 600);
        q.maxSpreadBps = 10_000;
        q.maxSlippageBps = 10_000;
        vm.prank(user);
        uint256 id = d.createOrder(q);
        PoincareDCA.EditParams memory ep = PoincareDCA.EditParams(2, 60, 0, uint64(block.timestamp + 900), 10_000, false, false, 10_000, 0);
        address x = s.stranger;
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.cancel, (id)), "stranger cancel");
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.pause, (id)), "stranger pause order");
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.resume, (id)), "stranger resume order");
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.editOrder, (id, ep)), "stranger edit");
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.executeSlice, (id)), "stranger fill");
        _expectRevert(x, address(d), abi.encodeCall(PoincareDCA.closeExpired, (id)), "early closeExpired");
        s.admin += 6;
        vm.prank(user);
        d.cancel(id); // restore: the escrow returns to the owner
    }

    function _guardianLimits(S11 memory s) internal {
        address g = guardianAddr;
        PoincareHook h = hook;
        // the guardian may pause but never unpause, change shares, recipient or guardian
        bool wasPaused = h.paused();
        vm.prank(g);
        if (cfg == 1) factory.setPaused(h, true); // launch hooks: the factory guardian pauses
        else h.setPaused(true);
        assertTrue(h.paused(), "S11: the guardian could not pause");
        _expectRevert(g, address(h), abi.encodeCall(PoincareHook.setPaused, (false)), "guardian unpause (hook)");
        _expectRevert(g, address(h), abi.encodeCall(PoincareHook.setProtocolShares, (2500, 2500)), "guardian setProtocolShares");
        _expectRevert(g, address(h), abi.encodeCall(PoincareHook.setProtocolRecipient, (g)), "guardian setProtocolRecipient");
        _expectRevert(g, address(h), abi.encodeCall(PoincareHook.setGuardian, (g)), "guardian setGuardian");
        if (cfg == 1) {
            _expectRevert(g, address(factory), abi.encodeCall(PoincareLaunchFactory.setPaused, (h, false)), "guardian unpause (factory)");
            _expectRevert(g, address(factory), abi.encodeCall(PoincareLaunchFactory.setDefaultRevenue, (g, 2500, 2500)), "guardian setDefaultRevenue");
        }
        s.admin += cfg == 1 ? 6 : 4;
        // owner restores (the launch hook is owned by the factory)
        if (!wasPaused) {
            if (cfg == 1) factory.setPaused(h, false);
            else h.setPaused(false);
        }
    }

    /// @dev Launch hooks are owned by the factory: the factory's own owner calling the hook
    ///      directly must revert too.
    function _ownerOnlyViaFactory(S11 memory s) internal {
        PoincareHook lh = envs[1].hook;
        _expectRevert(address(this), address(lh), abi.encodeCall(PoincareHook.setProtocolShares, (2500, 2500)), "factory owner direct hook call");
        _expectRevert(address(this), address(lh), abi.encodeCall(PoincareHook.setPaused, (false)), "factory owner direct unpause");
        s.admin += 2;
    }
}
