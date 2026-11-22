// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";
import {FeeOnTransferToken} from "./utils/FeeOnTransferToken.sol";

contract PostAndCancelTest is DepthHandoffFixture {
    function test_postEscrowsTheBudgetAndOpensAPendingJob() public {
        vm.expectEmit(address(hook));
        emit DepthHandoffHook.JobPosted(1, issuer, key.toId(), LOWER, UPPER, FLOOR, TERM, BUDGET);
        uint256 jobId = postJob();

        assertEq(jobId, 1);
        assertEq(hook.jobCount(), 1);
        assertEq(reward.balanceOf(address(hook)), BUDGET);
        assertEq(reward.balanceOf(issuer), 1_000_000e18 - BUDGET);

        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        assertEq(job.issuer, issuer);
        assertEq(uint8(job.status), uint8(DepthHandoffHook.Status.Pending));
        assertEq(PoolId.unwrap(job.poolId), PoolId.unwrap(key.toId()));
        assertEq(job.floorL, FLOOR);
        assertEq(job.width, WIDTH);
        assertEq(job.term, TERM);
        assertEq(job.budget, BUDGET);
        assertEq(job.range.tickLower, LOWER);
        assertEq(job.range.tickUpper, UPPER);
        assertEq(job.holder, address(0));
        assertEq(job.startsAt, 0);
        assertEq(job.endsAt, 0);
        assertFalse(hook.isLive(jobId));
    }

    function test_jobIdsCountUpFromOne() public {
        assertEq(postJob(), 1);
        assertEq(postJob(), 2);
        assertEq(reward.balanceOf(address(hook)), 2 * BUDGET);
    }

    function test_centersTheRangeOnTheCurrentTick() public {
        PoolKey memory above = initPoolAtTick(137, 500);
        vm.prank(issuer);
        DepthHandoffHook.Job memory job = hook.getJob(hook.postJob(above, defaultParams()));
        assertEq(job.range.tickLower, -480);
        assertEq(job.range.tickUpper, 720);

        PoolKey memory below = initPoolAtTick(-1, 100);
        vm.prank(issuer);
        job = hook.getJob(hook.postJob(below, defaultParams()));
        assertEq(job.range.tickLower, -660);
        assertEq(job.range.tickUpper, 540);
    }

    function test_rejectsAPoolWithAnotherHook() public {
        (PoolKey memory hookless,) = initPool(currency0, currency1, IHooks(address(0)), 3000, 60, SQRT_PRICE_1_1);
        vm.prank(issuer);
        vm.expectRevert(DepthHandoffHook.BadParams.selector);
        hook.postJob(hookless, defaultParams());
    }

    function test_rejectsAnUninitializedPool() public {
        PoolKey memory uninitialized = key;
        uninitialized.fee = 500;
        vm.prank(issuer);
        vm.expectRevert(DepthHandoffHook.BadParams.selector);
        hook.postJob(uninitialized, defaultParams());
    }

    function test_rejectsAWidthThatIsNotAPositiveMultipleOfTheSpacing() public {
        int24 tooWide = TickMath.maxUsableTick(60) - TickMath.minUsableTick(60) + 60;
        int24[4] memory widths = [int24(0), -60, 90, tooWide];
        for (uint256 i; i < widths.length; i++) {
            DepthHandoffHook.JobParams memory params = defaultParams();
            params.width = widths[i];
            expectPostReverts(params);
        }
    }

    function test_rejectsAZeroFloorTermOrBudget() public {
        DepthHandoffHook.JobParams memory params = defaultParams();
        params.floorL = 0;
        expectPostReverts(params);

        params = defaultParams();
        params.term = 0;
        expectPostReverts(params);

        params = defaultParams();
        params.budget = 0;
        expectPostReverts(params);
    }

    function test_rejectsRollingJobs() public {
        DepthHandoffHook.JobParams memory params = defaultParams();
        params.epochLength = 1 days;
        params.graceWindow = 1 hours;
        expectPostReverts(params);
    }

    function test_rejectsAFeeOnTransferRewardToken() public {
        FeeOnTransferToken taxed = new FeeOnTransferToken();
        address at = address(uint160(Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG) | (0x7777 << 144));
        DepthHandoffHook taxedHook = deployHook(IERC20(address(taxed)), at);
        (PoolKey memory taxedKey,) = initPool(currency0, currency1, IHooks(at), 3000, 60, SQRT_PRICE_1_1);
        taxed.mint(issuer, BUDGET);
        vm.startPrank(issuer);
        taxed.approve(at, BUDGET);
        vm.expectRevert(DepthHandoffHook.BadParams.selector);
        taxedHook.postJob(taxedKey, defaultParams());
        vm.stopPrank();
    }

    function test_issuerCancelsAPendingJobForAFullRefund() public {
        uint256 jobId = postJob();
        uint256 issuerBefore = reward.balanceOf(issuer);

        vm.expectEmit(address(hook));
        emit DepthHandoffHook.JobCanceled(jobId, BUDGET);
        vm.prank(issuer);
        hook.cancelPending(jobId);

        assertEq(reward.balanceOf(issuer), issuerBefore + BUDGET);
        assertEq(reward.balanceOf(address(hook)), 0);
        assertEq(uint8(hook.getJob(jobId).status), uint8(DepthHandoffHook.Status.Canceled));
    }

    function test_onlyTheIssuerCanCancel() public {
        uint256 jobId = postJob();
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(DepthHandoffHook.NotIssuer.selector);
        hook.cancelPending(jobId);
    }

    function test_cannotCancelTwice() public {
        uint256 jobId = postJob();
        vm.startPrank(issuer);
        hook.cancelPending(jobId);
        vm.expectRevert(DepthHandoffHook.NotPending.selector);
        hook.cancelPending(jobId);
        vm.stopPrank();
    }

    function test_cannotCancelAJobThatWasNeverPosted() public {
        vm.prank(issuer);
        vm.expectRevert(DepthHandoffHook.NotIssuer.selector);
        hook.cancelPending(1);
    }

    function expectPostReverts(DepthHandoffHook.JobParams memory params) internal {
        vm.prank(issuer);
        vm.expectRevert(DepthHandoffHook.BadParams.selector);
        hook.postJob(key, params);
    }

    function initPoolAtTick(int24 tick, uint24 fee) internal returns (PoolKey memory poolKey) {
        (poolKey,) = initPool(currency0, currency1, IHooks(address(hook)), fee, 60, TickMath.getSqrtPriceAtTick(tick));
    }
}
