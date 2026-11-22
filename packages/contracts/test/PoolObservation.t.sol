// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract PoolObservationTest is DepthHandoffFixture {
    uint256 internal t0;

    function setUp() public override {
        super.setUp();
        addBackgroundLiquidity();
        t0 = block.timestamp;
    }

    function test_postSeedsTheAccumulatorFromTheCurrentTick() public {
        (PoolKey memory above,) = initPool(currency0, currency1, IHooks(address(hook)), 500, 60, priceAt(137));
        vm.prank(issuer);
        hook.postJob(above, defaultParams());
        assertObservation(above, 137, t0, 0);
    }

    function test_everySwapRecordsTheTickItLeaves() public {
        postJob();
        vm.warp(t0 + 100);
        moveTo(-20_000);
        assertObservation(key, -20_000, t0 + 100, 0);

        vm.warp(t0 + 150);
        moveTo(30);
        assertObservation(key, 30, t0 + 150, -20_000 * 50);
    }

    function test_aLaterPostKeepsTheRunningSum() public {
        postJob();
        vm.warp(t0 + 100);
        moveTo(-20_000);
        vm.warp(t0 + 200);
        postJob();
        assertObservation(key, -20_000, t0 + 100, 0);
    }

    function test_swapsOnAPoolWithNoJobStillRecord() public {
        vm.warp(t0 + 10);
        moveTo(450);
        assertObservation(key, 450, t0 + 10, 0);
        vm.warp(t0 + 20);
        moveTo(-450);
        assertObservation(key, -450, t0 + 20, 450 * 10);
    }

    function test_observingLeavesTheSwapsDeltaUnchanged() public {
        (PoolKey memory hookless,) = initPool(currency0, currency1, IHooks(address(0)), 3000, 60, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(
            hookless,
            ModifyLiquidityParams({
                tickLower: TickMath.minUsableTick(60),
                tickUpper: TickMath.maxUsableTick(60),
                liquidityDelta: 1_000e18,
                salt: 0
            }),
            ZERO_BYTES
        );
        postJob();

        BalanceDelta hooked = swap(key, true, -1e18, ZERO_BYTES);
        BalanceDelta plain = swap(hookless, true, -1e18, ZERO_BYTES);
        assertEq(BalanceDelta.unwrap(hooked), BalanceDelta.unwrap(plain));
    }

    function assertObservation(PoolKey memory poolKey, int24 tick, uint256 time, int56 cumulative) internal view {
        (int24 observedTick, uint32 observedTime, int56 observedCumulative) = hook.observations(poolKey.toId());
        assertEq(observedTick, tick);
        assertEq(observedTime, time);
        assertEq(observedCumulative, cumulative);
    }

    function priceAt(int24 tick) internal pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }
}
