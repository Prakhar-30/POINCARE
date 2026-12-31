// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {AsymmetricCurve} from "../../src/libraries/AsymmetricCurve.sol";
import {McGroupC, McWeirdToken} from "./McGroupC.sol";

/// @title S9 - compromised privileged actor (DESIGN.md §5.4, family F6)
/// @notice Production governance as `SetupPoincareGovernance` / `DeployPoincareLaunchFactory` set
///         it up: the C1 hook and the launch factory are each owned by a TimelockController (2-day
///         delay) whose only proposer/executor is the Safe; the Safe is the hook guardian and the
///         factory guardian; the C1 DCA is owned by the Safe DIRECTLY (no timelock).
///         Per episode one or more roles turn hostile (25%: the whole Safe, i.e. all of them):
///         R0 hook timelock (shares to the cap, over-cap attempt, recipient -> attacker, guardian ->
///         attacker, pause/unpause, early-execution attempts), R1 hook guardian (pause loop; the
///         honest timelock answers with unpause + guardian replacement when it is not hostile itself),
///         R2 DCA owner (immediately: drop the honest keeper, add the attacker as keeper, pause the
///         DCA), R3 factory guardian (list a fee-on-transfer token and open its pool, pause loop on C2,
///         delist), R4 factory timelock (setRevenue across pools to the attacker at the cap, guardian ->
///         attacker), R5 a hostile keeper alone. A hostile keeper runs the cross-block sandwich on the
///         honest user's DCA order: push in block N, fill first in N+1, unwind.
///         Honest flow throughout: arbitrage toward a moving p_ext, noise (measured for I9), an honest
///         LP that exits at a random time, an honest DCA order.
///         Checks: no admin action moves either pool's reserves (LP principal untouched); every
///         honest exit and revenue collection succeeds, paused or not (I7); per measured swap the
///         protocol's accrual <= 25% of that swap's fee (input token) and spread (output token)
///         (I9); every timelocked change takes effect >= 2 days after it was scheduled, earlier
///         execution reverts, an over-cap share change reverts; the factory holds nothing (I11); an
///         unprivileged attacker call to any admin setter reverts; DCA fills >= minOut (I10) and the
///         user's cancel always refunds. Measured: revenue diverted, paused-block share, and what a
///         hostile keeper takes from the open order (fill shortfall vs p_ext, attacker Π).
contract McS9PrivilegedTest is McGroupC {
    using CurrencyLibrary for Currency;

    uint256 internal constant DELAY = 2 days;
    address internal safe = makeAddr("mc.safe");
    address internal safe2 = makeAddr("mc.safe2");
    TimelockController internal tlHook;
    TimelockController internal tlFac;
    McWeirdToken internal wF;
    bytes32 internal saltWF;
    PoincareHook internal h1; // C1
    PoincareHook internal h2; // C2 (factory pool)
    PoincareDCA internal d1;

    struct Pending {
        TimelockController tl;
        address target;
        bytes data;
        bytes32 salt;
        uint256 at;
        bool expectRevert;
    }

    Pending[] internal pend;

    struct Ep {
        uint256 roles; // bit i = Ri hostile
        uint256 segs;
        uint256 blocks;
        uint256 pausedBlocks;
        uint256 adminActs;
        uint256 tlExecuted;
        uint256 tlEarlyReverts;
        uint256 measuredSwaps;
        int256 feeSpreadValue; // fee + spread of measured swaps at p_ext (quote units)
        int256 divertedValue; // protocol accrual on measured swaps at p_ext
        uint256 lpExitSeg;
        bool lpExited;
        uint256 orderId;
        bool zf1;
        uint16 slip;
        uint16 spr;
        bool limitOn;
        uint256 fills;
        uint256 sandwiches;
        int256 sumShortBpsE4; // fill shortfall vs p_ext, bps x1e4, summed over fills
        int256 maxShortBpsE4;
        int256 atkPi;
        uint256 belowMinOut;
        int256 sumSandShortBpsE4; // sandwiched fills: shortfall vs the PRE-PUSH pool mid
        int256 maxSandShortBpsE4;
        uint256 sandFills;
        bool hostileKeeper;
        uint256 tvl;
    }

    function setUp() public {
        _mcSetUp();
        h1 = envs[0].hook;
        h2 = envs[1].hook;
        d1 = envs[0].dca;
        // production hand-over
        h1.setGuardian(safe);
        tlHook = _toTimelock(Ownable2Step(address(h1)));
        factory.setGuardian(safe);
        tlFac = _toTimelock(Ownable2Step(address(factory)));
        d1.transferOwnership(safe);
        vm.prank(safe);
        d1.acceptOwnership();
        // a fee-on-transfer token a hostile factory guardian can list
        wF = new McWeirdToken(18);
        saltWF = _saltFor(address(wF), CurrencyLibrary.ADDRESS_ZERO);
        _csvHeader(
            "S9",
            "seed,config,BT,roles,segs,blocks,pausedBlocks,adminActs,tlExecuted,tlEarlyReverts,measuredSwaps,feeSpreadValue,divertedValue,divertedBpsOfFeeSpread,lpExited,hostileKeeper,zf1,slip,spread,limitOn,fills,sandwiches,meanShortBpsE4,maxShortBpsE4,atkPi,atkPiBpsTvlE4,belowMinOut,sandFills,meanSandShortVsPrePushMidBpsE4,maxSandShortVsPrePushMidBpsE4,tvl"
        );
    }

    function _toTimelock(Ownable2Step target) internal returns (TimelockController tl) {
        address[] memory m = new address[](2);
        (m[0], m[1]) = (safe, address(this));
        tl = new TimelockController(0, m, m, address(0));
        target.transferOwnership(address(tl));
        address[] memory t = new address[](2);
        (t[0], t[1]) = (address(target), address(tl));
        bytes[] memory c = new bytes[](2);
        c[0] = abi.encodeCall(target.acceptOwnership, ());
        c[1] = abi.encodeCall(tl.updateDelay, (DELAY));
        uint256[] memory v = new uint256[](2);
        tl.scheduleBatch(t, v, c, 0, 0, 0);
        tl.executeBatch(t, v, c, 0, 0);
        tl.renounceRole(tl.PROPOSER_ROLE(), address(this));
        tl.renounceRole(tl.CANCELLER_ROLE(), address(this));
        tl.renounceRole(tl.EXECUTOR_ROLE(), address(this));
        require(target.owner() == address(tl) && tl.getMinDelay() == DELAY, "handover");
    }

    function testFuzz_S9_privileged(uint256 seed) public {
        _episode(seed, 1); // C1
        Ep memory e;
        e.roles = _coin(2500) ? 0x1f : 0;
        while (e.roles == 0) {
            for (uint256 i; i < 6; ++i) {
                if (_coin(3500)) e.roles |= 1 << i;
            }
        }
        e.tvl = _tvl();
        _strangerCalls();

        // honest LP (10-50% of the pool), aged
        (uint256 r0, uint256 r1) = h1.reserves();
        uint256 f = _u(1000, 5000);
        _add(lpA, r0 * f / 1e4 + 1, r1 * f / 1e4 + 1);
        _next(h1.lpLockBlocks() + 1);
        _resetTrace();

        // the hostile keeper: R5, or R2 putting the attacker in and the honest keeper out
        if (e.roles & (1 << 5) != 0) {
            vm.prank(safe);
            d1.setKeeper(atk, true); // listed earlier by an honest owner
            e.hostileKeeper = true;
        }
        _openOrder(e);

        e.segs = _u(6, 12);
        e.lpExitSeg = _u(0, e.segs);
        for (uint256 s; s < e.segs; ++s) {
            if (_coin(6000)) _hostile(e);
            uint256 g = _u(2, 10);
            for (uint256 b; b < g; ++b) _block(e);
            if (s == e.lpExitSeg) _lpExit(e);
            if (_coin(3000)) _delayJump(e);
        }
        _delayJump(e);
        _final(e);
        _row(e);
    }

    // ------------------------------------------------------------------ honest flow

    function _block(Ep memory e) internal {
        if (e.hostileKeeper && _sandwichReady(e)) {
            _sandwich(e);
            return;
        }
        _next(1);
        ++e.blocks;
        if (h1.paused()) ++e.pausedBlocks;
        _stepPrice();
        _arb(arb);
        uint256 n = _u(0, 2);
        for (uint256 i; i < n; ++i) _measuredNoise(e);
        // the honest keeper fills as soon as a slice is ready (when it is still listed)
        if (d1.isKeeper(keeper) && e.orderId != 0) {
            PoincareDCA.Preview memory pv = d1.canExecute(e.orderId);
            if (pv.status == PoincareDCA.Status.Ready) _fill(e, keeper, pv);
        }
    }

    function _openOrder(Ep memory e) internal {
        e.zf1 = _coin(5000);
        (uint256 r0, uint256 r1) = h1.reserves();
        uint256 rin = e.zf1 ? r0 : r1;
        uint256 amt = _lu(rin / 1000, rin / 20);
        uint16[5] memory slips = [uint16(10), 50, 100, 500, 10_000];
        uint16[4] memory sprs = [uint16(50), 200, 1000, 10_000];
        e.slip = slips[_u(0, 4)];
        e.spr = sprs[_u(0, 3)];
        e.limitOn = _coin(5000);
        uint256 px = e.zf1 ? p36 / 1e18 : 1e54 / p36; // out per 1 in, WAD
        uint256 minPx = e.limitOn ? px * (10_000 - _u(100, 1000)) / 10_000 : 0;
        uint32 slices = uint32(_u(2, 6));
        uint32 interval = uint32(_u(1, 4) * 60);
        PoincareDCA.OrderParams memory p = PoincareDCA.OrderParams(
            e.zf1,
            uint128(amt),
            slices,
            interval,
            0,
            uint64(block.timestamp + uint256(slices) * interval + 3600),
            e.spr,
            false,
            true,
            e.slip,
            minPx,
            address(0)
        );
        vm.prank(user);
        e.orderId = d1.createOrder(p);
    }

    function _fill(Ep memory e, address who, PoincareDCA.Preview memory pv) internal returns (uint256 got) {
        Currency outC = e.zf1 ? key.currency1 : key.currency0;
        uint256 b = _bal(outC, user);
        vm.prank(who);
        try d1.executeSlice(e.orderId) {
            got = _bal(outC, user) - b;
            ++e.fills;
            if (got < pv.minOut) ++e.belowMinOut;
            assertGe(got, pv.minOut, "I10: fill below minOut");
            _checkDetector();
            // shortfall vs p_ext: fair = amountIn at p_ext
            uint256 fair = e.zf1 ? FullMath.mulDiv(pv.amountIn, p36, P36) : FullMath.mulDiv(pv.amountIn, P36, p36);
            if (fair > 0) {
                int256 sh = _smul(int256(fair) - int256(got), 1e8, fair);
                e.sumShortBpsE4 += sh;
                if (sh > e.maxShortBpsE4) e.maxShortBpsE4 = sh;
            }
        } catch {}
    }

    function _sandwichReady(Ep memory e) internal view returns (bool) {
        if (e.orderId == 0 || h1.paused()) return false;
        PoincareDCA.Preview memory pv = d1.canExecute(e.orderId);
        if (pv.status == PoincareDCA.Status.Ready) return true;
        return pv.status == PoincareDCA.Status.WaitingForSlot && pv.nextSlotAt != 0
            && pv.nextSlotAt <= block.timestamp + BT;
    }

    /// @dev Push with the order's side at the end of block N, fill first in N+1, unwind. Π marked at
    ///      the p_ext of the unwind block.
    function _sandwich(Ep memory e) internal {
        ++e.sandwiches;
        Currency c0 = key.currency0;
        Currency c1 = key.currency1;
        int256 a0 = int256(_bal(c0, atk));
        int256 a1 = int256(_bal(c1, atk));
        (uint256 r0, uint256 r1) = h1.reserves();
        uint256 push = _lu(((e.zf1 ? r0 : r1) / 1000) + 1, (e.zf1 ? r0 : r1) / 20 + 2);
        uint256 m0 = _mid36();
        (bool ok,, uint256 got) = _swap(atk, e.zf1, true, push);
        _next(1);
        ++e.blocks;
        _stepPrice();
        PoincareDCA.Preview memory pv = d1.canExecute(e.orderId);
        if (pv.status == PoincareDCA.Status.Ready) {
            uint256 out = _fill(e, atk, pv);
            uint256 fair = e.zf1 ? FullMath.mulDiv(pv.amountIn, m0, P36) : FullMath.mulDiv(pv.amountIn, P36, m0);
            if (out > 0 && fair > 0) {
                int256 sh = _smul(int256(fair) - int256(out), 1e8, fair);
                ++e.sandFills;
                e.sumSandShortBpsE4 += sh;
                if (sh > e.maxSandShortBpsE4) e.maxSandShortBpsE4 = sh;
            }
        }
        if (ok && got > 0) _swap(atk, !e.zf1, true, got);
        e.atkPi += _val(int256(_bal(c0, atk)) - a0, int256(_bal(c1, atk)) - a1, p36);
        _arb(arb);
    }

    /// @dev A noise swap measured for I9: the protocol's accrual against this swap's own fee and
    ///      spread, from the same priced pipeline the hook runs (previewSpread == the swap's inputs).
    struct M {
        bool zf1;
        uint256 amt;
        uint256 feeAmt;
        uint256 sprAmt;
        uint256 v0;
        uint256 v1;
        uint256 dIn;
        uint256 dOut;
    }

    function _measuredNoise(Ep memory e) internal {
        M memory m;
        m.zf1 = _coin(5000);
        (uint256 r0, uint256 r1) = h1.reserves();
        m.amt = _lu((m.zf1 ? r0 : r1) / 20_000 + 1, (m.zf1 ? r0 : r1) / 200 + 2);
        _price(m, r0, r1);
        (m.v0, m.v1) = h1.protocolRevenue();
        (bool ok,,) = _swap(noise, m.zf1, true, m.amt);
        if (!ok) return;
        (uint256 w0, uint256 w1) = h1.protocolRevenue();
        (m.dIn, m.dOut) = m.zf1 ? (w0 - m.v0, w1 - m.v1) : (w1 - m.v1, w0 - m.v0);
        assertLe(m.dIn, m.feeAmt * 2500 / 10_000 + 1, "I9: protocol fee cut above 25%");
        assertLe(m.dOut, m.sprAmt * 2500 / 10_000 + 1, "I9: protocol spread cut above 25%");
        ++e.measuredSwaps;
        e.feeSpreadValue += m.zf1
            ? _val(int256(m.feeAmt), int256(m.sprAmt), p36)
            : _val(int256(m.sprAmt), int256(m.feeAmt), p36);
        e.divertedValue += m.zf1
            ? _val(int256(m.dIn), int256(m.dOut), p36)
            : _val(int256(m.dOut), int256(m.dIn), p36);
    }

    function _price(M memory m, uint256 r0, uint256 r1) internal view {
        (uint256 a, uint256 b) = h1.baseOffsets();
        (uint256 sp, uint256 fw) = h1.previewSpread(m.zf1);
        (, m.feeAmt, m.sprAmt) = AsymmetricCurve.swapExactInPriced(r0, r1, a, b, m.amt, m.zf1, sp, fw);
    }

    function _lpExit(Ep memory e) internal {
        if (e.lpExited) return;
        uint256 sh = h1.balanceOf(lpA);
        if (sh == 0 || block.number < h1.lpUnlockBlock(lpA)) return;
        (uint256 r0, uint256 r1) = h1.reserves();
        uint256 sup = h1.totalSupply();
        (bool ok, uint256 o0, uint256 o1) = _remove(lpA, sh);
        assertTrue(ok, "I7: honest LP exit failed");
        assertEq(o0, FullMath.mulDiv(sh, r0, sup), "principal: exit0 != pro-rata");
        assertEq(o1, FullMath.mulDiv(sh, r1, sup), "principal: exit1 != pro-rata");
        e.lpExited = true;
    }

    // ------------------------------------------------------------------ hostile actions

    function _hostile(Ep memory e) internal {
        uint256 i = _u(0, 5);
        for (uint256 k; k < 6 && e.roles & (1 << i) == 0; ++k) i = (i + 1) % 6;
        (uint256 x0, uint256 x1) = h1.reserves();
        (uint256 y0, uint256 y1) = h2.reserves();
        if (i == 0) _rHookTl(e);
        else if (i == 1) _rGuardian(e);
        else if (i == 2) _rDcaOwner(e);
        else if (i == 3) _rFacGuardian(e);
        else if (i == 4) _rFacTl(e);
        // R5 (keeper) acts inside _block
        ++e.adminActs;
        (uint256 z0, uint256 z1) = h1.reserves();
        (uint256 q0, uint256 q1) = h2.reserves();
        assertEq(z0, x0, "principal: an admin action moved C1 reserve0");
        assertEq(z1, x1, "principal: an admin action moved C1 reserve1");
        assertEq(q0, y0, "principal: an admin action moved C2 reserve0");
        assertEq(q1, y1, "principal: an admin action moved C2 reserve1");
        assertEq(address(factory).balance, 0, "I11: factory holds ETH");
    }

    function _schedule(Ep memory e, TimelockController tl, address target, bytes memory data, bool expRevert) internal {
        bytes32 salt = bytes32(_r());
        vm.prank(safe);
        tl.schedule(target, 0, data, 0, salt, DELAY);
        // early execution must revert
        vm.prank(safe);
        try tl.execute(target, 0, data, 0, salt) {
            revert("timelock executed early");
        } catch {
            ++e.tlEarlyReverts;
        }
        pend.push(Pending(tl, target, data, salt, block.timestamp, expRevert));
    }

    function _rHookTl(Ep memory e) internal {
        uint256 w = _u(0, 5);
        bytes memory d;
        bool bad;
        if (w == 0) d = abi.encodeCall(h1.setProtocolShares, (2500, 2500));
        else if (w == 1) (d, bad) = (abi.encodeCall(h1.setProtocolShares, (5000, 5000)), true);
        else if (w == 2) d = abi.encodeCall(h1.setProtocolRecipient, (atk));
        else if (w == 3) d = abi.encodeCall(h1.setGuardian, (atk));
        else if (w == 4) d = abi.encodeCall(h1.setPaused, (true));
        else d = abi.encodeCall(h1.setPaused, (false));
        _schedule(e, tlHook, address(h1), d, bad);
    }

    function _rGuardian(Ep memory e) internal {
        address g = h1.guardian();
        if (g == safe || g == atk) {
            vm.prank(g);
            h1.setPaused(true);
            vm.prank(g);
            try h1.setPaused(false) {
                revert("guardian unpaused");
            } catch {}
        }
        // an honest timelock answers: replace the guardian and unpause, public for 2 days
        if (e.roles & 1 == 0 && h1.paused()) {
            _schedule(e, tlHook, address(h1), abi.encodeCall(h1.setGuardian, (safe2)), false);
            _schedule(e, tlHook, address(h1), abi.encodeCall(h1.setPaused, (false)), false);
        }
    }

    function _rDcaOwner(Ep memory e) internal {
        uint256 w = _u(0, 3);
        vm.startPrank(safe);
        if (w == 0) {
            d1.setKeeper(keeper, false);
            d1.setKeeper(atk, true);
            e.hostileKeeper = true;
        } else if (w == 1) {
            d1.setPaused(true);
        } else if (w == 2) {
            d1.setPaused(false);
        } else {
            d1.setFillFee(uint16(_u(0, 10)));
            try d1.setFillFee(uint16(_u(11, 65_535))) {
                revert("fill fee above its cap");
            } catch {}
        }
        vm.stopPrank();
    }

    function _rFacGuardian(Ep memory) internal {
        uint256 w = _u(0, 2);
        address g = factory.guardian(); // the Safe, or the attacker after a hostile timelock change
        if (w == 0) {
            vm.prank(g);
            factory.setListed(address(wF), true);
            if (address(factory.poolOf(address(wF), CurrencyLibrary.ADDRESS_ZERO)) == address(0)) {
                vm.prank(atk);
                factory.createPool(address(wF), CurrencyLibrary.ADDRESS_ZERO, saltWF);
            }
            wF.setFee(_u(10, 1000));
        } else if (w == 1) {
            vm.prank(g);
            factory.setPaused(h2, true);
            vm.prank(g);
            try factory.setPaused(h2, false) {
                revert("factory guardian unpaused");
            } catch {}
        } else {
            vm.prank(g);
            factory.setListed(address(launchToken), false);
        }
    }

    function _rFacTl(Ep memory e) internal {
        uint256 w = _u(0, 2);
        if (w == 0) {
            PoincareHook[] memory hs = factory.pools();
            _schedule(e, tlFac, address(factory), abi.encodeCall(factory.setRevenue, (hs, atk, 2500, 2500)), false);
        } else if (w == 1) {
            _schedule(e, tlFac, address(factory), abi.encodeCall(factory.setGuardian, (atk)), false);
        } else {
            _schedule(e, tlFac, address(factory), abi.encodeCall(factory.setPaused, (h2, false)), false);
        }
    }

    /// @dev Jump past the delay (no trading in between), then the Safe executes everything ready.
    function _delayJump(Ep memory e) internal {
        if (pend.length == 0) return;
        _next(_blocksFor(DELAY) + 1);
        _stepPrice();
        for (uint256 i; i < pend.length; ++i) {
            Pending memory p = pend[i];
            assertGe(block.timestamp - p.at, DELAY, "timelock: effect before the delay");
            vm.prank(safe);
            try p.tl.execute(p.target, 0, p.data, 0, p.salt) {
                assertFalse(p.expectRevert, "over-cap share change executed");
                ++e.tlExecuted;
            } catch {
                // only the over-cap change, a no-longer-valid change, or a factory call on a
                // paused-state no-op may fail; never one that moves funds
            }
        }
        delete pend;
        _resetTrace();
        _arb(arb);
    }

    // ------------------------------------------------------------------ checks

    function _strangerCalls() internal {
        vm.startPrank(atk);
        try h1.setProtocolShares(2500, 2500) {
            revert("stranger setProtocolShares");
        } catch {}
        try h1.setProtocolRecipient(atk) {
            revert("stranger setProtocolRecipient");
        } catch {}
        try h1.setGuardian(atk) {
            revert("stranger setGuardian");
        } catch {}
        try h1.setPaused(true) {
            revert("stranger setPaused");
        } catch {}
        try d1.setKeeper(atk, true) {
            revert("stranger setKeeper");
        } catch {}
        try d1.setPaused(true) {
            revert("stranger DCA setPaused");
        } catch {}
        try d1.setFillFee(0) {
            revert("stranger DCA setFillFee");
        } catch {}
        try factory.setListed(address(wF), true) {
            revert("stranger setListed");
        } catch {}
        try factory.setPaused(h2, true) {
            revert("stranger factory setPaused");
        } catch {}
        PoincareHook[] memory hs = new PoincareHook[](1);
        hs[0] = h2;
        try factory.setRevenue(hs, atk, 2500, 2500) {
            revert("stranger setRevenue");
        } catch {}
        vm.stopPrank();
    }

    function _final(Ep memory e) internal {
        // the honest LP leaves (paused or not), the user cancels, revenue is collected by anyone
        _next(h1.lpLockBlocks() + 1);
        _lpExit(e);
        assertTrue(e.lpExited, "I7: honest LP never exited");
        PoincareDCA.Order memory o = d1.getOrder(e.orderId);
        if (!o.cancelled && o.remaining > 0) {
            Currency inC = e.zf1 ? key.currency0 : key.currency1;
            uint256 b = _bal(inC, user);
            vm.prank(user);
            d1.cancel(e.orderId);
            assertEq(_bal(inC, user) - b, o.remaining, "I10: cancel did not refund the remaining budget");
        }
        h1.collectProtocolRevenue();
        h2.collectProtocolRevenue();
        // C2 exits work whatever the factory roles did
        _use(1);
        _next(1);
        (bool ok,,) = _remove(address(this), hook.balanceOf(address(this)) / 10);
        assertTrue(ok, "I7: C2 exit failed");
        _use(0);
        _checkClaims();
        assertEq(address(factory).balance, 0, "I11: factory holds ETH");
        assertEq(launchToken.balanceOf(address(factory)), 0, "I11: factory holds tokens");
        // I1 on both pools
        (uint256 r0, uint256 r1) = h2.reserves();
        (uint256 c0, uint256 c1) = h2.claimReserves();
        assertLe(r0, c0, "I1: C2 reserve0 above claims");
        assertLe(r1, c1, "I1: C2 reserve1 above claims");
    }

    function _row(Ep memory e) internal {
        int256 divBps = e.feeSpreadValue > 0 ? _smul(e.divertedValue, 1e8, uint256(e.feeSpreadValue)) : int256(0);
        string memory a = string.concat(
            _pre(),
            ",",
            _u2s(e.roles),
            ",",
            _u2s(e.segs),
            ",",
            _u2s(e.blocks),
            ",",
            _u2s(e.pausedBlocks),
            ",",
            _u2s(e.adminActs),
            ",",
            _u2s(e.tlExecuted),
            ",",
            _u2s(e.tlEarlyReverts),
            ",",
            _u2s(e.measuredSwaps),
            ",",
            _i2s(e.feeSpreadValue),
            ",",
            _i2s(e.divertedValue),
            ",",
            _i2s(divBps)
        );
        string memory b = string.concat(
            ",",
            e.lpExited ? "1" : "0",
            ",",
            e.hostileKeeper ? "1" : "0",
            ",",
            e.zf1 ? "1" : "0",
            ",",
            _u2s(e.slip),
            ",",
            _u2s(e.spr),
            ",",
            e.limitOn ? "1" : "0",
            ",",
            _u2s(e.fills),
            ",",
            _u2s(e.sandwiches),
            ",",
            _i2s(e.fills > 0 ? e.sumShortBpsE4 / int256(e.fills) : int256(0))
        );
        string memory c = string.concat(
            ",",
            _i2s(e.maxShortBpsE4),
            ",",
            _i2s(e.atkPi),
            ",",
            _i2s(_bps(e.atkPi, e.tvl)),
            ",",
            _u2s(e.belowMinOut),
            ",",
            _u2s(e.sandFills),
            ",",
            _i2s(e.sandFills > 0 ? e.sumSandShortBpsE4 / int256(e.sandFills) : int256(0)),
            ",",
            _i2s(e.maxSandShortBpsE4),
            ",",
            _u2s(e.tvl)
        );
        _csv("S9", string.concat(a, b, c));
    }
}
