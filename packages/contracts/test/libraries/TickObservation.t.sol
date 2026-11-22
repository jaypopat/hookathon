// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Observation, TickObservation} from "../../src/libraries/TickObservation.sol";

contract TickObservationTest is Test {
    using TickObservation for Observation;

    uint32 internal constant T0 = 1_800_000_000;

    function test_anEmptyObservationStartsFromTheFirstTick() public pure {
        Observation memory empty;
        Observation memory seeded = empty.record(30, T0);
        assertEq(seeded.tick, 30);
        assertEq(seeded.time, T0);
        assertEq(seeded.cumulative, 0);
        assertEq(seeded.cumulativeAt(T0 + 100), 3_000);
    }

    function test_eachTickIsWeightedByTheSecondsItHeld() public pure {
        Observation memory obs = Observation(100, T0, 0);
        obs = obs.record(-50, T0 + 10);
        assertEq(obs.cumulative, 1_000);
        assertEq(obs.cumulativeAt(T0 + 10), 1_000);
        assertEq(obs.cumulativeAt(T0 + 30), 0);
    }

    function test_aTickHeldForZeroSecondsAddsNothing() public pure {
        Observation memory obs = Observation(30, T0, 0);
        obs = obs.record(-20_000, T0 + 60);
        obs = obs.record(30, T0 + 60);
        assertEq(obs.cumulativeAt(T0 + 120), 30 * 120);
    }

    function test_theMeanOfAConstantTickIsThatTick() public pure {
        Observation memory obs = Observation(-887_272, T0, 0);
        int56 later = obs.cumulativeAt(T0 + 1 days);
        assertEq(TickObservation.meanTick(0, later, 1 days), -887_272);
    }

    function test_theMeanWeighsAHoldByItsShareOfTheWindow() public pure {
        // 30 for 85,800 s then -20,000 for 600 s: (2,574,000 - 12,000,000) / 86,400 = -109.1
        Observation memory obs = Observation(30, T0, 0);
        obs = obs.record(-20_000, T0 + 85_800);
        assertEq(TickObservation.meanTick(0, obs.cumulativeAt(T0 + 86_400), 86_400), -110);
    }

    function test_theMeanRoundsTowardNegativeInfinity() public pure {
        assertEq(TickObservation.meanTick(0, 1, 2), 0);
        assertEq(TickObservation.meanTick(0, -1, 2), -1);
        assertEq(TickObservation.meanTick(0, -4, 2), -2);
        assertEq(TickObservation.meanTick(10, 7, 2), -2);
    }

    function test_survivesTheTimestampWrappingPast32Bits() public pure {
        Observation memory obs = Observation(7, type(uint32).max - 9, 0);
        uint32 wrapped = 5;
        assertEq(obs.cumulativeAt(wrapped), 7 * 15);
        assertEq(TickObservation.meanTick(0, obs.cumulativeAt(wrapped), 15), 7);
    }

    function test_survivesTheSumWrappingPast56Bits() public pure {
        Observation memory obs = Observation(10, T0, type(int56).max - 5);
        int56 later = obs.cumulativeAt(T0 + 1);
        assertLt(later, obs.cumulative);
        assertEq(TickObservation.meanTick(obs.cumulative, later, 1), 10);
    }

    function testFuzz_theMeanOfTwoHoldsLiesBetweenThem(int24 first, int24 second, uint32 firstFor, uint32 secondFor)
        public
        pure
    {
        first = int24(bound(first, TickMath.MIN_TICK, TickMath.MAX_TICK));
        second = int24(bound(second, TickMath.MIN_TICK, TickMath.MAX_TICK));
        firstFor = uint32(bound(firstFor, 0, 365 days));
        secondFor = uint32(bound(secondFor, 1, 365 days));

        Observation memory obs = Observation(first, T0, 0);
        int56 start = obs.cumulative;
        obs = obs.record(second, T0 + firstFor);
        int24 mean = TickObservation.meanTick(start, obs.cumulativeAt(T0 + firstFor + secondFor), firstFor + secondFor);

        assertGe(mean, first < second ? first : second);
        assertLe(mean, first < second ? second : first);
        if (firstFor == 0) assertEq(mean, second);
    }
}
