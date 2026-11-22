// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {LocalNetwork} from "./utils/LocalNetwork.sol";

/// @notice Hook log to react() to callback request to proxy delivery to hook call, all in one EVM.
contract EndToEndTest is LocalNetwork {
    uint32 constant EPOCH = 1 days;
    uint64 constant RETRY_AFTER = 5 minutes;

    function test_ExitRequestedEndsInFillExit() public {
        hook.accept(7, 0);
        hook.requestExit(7);
        relay();

        assertEq(hook.fillCount(7), 1);
        (,, bool exitOpen) = hook.jobs(7);
        assertFalse(exitOpen);
    }

    function test_AcceptedAndACronTickEndInARollThatRolledClears() public {
        hook.accept(1, EPOCH);
        relay();

        cron.cron100();
        relay();
        assertEq(hook.rollCount(1), 0, "not due yet");

        vm.warp(block.timestamp + EPOCH);
        cron.cron100();
        relay();
        assertEq(hook.rollCount(1), 1);
        (,, uint8 requests,) = reactive.schedules(1);
        assertEq(requests, 1, "pending until Rolled arrives");

        relay();
        (, uint64 hookNextRollAt,) = hook.jobs(1);
        (uint64 nextRollAt, uint64 dueAt, uint8 requestsAfter,) = reactive.schedules(1);
        assertEq(requestsAfter, 0, "Rolled cleared the pending request");
        assertEq(nextRollAt, hookNextRollAt);
        assertEq(dueAt, hookNextRollAt);

        uint256 before = system.requestCount();
        cron.cron100();
        relay();
        assertEq(system.requestCount(), before, "nothing due until the next boundary");

        vm.warp(hookNextRollAt);
        cron.cron100();
        relay();
        assertEq(hook.rollCount(1), 2);
    }

    function test_LateDeliveryAndItsRetryRollOnce() public {
        hook.accept(1, EPOCH);
        relay();
        vm.warp(block.timestamp + EPOCH);

        cron.cron100();
        relayLogs();
        vm.warp(block.timestamp + RETRY_AFTER);
        cron.cron100();
        relayLogs();
        assertEq(system.requestCount(), 2, "the slow request was sent again");

        deliverCallbacks();
        assertEq(hook.rollCount(1), 1);
    }

    function test_ExitAndRollsOnOneJob() public {
        hook.accept(1, EPOCH);
        relay();

        vm.warp(block.timestamp + EPOCH);
        cron.cron100();
        relay();
        relay();

        vm.warp(block.timestamp + 2 days);
        hook.requestExit(1);
        cron.cron100();
        relay();
        relay();

        assertEq(hook.fillCount(1), 1);
        assertEq(hook.rollCount(1), 2);
        (, uint8 requests) = (0, 0);
        (,, requests,) = reactive.schedules(1);
        assertEq(requests, 0);
    }
}
