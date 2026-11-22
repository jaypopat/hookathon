// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {RangeMath} from "../../src/libraries/RangeMath.sol";

contract RangeMathTest is Test {
    function test_centersAnEvenWidthOnTheRoundedTick() public pure {
        assertRange(0, 1200, 60, -600, 600);
        assertRange(137, 1200, 60, -480, 720);
        assertRange(-1, 1200, 60, -660, 540);
        assertRange(-60, 1200, 60, -660, 540);
    }

    function test_centersAnOddWidthOnTheTicksBucket() public pure {
        assertRange(0, 180, 60, -60, 120);
        assertRange(-1, 180, 60, -120, 60);
    }

    function test_shiftsInsideTheUsableTicks() public pure {
        int24 minTick = TickMath.minUsableTick(60);
        int24 maxTick = TickMath.maxUsableTick(60);
        assertRange(TickMath.MIN_TICK, 1200, 60, minTick, minTick + 1200);
        assertRange(TickMath.MAX_TICK, 1200, 60, maxTick - 1200, maxTick);
    }

    function test_rejectsWidthsOffTheGridOrTooWide() public pure {
        assertTrue(RangeMath.isValidWidth(1200, 60));
        assertFalse(RangeMath.isValidWidth(0, 60));
        assertFalse(RangeMath.isValidWidth(-60, 60));
        assertFalse(RangeMath.isValidWidth(90, 60));
        int24 span = TickMath.maxUsableTick(60) - TickMath.minUsableTick(60);
        assertTrue(RangeMath.isValidWidth(span, 60));
        assertFalse(RangeMath.isValidWidth(span + 60, 60));
    }

    function testFuzz_staysOnTheGridAndInBounds(int24 tick, uint256 steps, int24 tickSpacing) public pure {
        tickSpacing = int24(bound(tickSpacing, 1, type(int16).max));
        tick = int24(bound(tick, TickMath.MIN_TICK, TickMath.MAX_TICK));
        int24 minTick = TickMath.minUsableTick(tickSpacing);
        int24 maxTick = TickMath.maxUsableTick(tickSpacing);
        steps = bound(steps, 1, uint256(int256((maxTick - minTick) / tickSpacing)));
        int24 width = int24(int256(steps)) * tickSpacing;

        (int24 lower, int24 upper) = RangeMath.centeredOn(tick, width, tickSpacing);

        assertEq(upper - lower, width);
        assertEq(lower % tickSpacing, 0);
        assertGe(lower, minTick);
        assertLe(upper, maxTick);
        if (tick >= minTick && tick < maxTick) {
            assertLe(lower, tick);
            assertGt(upper, tick);
        }
    }

    function test_aRollTowardTheCurrentCenterKeepsTheRange() public pure {
        assertRoll(-600, 1200, 60, 0, 600, -600, 600);
        assertRoll(-600, 1200, 60, 59, 600, -600, 600);
        assertRoll(-600, 1200, 60, -1, 600, -660, 540);
    }

    function test_aRollWithinTheClampFollowsTheTarget() public pure {
        assertRoll(-600, 1200, 60, 437, 600, -180, 1020);
        assertRoll(-600, 1200, 60, -600, 600, -1200, 0);
    }

    function test_aRollPastTheClampStopsExactlyAtIt() public pure {
        assertRoll(-600, 1200, 60, 20_000, 600, 0, 1200);
        assertRoll(-600, 1200, 60, -20_000, 600, -1200, 0);
        assertRoll(-600, 1200, 60, TickMath.MIN_TICK, 60, -660, 540);
    }

    function test_anOddWidthRollsAroundItsGridCenter() public pure {
        // [-60, 120] is centeredOn(0, 180, 60), so its center is 0 and a clamp of 120 stops at 120.
        assertRoll(-60, 180, 60, 1_000, 120, 60, 240);
        assertRoll(-60, 180, 60, -1_000, 120, -180, 0);
    }

    function test_aRollStaysInsideTheUsableTicks() public pure {
        int24 minTick = TickMath.minUsableTick(60);
        assertRoll(minTick, 1200, 60, TickMath.MIN_TICK, 600, minTick, minTick + 1200);
    }

    function testFuzz_aRollMovesTheRangeAtMostTheClamp(int24 lowerSeed, uint256 steps, int24 target, uint256 shiftSteps)
        public
        pure
    {
        int24 minTick = TickMath.minUsableTick(60);
        int24 maxTick = TickMath.maxUsableTick(60);
        int24 width = int24(int256(bound(steps, 1, 400))) * 60;
        int24 lower = int24(bound(lowerSeed, minTick / 60, (maxTick - width) / 60)) * 60;
        int24 maxShift = int24(int256(bound(shiftSteps, 1, 1000))) * 60;
        target = int24(bound(target, TickMath.MIN_TICK, TickMath.MAX_TICK));

        (int24 newLower, int24 newUpper) = RangeMath.rollToward(lower, width, 60, target, maxShift);

        assertEq(newUpper - newLower, width);
        assertEq(newLower % 60, 0);
        assertGe(newLower, minTick);
        assertLe(newUpper, maxTick);
        assertLe(newLower > lower ? newLower - lower : lower - newLower, maxShift);
    }

    function assertRoll(
        int24 tickLower,
        int24 width,
        int24 tickSpacing,
        int24 target,
        int24 maxShift,
        int24 lower,
        int24 upper
    ) internal pure {
        (int24 actualLower, int24 actualUpper) = RangeMath.rollToward(tickLower, width, tickSpacing, target, maxShift);
        assertEq(actualLower, lower);
        assertEq(actualUpper, upper);
    }

    function assertRange(int24 tick, int24 width, int24 tickSpacing, int24 lower, int24 upper) internal pure {
        (int24 actualLower, int24 actualUpper) = RangeMath.centeredOn(tick, width, tickSpacing);
        assertEq(actualLower, lower);
        assertEq(actualUpper, upper);
    }
}
