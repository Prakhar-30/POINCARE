// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {McBase} from "./McBase.sol";

/// @notice ERC-777-style token callbacks (simplified: called directly, no ERC-1820 registry).
interface IMcTokenHooks {
    function tokensToSend(address from, address to, uint256 amount) external;
    function tokensReceived(address from, address to, uint256 amount) external;
}

/// @title McWeirdToken - every non-standard behaviour S8/S14 need, switchable at any time.
/// @notice Modes (all start off):
///         - feeBps:       fee-on-transfer, burned from what the recipient gets
///         - rebase(f):    every holder's balance is scaled by f (WAD), like an elastic-supply token
///         - hooksOn:      ERC-777-style `tokensToSend` on a hooked sender (BEFORE the move) and
///                         `tokensReceived` on a hooked recipient (AFTER the move)
///         - blacklist / pause (USDC-style), returnFalse, revertOnZero
///         Copied and extended from test/attack/mocks/WeirdToken.sol (worktree r).
contract McWeirdToken {
    string public name = "Weird";
    string public symbol = "WRD";
    uint8 public immutable decimals;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 public feeBps;
    bool public returnFalse;
    bool public revertOnZero;
    bool public paused;
    bool public hooksOn;
    mapping(address => bool) public blacklisted;
    mapping(address => bool) public hooked;

    address[] internal _holders;
    mapping(address => bool) internal _isHolder;

    constructor(uint8 d) {
        decimals = d;
    }

    function setFee(uint256 b) external {
        feeBps = b;
    }

    function setReturnFalse(bool v) external {
        returnFalse = v;
    }

    function setRevertOnZero(bool v) external {
        revertOnZero = v;
    }

    function setPaused(bool v) external {
        paused = v;
    }

    function setBlacklisted(address a, bool v) external {
        blacklisted[a] = v;
    }

    function setHooksOn(bool v) external {
        hooksOn = v;
    }

    function setHooked(address a, bool v) external {
        hooked[a] = v;
    }

    /// @notice Scale every holder's balance by fWad / 1e18 (an elastic-supply rebase).
    function rebase(uint256 fWad) external {
        uint256 s;
        for (uint256 i; i < _holders.length; ++i) {
            address h = _holders[i];
            uint256 b = balanceOf[h] * fWad / 1e18;
            balanceOf[h] = b;
            s += b;
        }
        totalSupply = s;
    }

    function _track(address a) internal {
        if (!_isHolder[a]) {
            _isHolder[a] = true;
            _holders.push(a);
        }
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
        totalSupply += amount;
        _track(to);
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        return _move(msg.sender, to, a);
    }

    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[from][msg.sender];
        if (al < a) {
            if (returnFalse) return false;
            revert("allowance");
        }
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        return _move(from, to, a);
    }

    function _move(address from, address to, uint256 a) internal returns (bool) {
        require(!paused, "paused");
        require(!blacklisted[from] && !blacklisted[to], "blacklisted");
        if (a == 0 && revertOnZero) revert("zero");
        if (hooksOn && hooked[from]) IMcTokenHooks(from).tokensToSend(from, to, a);
        if (balanceOf[from] < a) {
            if (returnFalse) return false;
            revert("balance");
        }
        balanceOf[from] -= a;
        uint256 fee = a * feeBps / 10_000;
        balanceOf[to] += a - fee;
        totalSupply -= fee;
        _track(to);
        if (hooksOn && hooked[to]) IMcTokenHooks(to).tokensReceived(from, to, a - fee);
        return true;
    }
}

/// @title McDonor - donates ERC-6909 claims of a currency to an address (pays the PoolManager,
///        then mints the claims straight to the target).
contract McDonor is IUnlockCallback {
    using CurrencyLibrary for Currency;

    IPoolManager public immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    receive() external payable {}

    function donate(Currency c, address to, uint256 amt) external payable {
        pm.unlock(abi.encode(c, to, amt));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(pm), "pm");
        (Currency c, address to, uint256 amt) = abi.decode(data, (Currency, address, uint256));
        if (c.isAddressZero()) {
            pm.settle{value: amt}();
        } else {
            pm.sync(c);
            McWeirdToken(Currency.unwrap(c)).transfer(address(pm), amt);
            pm.settle();
        }
        pm.mint(to, c.toId(), amt);
        return "";
    }
}

