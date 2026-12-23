// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {PoincareDCA} from "../../../src/periphery/PoincareDCA.sol";
import {McBase} from "../McBase.sol";

/// @notice S10 finding F-5 (informational, view-only), now a regression test: before the fix
///         `PoincareDCA.openOrders(offset, limit)` computed `offset + limit` with checked
///         arithmetic, so an "unbounded" limit such as type(uint256).max with any offset in
///         [1, n) reverted with Panic(0x11) instead of returning the tail of the list. The page
///         end now saturates at the list length.
contract McReproOpenOrdersTest is McBase {
    function setUp() public {
        _mcSetUp();
    }

    function test_openOrdersLimitSaturates() public {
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
        assertEq(d.openOrders(0, type(uint256).max).length, 2); // offset 0
        assertEq(d.openOrders(2, type(uint256).max).length, 0); // offset >= n
        uint256[] memory tail = d.openOrders(1, type(uint256).max); // reverted with Panic(0x11) before
        assertEq(tail.length, 1);
        assertEq(tail[0], d.openOrders(0, 2)[1]);
        assertEq(d.openOrders(1, type(uint256).max - 1).length, 1);
    }
}
