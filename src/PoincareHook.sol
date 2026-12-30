// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseCustomCurve} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomCurve.sol";
import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {CurrencySettler} from "@openzeppelin/uniswap-hooks/src/utils/CurrencySettler.sol";

import {Cusum} from "./libraries/Cusum.sol";
import {DirectionalSignal} from "./libraries/DirectionalSignal.sol";
import {ControlLaw} from "./libraries/ControlLaw.sol";
import {AsymmetricCurve} from "./libraries/AsymmetricCurve.sol";
import {PriceLib} from "./libraries/PriceLib.sol";

/// @notice Full injected configuration of a Poincaré pool; nothing here is baked in.
///
///         Detector: `k/h/sMax` share one scale: absolute WAD log-return units when
///         `adaptive` is false, σ-units (WAD == 1σ of the live volatility estimate)
///         when true, so thresholds breathe with the market. `clipWad` Huber-clips the
///         per-block increment (same units as k/h). `sigmaFloor` (adaptive only) floors
///         the σ̂ used for standardization so a suppressed or cold σ̂ can neither make
///         the detector trigger-happy nor divide by zero.
///
///         Control law: κ bounds and the per-block rate limit. These are security
///         parameters and stay absolute, never data-driven.
///
///         Vol fee: fee = min(feeGamma·σ̂, feeCap), regenerated each block from realized
///         volatility.
///
///         Curve base: `alphaWad` sets the symmetric virtual depth; offsets are anchored
///         at the first deposit as a₀ = α·reserve0, b₀ = α·reserve1 and thereafter scale
///         with LP share supply. 0 means plain constant-product.
///
///         v2 hardening (added after the 2026-07 Olympix scan and the 2026-10 SFS-Labs scoped
///         review, and extensively tested): `dMaxDown`, `feeFloor`, `lpLockBlocks`, `flipGuard`. Each one is
///         off at 0 / false, and with all four off the hook behaves exactly as the reviewed v1.
///         See SECURITY.md, "Changes after the reviews".
///
///         v4 (2026-12 battle test, F-1): `runGate`. Chop before a trend filled the total variation
///         the efficiency gate divides by, so a later trend read as noise. `runGate` lets a fresh run
///         of growing evidence through the gate whatever came before it. Off at 0, which is exactly v3.
struct PoincareConfig {
    // detector
    int256 k; // CUSUM slack
    int256 h; // CUSUM threshold + kappa-ramp start
    int256 sMax; // CUSUM cap + kappa-ramp saturation (<= int128.max for packing)
    uint256 lambda; // EWMA decay for D and sigma
    uint256 dFloor; // directional-efficiency gate
    bool adaptive; // standardize CUSUM increments by live sigma
    uint256 sigmaFloor; // adaptive only: min sigma used for standardization (> 0)
    uint256 clipWad; // Huber clip on the increment (> 0)
    // control law
    uint256 kappaMin;
    uint256 kappaMax;
    uint256 dMax; // max kappa change per block
    // vol fee
    uint256 feeGamma; // fee = min(feeGamma * sigma / WAD, feeCap); 0 disables
    uint256 feeCap; // hard cap, WAD fraction < WAD
    // curve base
    uint256 alphaWad; // symmetric virtual-depth multiplier; 0 == pure x*y=k
    // v2 hardening (appended; all off at 0 / false == reviewed v1 behaviour)
    uint256 dMaxDown; // max kappa FALL per block; 0 = same as dMax (symmetric, v1)
    uint256 feeFloor; // vol-fee floor, <= feeCap; 0 = no floor (v1)
    uint256 lpLockBlocks; // blocks freshly minted LP shares stay locked; 0 = no lock (v1)
    bool flipGuard; // one kappa per side, so no kappa is ever relabelled (SFS-Labs N-1; v3)
    // v4 (2026-12 battle test, F-1; appended; off at 0)
    uint256 runGate; // a side whose live evidence grew in this many samples passes the D gate; 0 = off
    // v5 (2026-12, Base's 0.2 s blocks; appended; off at 0)
    uint256 sampleInterval; // seconds between detector updates; 0 = every block (v1-v4)
}

