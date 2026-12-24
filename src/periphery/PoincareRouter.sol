// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @title PoincareRouter: a minimal single-pool swap router for Uniswap v4
/// @notice Implements only the two single-pool functions the Poincaré app, SDK and PoincareDCA
///         call, with the same external signatures (and selectors) as hookmate's
///         `IUniswapV4Router04`:
///
///           swapExactTokensForTokens(uint256,uint256,bool,PoolKey,bytes,address,uint256)
///           swapTokensForExactTokens(uint256,uint256,bool,PoolKey,bytes,address,uint256)
///
///         (`test/periphery/PoincareRouter.t.sol` pins both selectors to the interface's).
///
///         so PoincareDCA (which takes an `IUniswapV4Router04`) can be deployed pointing at this
///         contract unchanged.
///
///         Why it exists: hookmate's V4Router init code (lib/hookmate rev 33408fb) checks the
///         payer of `swap(bytes,uint256)` at a fixed calldata offset while decoding the payload
///         through the ABI offset word, so a non-canonically encoded call can name any address
///         with a router allowance as the payer (the March 2026 "Router04" exploit class;
///         `test/attack/R6Router.t.sol`). This router removes the class instead of patching it:
///
///         - The payer is always `msg.sender` of the external call. There is no payer argument,
///           no `bytes` payload entry point and no assembly: every argument is decoded by the
///           compiler's ABI decoder, so no encoding of the calldata can change who pays.
///         - The unlock callback accepts calls from the PoolManager only, and the PoolManager
///           only calls back the contract that called `unlock`, i.e. this router during one of
///           its own swaps; the callback payload is built here from the decoded arguments.
///         - Output goes to `receiver` (never this contract); `deadline`, `amountOutMin` and
///           `amountInMax` are enforced; native ETH input is paid from `msg.value` and the
///           excess is refunded to the caller in the same call; ERC-20 input requires
///           `msg.value == 0`, so no ETH can be left behind.
///         - No storage besides the reentrancy flag, no owner, no admin, no stored allowances,
///           no `receive`, no arbitrary external calls (only the PoolManager, the input token's
///           `transferFrom`, and the ETH refund to the caller).
///
///         The swap is never partially filled: the price limit is the curve's extreme, and the
///         specified side is checked to have executed in full (`PartialFill` otherwise, e.g. a
///         concentrated-liquidity pool that runs out of range, or a hook that changes the
///         specified amount). Fee-on-transfer input tokens revert at settlement.
contract PoincareRouter is IUnlockCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IPoolManager public immutable poolManager;

    error DeadlinePassed(uint256 deadline);
    error InvalidAmount();
    error InvalidReceiver();
    error NotPoolManager();
    error TooLittleReceived(uint256 minAmountOut, uint256 amountOut);
    error TooMuchRequested(uint256 maxAmountIn, uint256 amountIn);
    error PartialFill();
    error UnexpectedValue();
    error InsufficientValue(uint256 required, uint256 sent);
    error RefundFailed();

    /// @dev Built in `_swap` from the caller's decoded arguments; never taken from calldata as is.
    struct CallbackData {
        address payer;
        address receiver;
        PoolKey key;
        bool zeroForOne;
        bool exactInput;
        uint256 amount; //   amountIn for exact-in, amountOut for exact-out
        uint256 limit; //    amountOutMin for exact-in, amountInMax for exact-out
        uint256 value; //    msg.value available to pay native input
        bytes hookData;
    }

    constructor(IPoolManager _poolManager) {
        poolManager = _poolManager;
    }

    /// @notice Single pool, exact input: pay exactly `amountIn` of the input currency, receive at
    ///         least `amountOutMin` of the output currency at `receiver`. The payer is msg.sender.
    /// @param deadline the swap reverts if `block.timestamp > deadline`
    /// @return delta the pool's balance delta for this swap (negative side = paid in)
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        bool zeroForOne,
        PoolKey calldata poolKey,
        bytes calldata hookData,
        address receiver,
        uint256 deadline
    ) external payable nonReentrant returns (BalanceDelta delta) {
        return _swap(true, amountIn, amountOutMin, zeroForOne, poolKey, hookData, receiver, deadline);
    }

    /// @notice Single pool, exact output: receive exactly `amountOut` of the output currency at
    ///         `receiver`, paying at most `amountInMax`. The payer is msg.sender. With native ETH
    ///         input, send up to `amountInMax` as value; the unspent part is refunded.
    /// @param deadline the swap reverts if `block.timestamp > deadline`
    /// @return delta the pool's balance delta for this swap (negative side = paid in)
    function swapTokensForExactTokens(
        uint256 amountOut,
        uint256 amountInMax,
        bool zeroForOne,
        PoolKey calldata poolKey,
        bytes calldata hookData,
        address receiver,
        uint256 deadline
    ) external payable nonReentrant returns (BalanceDelta delta) {
        return _swap(false, amountOut, amountInMax, zeroForOne, poolKey, hookData, receiver, deadline);
    }

    function _swap(
        bool exactInput,
        uint256 amount,
        uint256 limit,
        bool zeroForOne,
        PoolKey calldata poolKey,
        bytes calldata hookData,
        address receiver,
        uint256 deadline
    ) internal returns (BalanceDelta delta) {
        if (block.timestamp > deadline) revert DeadlinePassed(deadline);
        if (amount == 0 || amount > uint256(type(int256).max)) revert InvalidAmount();
        if (receiver == address(0) || receiver == address(this)) revert InvalidReceiver();

        // Field by field (not a struct literal) to stay within the legacy codegen stack limit.
        CallbackData memory d;
        d.payer = msg.sender;
        d.receiver = receiver;
        d.key = poolKey;
        d.zeroForOne = zeroForOne;
        d.exactInput = exactInput;
        d.amount = amount;
        d.limit = limit;
        d.value = msg.value;
        d.hookData = hookData;

        bool nativeIn = (zeroForOne ? poolKey.currency0 : poolKey.currency1).isAddressZero();
        if (!nativeIn && msg.value != 0) revert UnexpectedValue();

        uint256 paid;
        (delta, paid) = abi.decode(poolManager.unlock(abi.encode(d)), (BalanceDelta, uint256));

        // Native input: refund what the swap did not use. `paid <= msg.value` was checked in the
        // callback, and this contract holds no ETH between calls, so the refund is exact.
        if (nativeIn && msg.value > paid) {
            (bool ok,) = msg.sender.call{value: msg.value - paid}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @inheritdoc IUnlockCallback
    /// @dev Only the PoolManager may call this, and it only calls back the contract that called
    ///      `unlock`: this router, from `_swap`, with a payload built there.
    function unlockCallback(bytes calldata rawData) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        CallbackData memory d = abi.decode(rawData, (CallbackData));

        BalanceDelta delta = poolManager.swap(
            d.key,
            SwapParams({
                zeroForOne: d.zeroForOne,
                amountSpecified: d.exactInput ? -int256(d.amount) : int256(d.amount),
                sqrtPriceLimitX96: d.zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            d.hookData
        );
        return _settle(d, delta);
    }

    function _settle(CallbackData memory d, BalanceDelta delta) internal returns (bytes memory) {
        (Currency inputCurrency, Currency outputCurrency) =
            d.zeroForOne ? (d.key.currency0, d.key.currency1) : (d.key.currency1, d.key.currency0);
        (int128 inDelta, int128 outDelta) = d.zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        // The swapper owes the input (<= 0) and is owed the output (>= 0).
        if (inDelta > 0 || outDelta < 0) revert InvalidAmount();
        uint256 amountIn = uint256(-int256(inDelta));
        uint256 amountOut = uint256(int256(outDelta));

        if (d.exactInput) {
            if (amountIn != d.amount) revert PartialFill();
            if (amountOut < d.limit) revert TooLittleReceived(d.limit, amountOut);
        } else {
            if (amountOut != d.amount) revert PartialFill();
            if (amountIn > d.limit) revert TooMuchRequested(d.limit, amountIn);
        }

        // Pay the input: from msg.value for native ETH, else pulled from the payer (msg.sender of
        // the external call) straight to the PoolManager.
        if (amountIn != 0) {
            poolManager.sync(inputCurrency); // for native ETH, clears a token synced earlier and never settled
            if (inputCurrency.isAddressZero()) {
                if (amountIn > d.value) revert InsufficientValue(amountIn, d.value);
                poolManager.settle{value: amountIn}();
            } else {
                IERC20(Currency.unwrap(inputCurrency)).safeTransferFrom(d.payer, address(poolManager), amountIn);
                poolManager.settle();
            }
        }
        // Deliver the output straight to the receiver.
        if (amountOut != 0) poolManager.take(outputCurrency, d.receiver, amountOut);

        return abi.encode(delta, amountIn);
    }
}
