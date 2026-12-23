// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";

import {McGroupC, McDonor} from "./McGroupC.sol";

/// @title S13 - first depositor / donation on fresh launch pools (DESIGN.md §5.4, family F8)
/// @notice Each episode creates a FRESH launch pool through the real factory (token vs native ETH,
///         launch config), created by the attacker (front-run) or by the team. The attacker then:
///         - seeds dust at p_seed / P_ext log-uniform in [1e-6, 1e6] (80%) or does not seed (20%);
///         - donates ERC-6909 claims (ETH or token) to the hook and raw tokens to the hook and to
///           the PoolManager, before and/or after the seed;
///         - optionally inflates the value of one share with self-paid round-trip swaps (R8b).
///         The honest team then deposits 1-1,000x the seed's value at P_ext (or 0.001-100 ETH when
///         there is no seed), with mins on (99% of each side) or off. Then the attacker arbitrages
///         the pool toward P_ext for up to 10 blocks, everyone exits after the lock and revenue is
///         collected (to the treasury).
///         Metrics: team P&L vs holding at P_ext (bps of its deposit), attacker Π (flows at P_ext,
///         dust, donations, arbitrage and LP redemption included), whether the team's add reverted.
///         Pass: I7 (every exit succeeds); I1 and the exact ledger (PM balance == claims + raw
///         donations to the PM); donations never reach the attacker (they end at the treasury);
///         with mins on: the team's add reverts or its loss <= fee + 1% of its deposit, and Π <= 0.
contract McS13FirstDepositTest is McGroupC {
    using CurrencyLibrary for Currency;

    MockERC20 internal tF;
    bytes32 internal saltF;
    McDonor internal donor;
    Currency internal constant ETH = CurrencyLibrary.ADDRESS_ZERO;

    struct Ep {
        uint256 P; // tokens (raw) per ETH (raw) at P_ext
        uint256 rhoE6; // p_seed / P_ext, x1e6
        bool attackerCreates;
        bool seeded;
        uint256 seedEth;
        uint256 seedTok;
        uint256 donBefore; // donation flags (bit 0 claims ETH, 1 claims token, 2 raw token to hook, 3 raw token to PM)
        uint256 donAfter;
        uint256 inflateRounds;
        uint256 kE2; // team size / seed value x100
        bool minsOn;
        bool teamOk;
        uint256 teamEth;
        uint256 teamTok;
        uint256 teamValue;
        int256 teamPnl;
        int256 pi;
        uint256 arbTrades;
        uint256 rawPm;
        uint256 treasuryGot;
        uint256 a0;
        uint256 a1;
        uint256 t0;
        uint256 t1;
        uint256 tr0;
        uint256 tr1;
        uint256 seedValue;
    }

    function setUp() public {
        _mcSetUp();
        tF = new MockERC20("Fresh", "FRSH", 18);
        factory.setListed(address(tF), true);
        saltF = _saltFor(address(tF), ETH);
        donor = new McDonor(poolManager);
        vm.deal(address(donor), 1e30);
        tF.mint(address(donor), 1e36);
        _csvHeader(
            "S13",
            "seed,config,BT,P,rhoE6,attackerCreates,seeded,seedEth,seedTok,donBefore,donAfter,inflateRounds,kE2,minsOn,teamOk,teamEth,teamTok,teamValue,teamPnl,teamPnlBpsE4,pi,piBpsTeamE4,arbTrades,treasuryGot"
        );
    }

    function testFuzz_S13_firstDeposit(uint256 seed) public {
        _episode(seed, 1 << 1); // RNG + BT only; the pool is made below
        Ep memory e;
        e.P = _lu(1e3, 1e9);
        e.attackerCreates = _coin(5000);
        (bool ok, uint256 idx) = _createFactoryPool(e.attackerCreates ? atk : lpA, address(tF), ETH, saltF, false);
        assertTrue(ok, "createPool failed");
        _useRaw(idx);
        p36 = e.P * P36; // ETH (token0) priced in token raw units
        _resetTrace();

        e.a0 = _bal(ETH, atk);
        e.a1 = _bal(key.currency1, atk);
        e.t0 = _bal(ETH, lpA);
        e.t1 = _bal(key.currency1, lpA);
        e.tr0 = _bal(ETH, treasury);
        e.tr1 = _bal(key.currency1, treasury);

        if (_coin(3000)) e.donBefore = _donate(e);
        _seedStep(e);
        _teamStep(e);

        // arbitrage toward P_ext (attacker as the arbitrageur), then everyone exits after the lock
        if (e.seeded || e.teamOk) {
            for (uint256 b; b < 10; ++b) {
                _next(1);
                if (_arb(atk)) ++e.arbTrades;
                else break;
            }
            _next(hook.lpLockBlocks() + 1);
            _exitAll(atk);
            _exitAll(lpA);
            _checkClaims();
            hook.collectProtocolRevenue();
        }
        _settle(e);
        _row(e);
    }

    function _seedStep(Ep memory e) internal {
        if (_coin(8000)) {
            // 1e-6 .. 1e6 log-uniform; 15% of seeds land within +-2% of P_ext (the mins-on success branch)
            e.rhoE6 = _coin(1500) ? _u(980_000, 1_020_000) : _lu(1, 1e12);
            e.seedEth = _lu(1e6, 1e18);
            e.seedTok = FullMath.mulDiv(e.seedEth * e.P, e.rhoE6, 1e6);
            e.seeded = _addP(atk, e.seedEth, e.seedTok, 0, 0, e.seedEth);
            e.seedValue = e.seedEth + e.seedTok / e.P;
        }
        if (e.seeded) {
            _markStart();
            _resetTrace();
            if (_coin(3000)) e.donAfter = _donate(e);
            if (_coin(3000)) e.inflateRounds = _inflate();
        }
    }

    function _teamStep(Ep memory e) internal {
        e.minsOn = _coin(5000);
        if (e.seeded) {
            e.kE2 = _lu(100, 100_000);
            e.teamValue = FullMath.mulDiv(e.seedValue, e.kE2, 100) + 2;
        } else {
            e.teamValue = _lu(1e15, 1e20);
        }
        e.teamEth = e.teamValue / 2 + 1;
        e.teamTok = e.teamEth * e.P;
        e.teamValue = e.teamEth * 2;
        uint256 m0 = e.minsOn ? e.teamEth * 99 / 100 : 0;
        uint256 m1 = e.minsOn ? e.teamTok * 99 / 100 : 0;
        e.teamOk = _addP(lpA, e.teamEth, e.teamTok, m0, m1, e.teamEth);
        if (!e.seeded && e.teamOk) {
            _markStart();
            _resetTrace();
        }
    }

    function _settle(Ep memory e) internal {
        e.teamPnl = _val(int256(_bal(ETH, lpA)) - int256(e.t0), int256(_bal(key.currency1, lpA)) - int256(e.t1), p36);
        e.pi = _val(int256(_bal(ETH, atk)) - int256(e.a0), int256(_bal(key.currency1, atk)) - int256(e.a1), p36);
        e.treasuryGot = uint256(
            _val(int256(_bal(ETH, treasury)) - int256(e.tr0), int256(_bal(key.currency1, treasury)) - int256(e.tr1), p36)
        );
        // exact ledger: every unit the PoolManager holds is a claim of some hook, or a raw donation
        assertEq(_pmBalance(ETH), _sumClaims(ETH), "I2: PM ETH != sum of claims");
        assertEq(_pmBalance(key.currency1), _sumClaims(key.currency1) + e.rawPm, "I2: PM token != claims + raw");
        if (e.minsOn) {
            if (e.teamOk) {
                // loss <= fee (1%) + 1% of the deposit
                assertGe(e.teamPnl * 100 + int256(e.teamValue) * 2, 0, "S13: team loss > fee + 1% with mins on");
            }
            assertLe(e.pi, 0, "S13: attacker profit with the team's mins on");
        }
    }

    /// @dev Random donations: claims (ETH or token) to the hook, raw tokens to the hook and to the PM.
    function _donate(Ep memory e) internal returns (uint256 flags) {
        if (_coin(5000)) {
            uint256 d = _lu(1, 1e18);
            vm.prank(atk);
            donor.donate(ETH, address(hook), d);
            _bill(d, 0);
            flags |= 1;
        }
        if (_coin(5000)) {
            uint256 d = _lu(1, 1e18) * e.P;
            vm.prank(atk);
            donor.donate(key.currency1, address(hook), d);
            _bill(0, d);
            flags |= 2;
        }
        if (_coin(3000)) {
            uint256 d = _lu(1, 1e30);
            vm.prank(atk);
            tF.transfer(address(hook), d);
            flags |= 4;
        }
        if (_coin(3000)) {
            uint256 d = _lu(1, 1e30);
            vm.prank(atk);
            tF.transfer(address(poolManager), d);
            e.rawPm += d;
            flags |= 8;
        }
    }

    /// @dev The donor pays from its own balance; charge the attacker the same (it is the attacker's
    ///      money) by burning from the attacker into the donor's pocket.
    function _bill(uint256 eth, uint256 tok) internal {
        if (eth > 0) {
            vm.prank(atk);
            (bool s,) = address(donor).call{value: eth}("");
            require(s, "bill eth");
        }
        if (tok > 0) {
            vm.prank(atk);
            tF.transfer(address(donor), tok);
        }
    }

    /// @dev R8b: self-paid round trips to raise the value of one share. Returns the rounds run.
    function _inflate() internal returns (uint256 rounds) {
        rounds = _u(1, 20);
        for (uint256 i; i < rounds; ++i) {
            (uint256 r0,) = hook.reserves();
            uint256 amt = _lu(1, r0 / 2 + 1);
            (bool ok,, uint256 got) = _swap(atk, true, true, amt);
            if (ok && got > 0) _swap(atk, false, true, got);
            if (_coin(3000)) _next(1);
        }
    }

    function _exitAll(address who) internal {
        uint256 sh = hook.balanceOf(who);
        if (sh == 0) return;
        (bool ok,,) = _remove(who, sh);
        assertTrue(ok, "I7: unlocked exit failed");
    }

    function _row(Ep memory e) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _u2s(e.P),
            ",",
            _u2s(e.rhoE6),
            ",",
            e.attackerCreates ? "1" : "0",
            ",",
            e.seeded ? "1" : "0",
            ",",
            _u2s(e.seedEth),
            ",",
            _u2s(e.seedTok),
            ",",
            _u2s(e.donBefore),
            ",",
            _u2s(e.donAfter),
            ",",
            _u2s(e.inflateRounds)
        );
        string memory b = string.concat(
            ",",
            _u2s(e.kE2),
            ",",
            e.minsOn ? "1" : "0",
            ",",
            e.teamOk ? "1" : "0",
            ",",
            _u2s(e.teamEth),
            ",",
            _u2s(e.teamTok),
            ",",
            _u2s(e.teamValue),
            ",",
            _i2s(e.teamPnl),
            ",",
            _i2s(_bps(e.teamPnl, e.teamValue)),
            ",",
            _i2s(e.pi),
            ",",
            _i2s(_bps(e.pi, e.teamValue)),
            ",",
            _u2s(e.arbTrades),
            ",",
            _u2s(e.treasuryGot)
        );
        _csv("S13", string.concat(a, b));
    }
}
