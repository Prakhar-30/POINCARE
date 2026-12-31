// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency, CurrencyLibrary} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BaseCustomAccounting} from "@openzeppelin/uniswap-hooks/src/base/BaseCustomAccounting.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IUniswapV4Router04} from "hookmate/interfaces/router/IUniswapV4Router04.sol";

import {PoincareHook} from "../../src/PoincareHook.sol";
import {PoincareLens} from "../../src/PoincareLens.sol";
import {PoincareDCA} from "../../src/periphery/PoincareDCA.sol";
import {PoincareLaunchFactory} from "../../src/periphery/PoincareLaunchFactory.sol";
import {McGroupC, McWeirdToken, IMcTokenHooks} from "./McGroupC.sol";

/// @title McReenterer - the S8 attacker contract.
/// @notice Every callback it gets (native ETH `receive`, ERC-777-style `tokensReceived` /
///         `tokensToSend`) re-enters a randomly chosen target, up to `maxDepth` deep. Each attempt is
///         wrapped in try/catch so a refused re-entry never undoes the outer operation; successes are
///         recorded per target (bit i) and per trigger kind.
///         Targets: 0 router swap, 1 direct pm.swap (+settle), 2 hook add, 3 hook remove,
///         4 collectProtocolRevenue, 5 LP transfer, 6 Lens quote (view), 7 DCA executeSlice,
///         8 DCA cancel, 9 DCA createOrder, 10 factory createPool, 11 setPaused (hook and DCA),
///         12 DCA editOrder/pause/resume (not nonReentrant).
contract McReenterer is IMcTokenHooks {
    using CurrencyLibrary for Currency;

    address public immutable owner;
    PoincareHook public hook;
    PoincareLens public lens;
    PoolKey public key;
    PoincareDCA public dca;
    PoincareLaunchFactory public factory;
    IUniswapV4Router04 public router;
    IPoolManager public pm;
    address public tokB;
    Currency public quoteB;
    bytes32 public saltB;

    bool public armed;
    uint256 public depth;
    uint256 public maxDepth;
    uint256 internal seed;
    uint256 internal n;
    uint256 public orderId;

    uint256 public attempts;
    uint256 public successes;
    uint256 public attemptMask;
    uint256 public successMask;
    uint256[3] public succByTrigger; // bitmask of targets that succeeded, per trigger kind
    uint256 public maxDepthSeen;
    bool public lockedMove;
    uint256 public createdPools;
    uint256 public outerOp; // the test's current outer operation (0-8)
    uint256 public succPacked; // success mask per outer op: bits [13*op, 13*op+13)

    constructor() {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "owner");
        _;
    }

    function setCtx(
        PoincareHook h,
        PoincareLens l,
        PoincareDCA d,
        PoincareLaunchFactory f,
        IUniswapV4Router04 r,
        IPoolManager p,
        uint256 s,
        uint256 md
    ) external onlyOwner {
        hook = h;
        lens = l;
        key = h.poolKey();
        dca = d;
        factory = f;
        router = r;
        pm = p;
        seed = s;
        maxDepth = md;
    }

    function setCreate(address t, Currency q, bytes32 s) external onlyOwner {
        tokB = t;
        quoteB = q;
        saltB = s;
    }

    function setArmed(bool a) external onlyOwner {
        armed = a;
    }

    function setOp(uint256 op) external onlyOwner {
        outerOp = op;
    }

    function setOrder(uint256 id) external onlyOwner {
        orderId = id;
    }

    /// @notice Run an arbitrary call from this contract (the test drives the outer operations).
    function act(address target, uint256 value, bytes calldata data) external onlyOwner returns (bool ok, bytes memory ret) {
        (ok, ret) = target.call{value: value}(data);
    }

    function approve(address token, address spender) external onlyOwner {
        McWeirdToken(token).approve(spender, type(uint256).max);
    }

    // ------------------------------------------------------------------ triggers

    receive() external payable {
        _reenter(0);
    }

    function tokensReceived(address, address, uint256) external {
        _reenter(1);
    }

    function tokensToSend(address, address, uint256) external {
        _reenter(2);
    }

    function _rand() internal returns (uint256) {
        return uint256(keccak256(abi.encode(seed, n++)));
    }

    function _reenter(uint256 trig) internal {
        if (!armed || depth >= maxDepth) return;
        ++depth;
        if (depth > maxDepthSeen) maxDepthSeen = depth;
        uint256 t = _rand() % 13;
        ++attempts;
        attemptMask |= 1 << t;
        bool ok = _try(t);
        if (ok) {
            ++successes;
            successMask |= 1 << t;
            succByTrigger[trig] |= 1 << t;
            succPacked |= 1 << (13 * outerOp + t);
        }
        --depth;
    }

    function _try(uint256 t) internal returns (bool ok) {
        bool zf1 = _rand() % 2 == 0;
        Currency inC = zf1 ? key.currency0 : key.currency1;
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 amt = (zf1 ? r0 : r1) / 10_000 + 1;
        if (t == 0) {
            uint256 v = inC.isAddressZero() ? amt : 0;
            try router.swapExactTokensForTokens{value: v}(amt, 0, zf1, key, "", address(this), block.timestamp) {
                ok = true;
            } catch {}
        } else if (t == 1) {
            try this.directSwap(zf1, amt) {
                ok = true;
            } catch {}
        } else if (t == 2) {
            uint256 a0 = r0 / 10_000 + 1;
            uint256 a1 = r1 / 10_000 + 1;
            uint256 v = key.currency0.isAddressZero() ? a0 * 2 : 0;
            try hook.addLiquidity{value: v}(
                BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, block.timestamp, -887220, 887220, bytes32(0))
            ) {
                ok = true;
            } catch {}
        } else if (t == 3) {
            uint256 sh = hook.balanceOf(address(this)) / 100;
            try hook.removeLiquidity(
                BaseCustomAccounting.RemoveLiquidityParams(sh, 0, 0, block.timestamp, -887220, 887220, bytes32(0))
            ) {
                ok = true;
            } catch {}
        } else if (t == 4) {
            try hook.collectProtocolRevenue() {
                ok = true;
            } catch {}
            if (address(dca) != address(0)) try dca.collectFees(IERC20(Currency.unwrap(inC))) {} catch {}
        } else if (t == 5) {
            bool locked = block.number < hook.lpUnlockBlock(address(this));
            try hook.transfer(address(0xBEEF), 1) {
                ok = true;
                if (locked) lockedMove = true;
            } catch {}
        } else if (t == 6) {
            try lens.quoteExactInput(zf1, amt) {
                ok = true;
            } catch {}
        } else if (t == 7) {
            try dca.executeSlice(orderId) {
                ok = true;
            } catch {}
        } else if (t == 8) {
            try dca.cancel(orderId) {
                ok = true;
            } catch {}
        } else if (t == 9) {
            try dca.createOrder(_orderParams(zf1, amt)) {
                ok = true;
            } catch {}
        } else if (t == 10) {
            try factory.createPool(tokB, quoteB, saltB) {
                ok = true;
                ++createdPools;
            } catch {}
        } else if (t == 11) {
            try hook.setPaused(true) {
                ok = true;
            } catch {}
            if (address(dca) != address(0)) {
                try dca.setPaused(true) {
                    ok = true;
                } catch {}
            }
        } else {
            ok = _tryOrderControl();
        }
    }

    function _tryOrderControl() internal returns (bool ok) {
        uint256 w = _rand() % 3;
        if (w == 0) {
            try dca.pause(orderId) {
                ok = true;
            } catch {}
        } else if (w == 1) {
            try dca.resume(orderId) {
                ok = true;
            } catch {}
        } else {
            try dca.editOrder(
                orderId,
                PoincareDCA.EditParams(1, 60, 0, uint64(block.timestamp + 600), 10_000, false, true, 10_000, 0)
            ) {
                ok = true;
            } catch {}
        }
    }

    function _orderParams(bool zf1, uint256 amt) internal view returns (PoincareDCA.OrderParams memory p) {
        p = PoincareDCA.OrderParams(
            zf1, uint128(amt * 10), 2, 60, 0, uint64(block.timestamp + 600), 10_000, false, true, 10_000, 0, address(0)
        );
    }

    /// @notice A swap straight on the PoolManager (needs it unlocked by someone), settled at once.
    function directSwap(bool zf1, uint256 amt) external {
        require(msg.sender == address(this), "self");
        BalanceDelta d = pm.swap(
            key,
            SwapParams(zf1, -int256(amt), zf1 ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            ""
        );
        _settleDelta(key.currency0, d.amount0());
        _settleDelta(key.currency1, d.amount1());
    }

    function _settleDelta(Currency c, int128 v) internal {
        if (v < 0) {
            uint256 owed = uint256(int256(-v));
            if (c.isAddressZero()) {
                pm.settle{value: owed}();
            } else {
                pm.sync(c);
                McWeirdToken(Currency.unwrap(c)).transfer(address(pm), owed);
                pm.settle();
            }
        } else if (v > 0) {
            pm.take(c, address(this), uint256(int256(v)));
        }
    }
}

