// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {AsymmetricCurve} from "../../src/libraries/AsymmetricCurve.sol";
import {McBase} from "./McBase.sol";

/// @notice Donates ERC-6909 claims of `c` to `to`: settles real tokens (or ETH) into the
///         PoolManager, then mints the matching claims to the target.
contract McClaimDonor is IUnlockCallback {
    IPoolManager internal immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function donate(Currency c, address to, uint256 amt) external payable {
        pm.unlock(abi.encode(c, to, amt));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm only");
        (Currency c, address to, uint256 amt) = abi.decode(data, (Currency, address, uint256));
        if (c.isAddressZero()) {
            pm.settle{value: amt}();
        } else {
            pm.sync(c);
            MockERC20(Currency.unwrap(c)).transfer(address(pm), amt);
            pm.settle();
        }
        pm.mint(to, c.toId(), amt);
        return "";
    }
}

interface IMcS1Ops {
    function opSwap(uint256 s) external;
    function opAdd(uint256 s) external;
    function opRemove(uint256 s) external;
    function opTransferLp(uint256 s) external;
    function opCollect(uint256 s) external;
    function opSchedShares(uint256 s) external;
    function opSchedRecipient(uint256 s) external;
    function opExecute(uint256 s) external;
    function opPause(uint256 s) external;
    function opDonateClaims(uint256 s) external;
    function opRawTransfer(uint256 s) external;
    function opSharesInvariance(uint256 s) external;
    function opRoll(uint256 s) external;
    function opWaitLong(uint256 s) external;
}

