// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract PayTest is DepthHandoffFixture {
    ReferenceVault internal vaultA;
    uint256 internal jobId;
    uint256 internal startsAt;

    function setUp() public override {
        super.setUp();
        vaultA = newVault("vault A");
        jobId = postJob();
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        startsAt = block.timestamp;
    }

    function test_holderClaimsThePayVestedSoFar() public {
        vm.warp(startsAt + 3 days);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Claimed(address(vaultA), 3_000e18);
        assertEq(claim(vaultA, jobId), 3_000e18);

        assertEq(rewardOf(vaultA), 3_000e18);
        assertEq(reward.balanceOf(address(hook)), 6_000e18);
        assertEq(hook.credits(address(vaultA)), 0);
    }

    function test_eachClaimPaysOnlyWhatVestedSinceTheLast() public {
        vm.warp(startsAt + 3 days);
        assertEq(claim(vaultA, jobId), 3_000e18);
        assertEq(claim(vaultA, jobId), 0);
        vm.warp(startsAt + 4 days);
        assertEq(claim(vaultA, jobId), 1_000e18);
        assertEq(rewardOf(vaultA), 4_000e18);
    }

    function test_theClaimAfterExpiryPaysTheRemainder() public {
        vm.warp(startsAt + 3 days);
        claim(vaultA, jobId);
        vm.warp(startsAt + 30 days);
        assertEq(claim(vaultA, jobId), 6_000e18);
        assertEq(rewardOf(vaultA), BUDGET);
        assertEq(reward.balanceOf(address(hook)), 0);
        assertEq(claim(vaultA, jobId), 0);
    }

    function test_roundingDownLeavesTheRemainderToTheEnd() public {
        DepthHandoffHook.JobParams memory params = defaultParams();
        params.budget = 10;
        params.term = 3;
        uint256 small = postJob(params);
        ReferenceVault vaultB = newVault("vault B");
        deposit(vaultB, FLOOR, bytes32(uint256(1)));
        accept(vaultB, small, bytes32(uint256(1)));

        uint256 t0 = block.timestamp;
        vm.warp(t0 + 1);
        assertEq(claim(vaultB, small), 3);
        vm.warp(t0 + 2);
        assertEq(claim(vaultB, small), 3);
        vm.warp(t0 + 3);
        assertEq(claim(vaultB, small), 4);
    }

    function test_anyoneCanCheckpointButOnlyTheHolderIsCredited() public {
        address stranger = makeAddr("stranger");
        vm.warp(startsAt + 3 days);

        vm.prank(stranger);
        assertEq(hook.claim(jobId), 0);

        assertEq(reward.balanceOf(stranger), 0);
        assertEq(hook.credits(address(vaultA)), 3_000e18);
        assertEq(claim(vaultA, jobId), 3_000e18);
    }

    function test_claimingAgainstAPendingJobPaysNothing() public {
        uint256 pending = postJob();
        vm.warp(startsAt + 3 days);
        vm.prank(issuer);
        assertEq(hook.claim(pending), 0);
        assertEq(hook.getJob(pending).accountedVested, 0);
    }

    function test_onlyTheVaultOwnerCanClaimThroughIt() public {
        vm.warp(startsAt + 3 days);
        vm.expectRevert(ReferenceVault.NotOwner.selector);
        vaultA.claim(jobId);
    }
}
