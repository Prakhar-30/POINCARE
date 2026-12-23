// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TransientStateLibrary} from "@uniswap/v4-core/src/libraries/TransientStateLibrary.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {McBase} from "./McBase.sol";

/// @title McBatchRouter - an attacker-owned router that runs many swaps inside ONE PoolManager unlock
/// @notice Round-2 research families N1 (Balancer/Bunni-style batched rounding) and N5 (sqrtPriceLimit).
///         Inside the unlock it can (a) quote each hop on the Lens first and pick, among candidate
///         amounts, the one with the best output/input ratio (Balancer-style "precise amount"
///         crafting), (b) check the hook's offset-curve product before and after every hop (I3),
///         (c) compare every hop with its Lens quote (I6 per hop, mid-unlock), and (d) settle the
///         net deltas either with tokens or with ERC-6909 claims (mint for credits, burn for debts).
///         Funds live in this contract; P&L is its token + claim balance change.
contract McBatchRouter is IUnlockCallback {
    using TransientStateLibrary for IPoolManager;
    using CurrencyLibrary for Currency;

    struct Hop {
        bool zf1;
        bool exactIn;
        uint256 amt; // base amount; with `greedy` the router tries amt, amt+1, amt-1, amt*2
        uint160 limit; // sqrtPriceLimitX96; 0 = use the extreme valid limit
        bool greedy;
    }

    struct Stats {
        uint256 ok;
        uint256 failed;
        uint256 i3Bad; // hops where (r0+a)(r1+b) decreased
        uint256 i6Bad; // hops whose execution differed from the mid-unlock Lens quote
        uint256 i4Bad; // hops that left a reserve at zero
    }

    IPoolManager public immutable pm;
    PoolKey internal key;
    PoincareHook internal hook;
    PoincareLens internal lens;
    Hop[] internal hops;
    bool internal useClaims;
    Stats public last;
    // N3: steal attempt of stranded native ETH
    uint256 internal stealAmt;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function setPool(PoolKey memory k, PoincareHook h, PoincareLens l) external {
        key = k;
        hook = h;
        lens = l;
        if (!k.currency0.isAddressZero()) MockERC20(Currency.unwrap(k.currency0)).approve(address(pm), type(uint256).max);
        MockERC20(Currency.unwrap(k.currency1)).approve(address(pm), type(uint256).max);
    }

    function run(Hop[] calldata hs, bool claims) external returns (Stats memory s) {
        delete hops;
        for (uint256 i; i < hs.length; ++i) hops.push(hs[i]);
        useClaims = claims;
        stealAmt = 0;
        pm.unlock(abi.encode(uint8(1)));
        s = last;
    }

    /// @notice Try to take `amt` native ETH from the PoolManager without paying (must revert).
    function steal(uint256 amt) external returns (bool ok) {
        stealAmt = amt;
        try pm.unlock(abi.encode(uint8(2))) {
            ok = true;
        } catch {}
        stealAmt = 0;
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm");
        uint8 mode = abi.decode(data, (uint8));
        if (mode == 2) {
            pm.take(CurrencyLibrary.ADDRESS_ZERO, address(this), stealAmt);
            pm.settle{value: 0}();
            return "";
        }
        Stats memory s;
        for (uint256 i; i < hops.length; ++i) {
            Hop memory h = hops[i];
            if (h.greedy) h.amt = _bestAmount(h);
            _hop(h, s);
        }
        _settle(key.currency0);
        _settle(key.currency1);
        last = s;
        return "";
    }

    function _q(bool zf1, bool exactIn, uint256 amt) internal view returns (uint256 q, bool ok) {
        if (amt == 0) return (0, false);
        if (exactIn) {
            try lens.quoteExactInput(zf1, amt) returns (uint256 v) {
                return (v, true);
            } catch {}
        } else {
            try lens.quoteExactOutput(zf1, amt) returns (uint256 v) {
                return (v, true);
            } catch {}
        }
    }

    /// @dev Among amt-1, amt, amt+1, 2amt pick the best output/input ratio (cross-multiplied).
    function _bestAmount(Hop memory h) internal view returns (uint256 best) {
        uint256[4] memory c = [h.amt > 1 ? h.amt - 1 : 1, h.amt, h.amt + 1, h.amt * 2];
        uint256 bIn = 1;
        uint256 bOut = 0;
        best = h.amt;
        for (uint256 i; i < 4; ++i) {
            (uint256 q, bool ok) = _q(h.zf1, h.exactIn, c[i]);
            if (!ok || q == 0) continue;
            (uint256 inA, uint256 outA) = h.exactIn ? (c[i], q) : (q, c[i]);
            // outA/inA > bOut/bIn
            if (outA * bIn > bOut * inA) {
                bOut = outA;
                bIn = inA;
                best = c[i];
            }
        }
    }

    function _prod() internal view returns (uint256 hi, uint256 lo) {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        uint256 x = r0 + a;
        uint256 y = r1 + b;
        assembly {
            let mm := mulmod(x, y, not(0))
            lo := mul(x, y)
            hi := sub(sub(mm, lo), lt(mm, lo))
        }
    }

    function _hop(Hop memory h, Stats memory s) internal {
        (uint256 q, bool qOk) = _q(h.zf1, h.exactIn, h.amt);
        (uint256 ph, uint256 pl) = _prod();
        uint160 lim = h.limit;
        if (lim == 0) lim = h.zf1 ? 4295128740 : 1461446703485210103287273052203988822378723970341;
        int256 spec = h.exactIn ? -int256(h.amt) : int256(h.amt);
        try pm.swap(key, SwapParams(h.zf1, spec, lim), "") returns (BalanceDelta d) {
            ++s.ok;
            (uint256 nh, uint256 nl) = _prod();
            if (nh < ph || (nh == ph && nl < pl)) ++s.i3Bad;
            (uint256 r0, uint256 r1) = hook.reserves();
            if (r0 == 0 || r1 == 0) ++s.i4Bad;
            // the unspecified leg vs the quote
            int128 a0 = d.amount0();
            int128 a1 = d.amount1();
            uint256 unspec;
            if (h.exactIn) unspec = uint256(int256(h.zf1 ? a1 : a0)); // output, positive
            else unspec = uint256(-int256(h.zf1 ? a0 : a1)); // input, negative
            if (!qOk || unspec != q) ++s.i6Bad;
        } catch {
            ++s.failed;
        }
    }

    function _settle(Currency c) internal {
        int256 d = pm.currencyDelta(address(this), c);
        if (d < 0) {
            uint256 owe = uint256(-d);
            if (useClaims && pm.balanceOf(address(this), c.toId()) >= owe) {
                pm.burn(address(this), c.toId(), owe);
            } else if (c.isAddressZero()) {
                pm.settle{value: owe}();
            } else {
                pm.sync(c);
                MockERC20(Currency.unwrap(c)).transfer(address(pm), owe);
                pm.settle();
            }
        } else if (d > 0) {
            if (useClaims) pm.mint(address(this), c.toId(), uint256(d));
            else pm.take(c, address(this), uint256(d));
        }
    }

    /// @notice ERC-6909 claim transfer from this router (used for claim donations).
    function giveClaims(Currency c, address to, uint256 amt) external {
        pm.transfer(to, c.toId(), amt);
    }
}

