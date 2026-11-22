// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

/// @notice End-to-end job lifecycles driven through ReferenceVaults.
contract ScenariosTest is DepthHandoffFixture {
    ReferenceVault internal vaultA;
    ReferenceVault internal vaultB;
    ReferenceVault internal vaultC;

    function setUp() public override {
        super.setUp();
        vaultA = newVault("vault A");
        vaultB = newVault("vault B");
        vaultC = newVault("vault C");
    }

    function test_handoffReturnsTheIncumbentsPrincipalAndKeepsTheFloor() public {
        uint256 jobId = postJob();
        uint256 start = block.timestamp;
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);

        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 150e18);

        vm.warp(start + 3 days);
        requestExit(vaultA, jobId);

        deposit(vaultB, 99e18);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, 99e18, FLOOR));
        takeOver(vaultB, jobId);

        deposit(vaultB, 1e18);
        takeOver(vaultB, jobId);

        address ownerA = ownerOf[vaultA];
        uint256 a0 = balance0(ownerA);
        uint256 a1 = balance1(ownerA);
        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 0);
        assertGt(balance0(ownerA), a0);
        assertGt(balance1(ownerA), a1);

        expectBelowFloor(jobId, FLOOR);
        withdraw(vaultB, 1);
        assertEq(liquidityOf(vaultB), FLOOR);

        vm.warp(start + TERM);
        assertEq(claim(vaultA, jobId), 3_000e18);
        assertEq(claim(vaultB, jobId), 6_000e18);
        assertEq(rewardOf(vaultA) + rewardOf(vaultB), BUDGET);
        assertEq(reward.balanceOf(address(hook)), 0);

        withdraw(vaultB, FLOOR);
        assertEq(liquidityOf(vaultB), 0);
    }

    function test_twoConsecutiveHandoffsSplitThePayByTenure() public {
        uint256 jobId = postJob();
        uint256 start = block.timestamp;
        deposit(vaultA, 150e18);
        deposit(vaultB, FLOOR);
        deposit(vaultC, 120e18);
        accept(vaultA, jobId);

        vm.warp(start + 2 days);
        requestExit(vaultA, jobId);
        takeOver(vaultB, jobId);
        withdraw(vaultA, 150e18);

        vm.warp(start + 5 days);
        requestExit(vaultB, jobId);
        takeOver(vaultC, jobId);
        withdraw(vaultB, FLOOR);

        expectBelowFloor(jobId, 120e18);
        withdraw(vaultC, 21e18);
        withdraw(vaultC, 20e18);

        vm.warp(start + TERM);
        assertEq(claim(vaultA, jobId), 2_000e18);
        assertEq(claim(vaultB, jobId), 3_000e18);
        assertEq(claim(vaultC, jobId), 4_000e18);
        assertEq(reward.balanceOf(address(hook)), 0);
    }

    function test_expiryReleasesTheHolderWithNoKeeper() public {
        uint256 jobId = postJob();
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        uint64 endsAt = hook.getJob(jobId).endsAt;

        vm.warp(endsAt);
        withdraw(vaultA, 150e18);

        assertEq(liquidityOf(vaultA), 0);
        assertEq(claim(vaultA, jobId), BUDGET);
    }

    function test_aNeverAcceptedJobNeverStartsAndStaysRefundable() public {
        uint256 jobId = postJob();
        deposit(vaultA, 150e18);
        vm.warp(block.timestamp + 10 * TERM);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(uint8(job.status), uint8(DepthHandoffHook.Status.Pending));
        assertEq(job.startsAt, 0);
        assertFalse(hook.isLive(jobId));
        assertEq(claim(vaultA, jobId), 0);
        withdraw(vaultA, 50e18);

        uint256 issuerBefore = reward.balanceOf(issuer);
        vm.prank(issuer);
        hook.cancelPending(jobId);
        assertEq(reward.balanceOf(issuer), issuerBefore + BUDGET);

        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        accept(vaultA, jobId);
    }

    function testFuzz_payAcrossHandoffsSumsExactlyToTheBudget(
        uint256 budget,
        uint32 term,
        uint8 handoffs,
        uint32[6] memory offsets,
        bool[6] memory claimAtHandoff
    ) public {
        DepthHandoffHook.JobParams memory params = defaultParams();
        params.budget = bound(budget, 1, 1e30);
        params.term = uint32(bound(term, 1, 365 days));
        handoffs = uint8(bound(handoffs, 0, offsets.length));
        reward.mint(issuer, params.budget);
        uint256 jobId = postJob(params);

        ReferenceVault[3] memory vaults = [vaultA, vaultB, vaultC];
        for (uint256 i; i < vaults.length; i++) {
            deposit(vaults[i], FLOOR);
        }
        uint256 start = block.timestamp;
        accept(vaultA, jobId);

        uint256 at = start;
        for (uint256 i; i < handoffs; i++) {
            at = bound(offsets[i], at, start + params.term - 1);
            vm.warp(at);
            ReferenceVault outgoing = vaults[i % 3];
            requestExit(outgoing, jobId);
            takeOver(vaults[(i + 1) % 3], jobId);
            if (claimAtHandoff[i]) claim(outgoing, jobId);
        }

        vm.warp(start + params.term);
        for (uint256 i; i < vaults.length; i++) {
            claim(vaults[i], jobId);
        }
        assertEq(rewardOf(vaultA) + rewardOf(vaultB) + rewardOf(vaultC), params.budget);
        assertEq(reward.balanceOf(address(hook)), 0);
    }
}
