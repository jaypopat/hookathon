// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {DepthHandoffHook} from "../../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../../src/reference/ReferenceVault.sol";
import {DepthHandoffFixture} from "../utils/DepthHandoffFixture.sol";
import {DepthHandoffHandler} from "./DepthHandoffHandler.sol";

/// @notice The spec's section 10 invariants that apply to fixed-range jobs.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 200
contract DepthHandoffInvariantTest is DepthHandoffFixture {
    using StateLibrary for IPoolManager;

    DepthHandoffHandler internal handler;

    function setUp() public override {
        super.setUp();
        ReferenceVault[] memory vaults = new ReferenceVault[](3);
        vaults[0] = newVault("vault A");
        vaults[1] = newVault("vault B");
        vaults[2] = newVault("vault C");
        for (uint256 i; i < vaults.length; i++) {
            MockERC20(Currency.unwrap(currency0)).mint(address(vaults[i]), 1e24);
            MockERC20(Currency.unwrap(currency1)).mint(address(vaults[i]), 1e24);
        }
        reward.mint(issuer, 1e30);
        handler = new DepthHandoffHandler(hook, key, issuer, vaults);
        targetContract(address(handler));
    }

    function invariant_creditsPlusUnvestedBudgetsEqualTheEscrow() public {
        vm.warp(handler.currentTime());
        uint256 owed;
        for (uint256 jobId = 1; jobId <= hook.jobCount(); jobId++) {
            DepthHandoffHook.Job memory job = hook.getJob(jobId);
            assertLe(job.accountedVested, job.budget);
            if (job.status != DepthHandoffHook.Status.Canceled) owed += job.budget - job.accountedVested;
        }
        for (uint256 i; i < handler.vaultCount(); i++) {
            owed += hook.credits(address(handler.vaultAt(i)));
        }
        assertEq(reward.balanceOf(address(hook)), owed);
    }

    function invariant_everyFundedTokenIsPaidOutOrEscrowed() public view {
        assertEq(handler.totalFunded(), handler.totalPaidOut() + reward.balanceOf(address(hook)));
    }

    function invariant_aLiveJobHasExactlyOneBoundPositionHoldingTheFloor() public {
        vm.warp(handler.currentTime());
        PoolId poolId = key.toId();
        for (uint256 jobId = 1; jobId <= hook.jobCount(); jobId++) {
            if (!hook.isLive(jobId)) continue;
            DepthHandoffHook.Job memory job = hook.getJob(jobId);
            uint256 boundPositions;
            for (uint256 i; i < handler.vaultCount(); i++) {
                for (uint256 salt; salt < handler.salts(); salt++) {
                    bytes32 position = handler.positionAt(i, salt);
                    if (hook.positionJob(poolId, position) != jobId) continue;
                    boundPositions++;
                    assertEq(position, job.boundPosition);
                    assertGe(manager.getPositionLiquidity(poolId, position), job.floorL);
                }
            }
            assertEq(boundPositions, 1);
        }
    }

    function invariant_noWithdrawalLeavesABoundLivePositionBelowTheFloor() public view {
        assertEq(handler.floorBreaches(), 0);
    }
}