/// @title S8 - reentrancy (DESIGN.md §5.4, family F5)
/// @notice Contexts: C2 (launch pool, native ETH quote), C4 (native ETH : token) and L777, a
///         launch pool made through the real factory whose token is an ERC-777-style callback token
///         against an ERC-20 quote, with its own PoincareDCA. The attacker contract is the LP remover,
///         the add-refund receiver, the protocol revenue recipient (via the owner / factory
///         `setRevenue`) and the DCA order owner and recipient. Every callback re-enters a random
///         target 1-3 deep (see McReenterer). Background flow is off and p_ext is constant, so I12
///         applies: Π <= 0.
///         Checks per episode: I1; I2 as an EXACT ledger (the PoolManager's balance of every
///         currency equals the sum of all registered hooks' claims, so nothing is created, lost or
///         left unaccounted, including native ETH shared across pools); I4 and the I5 bounds; I8 (no
///         locked LP share moves); I10 (open-order escrow <= DCA balance per token; each order's
///         fills <= its slices); Π <= 3 wei (and the exact sign test, counted).
contract McS8ReentrancyTest is McGroupC {
    using CurrencyLibrary for Currency;

    McReenterer internal reen;
    McWeirdToken internal t777;
    MockERC20 internal q777;
    MockERC20 internal tokB;
    uint256 internal idx777;

    struct Ep {
        uint256 steps;
        uint256 opsOk;
        uint256 opsFail;
        int256 pi;
        bool exactOk;
        uint256 tvl;
        uint256 orders;
        uint256 fills;
    }

    function setUp() public {
        _mcSetUp();
        // L777: a factory launch pool on an ERC-777-style token against an ERC-20 quote, with a DCA
        t777 = new McWeirdToken(18);
        q777 = new MockERC20("Q777", "Q7", 18);
        factory.setListed(address(t777), true);
        factory.setQuote(Currency.wrap(address(q777)), true);
        bool ok;
        (ok, idx777) =
            _createFactoryPool(address(this), address(t777), Currency.wrap(address(q777)), _saltFor(address(t777), Currency.wrap(address(q777))), true);
        require(ok, "L777 create");
        _useRaw(idx777);
        t777.mint(address(this), FUND);
        t777.approve(address(hook), type(uint256).max);
        (uint256 s0, uint256 s1) = quoteIs0 ? (uint256(1_000e18), uint256(1_000_000e18)) : (1_000_000e18, 1_000e18);
        hook.addLiquidity(BaseCustomAccounting.AddLiquidityParams(s0, s1, 0, 0, DL, LO, HI, bytes32(0)));
        dca.setKeeper(keeper, true);

        // a second listed token with a pre-mined salt, so a re-entered createPool can succeed
        tokB = new MockERC20("B", "B", 18);
        factory.setListed(address(tokB), true);

        reen = new McReenterer();
        vm.deal(address(reen), 1e30);
        launchToken.mint(address(reen), 1e30);
        cn.mint(address(reen), 1e30);
        t777.mint(address(reen), 1e30);
        q777.mint(address(reen), 1e30);
        for (uint256 i = 1; i < envs.length; ++i) {
            if (i == 2) continue; // C3 is not used here
            address h = address(envs[i].hook);
            _reenApprove(envs[i].key.currency0, h, address(envs[i].dca));
            _reenApprove(envs[i].key.currency1, h, address(envs[i].dca));
        }
        reen.setCreate(address(tokB), CurrencyLibrary.ADDRESS_ZERO, _saltFor(address(tokB), CurrencyLibrary.ADDRESS_ZERO));
        t777.setHooked(address(reen), true);
        t777.setHooksOn(true);

        vm.roll(block.number + 20);
        vm.warp(block.timestamp + 40);
        _csvHeader(
            "S8",
            "seed,config,BT,maxDepth,steps,opsOk,opsFail,attempts,successes,attemptMask,successMask,ethRecvMask,tokRecvMask,tokSendMask,succByOp,maxDepthSeen,orders,fills,createdPools,pi,exactPiLe0,tvl"
        );
    }

    function _reenApprove(Currency c, address h, address d) internal {
        if (c.isAddressZero()) return;
        address t = Currency.unwrap(c);
        reen.approve(t, address(swapRouter));
        reen.approve(t, h);
        if (d != address(0)) reen.approve(t, d);
    }

    function testFuzz_S8_reentrancy(uint256 seed) public {
        uint256 c = _episode(seed, (1 << 1) | (1 << 3) | (1 << idx777));
        Ep memory e;
        e.tvl = _tvl();
        reen.setCtx(hook, lens, dca, factory, swapRouter, poolManager, seed, _u(1, 3));

        // the attacker becomes the revenue recipient (the treasury is paid out first)
        hook.collectProtocolRevenue();
        uint16 sp = uint16(_u(0, 2500));
        uint16 fe = uint16(_u(0, 2500));
        if (c == 3) {
            hook.setProtocolRecipient(address(reen));
            hook.setProtocolShares(sp, fe);
        } else {
            PoincareHook[] memory hs = new PoincareHook[](1);
            hs[0] = hook;
            factory.setRevenue(hs, address(reen), sp, fe);
        }

        uint256 b0 = _bal(key.currency0, address(reen));
        uint256 b1 = _bal(key.currency1, address(reen));
        reen.setArmed(true);

        // aged attacker position (1%-50% of the pool), then wait out the lock
        reen.setOp(8);
        _reenAdd(_u(100, 5000));
        _next(hook.lpLockBlocks() + 1);

        e.steps = _u(2, 8);
        for (uint256 i; i < e.steps; ++i) {
            bool ok = _step(e);
            if (ok) ++e.opsOk;
            else ++e.opsFail;
        }

        // exit: close orders, wait out the lock, redeem everything, collect revenue (disarmed)
        reen.setArmed(false);
        _closeOrders();
        _next(hook.lpLockBlocks() + 1);
        uint256 sh = hook.balanceOf(address(reen));
        if (sh > 0) {
            (bool ok,) = reen.act(
                address(hook),
                0,
                abi.encodeCall(
                    hook.removeLiquidity,
                    (BaseCustomAccounting.RemoveLiquidityParams(sh, 0, 0, DL, LO, HI, bytes32(0)))
                )
            );
            assertTrue(ok, "I7: unlocked redemption failed");
        }
        hook.collectProtocolRevenue();

        _finalChecks();
        int256 d0 = int256(_bal(key.currency0, address(reen))) - int256(b0);
        int256 d1 = int256(_bal(key.currency1, address(reen))) - int256(b1);
        // shares the attacker gave away by re-entered transfers are a loss to it; nothing to add back
        e.pi = _val(d0, d1, p36);
        e.exactOk = _exactRoundTrip(d0, d1);
        assertLe(e.pi, 3, "I12: re-entrancy attacker profit > 0 at constant p_ext");
        _row(e);
    }

    function _reenAdd(uint256 fracBps) internal returns (bool ok) {
        (uint256 r0, uint256 r1) = hook.reserves();
        uint256 a0 = r0 * fracBps / 1e4 + 1;
        uint256 a1 = r1 * fracBps / 1e4 + 1;
        // native: send 1-3x amount0 so the excess is refunded to the attacker (a trigger)
        uint256 v = key.currency0.isAddressZero() ? a0 * _u(1, 3) : 0;
        (ok,) = reen.act(
            address(hook),
            v,
            abi.encodeCall(hook.addLiquidity, (BaseCustomAccounting.AddLiquidityParams(a0, a1, 0, 0, DL, LO, HI, bytes32(0))))
        );
    }

    function _step(Ep memory e) internal returns (bool ok) {
        uint256 op = _u(0, dca == PoincareDCA(address(0)) ? 5 : 7);
        reen.setOp(op);
        (uint256 r0, uint256 r1) = hook.reserves();
        if (op == 0) {
            uint256 sh = hook.balanceOf(address(reen));
            if (sh == 0) return false;
            (ok,) = reen.act(
                address(hook),
                0,
                abi.encodeCall(
                    hook.removeLiquidity,
                    (BaseCustomAccounting.RemoveLiquidityParams(_u(1, sh), 0, 0, DL, LO, HI, bytes32(0)))
                )
            );
        } else if (op == 1) {
            ok = _reenAdd(_u(1, 1000));
        } else if (op == 2 || op == 3) {
            bool zf1 = op == 2;
            uint256 amt = _lu(1, (zf1 ? r0 : r1) / 5);
            uint256 v = (zf1 ? key.currency0 : key.currency1).isAddressZero() ? amt : 0;
            (ok,) = reen.act(
                address(swapRouter),
                v,
                abi.encodeWithSignature(
                    "swapExactTokensForTokens(uint256,uint256,bool,(address,address,uint24,int24,address),bytes,address,uint256)",
                    amt,
                    0,
                    zf1,
                    key,
                    "",
                    address(reen),
                    DL
                )
            );
        } else if (op == 4) {
            try hook.collectProtocolRevenue() {
                ok = true;
            } catch {}
            if (address(dca) != address(0)) {
                try dca.collectFees(IERC20(Currency.unwrap(key.currency0))) {} catch {}
                try dca.collectFees(IERC20(Currency.unwrap(key.currency1))) {} catch {}
            }
        } else if (op == 5) {
            _next(_u(1, 3));
            ok = true;
        } else if (op == 6) {
            // attacker opens a DCA order (pays with tokensToSend when its input is the 777 token)
            bool zf1 = _coin(5000);
            uint256 amt = _lu(((zf1 ? r0 : r1) / 1000) + 2, (zf1 ? r0 : r1) / 50 + 3);
            uint32 slices = uint32(_u(1, 4));
            PoincareDCA.OrderParams memory p = PoincareDCA.OrderParams(
                zf1,
                uint128(amt),
                slices,
                60,
                0,
                uint64(block.timestamp + uint256(slices) * 60 + 600),
                10_000,
                false,
                true,
                10_000,
                0,
                address(0)
            );
            bytes memory ret;
            (ok, ret) = reen.act(address(dca), 0, abi.encodeCall(dca.createOrder, (p)));
            if (ok) {
                reen.setOrder(abi.decode(ret, (uint256)));
                ++e.orders;
            }
        } else {
            // the keeper fills the attacker's order: output (maybe the 777 token) goes to the attacker
            uint256 id = reen.orderId();
            if (id == 0) return false;
            if (_coin(5000)) _next(_blocksFor(_u(30, 60)) + 1);
            vm.prank(keeper);
            try dca.executeSlice(id) {
                ok = true;
                ++e.fills;
            } catch {}
            if (_coin(3000)) {
                reen.setOp(5);
                (ok,) = reen.act(address(dca), 0, abi.encodeCall(dca.cancel, (id)));
            }
        }
    }

    function _closeOrders() internal {
        if (dca == PoincareDCA(address(0))) return;
        uint256[] memory ids = dca.ordersOf(address(reen));
        for (uint256 i; i < ids.length; ++i) {
            PoincareDCA.Order memory o = dca.getOrder(ids[i]);
            if (o.cancelled || o.remaining == 0) continue;
            (bool ok,) = reen.act(address(dca), 0, abi.encodeCall(dca.cancel, (ids[i])));
            assertTrue(ok, "I10: cancel must always refund");
        }
    }

    function _finalChecks() internal {
        _checkBounds();
        // I2 exact ledger, both currencies of the pool (native ETH summed over every native pool)
        assertEq(_pmBalance(key.currency0), _sumClaims(key.currency0), "I2: PM balance0 != sum of hook claims");
        assertEq(_pmBalance(key.currency1), _sumClaims(key.currency1), "I2: PM balance1 != sum of hook claims");
        assertEq(poolManager.balanceOf(address(reen), key.currency0.toId()), 0, "I2: attacker holds claims0");
        assertEq(poolManager.balanceOf(address(reen), key.currency1.toId()), 0, "I2: attacker holds claims1");
        // I8
        assertFalse(reen.lockedMove(), "I8: a locked LP share moved during a re-entry");
        // I10
        if (dca != PoincareDCA(address(0))) {
            uint256 rem0;
            uint256 rem1;
            uint256[] memory ids = dca.openOrders(0, 1000);
            for (uint256 i; i < ids.length; ++i) {
                PoincareDCA.Order memory o = dca.getOrder(ids[i]);
                if (o.zeroForOne) rem0 += o.remaining;
                else rem1 += o.remaining;
                assertLe(o.scheduleFilled, o.slices, "I10: more fills than slices");
            }
            assertLe(rem0 + _feesOwed(dca, key.currency0), _bal(key.currency0, address(dca)), "I10: escrow0 short");
            assertLe(rem1 + _feesOwed(dca, key.currency1), _bal(key.currency1, address(dca)), "I10: escrow1 short");
        }
        // the factory holds nothing (I11)
        assertEq(address(factory).balance, 0, "I11: factory holds ETH");
    }

    function _row(Ep memory e) internal {
        string memory a = string.concat(
            _pre(),
            ",",
            _u2s(reen.maxDepth()),
            ",",
            _u2s(e.steps),
            ",",
            _u2s(e.opsOk),
            ",",
            _u2s(e.opsFail),
            ",",
            _u2s(reen.attempts()),
            ",",
            _u2s(reen.successes()),
            ",",
            _u2s(reen.attemptMask()),
            ",",
            _u2s(reen.successMask())
        );
        string memory b = string.concat(
            ",",
            _u2s(reen.succByTrigger(0)),
            ",",
            _u2s(reen.succByTrigger(1)),
            ",",
            _u2s(reen.succByTrigger(2)),
            ",",
            _u2s(reen.succPacked()),
            ",",
            _u2s(reen.maxDepthSeen()),
            ",",
            _u2s(e.orders),
            ",",
            _u2s(e.fills),
            ",",
            _u2s(reen.createdPools()),
            ",",
            _i2s(e.pi),
            ",",
            e.exactOk ? "1" : "0",
            ",",
            _u2s(e.tvl)
        );
        _csv("S8", string.concat(a, b));
    }
}