/// @notice Thin invariant target: every call forwards to the test contract, which owns the world.
///         Any assertion failure inside an op reverts and, with fail-on-revert, fails the run.
contract McS1Handler {
    IMcS1Ops internal immutable t;
    uint256 public calls;
    uint256 public failures;
    bytes public firstFailure;

    constructor(IMcS1Ops t_) {
        t = t_;
    }

    /// @dev Every op catches its own expected reverts, so anything escaping is a failed check.
    ///      Recorded here (not reverted) so the result does not depend on fail-on-revert.
    function _fail(bytes memory e) internal {
        if (failures++ == 0) firstFailure = e;
    }

    function swap(uint256 s) external {
        ++calls;
        try t.opSwap(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function swap2(uint256 s) external {
        ++calls;
        try t.opSwap(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function swap3(uint256 s) external {
        ++calls;
        try t.opSwap(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function swap4(uint256 s) external {
        ++calls;
        try t.opSwap(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function add(uint256 s) external {
        ++calls;
        try t.opAdd(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function remove(uint256 s) external {
        ++calls;
        try t.opRemove(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function transferLp(uint256 s) external {
        ++calls;
        try t.opTransferLp(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function collect(uint256 s) external {
        ++calls;
        try t.opCollect(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function schedShares(uint256 s) external {
        ++calls;
        try t.opSchedShares(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function schedRecipient(uint256 s) external {
        ++calls;
        try t.opSchedRecipient(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function execute(uint256 s) external {
        ++calls;
        try t.opExecute(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function pause(uint256 s) external {
        ++calls;
        try t.opPause(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function donateClaims(uint256 s) external {
        ++calls;
        try t.opDonateClaims(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function rawTransfer(uint256 s) external {
        ++calls;
        try t.opRawTransfer(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function sharesInvariance(uint256 s) external {
        ++calls;
        try t.opSharesInvariance(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function roll(uint256 s) external {
        ++calls;
        try t.opRoll(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }

    function waitLong(uint256 s) external {
        ++calls;
        try t.opWaitLong(s) {} catch (bytes memory e) {
            _fail(e);
        }
    }
}

/// @title S1 - accounting chaos (DESIGN.md §5.4, family F1, weight 14.9%)
/// @notice Invariant campaign at depth 300 over one config per concrete contract. Ops: swaps
///         (exact in/out, log-uniform size up to 30% of the reserve), skewed adds with random
///         mins, removes of 1 share..100%, LP share transfers, revenue collection, timelocked
///         `setProtocolShares`/`setProtocolRecipient` (C1/C3/C4: a TimelockController owns the
///         hook; C2: the factory owner's `setRevenue`), guardian pause with an owner-scheduled
///         unpause, ERC-6909 claim donations, raw token/ETH transfers to the hook and the
///         PoolManager, an exact shares-0-vs-cap trader-output check, and block rolls.
///         Hard checks: per op (I3, I4, I5 incl. the per-sample rate, I6 on every swap; I7, I8,
///         I9 exact cut, the I2 ghost ledger) and after every call in `invariant_S1_all` (I1, I2,
///         I4, I5 bounds, revenue = claims - reserves, PoolManager balance >= every hook's claims).
abstract contract McS1Base is McBase, IMcS1Ops {
    using CurrencyLibrary for Currency;

    uint256 internal constant TL_DELAY = 120; // seconds; scaled down from 2 days so depth 300 reaches it

    McS1Handler internal handler;
    TimelockController internal tl;
    McClaimDonor internal donor;
    uint256 internal C; // config under test
    address[] internal lps;

    // I2 ghost ledger of the hook's claims
    uint256 internal exp0;
    uint256 internal exp1;

    // timelock queue
    struct Pend {
        bytes data;
        bytes32 salt;
        uint256 eta;
        bool expectOk;
        bool unpause;
        bool live;
    }

    Pend[] internal pend;
    uint256 internal saltN;
    uint256 internal factoryUnpauseAt; // C2: owner (factory owner) unpause time

    // per-run counters (reset with the state at each run)
    uint256 internal nSwapOk;
    uint256 internal nSwapFail;
    uint256 internal nAdd;
    uint256 internal nRemove;
    uint256 internal nLockedRevert;
    uint256 internal nTransfer;
    uint256 internal nCollect;
    uint256 internal nExec;
    uint256 internal nPause;
    uint256 internal nPausedRemove;
    uint256 internal nDonate;
    uint256 internal nRaw;
    uint256 internal nInvar;
    uint256 internal startBlock;

    function _cfgIndex() internal pure virtual returns (uint256);

    function setUp() public {
        _mcSetUp();
        C = _cfgIndex();
        _use(C);
        donor = new McClaimDonor(poolManager);
        lps = [lpA, user, atk, atk2, address(this)];
        if (C != 1) _timelockOwner();
        (exp0, exp1) = hook.claimReserves();
        startBlock = block.number;
        handler = new McS1Handler(IMcS1Ops(address(this)));
        targetContract(address(handler));
        _csvHeader(
            "S1",
            "config,BT,calls,blocks,swapsOk,swapsFail,adds,removes,lockedReverts,transfers,collects,tlExec,pauses,pausedRemoves,donations,raw,sharesChecks,paused"
        );
    }

    /// @dev C1/C3/C4: hand the hook to a TimelockController with this contract as proposer,
    ///      canceller and executor; C3's 25% split is (re)applied through the timelock.
    function _timelockOwner() internal {
        address[] memory a = new address[](1);
        a[0] = address(this);
        tl = new TimelockController(TL_DELAY, a, a, address(0));
        hook.transferOwnership(address(tl));
        vm.prank(address(tl));
        hook.acceptOwnership();
        assertEq(hook.owner(), address(tl), "setup: timelock owns the hook");
        if (C == 2) {
            bytes memory d = abi.encodeCall(PoincareHook.setProtocolShares, (2500, 2500));
            tl.schedule(address(hook), 0, d, bytes32(0), bytes32(uint256(1)), TL_DELAY);
            vm.warp(block.timestamp + TL_DELAY);
            tl.execute(address(hook), 0, d, bytes32(0), bytes32(uint256(1)));
            assertEq(hook.protocolSpreadShareBps(), 2500, "setup: C3 split via timelock");
        }
    }

    // ================================================================ invariant

    /// forge-config: default.invariant.fail-on-revert = true
    /// forge-config: mc.invariant.fail-on-revert = true
    function invariant_S1_all() public view {
        if (handler.failures() != 0) {
            bytes memory e = handler.firstFailure();
            string memory why = "non-Error revert";
            if (e.length >= 68 && bytes4(e) == 0x08c379a0) {
                assembly {
                    mstore(add(e, 4), sub(mload(e), 4))
                    e := add(e, 4)
                }
                why = abi.decode(e, (string));
            } else {
                why = string(e); // forge-std assertions revert with the bare message
            }
            assertEq(handler.failures(), 0, string.concat("op check failed: ", why));
        }
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 c0, uint256 c1) = hook.claimReserves();
        assertLe(r0, c0, "I1: reserve0 above claims");
        assertLe(r1, c1, "I1: reserve1 above claims");
        assertEq(c0, exp0, "I2: claims0 != ghost ledger");
        assertEq(c1, exp1, "I2: claims1 != ghost ledger");
        assertGt(r0, 0, "I4: reserve0 zero");
        assertGt(r1, 0, "I4: reserve1 zero");
        (uint256 v0, uint256 v1) = hook.protocolRevenue();
        assertEq(v0, c0 - r0, "revenue0 != claims - reserves");
        assertEq(v1, c1 - r1, "revenue1 != claims - reserves");
        uint256 kMax = hook.kappaMax();
        assertLe(hook.effectiveSpread(false), kMax, "I5: kappaUp above kappaMax");
        assertLe(hook.effectiveSpread(true), kMax, "I5: kappaDown above kappaMax");
        uint256 fee = hook.currentFeeWad();
        assertGe(fee, hook.feeFloor(), "I5: fee below floor");
        assertLe(fee, hook.feeCap() > hook.feeFloor() ? hook.feeCap() : hook.feeFloor(), "I5: fee above cap");
        assertLe(hook.protocolSpreadShareBps(), 2500, "I9: spread share above cap");
        assertLe(hook.protocolFeeShareBps(), 2500, "I9: fee share above cap");
        _pmSolvent(key.currency0);
        _pmSolvent(key.currency1);
        for (uint256 i; i < lps.length; ++i) {
            assertLe(hook.lpUnlockBlock(lps[i]), block.number + hook.lpLockBlocks(), "I8: lock beyond lpLockBlocks");
        }
    }

    /// @dev PoolManager's real balance of `c` >= the claims every Poincaré hook here holds in it.
    function _pmSolvent(Currency c) internal view {
        uint256 sum;
        for (uint256 i; i < envs.length; ++i) {
            sum += poolManager.balanceOf(address(envs[i].hook), c.toId());
        }
        uint256 bal = c.isAddressZero() ? address(poolManager).balance : MockERC20(Currency.unwrap(c)).balanceOf(address(poolManager));
        assertGe(bal, sum, "PM: token balance below the hooks' claims");
    }

    function afterInvariant() public {
        string memory line = string.concat(
            "C", vm.toString(C + 1), ",", vm.toString(BT), ",", vm.toString(handler.calls()), ",",
            vm.toString(block.number - startBlock), ",", vm.toString(nSwapOk), ",", vm.toString(nSwapFail), ","
        );
        line = string.concat(
            line, vm.toString(nAdd), ",", vm.toString(nRemove), ",", vm.toString(nLockedRevert), ",",
            vm.toString(nTransfer), ",", vm.toString(nCollect), ",", vm.toString(nExec), ","
        );
        line = string.concat(
            line, vm.toString(nPause), ",", vm.toString(nPausedRemove), ",", vm.toString(nDonate), ",",
            vm.toString(nRaw), ",", vm.toString(nInvar), ",", hook.paused() ? "1" : "0"
        );
        _csv("S1", line);
    }

    // ================================================================ op plumbing

    modifier op(uint256 s) {
        require(msg.sender == address(handler), "handler only");
        if (BT == 0) BT = BMS != 0 ? 1 : 1 + (uint256(keccak256(abi.encode(s, "bt"))) & 1); // fresh run: pick the block time
        epSeed = s;
        _;
    }

    function _actor() internal returns (address) {
        uint256 i = _u(0, 4);
        return i == 0 ? atk : i == 1 ? atk2 : i == 2 ? noise : i == 3 ? user : arb;
    }

    function _lp() internal returns (address) {
        return lps[_u(0, lps.length - 1)];
    }

    // ================================================================ swaps (I3-I6 via _swap, I9 exact cut, I2)

    struct SwapCtx {
        bool zf1;
        bool exactIn;
        uint256 amt;
        uint256 fee;
        uint256 spread;
        uint256 kept;
        uint256 v0;
        uint256 v1;
        bool priced;
    }

    function opSwap(uint256 s) external op(s) {
        SwapCtx memory x;
        x.zf1 = _coin(5000);
        x.exactIn = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 ref = x.exactIn ? (x.zf1 ? r0 : r1) : (x.zf1 ? r1 : r0);
        x.amt = _lu(1, ref * 3 / 10 + 1);
        _expectCut(x);
        (x.v0, x.v1) = hook.protocolRevenue();
        (bool ok, uint256 paid, uint256 got) = _swap(_actor(), x.zf1, x.exactIn, x.amt);
        if (!ok) {
            ++nSwapFail;
            return;
        }
        ++nSwapOk;
        assertTrue(!hook.paused(), "pause: a swap executed while paused");
        if (x.zf1) {
            exp0 += paid;
            exp1 -= got;
        } else {
            exp1 += paid;
            exp0 -= got;
        }
        _checkCut(x);
    }

    /// @dev Price the swap off-chain from the same state the hook will price it on.
    function _expectCut(SwapCtx memory x) internal view {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256[3] memory res;
        bool ok;
        (res, ok) = _priceCall(x);
        if (!ok) return;
        x.priced = true;
        x.fee = res[1];
        x.spread = res[2];
        uint256 outAmt = x.exactIn ? res[0] : x.amt;
        uint256 rOut = x.zf1 ? r1 : r0;
        if (outAmt < rOut) {
            uint256 kept = rOut - outAmt - 1;
            x.kept = x.spread < kept ? x.spread : kept;
        }
    }

    struct PIn {
        uint256 r0;
        uint256 r1;
        uint256 a;
        uint256 b;
        uint256 amt;
        bool zf1;
        bool exactIn;
        uint256 sp;
        uint256 f;
    }

    function _priceCall(SwapCtx memory x) internal view returns (uint256[3] memory res, bool ok) {
        PIn memory p;
        (p.r0, p.r1) = hook.reserves();
        (p.a, p.b) = hook.baseOffsets();
        (p.sp, p.f) = hook.previewSpread(x.zf1);
        p.amt = x.amt;
        p.zf1 = x.zf1;
        p.exactIn = x.exactIn;
        bytes memory ret;
        (ok, ret) = address(this).staticcall(abi.encodeCall(this.priced, (p)));
        if (ok) res = abi.decode(ret, (uint256[3]));
    }

    function priced(PIn memory p) external pure returns (uint256[3] memory res) {
        (res[0], res[1], res[2]) = p.exactIn
            ? AsymmetricCurve.swapExactInPriced(p.r0, p.r1, p.a, p.b, p.amt, p.zf1, p.sp, p.f)
            : AsymmetricCurve.swapExactOutPriced(p.r0, p.r1, p.a, p.b, p.amt, p.zf1, p.sp, p.f);
    }

    /// @dev I9: the protocol's cut is exactly share x fee (input token) and share x kept spread
    ///      (output token), each <= 25% of what was paid, never principal.
    function _checkCut(SwapCtx memory x) internal view {
        assertTrue(x.priced, "I9: swap executed but the off-chain pricing reverted");
        (uint256 w0, uint256 w1) = hook.protocolRevenue();
        uint256 dIn = x.zf1 ? w0 - x.v0 : w1 - x.v1;
        uint256 dOut = x.zf1 ? w1 - x.v1 : w0 - x.v0;
        assertEq(dIn, x.fee * hook.protocolFeeShareBps() / 10_000, "I9: fee cut != share x fee");
        assertEq(dOut, x.kept * hook.protocolSpreadShareBps() / 10_000, "I9: spread cut != share x spread");
        assertLe(dIn * 4, x.fee, "I9: fee cut above 25% of the fee");
        assertLe(dOut * 4, x.spread, "I9: spread cut above 25% of the spread");
    }

    /// @notice I9 part 2: from the same state, the trader's output is identical with shares 0/0
    ///         and 2500/2500 (snapshot, set the split as the owner, swap, revert).
    function opSharesInvariance(uint256 s) external op(s) {
        if (hook.paused()) return;
        bool zf1 = _coin(5000);
        bool exactIn = _coin(5000);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 amt = _lu(1, (exactIn ? (zf1 ? r0 : r1) : (zf1 ? r1 : r0)) / 10 + 1);
        address who = _actor();
        (bool okA, uint256 pA, uint256 gA) = _swapWithShares(who, zf1, exactIn, amt, 0);
        (bool okB, uint256 pB, uint256 gB) = _swapWithShares(who, zf1, exactIn, amt, 2500);
        assertEq(okA, okB, "I9: shares changed whether a swap executes");
        assertEq(pA, pB, "I9: shares changed what the trader paid");
        assertEq(gA, gB, "I9: shares changed what the trader got");
        ++nInvar;
    }

    function _swapWithShares(address who, bool zf1, bool exactIn, uint256 amt, uint16 sh)
        internal
        returns (bool ok, uint256 paid, uint256 got)
    {
        uint256 snap = vm.snapshotState();
        vm.prank(hook.owner());
        hook.setProtocolShares(sh, sh);
        (ok, paid, got) = _swap(who, zf1, exactIn, amt);
        vm.revertToState(snap);
    }

    // ================================================================ liquidity (I7, I8, I2)

    function opAdd(uint256 s) external op(s) {
        address who = _lp();
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 fracE18 = _lu(1, 2e18); // 1e-18 .. 2x the pool
        uint256 a0 = FullMath.mulDiv(r0, fracE18, 1e18) + _u(0, 3);
        uint256 a1 = FullMath.mulDiv(r1, fracE18, 1e18) + _u(0, 3);
        if (_coin(5000)) a0 = FullMath.mulDiv(a0, _u(1, 400), 100); // skew 1%..400%
        else a1 = FullMath.mulDiv(a1, _u(1, 400), 100);
        uint256 m0;
        uint256 m1;
        uint256 mode = _u(0, 2);
        if (mode == 1) (m0, m1) = (a0 * _u(0, 100) / 100, a1 * _u(0, 100) / 100);
        else if (mode == 2) (m0, m1) = (a0, a1);
        bool wasPaused = hook.paused();
        (bool ok, uint256 p0, uint256 p1) = _addMins(who, a0, a1, m0, m1);
        if (!ok) return;
        assertFalse(wasPaused, "pause: a deposit executed while paused");
        assertGe(p0, m0, "add: paid0 below amount0Min");
        assertGe(p1, m1, "add: paid1 below amount1Min");
        assertEq(hook.lpUnlockBlock(who), block.number + hook.lpLockBlocks(), "I8: depositor not locked");
        exp0 += p0;
        exp1 += p1;
        ++nAdd;
    }

    function _addMins(address who, uint256 a0, uint256 a1, uint256 m0, uint256 m1)
        internal
        returns (bool ok, uint256 p0, uint256 p1)
    {
        uint256 v = key.currency0.isAddressZero() ? a0 : 0;
        if (v > who.balance) return (false, 0, 0);
        uint256 b0 = _bal(key.currency0, who);
        uint256 b1 = _bal(key.currency1, who);
        vm.prank(who);
        try hook.addLiquidity{value: v}(BaseCustomAccounting.AddLiquidityParams(a0, a1, m0, m1, DL, LO, HI, bytes32(0))) {
            ok = true;
        } catch {}
        if (!ok) return (false, 0, 0);
        p0 = b0 - _bal(key.currency0, who);
        p1 = b1 - _bal(key.currency1, who);
    }

    function opRemove(uint256 s) external op(s) {
        address who = _lp();
        uint256 bal = hook.balanceOf(who);
        if (bal == 0) return;
        if (who == address(this)) bal /= 2; // keep the seed position from draining the pool
        if (bal == 0) return;
        uint256 sh = _coin(1500) ? bal : _lu(1, bal);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 sup = hook.totalSupply();
        uint256 e0 = FullMath.mulDiv(sh, r0, sup);
        uint256 e1 = FullMath.mulDiv(sh, r1, sup);
        bool locked = block.number < hook.lpUnlockBlock(who);
        (bool ok, uint256 o0, uint256 o1) = _remove(who, sh);
        if (locked) {
            assertFalse(ok, "I8: a locked position was burned");
            ++nLockedRevert;
            return;
        }
        if (e0 == 0 && e1 == 0) {
            assertFalse(ok, "dust burn paying nothing succeeded");
            return;
        }
        assertTrue(ok, "I7: an unlocked, non-dust exit reverted");
        assertEq(o0, e0, "remove: out0 != pro-rata");
        assertEq(o1, e1, "remove: out1 != pro-rata");
        exp0 -= o0;
        exp1 -= o1;
        ++nRemove;
        if (hook.paused()) ++nPausedRemove;
    }

    function opTransferLp(uint256 s) external op(s) {
        address from = _lp();
        address to = _coin(2000) ? makeAddr(string.concat("mc.s1.rcpt", vm.toString(_u(0, 3)))) : _lp();
        uint256 bal = hook.balanceOf(from);
        if (bal == 0 || to == from) return;
        uint256 amt = _lu(1, bal);
        uint256 toLock = hook.lpUnlockBlock(to);
        bool locked = block.number < hook.lpUnlockBlock(from);
        vm.prank(from);
        bool ok;
        try hook.transfer(to, amt) {
            ok = true;
        } catch {}
        assertEq(ok, !locked, locked ? "I8: a locked position moved" : "I8: an unlocked transfer reverted");
        assertEq(hook.lpUnlockBlock(to), toLock, "I8: a transfer changed the recipient's lock");
        if (ok) {
            ++nTransfer;
            if (to != address(this) && !_isLp(to)) lps.push(to);
        } else {
            ++nLockedRevert;
        }
    }

    function _isLp(address a) internal view returns (bool) {
        for (uint256 i; i < lps.length; ++i) {
            if (lps[i] == a) return true;
        }
        return false;
    }

    // ================================================================ revenue (I7, I2)

    function opCollect(uint256 s) external op(s) {
        address rcpt = hook.protocolRecipient();
        (uint256 v0, uint256 v1) = hook.protocolRevenue();
        uint256 b0 = _bal(key.currency0, rcpt);
        uint256 b1 = _bal(key.currency1, rcpt);
        vm.prank(_actor());
        bool ok;
        try hook.collectProtocolRevenue() {
            ok = true;
        } catch {}
        assertTrue(ok, "I7: collectProtocolRevenue reverted");
        assertEq(_bal(key.currency0, rcpt) - b0, v0, "collect: recipient got != revenue0");
        assertEq(_bal(key.currency1, rcpt) - b1, v1, "collect: recipient got != revenue1");
        (uint256 w0, uint256 w1) = hook.protocolRevenue();
        assertEq(w0 + w1, 0, "collect: revenue left after a collect");
        exp0 -= v0;
        exp1 -= v1;
        ++nCollect;
    }

    // ================================================================ governance

    function _schedule(bytes memory data, bool expectOk, bool unpause) internal {
        bytes32 salt = bytes32(++saltN);
        uint256 d = tl.getMinDelay();
        tl.schedule(address(hook), 0, data, bytes32(0), salt, d);
        pend.push(Pend(data, salt, block.timestamp + d, expectOk, unpause, true));
        // never executable before the delay
        (bool early,) = address(tl).call(abi.encodeCall(TimelockController.execute, (address(hook), 0, data, bytes32(0), salt)));
        assertFalse(early, "timelock: executed before the delay");
    }

    function opSchedShares(uint256 s) external op(s) {
        uint16 sp = uint16(_coin(1000) ? _u(2501, 10_000) : _u(0, 2500));
        uint16 fe = uint16(_coin(1000) ? _u(2501, 10_000) : _u(0, 2500));
        bool okExp = sp <= 2500 && fe <= 2500;
        if (C == 1) {
            _factoryRevenue(hook.protocolRecipient(), sp, fe, okExp);
            return;
        }
        _schedule(abi.encodeCall(PoincareHook.setProtocolShares, (sp, fe)), okExp, false);
    }

    function opSchedRecipient(uint256 s) external op(s) {
        address r = _coin(1000) ? address(0) : makeAddr(string.concat("mc.s1.rev", vm.toString(_u(0, 5))));
        if (C == 1) {
            // the factory has no zero-recipient guard of its own; the hook's setProtocolRecipient reverts
            _factoryRevenue(r, hook.protocolSpreadShareBps(), hook.protocolFeeShareBps(), r != address(0));
            return;
        }
        _schedule(abi.encodeCall(PoincareHook.setProtocolRecipient, (r)), r != address(0), false);
    }

    /// @dev C2: the factory owner (this contract) sets the cut and recipient; the old recipient
    ///      is paid first, which the ghost ledger follows by the recipient's balance change.
    function _factoryRevenue(address r, uint16 sp, uint16 fe, bool okExp) internal {
        PoincareHook[] memory hs = new PoincareHook[](1);
        hs[0] = hook;
        address old = hook.protocolRecipient();
        uint256 b0 = _bal(key.currency0, old);
        uint256 b1 = _bal(key.currency1, old);
        bool ok;
        try factory.setRevenue(hs, r, sp, fe) {
            ok = true;
        } catch {}
        assertEq(ok, okExp, "factory.setRevenue outcome");
        if (!ok) return;
        exp0 -= _bal(key.currency0, old) - b0;
        exp1 -= _bal(key.currency1, old) - b1;
        (uint256 v0, uint256 v1) = hook.protocolRevenue();
        assertEq(v0 + v1, 0, "setRevenue: old recipient not paid out first");
        ++nExec;
    }

    function opExecute(uint256 s) external op(s) {
        if (C == 1) {
            if (factoryUnpauseAt != 0 && block.timestamp >= factoryUnpauseAt) {
                factory.setPaused(hook, false);
                factoryUnpauseAt = 0;
                ++nExec;
            }
            return;
        }
        for (uint256 i; i < pend.length; ++i) {
            Pend storage p = pend[i];
            if (!p.live || block.timestamp < p.eta) continue;
            (bool ok,) =
                address(tl).call(abi.encodeCall(TimelockController.execute, (address(hook), 0, p.data, bytes32(0), p.salt)));
            assertEq(ok, p.expectOk, "timelock: execute outcome");
            if (!ok) tl.cancel(tl.hashOperation(address(hook), 0, p.data, bytes32(0), p.salt));
            p.live = false;
            ++nExec;
        }
    }

    /// @notice Guardian pause; the owner schedules the unpause (timelock, or the factory owner after
    ///         the same delay for C2). The guardian can never resume.
    function opPause(uint256 s) external op(s) {
        if (!_coin(1500)) return; // keep the pool live most of the time
        if (hook.paused()) {
            vm.prank(guardianAddr);
            (bool g,) = C == 1
                ? address(factory).call(abi.encodeCall(factory.setPaused, (hook, false)))
                : address(hook).call(abi.encodeCall(PoincareHook.setPaused, (false)));
            assertFalse(g, "guardian resumed a pool");
            return;
        }
        vm.prank(guardianAddr);
        if (C == 1) factory.setPaused(hook, true);
        else hook.setPaused(true);
        assertTrue(hook.paused(), "guardian pause failed");
        ++nPause;
        if (C == 1) factoryUnpauseAt = block.timestamp + TL_DELAY;
        else _schedule(abi.encodeCall(PoincareHook.setPaused, (false)), true, true);
    }

    // ================================================================ donations and raw transfers

    function opDonateClaims(uint256 s) external op(s) {
        Currency c = _coin(5000) ? key.currency0 : key.currency1;
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 amt = _lu(1, (c == key.currency0 ? r0 : r1) / 5 + 1);
        if (c.isAddressZero()) vm.deal(address(donor), amt);
        else MockERC20(Currency.unwrap(c)).mint(address(donor), amt);
        uint256 mid0 = _mid36();
        donor.donate(c, address(hook), amt);
        (uint256 q0, uint256 q1) = hook.reserves();
        assertEq(q0, r0, "donation moved reserve0");
        assertEq(q1, r1, "donation moved reserve1");
        assertEq(_mid36(), mid0, "donation moved the mid");
        if (c == key.currency0) exp0 += amt;
        else exp1 += amt;
        ++nDonate;
    }

    function opRawTransfer(uint256 s) external op(s) {
        Currency c = _coin(5000) ? key.currency0 : key.currency1;
        address to = _coin(5000) ? address(hook) : address(poolManager);
        uint256 amt = _lu(1, 1e24);
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 c0, uint256 c1) = hook.claimReserves();
        if (c.isAddressZero()) {
            vm.deal(address(donor), amt);
            vm.prank(address(donor));
            (bool sent,) = to.call{value: amt}("");
            sent; // the hook or PM may refuse plain ETH; either way nothing may change below
        } else {
            MockERC20(Currency.unwrap(c)).mint(to, amt);
        }
        (uint256 q0, uint256 q1) = hook.reserves();
        (uint256 d0, uint256 d1) = hook.claimReserves();
        assertTrue(q0 == r0 && q1 == r1, "raw transfer moved the reserves");
        assertTrue(d0 == c0 && d1 == c1, "raw transfer moved the claims");
        ++nRaw;
    }

    // ================================================================ time

    function opRoll(uint256 s) external op(s) {
        _next(_u(1, 20));
    }

    /// @notice Roll past the earliest pending timelock ETA (or the C2 unpause time), so scheduled
    ///         changes do execute within a depth-300 run.
    function opWaitLong(uint256 s) external op(s) {
        uint256 target;
        if (C == 1) {
            target = factoryUnpauseAt;
        } else {
            for (uint256 i; i < pend.length; ++i) {
                if (pend[i].live && (target == 0 || pend[i].eta < target)) target = pend[i].eta;
            }
        }
        if (target <= block.timestamp) {
            _next(_u(1, 20));
            return;
        }
        _next(_blocksFor(target - block.timestamp));
    }
}

contract McS1C1Test is McS1Base {
    function _cfgIndex() internal pure override returns (uint256) {
        return 0;
    }
}

contract McS1C2Test is McS1Base {
    function _cfgIndex() internal pure override returns (uint256) {
        return 1;
    }
}

contract McS1C3Test is McS1Base {
    function _cfgIndex() internal pure override returns (uint256) {
        return 2;
    }
}

contract McS1C4Test is McS1Base {
    function _cfgIndex() internal pure override returns (uint256) {
        return 3;
    }
}
