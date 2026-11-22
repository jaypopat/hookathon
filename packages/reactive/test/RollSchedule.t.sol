// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {DepthHandoffCallback} from "../src/DepthHandoffCallback.sol";
import {LocalNetwork} from "./utils/LocalNetwork.sol";

/// @notice How the reactive contract turns Accepted and Rolled logs plus cron ticks into roll requests.
contract RollScheduleTest is LocalNetwork {
    uint32 constant EPOCH = 1 days;
    uint64 constant RETRY_AFTER = 5 minutes;

    /// @notice Sends one Cron100 tick through the network and returns the jobs it requested rolls for.
    function tick() internal returns (uint256[] memory jobs) {
        uint256 before = system.requestCount();
        cron.cron100();
        relayLogs();
        jobs = new uint256[](system.requestCount() - before);
        for (uint256 i; i < jobs.length; ++i) {
            bytes4 selector;
            (selector, jobs[i]) = requested(before + i);
            assertEq(selector, DepthHandoffCallback.roll.selector, "only roll requests on a tick");
        }
    }

    function acceptAll(uint256 count, uint32 epochLength) internal {
        for (uint256 jobId = 1; jobId <= count; ++jobId) {
            hook.accept(jobId, epochLength);
        }
        relayLogs();
    }

    function test_RequestsARollOnceTheEpochBoundaryPasses() public {
        acceptAll(1, EPOCH);
        uint256 dueAt = block.timestamp + EPOCH;

        assertEq(tick().length, 0);
        vm.warp(dueAt - 1);
        assertEq(tick().length, 0);
        vm.warp(dueAt);
        uint256[] memory jobs = tick();
        assertEq(jobs.length, 1);
        assertEq(jobs[0], 1);
    }

    function test_FixedRangeJobIsNeverRolled() public {
        acceptAll(1, 0);
        vm.warp(block.timestamp + 365 days);
        assertEq(tick().length, 0);
        assertEq(reactive.scheduledJobs().length, 0);
    }

    function test_RequestedJobWaitsForItsRolledEvent() public {
        acceptAll(1, EPOCH);
        vm.warp(block.timestamp + EPOCH);
        assertEq(tick().length, 1);
        vm.warp(block.timestamp + RETRY_AFTER - 1);
        assertEq(tick().length, 0, "pending until Rolled or the retry time");
    }

    function test_RolledSchedulesTheNextBoundary() public {
        acceptAll(1, EPOCH);
        vm.warp(block.timestamp + EPOCH);
        assertEq(tick().length, 1);

        uint64 next = uint64(block.timestamp) + EPOCH;
        hook.emitRolled(1, next);
        relayLogs();

        vm.warp(next - 1);
        assertEq(tick().length, 0);
        vm.warp(next);
        assertEq(tick().length, 1);
    }

    function test_UnansweredRequestIsSentAgainAfterRetryAfter() public {
        acceptAll(1, EPOCH);
        vm.warp(block.timestamp + EPOCH);
        assertEq(tick().length, 1);
        vm.warp(block.timestamp + RETRY_AFTER);
        assertEq(tick().length, 1);
    }

    function test_JobLeavesTheScheduleAfterThreeUnansweredRequestsUntilItRollsAgain() public {
        acceptAll(1, EPOCH);
        vm.warp(block.timestamp + EPOCH);
        exhaustRequests();
        assertEq(reactive.scheduledJobs().length, 0);

        // A manual roll on the hook brings the job back.
        uint64 next = uint64(block.timestamp) + EPOCH;
        hook.emitRolled(1, next);
        relayLogs();
        vm.warp(next);
        assertEq(tick().length, 1);
    }

    function test_StaleOrRepeatedRolledDoesNotResetAPendingRequest() public {
        acceptAll(1, EPOCH);
        uint64 dueAt = uint64(block.timestamp) + EPOCH;
        vm.warp(dueAt);
        assertEq(tick().length, 1);

        hook.emitRolled(1, dueAt);
        hook.emitRolled(1, dueAt - 1);
        relayLogs();
        assertEq(tick().length, 0);
    }

    function test_RolledWithNoNextRollUnschedules() public {
        acceptAll(1, EPOCH);
        hook.emitRolled(1, 0);
        relayLogs();
        assertEq(reactive.scheduledJobs().length, 0);
        vm.warp(block.timestamp + EPOCH);
        assertEq(tick().length, 0);
    }

    function test_TickRequestsAtMostMaxJobsPerTick() public {
        acceptAll(25, EPOCH);
        vm.warp(block.timestamp + EPOCH);

        bool[26] memory seen;
        uint256[3] memory expected = [uint256(10), 10, 5];
        for (uint256 t; t < 3; ++t) {
            uint256[] memory jobs = tick();
            assertEq(jobs.length, expected[t]);
            for (uint256 i; i < jobs.length; ++i) {
                assertFalse(seen[jobs[i]], "requested twice");
                seen[jobs[i]] = true;
            }
        }
        for (uint256 jobId = 1; jobId <= 25; ++jobId) {
            assertTrue(seen[jobId]);
        }
        assertEq(tick().length, 0);
    }

    function test_TickBoundCountsExaminedJobsSoLaterJobsWaitTheirTurn() public {
        for (uint256 jobId = 1; jobId <= 24; ++jobId) {
            hook.accept(jobId, 30 days);
        }
        hook.accept(25, EPOCH);
        relayLogs();
        vm.warp(block.timestamp + EPOCH);

        assertEq(tick().length, 0, "examines jobs 1-10");
        assertEq(tick().length, 0, "examines jobs 11-20");
        uint256[] memory jobs = tick();
        assertEq(jobs.length, 1);
        assertEq(jobs[0], 25);
    }

    function test_DroppedJobsLeaveTheRestScheduled() public {
        uint256 start = block.timestamp;
        hook.accept(1, EPOCH);
        hook.accept(2, 30 days);
        hook.accept(3, EPOCH + 1 hours);
        relayLogs();

        vm.warp(start + EPOCH);
        exhaustRequests(); // drops job 1 and moves job 3 into its slot
        vm.warp(block.timestamp + 1 hours);
        exhaustRequests(); // drops job 3 from its new slot

        uint256[] memory left = reactive.scheduledJobs();
        assertEq(left.length, 1);
        assertEq(left[0], 2);
        vm.warp(start + 30 days);
        uint256[] memory jobs = tick();
        assertEq(jobs.length, 1);
        assertEq(jobs[0], 2);
    }

    /// @notice Ticks through every request a due job gets, then the tick that drops it.
    function exhaustRequests() internal {
        for (uint256 i; i < 3; ++i) {
            assertEq(tick().length, 1);
            vm.warp(block.timestamp + RETRY_AFTER);
        }
        assertEq(tick().length, 0);
    }

    function testFuzz_EveryDueJobIsRequestedOnceWithinItsTicks(uint256 count) public {
        count = bound(count, 1, 60);
        acceptAll(count, EPOCH);
        vm.warp(block.timestamp + EPOCH);

        uint256 ticks = (count + MAX_JOBS_PER_TICK - 1) / MAX_JOBS_PER_TICK;
        uint256[] memory requests = new uint256[](count + 1);
        for (uint256 t; t < ticks; ++t) {
            uint256[] memory jobs = tick();
            assertLe(jobs.length, MAX_JOBS_PER_TICK);
            for (uint256 i; i < jobs.length; ++i) {
                requests[jobs[i]] += 1;
            }
        }
        for (uint256 jobId = 1; jobId <= count; ++jobId) {
            assertEq(requests[jobId], 1);
        }
        assertEq(tick().length, 0);
    }
}