/// @notice Sends ETH to `to` by self-destructing in its constructor (forced ETH; no receive() runs).
contract ForceSend {
    constructor(address payable to) payable {
        selfdestruct(to);
    }
}

/// @title McNBase - shared helpers for the round-2 research families N1-N10
abstract contract McNBase is McBase {
    using CurrencyLibrary for Currency;

    McBatchRouter internal br;
    uint256 internal constant BR_FUND = 2e38;

    function _nSetUp() internal {
        _mcSetUp();
        br = new McBatchRouter(poolManager);
        // deep pockets: a push to a few wei of reserve can cost ~1e37 of the other token
        vm.deal(address(br), BR_FUND);
        usdc.mint(address(br), BR_FUND);
        weth.mint(address(br), BR_FUND);
        cn.mint(address(br), BR_FUND);
        launchToken.mint(address(br), BR_FUND);
    }

    /// @dev Point the batch router at the current env.
    function _brUse() internal {
        br.setPool(key, hook, lens);
    }

    /// @dev Router holdings in currency c: tokens + ERC-6909 claims.
    function _brHold(Currency c) internal view returns (uint256) {
        return c.balanceOf(address(br)) + poolManager.balanceOf(address(br), c.toId());
    }

    function _u2s(uint256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }

    function _i2s(int256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }

    function _b2s(bool b) internal pure returns (string memory) {
        return b ? "1" : "0";
    }
}
