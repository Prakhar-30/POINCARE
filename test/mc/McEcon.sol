// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {FixedPointMathLib} from "solady/utils/FixedPointMathLib.sol";
import {McBase} from "./McBase.sol";

/// @title McEcon - helpers shared by the economic shapes S3, S4, S6, S7 (DESIGN.md §5.4)
/// @notice Adds to McBase, without changing it:
///         - a world step whose external drift and volatility are per SECOND, so BT = 2 s (Base)
///           sees mu*2 and sigma*sqrt(2) per block against BT = 1 s (Unichain);
///         - a fixed RNG stream per world block (`_bgAt`), so the attacked branch and the
///           counterfactual branch of a snapshot replay the identical random path even when the
///           attacker's own actions consume randomness;
///         - `_pushTo`, a closed-form trade that moves the pool mid to a target;
///         - flow marking (`_flow`) and a snapshot pair that also restores block number/time.
abstract contract McEcon is McBase {
    /// @dev Randomness stream reserved for world block i of an episode (disjoint from the counter).
    function _streamAt(uint256 i) internal {
        nonce = 1e15 + i * 1e4;
    }

    /// @dev One block of the external price, per-second drift and vol: mu*BT, sigma*sqrt(BT).
    function _pxBT() internal {
        if (regimeLeft == 0) _newRegime();
        --regimeLeft;
        int256 mu = muWad * int256(BT);
        uint256 sg = BT == 2 ? sigmaW * 14_142 / 10_000 : sigmaW;
        int256 ret = mu + _normal() * int256(sg) / 1e18;
        if (_coin(50)) {
            uint256 j = _u(2e16, 2e17);
            ret += _coin(5000)
                ? FixedPointMathLib.lnWad(int256(1e18 + j))
                : FixedPointMathLib.lnWad(int256(1e18 - j));
        }
        p36 = FullMath.mulDiv(p36, uint256(FixedPointMathLib.expWad(ret)), 1e18);
        if (p36 == 0) p36 = 1;
    }

    /// @notice World block i on its own RNG stream: optional price step, arbitrage, noise.
    function _bgAt(uint256 i, bool movePrice, bool arbOn, bool noiseOn) internal {
        uint256 saved = nonce;
        _streamAt(i);
        if (movePrice) _pxBT();
        if (arbOn) _arb(arb);
        if (noiseOn) _noise(noise);
        nonce = saved;
    }

    /// @notice Move the pool mid to `tgt` (1e36 scale) with one exact-out swap on the offset curve
    ///         (fee and spread are paid on top; the mid lands at ~tgt). Returns the swap result and
    ///         the side (zf1 = sold token0).
    function _pushTo(address who, uint256 tgt) internal returns (bool ok, uint256 paid, uint256 got, bool zf1) {
        uint256 m = _mid36();
        if (tgt == m || m == 0 || tgt == 0) return (false, 0, 0, false);
        uint256 out = tgt > m ? _outUp(m, tgt) : _outDown(m, tgt);
        if (out == 0) return (false, 0, 0, false);
        zf1 = tgt < m;
        (ok, paid, got) = _swap(who, zf1, false, out);
    }

    /// @dev token0 out that lifts the mid from m to tgt: X - X*sqrt(m/tgt).
    function _outUp(uint256 m, uint256 tgt) internal view returns (uint256) {
        (uint256 r0,) = hook.reserves();
        (uint256 a,) = hook.baseOffsets();
        uint256 X = r0 + a;
        uint256 x2 = FullMath.mulDiv(X, FixedPointMathLib.sqrt(FullMath.mulDiv(m, 1e36, tgt)), 1e18);
        if (x2 >= X) return 0;
        uint256 out = X - x2;
        return out >= r0 ? r0 - 1 : out;
    }

    /// @dev token1 out that lowers the mid from m to tgt: Y - Y*sqrt(tgt/m).
    function _outDown(uint256 m, uint256 tgt) internal view returns (uint256) {
        (, uint256 r1) = hook.reserves();
        (, uint256 b) = hook.baseOffsets();
        uint256 Y = r1 + b;
        uint256 y2 = FullMath.mulDiv(Y, FixedPointMathLib.sqrt(FullMath.mulDiv(tgt, 1e36, m)), 1e18);
        if (y2 >= Y) return 0;
        uint256 out = Y - y2;
        return out >= r1 ? r1 - 1 : out;
    }

    /// @notice Buy `out` of token0 (up = true) or of token1 (up = false), exact-out.
    function _buy(address who, bool up, uint256 out) internal returns (bool ok, uint256 paid, uint256 got) {
        return _swap(who, !up, false, out);
    }

    struct Bal {
        uint256 b0;
        uint256 b1;
    }

    function _snap(address who) internal view returns (Bal memory s) {
        s.b0 = _bal(key.currency0, who);
        s.b1 = _bal(key.currency1, who);
    }

    /// @notice Net token flow of `who` since `s`.
    function _flow(address who, Bal memory s) internal view returns (int256 d0, int256 d1) {
        d0 = int256(_bal(key.currency0, who)) - int256(s.b0);
        d1 = int256(_bal(key.currency1, who)) - int256(s.b1);
    }

    /// @notice Flow of `who` since `s` plus its LP shares at redemption value, marked at p36.
    function _pnl(address who, Bal memory s) internal view returns (int256) {
        (int256 d0, int256 d1) = _flow(who, s);
        return _val(d0, d1, p36) + _lpVal(who);
    }

    struct Clock {
        uint256 snap;
        uint256 blk;
        uint256 ts;
    }

    function _fork() internal returns (Clock memory c) {
        c.snap = vm.snapshotState();
        c.blk = block.number;
        c.ts = block.timestamp;
    }

    /// @notice Back to the fork point (state, block number and time).
    function _back(Clock memory c) internal {
        vm.revertToState(c.snap);
        vm.roll(c.blk);
        vm.warp(c.ts);
    }

    /// @notice Spread (WAD) a buyer of token0 (up) or of token1 (!up) would pay now.
    function _spreadFor(bool up) internal view returns (uint256 s, uint256 f) {
        (s, f) = hook.previewSpread(!up);
    }

    function _s(int256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }

    function _su(uint256 v) internal pure returns (string memory) {
        return vm.toString(v);
    }
}