/// @title McGroupC - helpers shared by S8, S9, S13 and S14 (fresh factory pools, exact ledgers).
abstract contract McGroupC is McBase {
    using CurrencyLibrary for Currency;

    /// @notice Mine a CREATE2 salt whose hook address carries the hook flags.
    function _saltFor(address t, Currency q) internal view returns (bytes32 s) {
        bytes32 ch = factory.initCodeHash(t, q);
        for (uint256 i = 1;; ++i) {
            s = bytes32(i);
            if (uint160(vm.computeCreate2Address(s, ch, address(factory))) & Hooks.ALL_HOOK_MASK == FLAGS) return s;
        }
    }

    /// @notice createPool as `who` (the token must be listed and the quote allowed), register it
    ///         without making it current (an unseeded pool has no mid). Returns the env index.
    function _createFactoryPool(address who, address t, Currency q, bytes32 salt, bool withDca)
        internal
        returns (bool ok, uint256 idx)
    {
        vm.prank(who);
        try factory.createPool(t, q, salt) returns (PoincareHook h) {
            PoolKey memory k = h.poolKey();
            bool q0 = Currency.unwrap(k.currency0) == Currency.unwrap(q);
            idx = _register(h, k, q0, withDca);
            ok = true;
        } catch {}
    }

    /// @notice Make env `c` current WITHOUT reading the mid (for an unseeded pool).
    function _useRaw(uint256 c) internal {
        Env storage e = envs[c];
        cfg = c;
        hook = e.hook;
        lens = e.lens;
        key = e.key;
        quoteIs0 = e.quoteIs0;
        dca = e.dca;
    }

    /// @notice Exact ledger for one currency: the PoolManager's balance equals the sum of every
    ///         registered hook's ERC-6909 claims of it (+ `extra` known raw donations / rebases).
    function _pmBalance(Currency c) internal view returns (uint256) {
        return c.balanceOf(address(poolManager));
    }

    function _sumClaims(Currency c) internal view returns (uint256 s) {
        uint256 id = c.toId();
        for (uint256 i; i < envs.length; ++i) {
            s += poolManager.balanceOf(address(envs[i].hook), id);
        }
    }

    /// @notice Light I5 bounds (no per-sample rate check, for paths that sample outside `_swap`).
    function _checkBounds() internal view {
        uint256 kMax = hook.kappaMax();
        assertLe(hook.effectiveSpread(false), kMax, "I5: kappaUp above kappaMax");
        assertLe(hook.effectiveSpread(true), kMax, "I5: kappaDown above kappaMax");
        uint256 fee = hook.currentFeeWad();
        assertGe(fee, hook.feeFloor(), "I5: fee below floor");
        uint256 cap = hook.feeCap() > hook.feeFloor() ? hook.feeCap() : hook.feeFloor();
        assertLe(fee, cap, "I5: fee above cap");
        (uint256 r0, uint256 r1) = hook.reserves();
        assertGt(r0, 0, "I4: reserve0 zero");
        assertGt(r1, 0, "I4: reserve1 zero");
        _checkClaims();
    }

    function _addP(address who, uint256 a0, uint256 a1, uint256 m0, uint256 m1, uint256 value)
        internal
        returns (bool ok)
    {
        vm.prank(who);
        try hook.addLiquidity{value: value}(BaseCustomAccounting.AddLiquidityParams(a0, a1, m0, m1, DL, LO, HI, bytes32(0))) {
            ok = true;
        } catch {}
    }

    function _i2s(int256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }

    function _u2s(uint256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }
}
