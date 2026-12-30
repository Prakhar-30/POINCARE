// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareConfig} from "../../src/PoincareHook.sol";
import {McBase} from "./McBase.sol";

/// @title McSmoke - checks of the McBase harness itself (not a DESIGN shape)
/// @notice 1. The world model runs on every config: 30 blocks of price steps (regimes, jumps),
///            arbitrage and noise, every swap through `_swap` (I1, I3-I6), and the arbitrageur keeps
///            the pool near p36.
///         2. `_fresh` builds pools with arbitrary decimals, seed ratios and alpha; a pure attacker
///            round trip on them passes the exact I12 test.
///         3. Negative controls: the I12 sign test and the marking helpers return what they must on
///            hand-built inputs, so a pass elsewhere is not vacuous.
contract McSmokeTest is McBase {
    function setUp() public {
        _mcSetUp();
        _csvHeader("SMOKE", "seed,config,BT,kind,blocks,swapsOk,swapsFail,p36,mid,devBpsE4");
    }

    function testFuzz_smoke_world(uint256 seed) public {
        _episode(seed, 0x0f);
        bgOn = true;
        uint256 n = 30;
        for (uint256 i; i < n; ++i) {
            _next(1);
            _world(true);
        }
        // one more arbitrage pass in a fresh block so the final mid is the arbitraged one
        _next(1);
        _arb(arb);
        uint256 mid = _mid36();
        int256 dev = _bps(int256(mid) - int256(p36), p36); // bps * 1e4 of p36
        // fee <= 1% and spread <= 10% on every config, so the arbitrage stops at most
        // 1 / (0.99 * 0.90) - 1 = 12.23% above p36 (plus its 1 bp), or 10.9% below it. The bound
        // was 12% until the Base timing runs (0.2 s blocks), where the spread sits at its cap more
        // often and the sell side reached 12.04%.
        assertLt(dev < 0 ? -dev : dev, 1225 * 1e4, "smoke: arbitrage does not track p36");
        assertGt(swapsOk, 0, "smoke: no swap executed");
        _csv(
            "SMOKE",
            string.concat(
                _pre(),
                ",world,",
                vm.toString(n),
                ",",
                vm.toString(swapsOk),
                ",",
                vm.toString(swapsFail),
                ",",
                vm.toString(p36),
                ",",
                vm.toString(mid),
                ",",
                vm.toString(dev)
            )
        );
    }

    function testFuzz_smoke_fresh(uint256 seed) public {
        _episode(seed, 0x01);
        uint8[4] memory decs = [uint8(0), 6, 8, 18];
        uint256[4] memory alphas = [uint256(0), 5e17, 2e18, 10e18];
        PoincareConfig memory c = defaultConfig();
        c.alphaWad = alphas[_u(0, 3)];
        c.feeGamma = 5e17;
        c.feeCap = 3e15;
        c.feeFloor = 5e14;
        c.lpLockBlocks = 10;
        uint8 d0 = decs[_u(0, 3)];
        uint8 d1 = decs[_u(0, 3)];
        uint256 s0 = 10 ** uint256(d0) * _u(1e3, 1e9);
        uint256 s1 = 10 ** uint256(d1) * _u(1e3, 1e9);
        if (!_fresh(c, 0x5001, d0, d1, s0, s1)) {
            _csv("SMOKE", string.concat(_pre(), ",fresh-skip,0,0,0,0,0,0"));
            return;
        }
        uint256 b0 = _bal(key.currency0, atk);
        uint256 b1 = _bal(key.currency1, atk);
        uint256 n = _u(2, 8);
        for (uint256 i; i < n; ++i) {
            if (_coin(3000)) _next(1);
            bool zf1 = _coin(5000);
            bool exactIn = _coin(5000);
            (uint256 r0, uint256 r1) = hook.reserves();
            uint256 r = exactIn ? (zf1 ? r0 : r1) : (zf1 ? r1 : r0);
            _swap(atk, zf1, exactIn, _lu(1, r / 2));
        }
        int256 d0f = int256(_bal(key.currency0, atk)) - int256(b0);
        int256 d1f = int256(_bal(key.currency1, atk)) - int256(b1);
        assertTrue(_exactRoundTrip(d0f, d1f), "I12: fresh-pool round trip has positive value");
        _csv(
            "SMOKE",
            string.concat(
                _pre(),
                ",fresh,",
                vm.toString(n),
                ",",
                vm.toString(swapsOk),
                ",",
                vm.toString(swapsFail),
                ",",
                vm.toString(p36),
                ",",
                vm.toString(_mid36()),
                ",0"
            )
        );
    }

    function test_smoke_negativeControls() public {
        // exact sign test
        assertTrue(_piLeZero(0, 0, 10, 10));
        assertTrue(_piLeZero(-1, 0, 10, 10));
        assertFalse(_piLeZero(1, 0, 10, 10));
        assertFalse(_piLeZero(0, 1, 10, 10));
        assertTrue(_piLeZero(10, -10, 10, 10)); // exactly zero at price 1
        assertFalse(_piLeZero(11, -10, 10, 10));
        assertTrue(_piLeZero(10, -11, 10, 10));
        // 512-bit products: (2^200) * (2^100) vs (2^150) * (2^150)
        assertTrue(_piLeZero(int256(2 ** 200), -int256(2 ** 150), 2 ** 150, 2 ** 100));
        assertFalse(_piLeZero(int256(2 ** 200) + 1, -int256(2 ** 150), 2 ** 150, 2 ** 100));
        // marking: C1 at its own mid, the pool's reserves are worth 2x the quote side
        _use(0);
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 q = quoteIs0 ? r0 : r1;
        assertApproxEqRel(_tvl(), 2 * q, 1e9, "tvl = 2x quote reserve at the mid");
        // a gift to the attacker is caught by the I12 test
        assertFalse(_exactRoundTrip(1, 0));
        assertFalse(_exactRoundTrip(0, 1));
    }
}