/// @title PoincareHook - adaptive custom-curve hook
/// @notice A two-asset, custom-curve Uniswap v4 hook. Swaps are priced on a symmetric
///         (optionally deepened) constant-product base plus a volatility-scaled fee, and
///         the pool leans against detected price trends by charging a directional spread
///         on the with-trend side. Whether to lean is decided by a CUSUM quickest-change
///         detector confirmed by a directional-efficiency gate.
///
///         The detector samples at most once per block (and, with `sampleInterval`, updates its
///         statistics at most once per that many seconds), on pre-swap reserves, so
///         intra-block flashes that unwind never feed it:
///           reserves -> executable mid -> r_t = Δln(price), Huber-clipped
///                    -> DirectionalSignal (EWMA D, σ̂) + Cusum.updateCapped (evidence S)
///                    -> D >= dFloor and S past h ? -> ControlLaw -> bounded κ
///         Then per swap: vol fee (both sides) + spread κ on the with-trend side only.
///
/// @dev    Settlement is fully delegated to {BaseCustomCurve} (ERC-6909 claims,
///         take/settle, unlock); this contract only implements pricing and liquidity.
///
///         Reserves are shadow-accounted (`_res0`/`_res1`): the hook books the exact
///         amount it settles on every swap and liquidity change, rather than reading its
///         ERC-6909 claim balances, so claims donated from outside cannot move pricing,
///         the detector or redemption. See `_reserves`. The detector watches the
///         executable mid (r1+b)/(r0+a).
///
///         All detector logic lives in the view `_projectDetector`; the swap path
///         persists its result and `previewSpread`/`previewDetector` expose the same
///         projection read-only. The Lens quotes through these previews, so a quote
///         taken in a fresh block already reflects the sample the first swap of that
///         block will take: quotes match execution to the wei.
///
///         Depth safety: virtual offsets are anchored at the first deposit and scale
///         only with LP share supply. Swaps never move them, and ratio deposits and
///         withdrawals scale them homothetically, preserving the executable mid.
///         Re-anchoring offsets to current reserves per swap is round-trip drainable
///         (a two-swap counterexample empties the pool at alpha = 1) and must never
///         be reintroduced.
///
///         v3 (after both reviews, extensively tested): the owner may route a capped share of the
///         vol fee and the spread to a treasury, and the owner or a guardian may pause swaps and
///         deposits in an emergency. Neither changes a trader's price, and withdrawals are never
///         paused. See SECURITY.md, "v3: protocol revenue and emergency pause".
contract PoincareHook is BaseCustomCurve, ERC20, Ownable2Step {
    using CurrencyLibrary for Currency;
    using CurrencySettler for Currency;
    using PoolIdLibrary for PoolKey;
    using Cusum for Cusum.State;
    using DirectionalSignal for DirectionalSignal.State;

    uint256 private constant WAD = 1e18;

    /// @notice Longest LP lock a config may set (v2). About two hours of one-second blocks, a
    ///         day of twelve-second ones: long enough to outlast any same-block or next-block
    ///         strategy, short enough that a mistyped config cannot strand deposits.
    uint256 public constant MAX_LP_LOCK_BLOCKS = 7_200;

    /// @dev Locked forever in a burn address on the first deposit, so the share supply
    ///      can never be driven to dust (first-depositor / inflation guard).
    uint256 public constant MINIMUM_LIQUIDITY = 1000;

    /// @notice Cap on either protocol share, in bps: 25%, Uniswap v3's largest protocol cut.
    uint256 public constant MAX_PROTOCOL_SHARE_BPS = 2_500;
    uint256 private constant BPS = 10_000;

    /// @notice One record per sampled block: the full detector trace. Indexers and the
    ///         frontend replay detector history from these, with no trusted writer.
    event DetectorSample(
        uint256 blockNumber,
        uint256 priceWad,
        int256 r,
        int256 sPos,
        int256 sNeg,
        uint256 dWad,
        uint256 sigmaWad,
        uint256 kappaWad,
        Cusum.Trend trend,
        uint256 feeWad
    );

    event ProtocolSharesSet(uint256 spreadShareBps, uint256 feeShareBps);
    event ProtocolRecipientSet(address indexed recipient);
    event ProtocolRevenueCollected(address indexed recipient, uint256 amount0, uint256 amount1);
    event GuardianSet(address indexed guardian);
    event PausedSet(bool paused);

    // configuration (injected, validated in the constructor)
    int256 public immutable k;
    int256 public immutable thresholdH;
    int256 public immutable sMax;
    uint256 public immutable lambda;
    uint256 public immutable dFloor;
    bool public immutable adaptive;
    uint256 public immutable sigmaFloor;
    uint256 public immutable clipWad;
    uint256 public immutable kappaMin;
    uint256 public immutable kappaMax;
    uint256 public immutable dMax;
    uint256 public immutable feeGamma;
    uint256 public immutable feeCap;
    uint256 public immutable alphaWad;

    // v2 hardening (see PoincareConfig). `dMaxDown` is the effective fall rate: equal to `dMax`
    // when the config leaves it 0, so the v1 path is the symmetric limit, unchanged.
    uint256 public immutable dMaxDown;
    uint256 public immutable feeFloor;
    uint256 public immutable lpLockBlocks;
    /// @notice v4 (F-1): samples in which a side's evidence must grow, since it was last zero, to
    ///         pass the D gate; 0 = off.
    uint256 public immutable runGate;
    bool public immutable flipGuard;
    /// @notice v5: the detector's statistics advance at most once per this many seconds, so its
    ///         per-sample parameters keep their meaning whatever the chain's block time (Base makes
    ///         a block every 0.2 s; the parameters were calibrated on 1 s blocks). 0 = every block.
    ///         The block-open mid (`lastSampledMid`) is still recorded once per block.
    uint256 public immutable sampleInterval;
    /// @notice Longest `sampleInterval` a pool may be built with.
    uint256 public constant MAX_SAMPLE_INTERVAL = 60;

    /// @notice v2 JIT lock: the block from which an address's LP shares can be burned or moved
    ///         again. Set to `block.number + lpLockBlocks` on every mint to that address; 0 (never
    ///         written while `lpLockBlocks` is 0) means unlocked. Receiving shares never locks.
    mapping(address => uint256) public lpUnlockBlock;

    /// @notice The one pool this hook will accept, fixed at construction. The inherited
    ///         initializer binds whichever key reaches it first, and deployment and
    ///         initialization are separate transactions, so without this anyone could bind
    ///         the hook to a pool of their choosing in between.
    PoolId public immutable expectedPoolId;

    /// @notice The only address allowed to initialize that pool. Pinning the key alone still
    ///         let anyone initialize the intended key first, which leaves the pool usable (its
    ///         slot0 price never prices a swap here) but makes the deployer's own initialize
    ///         revert. This has no power once the pool is initialized.
    address public immutable initializer;

    // Detector state, packed to 4 slots. The downcasts are safe: sPos/sNeg live in
    // [0, sMax] with sMax <= int128.max (constructor-validated); |ewmaNet| <= ewmaTV <=
    // max|r| * WAD/(WAD-lambda) with a single-step |r| bounded by the lnWad domain
    // (~94e18), so even at lambda = WAD-1 the accumulators stay below int128.max;
    // kappa <= kappaMax < WAD < 2^63.
    int128 private _sPos;
    int128 private _sNeg; // slot 1
    int128 private _ewmaNet;
    uint128 private _ewmaTV; // slot 2
    uint64 private _kappaUp; // the spread oneForZero swaps pay (they push the price up)
    uint64 private _kappaDown; // the spread zeroForOne swaps pay
    Cusum.Trend private _trend;
    uint64 private _lastSampledBlock;
    // v3 swap-path settings ride in slot 3, which every swap already reads.
    uint16 public protocolSpreadShareBps;
    uint16 public protocolFeeShareBps;
    bool public paused;
    // v4 (F-1): samples each side's evidence grew since it was last zero, up to 255. The 16 bits that
    // were free in slot 3.
    uint8 private _runUp;
    uint8 private _runDown; // slot 3
    uint256 private _lastSampledMid; // slot 4, at AsymmetricCurve.MID_SCALE resolution
    // v5: the mid and time of the last statistics update, when `sampleInterval` != 0. With
    // sampleInterval == 0 every block sample updates the statistics and these stay unused.
    uint256 private _statMid; // slot 5
    uint64 private _statTime; // slot 6

    // Base-depth anchor, set once at the first deposit and supply-scaled after.
    uint128 private _a0;
    uint128 private _b0;
    uint256 private _supply0; // post-seed LP share supply the offsets are anchored to

    /// @dev Shadow-accounted reserves: the hook's own record of every amount it has
    ///      settled, rather than what it happens to hold. See `_reserves`. uint128 holds
    ///      3.4e20 whole tokens at 18 decimals, so the pair packs into one slot with room
    ///      the supply of any real pair cannot approach.
    uint128 private _res0;
    uint128 private _res1;

    address public protocolRecipient;

    /// @notice May pause and unpause alongside the owner.
    address public guardian;

    /// @dev The vol fee charged by this swap, carried from `_getUnspecifiedAmount` to
    ///      `_getSwapFeeAmount` for the `HookSwap` event. Transient: one swap, one value.
    ///      Previously the fee was recovered by replaying the pricing, which needed
    ///      `_reserves()` to still hold its pre-swap value; shadow reserves are updated
    ///      during pricing, so the replay would now read post-swap state and report a
    ///      wrong fee. Carrying the number the pricing already returned is both exact and
    ///      cheaper than recomputing it.
    uint256 private transient _swapFeeAmount;

    /// @dev Held across add/remove liquidity incl. settlement; `_beforeSwap` reverts while
    ///      set, so a native/callback payout recipient cannot reenter a swap mid-withdrawal
    ///      and price against half-settled reserves. Transient: lives within one tx.
    uint256 private transient _liquidityLock;

    /// @dev Restores rather than clears, so a nested call cannot release an outer lock.
    modifier lockLiquidity() {
        uint256 outer = _liquidityLock;
        _liquidityLock = 1;
        _;
        _liquidityLock = outer;
    }

    /// @dev In-memory projection of one detector step; shared by the swap path and the
    ///      read-only previews so the two can never drift. Returned by `previewDetector`, so
    ///      its layout is public ABI: new fields go at the end, existing ones keep their
    ///      position and units.
    struct DetectorSnap {
        bool advanced; // a new-block sample happened (state to persist)
        bool hasReturn; // a log-return was processed (false for the first baseline sample)
        uint256 priceWad; // sampled executable mid, WAD (only when advanced)
        int256 r; // clipped log-return (only when hasReturn)
        int256 sPos;
        int256 sNeg;
        int256 ewmaNet;
        uint256 ewmaTV;
        uint256 d;
        uint256 sigma;
        uint256 kappa; // the larger of kappaUp and kappaDown: the with-trend spread
        Cusum.Trend trend; // the side kappa is on
        uint256 offsetA; // current base offsets, returned to save a re-read
        uint256 offsetB;
        uint256 mid; // the same mid at MID_SCALE resolution, which the detector runs on
        uint256 kappaUp; // the spread each side pays (see `_spreadGiven`)
        uint256 kappaDown;
        uint256 runUp; // v4: samples the up / down evidence grew since it was last zero
        uint256 runDown;
        bool statsDue; // v5: this sample also updates the statistics (always, at sampleInterval 0); last, so the ABI keeps its order
    }

    /// @param key The pool this hook will serve. `hooks` may be left unset: the hook address
    ///        is not known before deployment when it is mined, and it can only be this hook.
    /// @param initializer_ The address that will call `PoolManager.initialize` for `key`.
    /// @param owner_ Sets the protocol split, recipient and guardian, and may pause. It cannot
    ///        touch pricing, the detector or LP funds.
    constructor(
        IPoolManager _poolManager,
        PoincareConfig memory cfg,
        PoolKey memory key,
        address initializer_,
        address owner_
    ) BaseHook(_poolManager) ERC20("Poincare LP", "POIN-LP") Ownable(owner_) {
        require(address(key.hooks) == address(0) || address(key.hooks) == address(this), "pool key cfg");
        require(key.currency0 < key.currency1, "pool key cfg");
        require(initializer_ != address(0), "pool key cfg");
        key.hooks = IHooks(address(this));
        expectedPoolId = key.toId();
        initializer = initializer_;

        require(Cusum.isValidConfig(cfg.k, cfg.h), "cusum cfg");
        require(DirectionalSignal.isValidConfig(cfg.lambda), "ewma cfg");
        // D lives in [0, WAD]; a gate above that could never open and would silently turn
        // the directional spread off for the life of the pool.
        require(cfg.dFloor <= WAD, "gate cfg");
        require(
            ControlLaw.isValidConfig(ControlLaw.Config(cfg.h, cfg.sMax, cfg.kappaMin, cfg.kappaMax, cfg.dMax)),
            "control cfg"
        );
        require(cfg.sMax <= type(int128).max, "sMax packing");
        // clip > 0 keeps the robust increment live; the upper bound keeps every hot-path
        // int256 cast of clip-derived values in range.
        require(cfg.clipWad > 0 && cfg.clipWad <= uint256(uint128(type(int128).max)), "clip cfg");
        require(!cfg.adaptive || cfg.sigmaFloor > 0, "sigmaFloor cfg");
        require(cfg.feeCap < WAD, "fee cfg");
        // v2: a floor above the cap would make the fee ignore its own cap.
        require(cfg.feeFloor <= cfg.feeCap, "fee cfg");
        require(cfg.lpLockBlocks <= MAX_LP_LOCK_BLOCKS, "lock cfg");
        // v4: the run counters saturate at 255, so a longer run could never be met.
        require(cfg.runGate <= type(uint8).max, "gate cfg");
        require(cfg.sampleInterval <= MAX_SAMPLE_INTERVAL, "interval cfg");
        // v2: a binding fall rate lets kappa lag its target, which is exactly when the SFS-Labs
        // N-1 label flip could carry one side's kappa onto the other. So a config that makes the
        // fall rate bind must also keep a kappa per side. The rate checked is the effective one:
        // dMaxDown == 0 falls back to dMax, which binds just the same when it is small.
        uint256 fallRate = cfg.dMaxDown == 0 ? cfg.dMax : cfg.dMaxDown;
        require(cfg.flipGuard || fallRate >= cfg.kappaMax - cfg.kappaMin, "control cfg");

        k = cfg.k;
        thresholdH = cfg.h;
        sMax = cfg.sMax;
        lambda = cfg.lambda;
        dFloor = cfg.dFloor;
        adaptive = cfg.adaptive;
        sigmaFloor = cfg.sigmaFloor;
        clipWad = cfg.clipWad;
        kappaMin = cfg.kappaMin;
        kappaMax = cfg.kappaMax;
        dMax = cfg.dMax;
        feeGamma = cfg.feeGamma;
        feeCap = cfg.feeCap;
        alphaWad = cfg.alphaWad;
        dMaxDown = fallRate;
        feeFloor = cfg.feeFloor;
        lpLockBlocks = cfg.lpLockBlocks;
        flipGuard = cfg.flipGuard;
        runGate = cfg.runGate;
        sampleInterval = cfg.sampleInterval;
    }

    /// @dev Bind only the pool fixed at construction, initialized by the address fixed with it;
    ///      see `expectedPoolId` and `initializer`.
    function _beforeInitialize(address sender, PoolKey calldata key, uint160 sqrtPriceX96)
        internal
        override
        returns (bytes4)
    {
        require(sender == initializer, "unauthorized initializer");
        require(PoolId.unwrap(key.toId()) == PoolId.unwrap(expectedPoolId), "unexpected pool key");
        return super._beforeInitialize(sender, key, sqrtPriceX96);
    }

    // reentrancy guard

    /// @dev Lock the whole add so nothing can reenter a swap during settlement.
    function addLiquidity(AddLiquidityParams calldata params)
        public
        payable
        override
        lockLiquidity
        returns (BalanceDelta delta)
    {
        _requireNotPaused();
        return super.addLiquidity(params);
    }

    /// @dev Lock the whole removal so a native/callback payout recipient cannot reenter
    ///      `_beforeSwap` before shares are burned. Never paused.
    function removeLiquidity(RemoveLiquidityParams calldata params)
        public
        override
        lockLiquidity
        returns (BalanceDelta delta)
    {
        return super.removeLiquidity(params);
    }

    /// @dev Block swaps while a liquidity modification is settling (see `_liquidityLock`) or
    ///      while paused.
    function _beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        internal
        override
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        require(_liquidityLock == 0, "reentrant swap");
        _requireNotPaused();
        return super._beforeSwap(sender, key, params, hookData);
    }

    // swap pricing

    /// @inheritdoc BaseCustomCurve
    /// @dev Reads pre-swap reserves, advances the detector at most once per block, then
    ///      prices through the shared pipeline: vol fee + offset base + directional spread.
    function _getUnspecifiedAmount(SwapParams calldata params) internal override returns (uint256 unspecifiedAmount) {
        (uint256 r0, uint256 r1) = _reserves();
        require(r0 > 0 && r1 > 0, "no liquidity");

        DetectorSnap memory s = _advanceDetector(r0, r1);

        bool exactInput = params.amountSpecified < 0;
        uint256 specifiedAmount = exactInput ? uint256(-params.amountSpecified) : uint256(params.amountSpecified);

        uint256 feeAmount;
        uint256 spreadAmount;
        (unspecifiedAmount, feeAmount, spreadAmount) = _price(r0, r1, s, specifiedAmount, params.zeroForOne, exactInput);
        _swapFeeAmount = feeAmount;

        // Book the flow the caller is about to settle. `BaseCustomCurve._beforeSwap` takes
        // the input and settles the output immediately after this returns, for exactly
        // these two amounts, so the shadow moves with the claim balances rather than
        // predicting them.
        _settleReserves(
            params.zeroForOne,
            exactInput ? specifiedAmount : unspecifiedAmount,
            exactInput ? unspecifiedAmount : specifiedAmount,
            feeAmount,
            spreadAmount
        );
    }

    /// @dev Split out of `_getUnspecifiedAmount` to stay within the legacy codegen stack limit.
    function _price(
        uint256 r0,
        uint256 r1,
        DetectorSnap memory s,
        uint256 specifiedAmount,
        bool zeroForOne,
        bool exactInput
    ) private view returns (uint256, uint256, uint256) {
        uint256 spread = _spreadGiven(s.kappaUp, s.kappaDown, zeroForOne);
        uint256 feeWad = _volFee(s.sigma);
        return exactInput
            ? AsymmetricCurve.swapExactInPriced(
                r0, r1, s.offsetA, s.offsetB, specifiedAmount, zeroForOne, spread, feeWad
            )
            : AsymmetricCurve.swapExactOutPriced(
                r0, r1, s.offsetA, s.offsetB, specifiedAmount, zeroForOne, spread, feeWad
            );
    }

    /// @dev Apply one swap's flow to the shadow reserves, minus the protocol's cut: a share of
    ///      the fee (input token) and of the spread (output token), never of principal, so the
    ///      LP reserves stay on or above the curve the swap was priced on. The cut stays in the
    ///      hook's claims but outside the shadow, which is what `protocolRevenue` reports.
    ///      Output is strictly below its reserve (`AsymmetricCurve` enforces it).
    function _settleReserves(
        bool zeroForOne,
        uint256 amountIn,
        uint256 amountOut,
        uint256 feeAmount,
        uint256 spreadAmount
    ) private {
        (uint256 r0, uint256 r1) = _reserves();
        (uint256 rIn, uint256 rOut) = zeroForOne ? (r0, r1) : (r1, r0);
        rIn += amountIn - feeAmount * protocolFeeShareBps / BPS;
        unchecked {
            // amountOut < rOut, so nothing underflows. With a deep base the spread is measured
            // on the virtual curve and can exceed what the real reserve kept, so the share is
            // taken of what it kept (always leaving at least 1). Both factors fit in 128 bits.
            uint256 kept = rOut - amountOut - 1;
            if (spreadAmount < kept) kept = spreadAmount;
            rOut -= amountOut + kept * protocolSpreadShareBps / BPS;
        }
        (r0, r1) = zeroForOne ? (rIn, rOut) : (rOut, rIn);
        _writeReserves(r0, r1);
    }

    /// @dev The single write path for the shadow, so the downcast is checked in one place.
    function _writeReserves(uint256 r0, uint256 r1) private {
        require(r0 <= type(uint128).max && r1 <= type(uint128).max, "reserve overflow");
        _res0 = uint128(r0);
        _res1 = uint128(r1);
    }

    /// @inheritdoc BaseCustomCurve
    /// @dev Reports the whole vol fee (LP and protocol shares) for the `HookSwap` event only;
    ///      the fee itself is charged inside `_getUnspecifiedAmount`. That is also
    ///      where the number comes from: pricing already returns the exact split, so it is
    ///      carried across rather than recomputed.
    function _getSwapFeeAmount(SwapParams calldata, uint256) internal view override returns (uint256 swapFeeAmount) {
        return _swapFeeAmount;
    }

    // protocol revenue and emergency pause

    function setProtocolShares(uint16 spreadShareBps, uint16 feeShareBps) external onlyOwner {
        require(spreadShareBps <= MAX_PROTOCOL_SHARE_BPS && feeShareBps <= MAX_PROTOCOL_SHARE_BPS, "share cap");
        protocolSpreadShareBps = spreadShareBps;
        protocolFeeShareBps = feeShareBps;
        emit ProtocolSharesSet(spreadShareBps, feeShareBps);
    }

    function setProtocolRecipient(address recipient) external onlyOwner {
        require(recipient != address(0), "zero recipient");
        protocolRecipient = recipient;
        emit ProtocolRecipientSet(recipient);
    }

    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @notice Stop or resume swaps and deposits. Withdrawals and revenue collection stay open.
    ///         The guardian can only stop: resuming takes the owner (a timelock), so a resume is
    ///         public in advance and LPs can leave at the pre-pause price before trading reopens.
    function setPaused(bool paused_) external {
        require(msg.sender == owner() || (paused_ && msg.sender == guardian), "not pauser");
        paused = paused_;
        emit PausedSet(paused_);
    }

    /// @dev A renounced owner would freeze the recipient and guardian for good.
    function renounceOwnership() public pure override {
        revert("renounce disabled");
    }

    /// @notice Uncollected protocol revenue: every claim the hook holds beyond the LP reserves
    ///         (the protocol's cuts, plus anything donated).
    function protocolRevenue() public view returns (uint256 amount0, uint256 amount1) {
        (uint256 c0, uint256 c1) = claimReserves();
        (uint256 r0, uint256 r1) = _reserves();
        return (c0 - r0, c1 - r1);
    }

    /// @notice Pay `protocolRevenue` to `protocolRecipient` as plain tokens. Anyone may call;
    ///         the destination is the owner's. Holds the liquidity lock so a native-ETH
    ///         recipient cannot reenter a swap mid-payout.
    function collectProtocolRevenue() external lockLiquidity {
        require(protocolRecipient != address(0), "no recipient");
        poolManager.unlock("");
    }

    /// @dev An empty payload is a revenue payout: only `collectProtocolRevenue` sends one, and
    ///      the PoolManager only calls back the contract that unlocked it.
    function unlockCallback(bytes calldata rawData) public override onlyPoolManager returns (bytes memory) {
        if (rawData.length != 0) return super.unlockCallback(rawData);
        (uint256 amount0, uint256 amount1) = protocolRevenue();
        address recipient = protocolRecipient;
        PoolKey memory key = poolKey();
        _payOut(key.currency0, recipient, amount0);
        _payOut(key.currency1, recipient, amount1);
        emit ProtocolRevenueCollected(recipient, amount0, amount1);
        return "";
    }

    /// @dev Burn `amount` of the hook's claims and send the tokens to `to`. Skips zero, which
    ///      some tokens reject.
    function _payOut(Currency currency, address to, uint256 amount) private {
        if (amount == 0) return;
        currency.settle(poolManager, address(this), amount, true);
        currency.take(poolManager, to, amount, false);
    }

    function _requireNotPaused() private view {
        require(!paused, "paused");
    }

    // detector core

    /// @dev The full detector step as a pure projection of current state + reserves.
    ///      Consumed by the swap path (persisted), by `previewSpread`/`previewDetector`
    ///      (read-only), and through those by the Lens. If this block already sampled or
    ///      the pool is empty, the stored state is returned unchanged.
    function _projectDetector(uint256 r0, uint256 r1) internal view returns (DetectorSnap memory s) {
        (s.offsetA, s.offsetB) = _baseOffsets();
        s.sPos = _sPos;
        s.sNeg = _sNeg;
        s.ewmaNet = _ewmaNet;
        s.ewmaTV = _ewmaTV;
        s.kappaUp = _kappaUp;
        s.kappaDown = _kappaDown;
        s.kappa = s.kappaUp > s.kappaDown ? s.kappaUp : s.kappaDown;
        s.trend = _trend;
        s.runUp = _runUp;
        s.runDown = _runDown;

        DirectionalSignal.State memory sig = DirectionalSignal.State(s.ewmaNet, s.ewmaTV);
        s.d = sig.signal();
        s.sigma = sig.sigmaWad(lambda);

        if (block.number == _lastSampledBlock || r0 == 0 || r1 == 0) return s;

        // The mid is taken at MID_SCALE, not WAD: a WAD mid floors small raw-unit ratios to a
        // handful of units, aliasing real moves into large apparent log-returns. Nonzero
        // reserves are still not enough at a truly extreme ratio, where even this can floor
        // to 0. Skip the sample (no 0 baseline to blind the detector, no lnWad(0) revert)
        // and fall back to stored state so the swap still prices.
        uint256 mid = AsymmetricCurve.marginalPrice(r0, r1, s.offsetA, s.offsetB);
        if (mid == 0) return s;

        s.advanced = true;
        s.mid = mid;
        s.priceWad = _midToWad(mid);
        // v5: with an interval, the statistics move once per `sampleInterval` seconds, and the
        // return is taken from the mid of the last statistics update, not of the last block.
        uint256 prev = _lastSampledMid;
        if (sampleInterval != 0) {
            if (_statMid != 0 && block.timestamp < uint256(_statTime) + sampleInterval) return s;
            prev = _statMid;
        }
        s.statsDue = true;
        if (prev == 0) return s; // first ever sample: establish the baseline, no return yet

        s.hasReturn = true;
        int256 r = PriceLib.logReturnWad(prev, s.mid);

        // Huber clip + (adaptive) standardization. Sigma is taken BEFORE folding this
        // sample, so a sample is never standardized by itself, and the clip bounds any
        // single block's influence on both sigma and the evidence: inflating sigma takes
        // multiple blocks of real (arbitraged) price movement.
        int256 inc; // what the CUSUM eats: r, or r/sigma in adaptive mode
        if (adaptive) {
            uint256 sigmaEff = s.sigma < sigmaFloor ? sigmaFloor : s.sigma;
            int256 rCap = int256(FullMath.mulDiv(clipWad, sigmaEff, WAD));
            if (r > rCap) r = rCap;
            else if (r < -rCap) r = -rCap;
            inc = r >= 0
                ? int256(FullMath.mulDiv(uint256(r), WAD, sigmaEff))
                : -int256(FullMath.mulDiv(uint256(-r), WAD, sigmaEff));
        } else {
            int256 rCap = int256(clipWad);
            if (r > rCap) r = rCap;
            else if (r < -rCap) r = -rCap;
            inc = r;
        }
        s.r = r;

        sig = sig.update(r, lambda);
        s.ewmaNet = sig.ewmaNet;
        s.ewmaTV = sig.ewmaTV;
        s.d = sig.signal();
        s.sigma = sig.sigmaWad(lambda);

        Cusum.State memory cs = Cusum.State(s.sPos, s.sNeg).updateCapped(inc, k, sMax);
        s.sPos = cs.sPos;
        s.sNeg = cs.sNeg;

        ControlLaw.Config memory law = ControlLaw.Config(thresholdH, sMax, kappaMin, kappaMax, dMax);
        // Directional-efficiency gate: asymmetry engages only if the move is genuinely
        // directional; otherwise feed zero evidence so kappa ramps back down.
        bool live = s.d >= dFloor;
        // v4 (F-1): enough samples that grew one side's evidence (inc beyond the slack) pass the
        // gate for that side even when earlier chop still fills the total variation. The count
        // lasts as long as the evidence does, so a small counter-trade cannot restart it. The gate
        // adds no evidence of its own: the spread still needs the CUSUM beyond h, so all that
        // changes is that stale variation can no longer veto a fresh trend.
        s.runUp = cs.sPos == 0 ? 0 : _nextRun(s.runUp, inc > k);
        s.runDown = cs.sNeg == 0 ? 0 : _nextRun(s.runDown, -inc > k);

        if (flipGuard) {
            // v3 (audit, 2026-12): one kappa per side, each fed only by its own side's evidence
            // and each falling at the slow rate. Nothing is relabelled, so a counter-move cannot
            // carry one side's kappa onto the other (SFS-Labs N-1), and a pre-armed opposite
            // label cannot hold back the spread of the side the price is taking.
            s.kappaUp = ControlLaw.step(s.kappaUp, _live(live, s.runUp) ? cs.sPos : int256(0), law, dMaxDown);
            s.kappaDown = ControlLaw.step(s.kappaDown, _live(live, s.runDown) ? cs.sNeg : int256(0), law, dMaxDown);
            // the label names the side paying more, and None once they are level again
            s.trend = s.kappaUp > s.kappaDown
                ? Cusum.Trend.Up
                : s.kappaUp < s.kappaDown ? Cusum.Trend.Down : Cusum.Trend.None;
        } else {
            // v1: one kappa, labelled by the dominant evidence, which re-labels it at once.
            (Cusum.Trend dir, int256 evidence) =
                cs.sPos >= cs.sNeg ? (Cusum.Trend.Up, cs.sPos) : (Cusum.Trend.Down, cs.sNeg);
            int256 gatedEvidence = _live(live, dir == Cusum.Trend.Up ? s.runUp : s.runDown) ? evidence : int256(0);
            s.kappa = ControlLaw.step(s.kappa, gatedEvidence, law, dMaxDown);
            if (gatedEvidence > 0) s.trend = dir;
            (s.kappaUp, s.kappaDown) = s.trend == Cusum.Trend.Up
                ? (s.kappa, uint256(0))
                : s.trend == Cusum.Trend.Down ? (uint256(0), s.kappa) : (uint256(0), uint256(0));
        }
        s.kappa = s.kappaUp > s.kappaDown ? s.kappaUp : s.kappaDown;
    }

    /// @dev v4 (F-1): the run counter after one sample: +1 (saturating at 255) if the side's
    ///      evidence grew. The caller clears it once that evidence is gone, so one small
    ///      counter-trade does not restart the count.
    function _nextRun(uint256 run, bool grew) private pure returns (uint256) {
        return grew && run < type(uint8).max ? run + 1 : run;
    }

    /// @dev v4 (F-1): a side passes the gate on D, or on `runGate` such samples (when set).
    function _live(bool dOpen, uint256 run) private view returns (bool) {
        return dOpen || (runGate != 0 && run >= runGate);
    }

    /// @dev Project, persist if a new block was sampled, and emit the detector trace.
    function _advanceDetector(uint256 r0, uint256 r1) internal returns (DetectorSnap memory s) {
        s = _projectDetector(r0, r1);
        if (!s.advanced) return s;

        _lastSampledMid = s.mid;
        _lastSampledBlock = uint64(block.number);
        if (s.statsDue && sampleInterval != 0) {
            _statMid = s.mid;
            _statTime = uint64(block.timestamp);
        }
        if (!s.hasReturn) return s; // baseline sample, or between statistics updates: unchanged

        _sPos = int128(s.sPos);
        _sNeg = int128(s.sNeg);
        _ewmaNet = int128(s.ewmaNet);
        _ewmaTV = uint128(s.ewmaTV);
        _kappaUp = uint64(s.kappaUp);
        _kappaDown = uint64(s.kappaDown);
        _trend = s.trend;
        _runUp = uint8(s.runUp);
        _runDown = uint8(s.runDown);

        emit DetectorSample(
            block.number, s.priceWad, s.r, s.sPos, s.sNeg, s.d, s.sigma, s.kappa, s.trend, _volFee(s.sigma)
        );
    }

    /// @dev The spread a swap in direction `zeroForOne` pays: buying token0 (oneForZero)
    ///      pushes the price up and pays kappaUp, selling it pays kappaDown. Each side pays its
    ///      own: charging only the larger would let one counter-trade switch the trend's spread
    ///      off (the dodge). The one place this mapping exists.
    function _spreadGiven(uint256 kappaUp, uint256 kappaDown, bool zeroForOne) internal pure returns (uint256) {
        return zeroForOne ? kappaDown : kappaUp;
    }

    /// @dev Vol fee from the stored sigma (current as of the last sample).
    function _storedFeeWad() internal view returns (uint256) {
        return _volFee(DirectionalSignal.State(_ewmaNet, _ewmaTV).sigmaWad(lambda));
    }

    /// @dev The one place the vol fee is computed: min(feeGamma·σ̂, feeCap), floored at
    ///      `feeFloor` (v2; 0 == the v1 fee exactly).
    function _volFee(uint256 sigma) internal view returns (uint256) {
        return ControlLaw.volFee(sigma, feeGamma, feeCap, feeFloor);
    }

    // liquidity (hook-owned; deposits at the current reserve ratio)

    /// @inheritdoc BaseCustomCurve
    function _getAmountIn(AddLiquidityParams memory params)
        internal
        override
        returns (uint256 amount0, uint256 amount1, uint256 shares)
    {
        (uint256 r0, uint256 r1) = _reserves();
        uint256 supply = totalSupply();

        if (supply == 0) {
            // First deposit seeds the curve; shares = geometric mean. MINIMUM_LIQUIDITY is
            // locked on the first mint (see `_mint`) so supply can't be driven to dust.
            amount0 = params.amount0Desired;
            amount1 = params.amount1Desired;
            shares = Math.sqrt(amount0 * amount1);
            require(shares > MINIMUM_LIQUIDITY, "insufficient");

            // Anchor the symmetric virtual depth to the seed. Offsets thereafter scale
            // with the share supply (see `_baseOffsets`), preserving the executable mid
            // exactly across ratio deposits/withdrawals.
            if (alphaWad != 0) {
                uint256 a0 = FullMath.mulDiv(alphaWad, amount0, WAD);
                uint256 b0 = FullMath.mulDiv(alphaWad, amount1, WAD);
                require(a0 <= type(uint128).max && b0 <= type(uint128).max, "offset overflow");
                // Both offsets must be nonzero: the mid is (r1+b)/(r0+a), so a seed that
                // floors one offset to 0 while the other stays positive anchors the curve
                // off the seeded ratio, opening an arb seam. Reject it.
                require(a0 > 0 && b0 > 0, "offset seed too small");
                _a0 = uint128(a0);
                _b0 = uint128(b0);
                _supply0 = shares;
            }
        } else {
            // Add at the current reserve ratio; take the side that limits.
            uint256 amount1Optimal = FullMath.mulDiv(params.amount0Desired, r1, r0);
            if (amount1Optimal <= params.amount1Desired) {
                amount0 = params.amount0Desired;
                amount1 = amount1Optimal;
            } else {
                amount0 = FullMath.mulDiv(params.amount1Desired, r0, r1);
                amount1 = params.amount1Desired;
            }
            // Price the mint off the scarcer funded side. Pricing off full token0 while the
            // token1 counterpart floors down would mint claims token1 never backed, letting
            // an under-funded add skim the scarce reserve on withdrawal. min() rounds against
            // the depositor; both-sides-positive rejects the zero-counterpart add.
            require(amount0 > 0 && amount1 > 0, "insufficient");
            shares = Math.min(FullMath.mulDiv(amount0, supply, r0), FullMath.mulDiv(amount1, supply, r1));
            require(shares > 0, "insufficient");
        }
    }

    /// @inheritdoc BaseCustomCurve
    function _getAmountOut(RemoveLiquidityParams memory params)
        internal
        override
        returns (uint256 amount0, uint256 amount1, uint256 shares)
    {
        (uint256 r0, uint256 r1) = _reserves();
        uint256 supply = totalSupply();
        shares = params.liquidity;
        amount0 = FullMath.mulDiv(shares, r0, supply);
        amount1 = FullMath.mulDiv(shares, r1, supply);
        // Both sides floor, so a dust burn could destroy shares for nothing; refuse it.
        require(amount0 > 0 || amount1 > 0, "insufficient");
    }

    /// @dev Called after `_modifyLiquidity` has already settled, so `callerDelta` is the
    ///      flow that actually happened rather than the one we asked for.
    function _mint(AddLiquidityParams memory, BalanceDelta callerDelta, BalanceDelta, uint256 shares)
        internal
        override
    {
        _bookLiquidity(callerDelta);
        if (totalSupply() == 0) {
            _mint(address(0xdead), MINIMUM_LIQUIDITY);
            _mint(msg.sender, shares - MINIMUM_LIQUIDITY);
        } else {
            _mint(msg.sender, shares);
        }
        // v2 JIT lock: the depositor's whole balance stays put for `lpLockBlocks` blocks.
        if (lpLockBlocks != 0) lpUnlockBlock[msg.sender] = block.number + lpLockBlocks;
    }

    function _burn(RemoveLiquidityParams memory, BalanceDelta callerDelta, BalanceDelta, uint256 shares)
        internal
        override
    {
        _bookLiquidity(callerDelta);
        _burn(msg.sender, shares);
    }

    /// @dev v2 JIT lock. Shares minted in the last `lpLockBlocks` blocks can neither be burned
    ///      (removeLiquidity) nor transferred, so liquidity added just in front of a swap has to
    ///      stay in through the following blocks' arbitrage instead of leaving in the same block.
    ///      Mints are never blocked. Only the sender's own lock is checked and a transfer never
    ///      locks its recipient, so no one can lock someone else's shares. Off (v1): one
    ///      immutable read and nothing else.
    function _update(address from, address to, uint256 value) internal override {
        // a zero-value transfer moves nothing, so ERC-20 integrations that send one never hit the lock
        if (value != 0 && lpLockBlocks != 0 && from != address(0) && block.number < lpUnlockBlock[from]) {
            revert("lp locked");
        }
        super._update(from, to, value);
    }

    /// @dev Apply a settled liquidity modification to the shadow reserves.
    ///
    ///      `callerDelta` is signed from the CALLER's side: negative means they paid it in,
    ///      positive means they took it out. The hook's reserve therefore moves by the
    ///      negation, which makes adds and removes the same line of arithmetic rather than
    ///      two branches that could disagree. `BaseCustomCurve` always reports a zero fee
    ///      delta, so `callerDelta` is pure principal.
    function _bookLiquidity(BalanceDelta callerDelta) private {
        (uint256 r0, uint256 r1) = _reserves();
        _writeReserves(
            uint256(int256(r0) - int256(callerDelta.amount0())), uint256(int256(r1) - int256(callerDelta.amount1()))
        );
    }

    // views

    /// @notice Current reserves: the hook's own record of what it has settled.
    /// @dev Shadow-accounted rather than read from the chain. The hook holds its reserves
    ///      as ERC-6909 claims, and claims are transferable, so anyone could send claims to
    ///      this contract and move what a live `balanceOf` reports. That mattered: the
    ///      detector samples the reserve-implied price once per block, so a donation was a
    ///      way to nudge the statistic without trading, and share pricing read the same
    ///      number. Booking every settled amount instead makes both immune to anything the
    ///      hook did not itself settle.
    ///
    ///      The shadow only ever moves in `_settleReserves` (swaps) and `_bookLiquidity`
    ///      (add/remove), each applying the exact amount `BaseCustomCurve` settles in the
    ///      same call, less the protocol's cut. It can therefore never exceed the real claim
    ///      balance, which is the safe direction: a payout is always backed.
    ///      `invariant_shadowReservesBackedByClaims` asserts it across randomized op sequences.
    ///
    ///      Donated claims never reach LPs (withdrawals are priced off the shadow); they count
    ///      as protocol revenue, which removes any reason to donate.
    function _reserves() internal view returns (uint256 r0, uint256 r1) {
        return (_res0, _res1);
    }

    /// @notice The hook's live ERC-6909 claim balances: LP reserves plus protocol revenue.
    function claimReserves() public view returns (uint256 c0, uint256 c1) {
        PoolKey memory key = poolKey();
        c0 = poolManager.balanceOf(address(this), key.currency0.toId());
        c1 = poolManager.balanceOf(address(this), key.currency1.toId());
    }

    /// @dev Current base offsets: the seed anchor scaled by the LP share supply.
    function _baseOffsets() internal view returns (uint256 a, uint256 b) {
        if (alphaWad == 0) return (0, 0);
        uint256 s0 = _supply0;
        if (s0 == 0) return (0, 0); // not yet seeded
        uint256 supply = totalSupply();
        a = FullMath.mulDiv(_a0, supply, s0);
        b = FullMath.mulDiv(_b0, supply, s0);
    }

    /// @notice Expose reserves and detector state for routers / the Lens (read-only).
    function reserves() external view returns (uint256 r0, uint256 r1) {
        return _reserves();
    }

    /// @notice Current asymmetry intensity κ (WAD spread fraction), as of the last sample.
    function kappa() external view returns (uint256) {
        return _kappaUp > _kappaDown ? _kappaUp : _kappaDown;
    }

    /// @notice Current detected trend direction, as of the last sample.
    function trend() external view returns (Cusum.Trend) {
        return _trend;
    }

    /// @notice Executable mid sampled at the last detector update (WAD).
    function lastSampledPriceWad() external view returns (uint256) {
        return _midToWad(_lastSampledMid);
    }

    /// @notice The same mid at `AsymmetricCurve.MID_SCALE`, the resolution the detector runs at.
    ///         Compare against `AsymmetricCurve.marginalPrice` of the current reserves; WAD can
    ///         floor a low-price pair's mid to a few units.
    function lastSampledMid() external view returns (uint256) {
        return _lastSampledMid;
    }

    /// @dev The detector keeps its mid at MID_SCALE; every price field it reports in WAD is
    ///      this, exactly `AsymmetricCurve.marginalPriceWad` of the same reserves.
    function _midToWad(uint256 mid) private pure returns (uint256) {
        return mid / (AsymmetricCurve.MID_SCALE / WAD);
    }

    /// @notice Block of the last detector update.
    function lastSampledBlock() external view returns (uint256) {
        return _lastSampledBlock;
    }

    /// @notice The two one-sided CUSUM statistics: the evidence climbing toward `thresholdH`.
    function cusumState() external view returns (int256 sPos, int256 sNeg) {
        return (_sPos, _sNeg);
    }

    /// @notice The raw EWMA accumulators behind D and σ̂.
    function signalState() external view returns (int256 ewmaNet, uint256 ewmaTV) {
        return (_ewmaNet, _ewmaTV);
    }

    /// @notice Current directional-efficiency D (WAD) implied by the detector state.
    function directionalEfficiency() external view returns (uint256) {
        return DirectionalSignal.State(_ewmaNet, _ewmaTV).signal();
    }

    /// @notice Live volatility estimate σ̂ (WAD), as of the last sample.
    function sigmaWad() external view returns (uint256) {
        return DirectionalSignal.State(_ewmaNet, _ewmaTV).sigmaWad(lambda);
    }

    /// @notice Vol fee implied by the stored σ̂ (WAD fraction).
    function currentFeeWad() external view returns (uint256) {
        return _storedFeeWad();
    }

    /// @notice Current symmetric base offsets (a on token0, b on token1). (0,0) == pure x·y=k.
    function baseOffsets() external view returns (uint256 a, uint256 b) {
        return _baseOffsets();
    }

    /// @notice The directional spread a swap in `zeroForOne` direction pays under the STORED
    ///         detector state (WAD fraction). See `previewSpread` for the value the next swap
    ///         of a fresh block will actually pay.
    function effectiveSpread(bool zeroForOne) external view returns (uint256) {
        return _spreadGiven(_kappaUp, _kappaDown, zeroForOne);
    }

    /// @notice The spread and vol fee a swap in `zeroForOne` direction will pay THIS block,
    ///         including the once-per-block detector sample the first swap would take. This is
    ///         what the Lens quotes with, so quotes match execution across block boundaries.
    function previewSpread(bool zeroForOne) external view returns (uint256 spreadWad, uint256 feeWad) {
        (uint256 r0, uint256 r1) = _reserves();
        DetectorSnap memory s = _projectDetector(r0, r1);
        spreadWad = _spreadGiven(s.kappaUp, s.kappaDown, zeroForOne);
        feeWad = _volFee(s.sigma);
    }

    /// @notice Full projected detector state for this block (identity if already sampled).
    function previewDetector() external view returns (DetectorSnap memory s) {
        (uint256 r0, uint256 r1) = _reserves();
        return _projectDetector(r0, r1);
    }
}
