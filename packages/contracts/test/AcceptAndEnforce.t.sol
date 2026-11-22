// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract AcceptAndEnforceTest is DepthHandoffFixture {
    using StateLibrary for IPoolManager;

    ReferenceVault internal vaultA;
    ReferenceVault internal vaultB;
    uint256 internal jobId;

    function setUp() public override {
        super.setUp();
        vaultA = newVault("vault A");
        vaultB = newVault("vault B");
        jobId = postJob();
    }

    function test_acceptBindsTheCallersPositionAndStartsTheTerm() public {
        deposit(vaultA, 150e18);
        uint64 startsAt = uint64(block.timestamp);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.Accepted(jobId, address(vaultA), positionKey(vaultA), SALT, startsAt, startsAt + TERM, 0);
        accept(vaultA, jobId);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(uint8(job.status), uint8(DepthHandoffHook.Status.Active));
        assertEq(job.holder, address(vaultA));
        assertEq(job.boundPosition, positionKey(vaultA));
        assertEq(job.boundSalt, SALT);
        assertEq(job.startsAt, startsAt);
        assertEq(job.endsAt, startsAt + TERM);
        assertEq(boundJob(vaultA), jobId);
        assertTrue(hook.isLive(jobId));
    }

    function test_acceptsAPositionHoldingExactlyTheFloor() public {
        deposit(vaultA, FLOOR);
        accept(vaultA, jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultA));
    }

    function test_rejectsAPositionBelowTheFloor() public {
        deposit(vaultA, FLOOR - 1);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, FLOOR - 1, FLOOR));
        accept(vaultA, jobId);
    }

    function test_rejectsAPositionOutsideTheJobsRange() public {
        vm.prank(ownerOf[vaultA]);
        vaultA.deposit(key, LOWER - 60, UPPER, 150e18, SALT);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, 0, FLOOR));
        accept(vaultA, jobId);
    }

    function test_bindsThePositionAtTheGivenSalt() public {
        bytes32 salt = bytes32(uint256(7));
        deposit(vaultA, 150e18, salt);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, 0, FLOOR));
        accept(vaultA, jobId, SALT);

        accept(vaultA, jobId, salt);
        assertEq(hook.getJob(jobId).boundPosition, Position.calculatePositionKey(address(vaultA), LOWER, UPPER, salt));
    }

    function test_rejectsAPositionBoundToAnotherLiveJob() public {
        uint256 otherJob = postJob();
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        vm.expectRevert(DepthHandoffHook.PositionAlreadyBound.selector);
        accept(vaultA, otherJob);
    }

    function test_reusesAPositionOnceItsJobExpires() public {
        uint256 otherJob = postJob();
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        vm.warp(block.timestamp + TERM);
        accept(vaultA, otherJob);
        assertEq(boundJob(vaultA), otherJob);
    }

    function test_cannotAcceptAnActiveJob() public {
        deposit(vaultA, 150e18);
        deposit(vaultB, 150e18);
        accept(vaultA, jobId);
        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        accept(vaultB, jobId);
    }

    function test_cannotAcceptACanceledJob() public {
        vm.prank(issuer);
        hook.cancelPending(jobId);
        deposit(vaultA, 150e18);
        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        accept(vaultA, jobId);
    }

    function test_cannotAcceptAJobThatWasNeverPosted() public {
        deposit(vaultA, 150e18);
        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        accept(vaultA, 99);
    }

    function test_issuerCannotCancelAnAcceptedJob() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        vm.prank(issuer);
        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        hook.cancelPending(jobId);
    }

    function test_plainWithdrawRevertsInsidePoolManagerWithBelowFloor() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);

        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 150e18);
    }

    function test_withdrawingDownToExactlyTheFloorPasses() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        address owner = ownerOf[vaultA];
        uint256 before0 = balance0(owner);
        uint256 before1 = balance1(owner);

        withdraw(vaultA, 50e18);

        assertEq(liquidityOf(vaultA), FLOOR);
        assertGt(balance0(owner), before0);
        assertGt(balance1(owner), before1);
        assertEq(boundJob(vaultA), jobId);
    }

    function test_withdrawingOneUnitPastTheFloorReverts() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);

        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 50e18 + 1);

        withdraw(vaultA, 50e18);
        expectBelowFloor(jobId, FLOOR);
        withdraw(vaultA, 1);
    }

    function testFuzz_removalPassesExactlyWhenTheFloorSurvives(uint128 excess, uint128 removal) public {
        excess = uint128(bound(excess, 0, 400e18));
        uint128 held = FLOOR + excess;
        removal = uint128(bound(removal, 1, held));
        deposit(vaultA, held);
        accept(vaultA, jobId);

        if (removal > excess) expectBelowFloor(jobId, held);
        withdraw(vaultA, removal);
        assertEq(liquidityOf(vaultA), removal > excess ? held : held - removal);
    }

    function test_feeCollectionPassesWhileBound() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        swap(key, true, -1e18, ZERO_BYTES);
        address owner = ownerOf[vaultA];
        uint256 before0 = balance0(owner);
        uint256 before1 = balance1(owner);

        withdraw(vaultA, 0);

        assertGt(balance0(owner), before0);
        assertEq(balance1(owner), before1);
        assertEq(liquidityOf(vaultA), 150e18);
        assertEq(boundJob(vaultA), jobId);
    }

    function test_addingLiquidityWhileBoundPasses() public {
        deposit(vaultA, FLOOR);
        accept(vaultA, jobId);
        deposit(vaultA, 50e18);
        withdraw(vaultA, 50e18);
        assertEq(liquidityOf(vaultA), FLOOR);
    }

    function test_unboundPositionsOfTheHolderAreFree() public {
        bytes32 otherSalt = bytes32(uint256(1));
        deposit(vaultA, 150e18);
        deposit(vaultA, 150e18, otherSalt);
        accept(vaultA, jobId);

        vm.prank(ownerOf[vaultA]);
        vaultA.withdraw(key, LOWER, UPPER, 150e18, otherSalt);
        assertEq(liquidityOf(vaultA), 150e18);
    }

    function test_bindingIsScopedToItsPool() public {
        (PoolKey memory otherPool,) = initPool(currency0, currency1, IHooks(address(hook)), 500, 60, SQRT_PRICE_1_1);
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        vm.startPrank(ownerOf[vaultA]);
        vaultA.deposit(otherPool, LOWER, UPPER, 150e18, SALT);
        vaultA.withdraw(otherPool, LOWER, UPPER, 150e18, SALT);
        vm.stopPrank();
        bytes32 samePosition = positionKey(vaultA);
        assertEq(manager.getPositionLiquidity(otherPool.toId(), samePosition), 0);
        assertEq(liquidityOf(vaultA), 150e18);
    }

    function test_pendingJobsEnforceNothing() public {
        deposit(vaultA, 150e18);
        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 0);
    }

    function test_nothingIsEnforcedFromEndsAt() public {
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        uint64 endsAt = hook.getJob(jobId).endsAt;

        vm.warp(endsAt - 1);
        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 150e18);

        vm.warp(endsAt);
        assertFalse(hook.isLive(jobId));
        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 0);
    }
}
