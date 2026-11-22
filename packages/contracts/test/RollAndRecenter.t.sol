// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract RollAndRecenterTest is DepthHandoffFixture {
    // A mean tick of 450 centers the 1200-tick range on 420.
    int24 internal constant NEXT_LOWER = -180;
    int24 internal constant NEXT_UPPER = 1020;

    ReferenceVault internal vaultA;
    ReferenceVault internal vaultB;
    uint256 internal jobId;
    uint256 internal start;

    function setUp() public override {
        super.setUp();
        addBackgroundLiquidity();
        vaultA = newVault("vault A");
        vaultB = newVault("vault B");
        jobId = postJob(rollingParams());
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        start = block.timestamp;
    }

    function test_acceptSchedulesTheFirstRoll() public {
        uint256 other = postJob(rollingParams());
        deposit(vaultB, FLOOR);
        uint64 now_ = uint64(block.timestamp);
        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Accepted(
            other, address(vaultB), positionKey(vaultB), SALT, now_, now_ + TERM, now_ + EPOCH
        );
        accept(vaultB, other);
    }

    function test_aRollIsDueOnceAnEpochHasPassedSinceTheLast() public {
        vm.warp(start + EPOCH - 1);
        assertFalse(hook.rollDue(jobId));
        vm.expectRevert(DepthHandoffHook.TooEarlyToRoll.selector);
        roll(jobId);

        vm.warp(start + EPOCH);
        assertTrue(hook.rollDue(jobId));
        roll(jobId);
        assertFalse(hook.rollDue(jobId));

        vm.warp(start + 2 * EPOCH);
        assertTrue(hook.rollDue(jobId));
    }

    function test_aRollCentersThePendingRangeOnTheMeanTickSinceAccept() public {
        moveTo(450);
        vm.warp(start + EPOCH);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Rolled(
            jobId, NEXT_LOWER, NEXT_UPPER, uint64(start + EPOCH + GRACE), uint64(start + 2 * EPOCH)
        );
        roll(jobId);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.pendingRange.tickLower, NEXT_LOWER);
        assertEq(job.pendingRange.tickUpper, NEXT_UPPER);
        assertEq(job.pendingRange.deadline, start + EPOCH + GRACE);
        assertEq(job.range.tickLower, LOWER);
        assertEq(job.range.tickUpper, UPPER);
        assertEq(job.boundPosition, positionKey(vaultA));
    }

    function test_theMeanWeighsEachTickByHowLongItHeld() public {
        vm.warp(start + EPOCH / 2);
        moveTo(900);
        vm.warp(start + EPOCH);
        roll(jobId);
        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.pendingRange.tickLower, NEXT_LOWER);
        assertEq(job.pendingRange.tickUpper, NEXT_UPPER);
    }

    function test_aRollThatStaysInTheSameBucketLeavesNothingPending() public {
        moveTo(30);
        vm.warp(start + EPOCH);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Rolled(jobId, LOWER, UPPER, 0, uint64(start + 2 * EPOCH));
        roll(jobId);

        assertEq(hook.getJob(jobId).pendingRange.deadline, 0);
        vm.expectRevert(DepthHandoffHook.NoPendingRange.selector);
        recenter(vaultA, jobId, bytes32(uint256(1)));
    }

    function test_theHolderRecentersInsideTheGraceWindow() public {
        holdThenRoll(450);
        depositAt(vaultA, NEXT_LOWER, NEXT_UPPER, 120e18, SALT);
        bytes32 newPosition = Position.calculatePositionKey(address(vaultA), NEXT_LOWER, NEXT_UPPER, SALT);
        vm.warp(start + EPOCH + GRACE);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Recentered(
            jobId, address(vaultA), positionKey(vaultA), newPosition, NEXT_LOWER, NEXT_UPPER
        );
        recenter(vaultA, jobId, SALT);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.holder, address(vaultA));
        assertEq(job.boundPosition, newPosition);
        assertEq(job.range.tickLower, NEXT_LOWER);
        assertEq(job.range.tickUpper, NEXT_UPPER);
        assertEq(job.pendingRange.deadline, 0);
        assertEq(boundJob(vaultA), 0);
        assertEq(boundJobAt(vaultA, NEXT_LOWER, NEXT_UPPER, SALT), jobId);

        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 0);
        expectBelowFloor(jobId, 120e18);
        withdrawAt(vaultA, NEXT_LOWER, NEXT_UPPER, 20e18 + 1, SALT);
    }

    function test_theOldPositionStaysEnforcedUntilTheRecenter() public {
        holdThenRoll(450);
        vm.warp(start + EPOCH + GRACE);
        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 150e18);
        assertEq(boundJob(vaultA), jobId);
    }

    function test_anOnTimeRecenterKeepsTheHoldersPayWhole() public {
        holdThenRoll(450);
        vm.warp(start + EPOCH + GRACE);
        recenterWith(vaultA, jobId, FLOOR, SALT);
        vm.warp(start + TERM);
        assertEq(claim(vaultA, jobId), BUDGET);
        assertEq(reward.balanceOf(address(hook)), 0);
    }

    function test_eachRollAveragesOnlySinceTheLastRoll() public {
        holdThenRoll(450);
        recenterWith(vaultA, jobId, FLOOR, SALT);
        moveTo(-450);
        vm.warp(start + 2 * EPOCH);
        roll(jobId);

        // The mean since the last roll is -450, and the clamp stops 600 below the new range's center of 420.
        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.pendingRange.tickLower, -780);
        assertEq(job.pendingRange.tickUpper, 420);
    }

    function test_aFlashSwapInTheRollBlockDoesNotMoveTheRange() public {
        vm.warp(start + EPOCH);
        moveTo(900);
        roll(jobId);
        assertEq(hook.getJob(jobId).pendingRange.deadline, 0);
    }

    function test_aMissedDeadlineLetsAnotherVaultTakeOverWithoutAnExitRequest() public {
        holdThenRoll(450);
        uint64 deadline = uint64(start + EPOCH + GRACE);
        depositAt(vaultB, NEXT_LOWER, NEXT_UPPER, FLOOR, SALT);
        vm.warp(deadline);
        vm.expectRevert(DepthHandoffHook.NoExitOpen.selector);
        takeOver(vaultB, jobId);

        vm.warp(deadline + 1 hours);
        vm.expectEmit(address(hook));
        emit DepthHandoffHook.RollMissed(jobId, address(vaultA), deadline);
        takeOver(vaultB, jobId);

        assertEq(hook.getJob(jobId).holder, address(vaultB));
        assertEq(boundJob(vaultA), 0);
        assertEq(hook.credits(address(vaultA)), BUDGET * (deadline - start) / TERM);
        assertEq(hook.credits(issuer), BUDGET * (deadline + 1 hours - start) / TERM - hook.credits(address(vaultA)));
    }

    function testFuzz_lateRecenterAfterAnotherRollSplitsTheWholeBudget(uint32 lateBy) public {
        holdThenRoll(450);
        uint256 deadline = start + EPOCH + GRACE;
        uint256 recenteredAt = start + 2 * EPOCH + bound(lateBy, 0, GRACE);
        vm.warp(start + 2 * EPOCH);
        roll(jobId);

        vm.warp(recenteredAt);
        recenterWith(vaultA, jobId, FLOOR, SALT);
        vm.warp(start + TERM);

        uint256 refund = BUDGET * (recenteredAt - start) / TERM - BUDGET * (deadline - start) / TERM;
        assertEq(claim(vaultA, jobId), BUDGET - refund);
        vm.prank(issuer);
        assertEq(hook.claim(jobId), refund);
        assertEq(reward.balanceOf(address(hook)), 0);
    }

    function test_onlyTheHolderRecenters() public {
        holdThenRoll(450);
        depositAt(vaultB, NEXT_LOWER, NEXT_UPPER, FLOOR, SALT);
        vm.expectRevert(DepthHandoffHook.NotHolder.selector);
        recenter(vaultB, jobId, SALT);
    }

    function test_recenterNeedsAPositionInThePendingRangeHoldingTheFloor() public {
        holdThenRoll(450);
        bytes32 other = bytes32(uint256(1));
        deposit(vaultA, FLOOR, other);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, 0, FLOOR));
        recenter(vaultA, jobId, other);

        depositAt(vaultA, NEXT_LOWER, NEXT_UPPER, FLOOR - 1, other);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, FLOOR - 1, FLOOR));
        recenter(vaultA, jobId, other);
    }

    function test_recenterNeedsAPositionNoOtherLiveJobHolds() public {
        holdThenRoll(450);
        uint256 other = postJob();
        depositAt(vaultA, NEXT_LOWER, NEXT_UPPER, FLOOR, SALT);
        accept(vaultA, other);
        vm.expectRevert(DepthHandoffHook.PositionAlreadyBound.selector);
        recenter(vaultA, jobId, SALT);
    }

    function test_aTakeOverDuringTheGraceWindowMovesIntoThePendingRange() public {
        requestExit(vaultA, jobId);
        holdThenRoll(450);
        deposit(vaultB, FLOOR);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, 0, FLOOR));
        takeOver(vaultB, jobId);

        depositAt(vaultB, NEXT_LOWER, NEXT_UPPER, FLOOR, SALT);
        takeOver(vaultB, jobId);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.holder, address(vaultB));
        assertEq(job.range.tickLower, NEXT_LOWER);
        assertEq(job.pendingRange.deadline, 0);
        assertEq(boundJob(vaultA), 0);
        assertEq(boundJobAt(vaultB, NEXT_LOWER, NEXT_UPPER, SALT), jobId);
    }

    function test_nothingRollsOrRecentersAfterExpiry() public {
        holdThenRoll(450);
        depositAt(vaultA, NEXT_LOWER, NEXT_UPPER, FLOOR, SALT);
        vm.warp(start + TERM);
        assertFalse(hook.rollDue(jobId));
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        roll(jobId);
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        recenter(vaultA, jobId, SALT);
    }

    function test_aPendingJobDoesNotRoll() public {
        uint256 pending = postJob(rollingParams());
        vm.warp(block.timestamp + EPOCH);
        assertFalse(hook.rollDue(pending));
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        roll(pending);
    }

    function test_aFixedJobNeverRolls() public {
        uint256 fixedJob = postJob();
        deposit(vaultB, FLOOR);
        accept(vaultB, fixedJob);
        vm.warp(block.timestamp + 5 * EPOCH);
        assertFalse(hook.rollDue(fixedJob));
        vm.expectRevert(DepthHandoffHook.TooEarlyToRoll.selector);
        roll(fixedJob);
    }

    function holdThenRoll(int24 tick) internal {
        moveTo(tick);
        vm.warp(start + EPOCH);
        roll(jobId);
    }
}
