// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareDCA} from "../../../src/periphery/PoincareDCA.sol";
import {McBase} from "../McBase.sol";

/// @notice S10 observation (informational, view-only): `PoincareDCA.openOrders(offset, limit)`
///         computes `offset + limit` with checked arithmetic, so a caller passing an "unbounded"
///         limit such as type(uint256).max with any offset in [1, n) gets a Panic(0x11) instead of
///         the tail of the list. Offset 0 and offsets >= n are fine. No state or funds are at risk;
///         a keeper or SDK that pages with limit = max would fail to list orders.
contract McReproOpenOrdersTest is McBase {
    function setUp() public {
        _mcSetUp();
    }

    function test_REPRO_openOrdersLimitOverflow() public {
        PoincareDCA d = envs[0].dca;
        PoincareDCA.OrderParams memory q;
        q.zeroForOne = true;
        q.slices = 1;
        q.interval = 60;
        q.amountIn = 1e6;
        q.deadline = uint64(block.timestamp + 600);
        q.maxSpreadBps = 10_000;
        q.maxSlippageBps = 10_000;
        vm.startPrank(user);
        d.createOrder(q);
        d.createOrder(q);
        vm.stopPrank();
        assertEq(d.openOrders(0, type(uint256).max).length, 2); // offset 0: fine
        assertEq(d.openOrders(2, type(uint256).max).length, 0); // offset >= n: fine
        vm.expectRevert(); // Panic(0x11): 1 + type(uint256).max overflows
        d.openOrders(1, type(uint256).max);
    }
}
