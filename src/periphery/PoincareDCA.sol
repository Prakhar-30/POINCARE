// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";

import {PoincareHook} from "../PoincareHook.sol";
import {PoincareLens} from "../PoincareLens.sol";
import {AsymmetricCurve} from "../libraries/AsymmetricCurve.sol";

/// @title PoincareDCA: spread-aware DCA / TWAP orders on a Poincaré pool
/// @notice A periphery contract. It does not change the hook, the Lens or the pool; it only
///         reads their public views and trades through the public swap router, like any user.
///
///         A user escrows an order's budget here. The order is filled in slices, one per time
///         slot, and every slice re-checks the order's conditions on chain at the moment it
///         executes, against the hook's projection of the block it lands in:
///
///         - `maxSpreadBps`  skip the slot while the directional spread on the order's side is
///                           above the cap (the hook's own `previewSpread`).
///         - `pauseOnTrend`  hold while the hook charges the order's own side a spread above
///                           its floor (`kappaMin`), resume when that spread is gone.
///         - `catchUp`       a slice after skipped slots grows to spread what is left over the
///                           slots left before the deadline, so the order still completes.
///         - `minPriceWad`   a limit price: out-token per in-token, WAD.
///         - `maxSlippageBps` bounds a move made earlier in the slice's OWN block (v2) and the
///                           fill against the pool's CURRENT mid net of the fee and spread (v3,
///                           below). It does not bound a move made in an earlier block: a pool
///                           pushed at the end of block N and filled first in N+1 passes both
///                           checks. Across blocks only `minPriceWad` and `maxSpreadBps` bound
///                           the fill, so set at least one of them (the SDK and the app do).
///         - `deadline`      hard stop; whatever is unfilled after it goes back to the owner.
///
///         v2 (after the attack simulation):
///         - A slice will not fill after a swap earlier in the SAME block has moved the pool's
///           mid against the order by more than `maxSlippageBps` (status `PriceMoved`). v1
///           bounded slippage only against a quote taken inside the slice's own transaction,
///           which follows a sandwich's front-run. The hook samples the mid once per block on
///           the reserves the block's first swap saw, so that sample is the price the block
///           opened at, and nothing inside the block can move it.
///         - Orders must plan slices of at least `minSlice0` / `minSlice1`, so a keeper is never
///           made to pay gas for dust.
///         - `minPriceWad` is capped at 2^128 - 1, so the limit check cannot overflow.
///         - After `editOrder`, the first fill of the new schedule waits `MIN_INTERVAL` after
///           the last fill of the old one.
///
///         v3 (post-review audit):
///         - The same-block check compares the mids at `AsymmetricCurve.MID_SCALE`, the
///           resolution the hook's detector runs at. At WAD a low-price pair floors its mid to a
///           few units, so a front-run of several percent read as no move.
///         - A slice whose quote is worse than the mid, net of the fee and the spread, by more
///           than `maxSlippageBps` is held (`PriceMoved`). A deposit or withdrawal at the
///           current ratio does not move the mid, so without this an LP holding most of the pool
///           could withdraw in front of a slice and fill it on the thin pool. The bound
///           includes the slice's own price impact, so set it above that impact: an order
///           with `maxSlippageBps = 0` would never fill.
///         - `pauseOnTrend` reads the spread on the order's own side, not the trend label: with
///           per-side spreads the label names only the larger one.
///         - Ownership cannot be renounced: renouncing while paused would freeze every order's
///           fills for good.
///
///         v4 (fill fee):
///         - Each fill pays `fillFeeBps` of its input to the protocol, at most `MAX_FILL_FEE_BPS`
///           (0.10%, a constant). Only fills pay: a cancelled or expired order gets every unfilled
///           unit back. The rest of the slice is swapped, `quoteOut` and `minOut` are for that
///           rest, and `minPriceWad` counts the whole slice, so a limit price holds after the fee.
///         - Fees wait here in `feesOwed`, apart from the orders' budgets, so a fee payment that
///           fails can never stop a fill. `collectFees` sends them to the hook's
///           `protocolRecipient`; no one, the owner included, can send them anywhere else.
///
///         Who can do what. Slices are triggered by an allowlisted keeper or by the order's
///         owner, and only when every condition above holds; the output goes straight from the
///         router to the order's recipient. No one else can move an order's funds: there is no
///         admin withdrawal, the contract owner can only manage the keeper allowlist, set the
///         fill fee up to its cap and pause new orders and fills, and only an order's owner can
///         cancel it (expired orders refund to their owner, never to the caller).
///
///         Managing a running order (owner only): `pause` / `resume` hold and release it, and
///         `editOrder` re-plans the REMAINING budget over a new schedule and rules. Neither can
///         change who receives fills or move any funds.
contract PoincareDCA is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;

    /// @notice Shortest allowed gap between slices; the detector samples at most once a block.
    uint32 public constant MIN_INTERVAL = 60;
    /// @notice Upper bound on slices per order.
    uint32 public constant MAX_SLICES = 10_000;
    /// @notice v4: the most a fill can ever pay, 0.10% of its input.
    uint16 public constant MAX_FILL_FEE_BPS = 10;

    PoincareHook public immutable hook;
    PoincareLens public immutable lens;
    IUniswapV4Router04 public immutable router;
    IERC20 public immutable token0;
    IERC20 public immutable token1;
    uint24 public immutable poolFee;
    int24 public immutable poolTickSpacing;
    /// @notice v2: smallest planned slice an order may have, per input token (0 = no minimum).
    uint256 public immutable minSlice0;
    uint256 public immutable minSlice1;

    /// @notice Why an order can or cannot fill a slice right now (see `canExecute`).
    enum Status {
        Ready,
        Unknown, //       no such order
        Cancelled,
        Filled, //        nothing left to fill
        Expired, //       past the deadline
        NotStarted, //    before the start time
        WaitingForSlot, // this slot already filled; next slot not open yet
        SpreadTooHigh, // spread on the order's side above maxSpreadBps
        TrendAgainst, //  pauseOnTrend and the trend runs with the order's side
        BelowLimit, //    the quote is below the order's limit price
        Paused, //        the order, this contract or the hook is paused (appended: earlier codes keep their values)
        PriceMoved //     v2: a swap earlier in this block moved the mid against the order (appended)
    }

    struct OrderParams {
        bool zeroForOne; //      true: pay token0, receive token1
        uint128 amountIn; //     total budget, in the input token
        uint32 slices; //        number of planned fills
        uint32 interval; //      seconds per slot (>= MIN_INTERVAL)
        uint64 startTime; //     first slot opens here; 0 = now
        uint64 deadline; //      no fills after this; must leave room for every slot
        uint16 maxSpreadBps; //  10_000 = no cap
        bool pauseOnTrend;
        bool catchUp;
        uint16 maxSlippageBps; // vs a same-block move and the current fair fill; 10_000 = no bound
        uint256 minPriceWad; //  min out per 1 in, WAD; 0 = no limit
        address recipient; //    receives every fill; 0 = the owner
    }

    /// @notice What `editOrder` may change: the schedule and the rules. Side, recipient and budget
    ///         are fixed for the order's life; the remaining budget is re-planned from the edit.
    struct EditParams {
        uint32 slices; //        fills to spread the REMAINING budget over
        uint32 interval;
        uint64 startTime; //     0 = now
        uint64 deadline;
        uint16 maxSpreadBps;
        bool pauseOnTrend;
        bool catchUp;
        uint16 maxSlippageBps;
        uint256 minPriceWad;
    }

    struct Order {
        address owner;
        address recipient;
        bool zeroForOne;
        bool pauseOnTrend;
        bool catchUp;
        bool cancelled;
        bool paused;
        uint16 maxSpreadBps;
        uint16 maxSlippageBps;
        uint32 slices; //         planned fills of the CURRENT schedule
        uint32 interval;
        uint32 filled; //         fills over the order's life
        uint32 scheduleFilled; // fills in the current schedule (resets on edit)
        uint64 startTime;
        uint64 deadline;
        uint64 lastSlotPlusOne; // slot index + 1 of the latest fill in this schedule; 0 = none yet
        uint128 amountIn; //      total deposited (never changes)
        uint128 scheduleBudget; // what the current schedule spreads (amountIn, then `remaining` at each edit)
        uint128 remaining;
        uint128 amountOut; //     cumulative output delivered to the recipient
        uint128 refunded; //      returned to the owner on cancel / expiry (spent = amountIn - remaining - refunded)
        uint256 minPriceWad;
    }

    /// @notice A slice evaluation: what the next fill would do if triggered now.
    struct Preview {
        Status status;
        uint256 amountIn; //  this slice's input, fill fee included (0 unless the order is live)
        uint256 quoteOut; //  Lens quote for amountIn less the fill fee (0 unless the time and spread checks pass)
        uint256 minOut; //    the floor the router would enforce
        uint256 spreadBps; // spread on the order's side this block, rounded up
        uint64 slot; //       current slot index
        uint64 nextSlotAt; // when the next slot opens (0 if none before the deadline)
    }

    uint64 public nextOrderId = 1;
    /// @notice v3 emergency lock (owner): no new orders and no fills. Cancels and refunds stay
    ///         open. Shares `nextOrderId`'s slot, so `createOrder` pays no extra cold read.
    bool public paused;
    /// @notice v4: what each fill pays now, in bps of its input.
    uint16 public fillFeeBps = MAX_FILL_FEE_BPS;
    /// @notice v4: fees taken and not collected yet, per input token.
    mapping(IERC20 => uint256) public feesOwed;
    mapping(uint256 => Order) internal _orders;
    mapping(address => uint256[]) internal _ordersOf;
    mapping(address => bool) public isKeeper;
    /// @notice v2: timestamp of an order's latest fill, for the post-edit spacing (0 = none).
    mapping(uint256 => uint64) public lastFillAt;

    // Open (live) orders, so a keeper can find work without scanning history.
    uint256[] internal _open;
    mapping(uint256 => uint256) internal _openIndexPlusOne;

    event KeeperSet(address indexed keeper, bool allowed);
    event PausedSet(bool paused);
    event FillFeeSet(uint16 bps);
    event FillFeeCharged(uint256 indexed id, address indexed token, uint256 amount);
    event FeesCollected(address indexed token, address indexed recipient, uint256 amount);
    event OrderCreated(uint256 indexed id, address indexed owner, bool zeroForOne, uint256 amountIn, uint32 slices, uint32 interval, uint64 startTime, uint64 deadline);
    event SliceExecuted(uint256 indexed id, uint64 slot, uint256 amountIn, uint256 amountOut, uint256 spreadBps, uint32 filled, uint256 remaining);
    event OrderCancelled(uint256 indexed id, uint256 refunded);
    event OrderExpired(uint256 indexed id, uint256 refunded);
    event OrderFilled(uint256 indexed id, uint256 amountOut);
    event OrderPaused(uint256 indexed id);
    event OrderResumed(uint256 indexed id);
    event OrderEdited(uint256 indexed id, uint32 slices, uint32 interval, uint64 startTime, uint64 deadline);

    error InvalidParams(string reason);
    error NotExecutable(Status status);
    error NotAuthorized();
    error UnknownOrder();
    error OrderClosed();
    error NotExpired();
    error AlreadyInState();

    /// @param _minSlice0 Smallest planned slice of a token0-in order (0 = none). Fixed for life.
    /// @param _minSlice1 Smallest planned slice of a token1-in order (0 = none). Fixed for life.
    constructor(
        PoincareLens _lens,
        IUniswapV4Router04 _router,
        address initialOwner,
        uint256 _minSlice0,
        uint256 _minSlice1
    ) Ownable(initialOwner) {
        minSlice0 = _minSlice0;
        minSlice1 = _minSlice1;
        lens = _lens;
        hook = _lens.hook();
        router = _router;
        PoolKey memory key = hook.poolKey();
        address t0 = Currency.unwrap(key.currency0);
        address t1 = Currency.unwrap(key.currency1);
        // Native ETH would need payable plumbing this contract does not have.
        if (t0 == address(0) || t1 == address(0)) revert InvalidParams("native currency");
        token0 = IERC20(t0);
        token1 = IERC20(t1);
        poolFee = key.fee;
        poolTickSpacing = key.tickSpacing;
    }

    // ------------------------------------------------------------------ admin (keepers, fill fee, emergency lock)

    function setKeeper(address keeper, bool allowed) external onlyOwner {
        isKeeper[keeper] = allowed;
        emit KeeperSet(keeper, allowed);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    /// @notice Set what every later fill pays, open orders included; never above `MAX_FILL_FEE_BPS`.
    function setFillFee(uint16 bps) external onlyOwner {
        if (bps > MAX_FILL_FEE_BPS) revert InvalidParams("fee cap");
        fillFeeBps = bps;
        emit FillFeeSet(bps);
    }

    /// @notice Send the collected fees in `token` to the hook's revenue recipient. Anyone may call it.
    function collectFees(IERC20 token) external nonReentrant returns (uint256 amount) {
        address recipient = hook.protocolRecipient();
        if (recipient == address(0)) revert InvalidParams("recipient");
        amount = feesOwed[token];
        feesOwed[token] = 0;
        token.safeTransfer(recipient, amount);
        emit FeesCollected(address(token), recipient, amount);
    }

    /// @notice Disabled: with no owner a pause could never be lifted, freezing every order's
    ///         fills for good (refunds stay open). Hand over with Ownable2Step instead.
    function renounceOwnership() public pure override {
        revert NotAuthorized();
    }

    // ------------------------------------------------------------------ orders

    /// @notice Escrow `p.amountIn` of the input token and open an order. Needs an allowance.
    function createOrder(OrderParams calldata p) external nonReentrant returns (uint256 id) {
        if (paused) revert NotExecutable(Status.Paused);
        uint64 start = p.startTime == 0 ? uint64(block.timestamp) : p.startTime;
        _validate(p, start);
        _validateSize(p.zeroForOne, p.amountIn, p.slices, p.minPriceWad);

        IERC20 tokenIn = p.zeroForOne ? token0 : token1;
        uint256 before = tokenIn.balanceOf(address(this));
        tokenIn.safeTransferFrom(msg.sender, address(this), p.amountIn);
        // Exact-amount escrow: a fee-on-transfer token would leave orders underfunded.
        if (tokenIn.balanceOf(address(this)) - before != p.amountIn) revert InvalidParams("transfer amount");

        id = nextOrderId++;
        Order storage o = _orders[id];
        o.owner = msg.sender;
        o.recipient = p.recipient == address(0) ? msg.sender : p.recipient;
        o.zeroForOne = p.zeroForOne;
        o.pauseOnTrend = p.pauseOnTrend;
        o.catchUp = p.catchUp;
        o.maxSpreadBps = p.maxSpreadBps;
        o.maxSlippageBps = p.maxSlippageBps;
        o.slices = p.slices;
        o.interval = p.interval;
        o.startTime = start;
        o.deadline = p.deadline;
        o.amountIn = p.amountIn;
        o.scheduleBudget = p.amountIn;
        o.remaining = p.amountIn;
        o.minPriceWad = p.minPriceWad;

        _ordersOf[msg.sender].push(id);
        _open.push(id);
        _openIndexPlusOne[id] = _open.length;

        emit OrderCreated(id, msg.sender, p.zeroForOne, p.amountIn, p.slices, p.interval, start, p.deadline);
    }

    /// @notice Fill the order's slice for the current slot. Keeper or the order's owner only.
    function executeSlice(uint256 id) external nonReentrant returns (uint256 amountOut) {
        amountOut = _executeSlice(id, 0);
    }

    /// @notice `executeSlice` that also reverts below `minOut`. The order's own slippage is measured
    ///         from the price the slice's block opened at; a caller that passes the `minOut` it read
    ///         from `canExecute` also covers a push in the blocks between its read and the fill.
    function executeSliceMin(uint256 id, uint256 minOut) external nonReentrant returns (uint256 amountOut) {
        amountOut = _executeSlice(id, minOut);
    }

    function _executeSlice(uint256 id, uint256 minOut) internal returns (uint256 amountOut) {
        Order storage o = _orders[id];
        if (o.owner == address(0)) revert UnknownOrder();
        if (!isKeeper[msg.sender] && msg.sender != o.owner) revert NotAuthorized();

        Preview memory pv = _preview(id, o);
        if (pv.status != Status.Ready) revert NotExecutable(pv.status);

        // effects before the external swap
        o.remaining -= uint128(pv.amountIn);
        o.filled += 1;
        o.scheduleFilled += 1;
        o.lastSlotPlusOne = pv.slot + 1;
        lastFillAt[id] = uint64(block.timestamp);
        bool done = o.remaining == 0;
        if (done) _removeOpen(id);

        IERC20 tokenIn = o.zeroForOne ? token0 : token1;
        IERC20 tokenOut = o.zeroForOne ? token1 : token0;
        uint256 swapIn = _afterFee(pv.amountIn);
        if (swapIn != pv.amountIn) {
            feesOwed[tokenIn] += pv.amountIn - swapIn;
            emit FillFeeCharged(id, address(tokenIn), pv.amountIn - swapIn);
        }
        uint256 outBefore = tokenOut.balanceOf(o.recipient);

        tokenIn.forceApprove(address(router), swapIn);
        router.swapExactTokensForTokens({
            amountIn: swapIn,
            amountOutMin: minOut > pv.minOut ? minOut : pv.minOut,
            zeroForOne: o.zeroForOne,
            poolKey: _poolKey(),
            hookData: "",
            receiver: o.recipient,
            deadline: block.timestamp
        });
        // The router pulls exactly `swapIn` for an exact-input swap; clear any residue anyway.
        if (tokenIn.allowance(address(this), address(router)) != 0) tokenIn.forceApprove(address(router), 0);

        amountOut = tokenOut.balanceOf(o.recipient) - outBefore;
        o.amountOut += uint128(amountOut);

        emit SliceExecuted(id, pv.slot, pv.amountIn, amountOut, pv.spreadBps, o.filled, o.remaining);
        if (done) emit OrderFilled(id, o.amountOut);
    }

    /// @notice Cancel an order and refund what is left. Order owner only, at any time.
    function cancel(uint256 id) external nonReentrant returns (uint256 refunded) {
        Order storage o = _orders[id];
        if (o.owner == address(0)) revert UnknownOrder();
        if (msg.sender != o.owner) revert NotAuthorized();
        if (o.cancelled || o.remaining == 0) revert OrderClosed();
        refunded = _close(id, o);
        o.cancelled = true;
        emit OrderCancelled(id, refunded);
    }

    /// @notice Hold an order: no slice fills until it is resumed. Order owner only. Cancelling and
    ///         the post-deadline refund still work while paused.
    function pause(uint256 id) external {
        Order storage o = _ownedOpen(id);
        if (o.paused) revert AlreadyInState();
        o.paused = true;
        emit OrderPaused(id);
    }

    /// @notice Let a paused order fill again. With catch-up, the slots it missed are made up over
    ///         the slots left before the deadline. Order owner only.
    function resume(uint256 id) external {
        Order storage o = _ownedOpen(id);
        if (!o.paused) revert AlreadyInState();
        o.paused = false;
        emit OrderResumed(id);
    }

    /// @notice Re-plan an open order: spread the REMAINING budget over a new schedule and rules,
    ///         starting at `p.startTime` (0 = now). Side, recipient and budget cannot change; a
    ///         paused order stays paused. Order owner only.
    function editOrder(uint256 id, EditParams calldata p) external {
        Order storage o = _ownedOpen(id);
        uint64 start = p.startTime == 0 ? uint64(block.timestamp) : p.startTime;
        _validateSchedule(o.remaining, p.slices, p.interval, start, p.deadline, p.maxSpreadBps, p.maxSlippageBps);
        _validateSize(o.zeroForOne, o.remaining, p.slices, p.minPriceWad);

        o.slices = p.slices;
        o.interval = p.interval;
        o.startTime = start;
        o.deadline = p.deadline;
        o.maxSpreadBps = p.maxSpreadBps;
        o.pauseOnTrend = p.pauseOnTrend;
        o.catchUp = p.catchUp;
        o.maxSlippageBps = p.maxSlippageBps;
        o.minPriceWad = p.minPriceWad;
        o.scheduleBudget = o.remaining;
        o.scheduleFilled = 0;
        o.lastSlotPlusOne = 0;
        emit OrderEdited(id, p.slices, p.interval, start, p.deadline);
    }

    /// @notice After the deadline, anyone may return an order's unfilled budget to its owner.
    function closeExpired(uint256 id) external nonReentrant returns (uint256 refunded) {
        Order storage o = _orders[id];
        if (o.owner == address(0)) revert UnknownOrder();
        if (o.cancelled || o.remaining == 0) revert OrderClosed();
        if (block.timestamp <= o.deadline) revert NotExpired();
        refunded = _close(id, o);
        emit OrderExpired(id, refunded);
    }

    // ------------------------------------------------------------------ views

    function getOrder(uint256 id) external view returns (Order memory) {
        return _orders[id];
    }

    /// @notice Everything an integrator needs to know about the next slice, without sending it.
    function canExecute(uint256 id) external view returns (Preview memory) {
        Order storage o = _orders[id];
        if (o.owner == address(0)) return Preview(Status.Unknown, 0, 0, 0, 0, 0, 0);
        Preview memory pv = _preview(id, o);
        // A paused hook reverts the swap itself, so the write path needs no check; keepers do.
        if (pv.status == Status.Ready && hook.paused()) pv.status = Status.Paused;
        return pv;
    }

    function ordersOf(address owner_) external view returns (uint256[] memory) {
        return _ordersOf[owner_];
    }

    function openOrderCount() external view returns (uint256) {
        return _open.length;
    }

    /// @notice A page of open order ids, for keepers. A `limit` past the end (type(uint256).max
    ///         included) returns the rest of the list.
    function openOrders(uint256 offset, uint256 limit) external view returns (uint256[] memory ids) {
        uint256 n = _open.length;
        if (offset >= n) return new uint256[](0);
        uint256 end = limit > n - offset ? n : offset + limit; // no offset + limit overflow
        ids = new uint256[](end - offset);
        for (uint256 i = offset; i < end; i++) ids[i - offset] = _open[i];
    }

    // ------------------------------------------------------------------ internals

    function _validate(OrderParams calldata p, uint64 start) internal view {
        if (p.recipient == address(this)) revert InvalidParams("recipient");
        _validateSchedule(p.amountIn, p.slices, p.interval, start, p.deadline, p.maxSpreadBps, p.maxSlippageBps);
    }

    /// @dev The schedule rules shared by createOrder and editOrder (same reason strings).
    function _validateSchedule(uint256 budget, uint32 slices, uint32 interval, uint64 start, uint64 deadline, uint16 maxSpreadBps, uint16 maxSlippageBps)
        internal
        view
    {
        if (budget == 0) revert InvalidParams("amountIn");
        if (slices == 0 || slices > MAX_SLICES) revert InvalidParams("slices");
        if (budget < slices) revert InvalidParams("amountIn below slices");
        if (interval < MIN_INTERVAL) revert InvalidParams("interval");
        if (start < block.timestamp) revert InvalidParams("startTime");
        if (maxSpreadBps > BPS || maxSlippageBps > BPS) revert InvalidParams("bps");
        // every planned slot must open strictly before the deadline, so each one has a window
        uint256 lastPlanned = uint256(start) + uint256(slices - 1) * interval;
        if (deadline <= lastPlanned) revert InvalidParams("deadline");
    }

    /// @dev v2 size rules shared by createOrder and editOrder: a planned slice must be at least the
    ///      side's minimum, and the limit price must fit 128 bits so `amountIn * minPriceWad`
    ///      (amountIn is uint128) can never overflow in `_preview`.
    function _validateSize(bool zeroForOne, uint256 budget, uint32 slices, uint256 minPriceWad) internal view {
        if (minPriceWad > type(uint128).max) revert InvalidParams("minPrice");
        uint256 minSlice = zeroForOne ? minSlice0 : minSlice1;
        if (slices != 0 && budget / slices < minSlice) revert InvalidParams("slice size");
    }

    /// @dev An existing, still-open order owned by the caller.
    function _ownedOpen(uint256 id) internal view returns (Order storage o) {
        o = _orders[id];
        if (o.owner == address(0)) revert UnknownOrder();
        if (msg.sender != o.owner) revert NotAuthorized();
        if (o.cancelled || o.remaining == 0) revert OrderClosed();
    }

    function _preview(uint256 id, Order storage o) internal view returns (Preview memory pv) {
        if (o.cancelled) return _status(pv, Status.Cancelled);
        if (o.remaining == 0) return _status(pv, Status.Filled);
        if (block.timestamp > o.deadline) return _status(pv, Status.Expired);
        if (o.paused || paused) return _status(pv, Status.Paused);
        if (block.timestamp < o.startTime) {
            pv.nextSlotAt = o.startTime;
            return _status(pv, Status.NotStarted);
        }

        // The last slot is the last one that opens strictly BEFORE the deadline: a slot opening at
        // the deadline itself would have a zero-length window, and counting it made catch-up leave
        // part of the budget for a fill that could never happen. (deadline > startTime: validated.)
        uint64 lastSlot = uint64((uint256(o.deadline) - o.startTime - 1) / o.interval);
        uint64 slot = uint64((block.timestamp - o.startTime) / o.interval);
        // only at the deadline instant itself can the clock reach past the last slot
        if (slot > lastSlot) slot = lastSlot;
        pv.slot = slot;
        uint256 next = uint256(o.startTime) + uint256(slot + 1) * o.interval;
        pv.nextSlotAt = next < o.deadline ? uint64(next) : 0;

        pv.amountIn = _sliceAmount(o, slot, lastSlot);
        if (o.lastSlotPlusOne > slot) return _status(pv, Status.WaitingForSlot);
        // v2: an edit restarts the slot count, so space the new schedule's first fill from the
        // old schedule's last one (otherwise an edit could take two fills in the same minute).
        if (o.scheduleFilled == 0) {
            uint256 last = lastFillAt[id];
            if (last != 0 && block.timestamp < last + MIN_INTERVAL) {
                pv.nextSlotAt = last + MIN_INTERVAL < o.deadline ? uint64(last + MIN_INTERVAL) : 0;
                return _status(pv, Status.WaitingForSlot);
            }
        }

        (uint256 spreadWad, uint256 feeWad) = hook.previewSpread(o.zeroForOne);
        pv.spreadBps = (spreadWad * BPS + WAD - 1) / WAD;
        if (pv.spreadBps > o.maxSpreadBps) return _status(pv, Status.SpreadTooHigh);

        // v3: the order's own side, not the trend label (which names only the larger side)
        if (o.pauseOnTrend && spreadWad > hook.kappaMin()) return _status(pv, Status.TrendAgainst);

        uint256 mid = _mid();
        bool checkSlip = o.maxSlippageBps < BPS;
        if (checkSlip && _movedAgainst(o.zeroForOne, o.maxSlippageBps, mid)) return _status(pv, Status.PriceMoved);

        pv.quoteOut = lens.quoteExactInput(o.zeroForOne, _afterFee(pv.amountIn));
        if (checkSlip && _thinFill(o, pv, mid, spreadWad, feeWad)) return _status(pv, Status.PriceMoved);
        uint256 limitOut = o.minPriceWad == 0 ? 0 : _mulDivUp(pv.amountIn, o.minPriceWad, WAD);
        if (pv.quoteOut < limitOut) return _status(pv, Status.BelowLimit);
        uint256 slipOut = pv.quoteOut * (BPS - o.maxSlippageBps) / BPS;
        pv.minOut = limitOut > slipOut ? limitOut : slipOut;
        pv.status = Status.Ready;
    }

    /// @dev This slot's input. One even share per planned slice; with catch-up, never less than
    ///      what is left spread over the slots left (so skipped slots are made up), and the
    ///      final fill always takes the rounding remainder.
    function _sliceAmount(Order storage o, uint64 slot, uint64 lastSlot) internal view returns (uint256 amt) {
        uint256 remaining = o.remaining;
        // shares of the CURRENT schedule (an edit re-plans what was left)
        uint256 base = uint256(o.scheduleBudget) / o.slices;
        amt = base;
        if (o.catchUp) {
            uint256 slotsLeft = uint256(lastSlot) - slot + 1;
            uint256 even = (remaining + slotsLeft - 1) / slotsLeft;
            if (even > amt) amt = even;
        }
        if (o.scheduleFilled + 1 >= o.slices || amt > remaining) amt = remaining;
    }

    /// @dev What a slice swaps: its input less the fill fee, which rounds down.
    function _afterFee(uint256 amountIn) internal view returns (uint256) {
        return amountIn - amountIn * fillFeeBps / BPS;
    }

    /// @dev The pool's mid now, at `AsymmetricCurve.MID_SCALE`: the same computation, on the
    ///      same kind of reserves, as the hook's own once-per-block sample.
    function _mid() internal view returns (uint256) {
        (uint256 r0, uint256 r1) = hook.reserves();
        (uint256 a, uint256 b) = hook.baseOffsets();
        return AsymmetricCurve.marginalPrice(r0, r1, a, b);
    }

    /// @dev v2 sandwich guard. True when a swap earlier in THIS block has moved the pool's mid
    ///      against this side by more than `bps`: down for zeroForOne (selling token0 gets less
    ///      token1), up for oneForZero. The reference is the hook's once-per-block sample, taken
    ///      on the reserves the block's first swap saw, so it is the price the block opened at;
    ///      no swap inside the block can move it. With no swap yet this block there is nothing
    ///      in front of the slice, so nothing to check. A multi-block move is outside this
    ///      check; the order's limit price covers that. A zero reference cannot be compared, so
    ///      it reads as moved.
    function _movedAgainst(bool zeroForOne, uint256 bps, uint256 nowMid) internal view returns (bool) {
        if (hook.lastSampledBlock() != block.number) return false;
        uint256 opened = hook.lastSampledMid();
        if (opened == 0) return true;
        return zeroForOne
            ? nowMid < FullMath.mulDiv(opened, BPS - bps, BPS)
            : nowMid > FullMath.mulDiv(opened, BPS + bps, BPS);
    }

    /// @dev v3 depth guard. True when the quote is worse than the mid, net of the fill fee and the
    ///      vol fee (on the input) and the spread (on the output), by more than the order's
    ///      slippage: the slice's own price impact is all that tolerance may absorb. A pool thinned
    ///      under the slice, at an unchanged mid, fails here.
    function _thinFill(Order storage o, Preview memory pv, uint256 mid, uint256 spreadWad, uint256 feeWad)
        internal
        view
        returns (bool)
    {
        if (mid == 0) return true;
        uint256 netIn = FullMath.mulDiv(_afterFee(pv.amountIn), WAD - feeWad, WAD);
        uint256 atMid = o.zeroForOne
            ? FullMath.mulDiv(netIn, mid, AsymmetricCurve.MID_SCALE)
            : FullMath.mulDiv(netIn, AsymmetricCurve.MID_SCALE, mid);
        uint256 fair = FullMath.mulDiv(atMid, WAD - spreadWad, WAD);
        return pv.quoteOut < FullMath.mulDiv(fair, BPS - o.maxSlippageBps, BPS);
    }

    function _close(uint256 id, Order storage o) internal returns (uint256 refunded) {
        refunded = o.remaining;
        o.refunded = uint128(refunded);
        o.remaining = 0;
        _removeOpen(id);
        (o.zeroForOne ? token0 : token1).safeTransfer(o.owner, refunded);
    }

    function _removeOpen(uint256 id) internal {
        uint256 ip1 = _openIndexPlusOne[id];
        if (ip1 == 0) return;
        uint256 last = _open[_open.length - 1];
        _open[ip1 - 1] = last;
        _openIndexPlusOne[last] = ip1;
        _open.pop();
        delete _openIndexPlusOne[id];
    }

    function _poolKey() internal view returns (PoolKey memory) {
        return PoolKey({
            currency0: Currency.wrap(address(token0)),
            currency1: Currency.wrap(address(token1)),
            fee: poolFee,
            tickSpacing: poolTickSpacing,
            hooks: IHooks(address(hook))
        });
    }

    function _status(Preview memory pv, Status s) private pure returns (Preview memory) {
        pv.status = s;
        return pv;
    }

    function _mulDivUp(uint256 a, uint256 b, uint256 d) private pure returns (uint256) {
        return (a * b + d - 1) / d;
    }
}
