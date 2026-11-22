// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract ExitAndTakeOverTest is DepthHandoffFixture {
    using StateLibrary for IPoolManager;

    ReferenceVault internal vaultA;
    ReferenceVault internal vaultB;
    uint256 internal jobId;
    uint256 internal startsAt;

    function setUp() public override {
        super.setUp();
        vaultA = newVault("vault A");
        vaultB = newVault("vault B");
        jobId = postJob();
        deposit(vaultA, 150e18);
        accept(vaultA, jobId);
        startsAt = block.timestamp;
    }

    function test_holderRequestsAnExit() public {
        vm.expectEmit(address(hook));
        emit DepthHandoffHook.ExitRequested(jobId, address(vaultA));
        requestExit(vaultA, jobId);
        assertTrue(hook.getJob(jobId).exitRequested);
    }

    function test_theFloorStillAppliesAfterAnExitRequest() public {
        requestExit(vaultA, jobId);
        expectBelowFloor(jobId, 150e18);
        withdraw(vaultA, 150e18);
    }

    function test_onlyTheHolderCanRequestAnExit() public {
        vm.expectRevert(DepthHandoffHook.NotHolder.selector);
        requestExit(vaultB, jobId);
    }

    function test_cannotRequestAnExitBeforeAcceptOrAfterExpiry() public {
        uint256 pending = postJob();
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        requestExit(vaultA, pending);

        vm.warp(startsAt + TERM);
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        requestExit(vaultA, jobId);
    }

    function test_takeOverMovesTheJobAndCreditsTheOutgoingHolder() public {
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR);
        vm.warp(startsAt + 3 days);
        DepthHandoffHook.Job memory before = hook.getJob(jobId);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.HandedOff(
            jobId, address(vaultA), address(vaultB), positionKey(vaultA), positionKey(vaultB)
        );
        takeOver(vaultB, jobId);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.holder, address(vaultB));
        assertEq(job.boundPosition, positionKey(vaultB));
        assertFalse(job.exitRequested);
        assertEq(job.startsAt, before.startsAt);
        assertEq(job.endsAt, before.endsAt);
        assertEq(job.floorL, before.floorL);
        assertEq(boundJob(vaultA), 0);
        assertEq(boundJob(vaultB), jobId);
        assertEq(hook.credits(address(vaultA)), 3_000e18);
        assertEq(hook.credits(address(vaultB)), 0);
    }

    function test_takeOverNeedsAnOpenExit() public {
        deposit(vaultB, FLOOR);
        vm.expectRevert(DepthHandoffHook.NoExitOpen.selector);
        takeOver(vaultB, jobId);
    }

    function test_theHolderCannotTakeOverItsOwnJob() public {
        bytes32 otherSalt = bytes32(uint256(1));
        deposit(vaultA, FLOOR, otherSalt);
        requestExit(vaultA, jobId);
        vm.prank(ownerOf[vaultA]);
        vm.expectRevert(DepthHandoffHook.CallerIsHolder.selector);
        vaultA.takeOver(jobId, otherSalt);
    }

    function test_aSuccessorBelowTheFloorIsRejected() public {
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR - 1);
        vm.expectRevert(abi.encodeWithSelector(DepthHandoffHook.PositionTooSmall.selector, FLOOR - 1, FLOOR));
        takeOver(vaultB, jobId);
    }

    function test_aSuccessorPositionBoundToAnotherJobIsRejected() public {
        uint256 otherJob = postJob();
        deposit(vaultB, FLOOR);
        accept(vaultB, otherJob);
        requestExit(vaultA, jobId);
        vm.expectRevert(DepthHandoffHook.PositionAlreadyBound.selector);
        takeOver(vaultB, jobId);
    }

    function test_cannotTakeOverAfterExpiry() public {
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR);
        vm.warp(startsAt + TERM);
        vm.expectRevert(DepthHandoffHook.NotActive.selector);
        takeOver(vaultB, jobId);
    }

    function test_theTakeOverConsumesTheExitRequest() public {
        ReferenceVault vaultC = newVault("vault C");
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR);
        deposit(vaultC, FLOOR);
        takeOver(vaultB, jobId);
        vm.expectRevert(DepthHandoffHook.NoExitOpen.selector);
        takeOver(vaultC, jobId);
    }

    function test_theReleasedHolderCanWithdrawEverythingAndTheSuccessorIsBound() public {
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR);
        takeOver(vaultB, jobId);

        withdraw(vaultA, 150e18);
        assertEq(liquidityOf(vaultA), 0);

        expectBelowFloor(jobId, FLOOR);
        withdraw(vaultB, 1);
    }

    function test_aBareTakeOverMovesNoTokensAndNoLiquidity() public {
        requestExit(vaultA, jobId);
        deposit(vaultB, FLOOR);
        bytes32 before = snapshot();

        vm.recordLogs();
        takeOver(vaultB, jobId);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 transfer = keccak256("Transfer(address,address,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            assertFalse(logs[i].emitter == address(reward) && logs[i].topics[0] == transfer);
        }

        assertEq(snapshot(), before);
        assertEq(boundJob(vaultB), jobId);
    }

    function test_fillUsesRegistrationOrderAndIsIdempotent() public {
        ReferenceVault vaultC = newVault("vault C");
        deposit(vaultB, FLOOR);
        deposit(vaultC, FLOOR);
        registerStandby(vaultB);
        registerStandby(vaultC);

        hook.fillExit(jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultA));
        requestExit(vaultA, jobId);
        hook.fillExit(jobId);
        hook.fillExit(jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultB));
        assertEq(boundJob(vaultA), 0);
        assertEq(boundJob(vaultB), jobId);

        requestExit(vaultB, jobId);
        hook.fillExit(jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultC));
    }

    function test_fillSkipsAVaultThatDroppedBelowTheFloor() public {
        ReferenceVault vaultC = newVault("vault C");
        deposit(vaultB, FLOOR);
        deposit(vaultC, FLOOR);
        registerStandby(vaultB);
        registerStandby(vaultC);
        withdraw(vaultB, 1);

        requestExit(vaultA, jobId);
        hook.fillExit(jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultC));
    }

    function test_reregisteringAfterWithdrawalOfConsentJoinsTheBack() public {
        ReferenceVault vaultC = newVault("vault C");
        deposit(vaultB, FLOOR);
        deposit(vaultC, FLOOR);
        registerStandby(vaultB);
        registerStandby(vaultC);
        vm.prank(ownerOf[vaultB]);
        vaultB.removeStandby(jobId);
        registerStandby(vaultB);

        requestExit(vaultA, jobId);
        hook.fillExit(jobId);
        assertEq(hook.getJob(jobId).holder, address(vaultC));
    }

    function registerStandby(ReferenceVault vault) internal {
        vm.prank(ownerOf[vault]);
        vault.registerStandby(jobId, SALT);
    }

    function snapshot() internal view returns (bytes32) {
        address[5] memory accounts =
            [address(hook), address(manager), address(vaultA), address(vaultB), ownerOf[vaultA]];
        bytes memory balances;
        for (uint256 i; i < accounts.length; i++) {
            balances = abi.encode(balances, reward.balanceOf(accounts[i]), balance0(accounts[i]), balance1(accounts[i]));
        }
        return
            keccak256(abi.encode(balances, liquidityOf(vaultA), liquidityOf(vaultB), manager.getLiquidity(key.toId())));
    }
}
