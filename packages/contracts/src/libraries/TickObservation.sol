// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice A pool's running sum of tick-seconds. Fits one storage slot.
/// @param tick The pool's tick since `time`.
/// @param time When `tick` was recorded, truncated to 32 bits.
/// @param cumulative Each earlier tick multiplied by the seconds it held, summed up to `time`.
struct Observation {
    int24 tick;
    uint32 time;
    int56 cumulative;
}

/// @notice Time-weighted mean ticks from an `Observation`. As in Uniswap v3's oracle, times and sums wrap, so only
/// the difference between two readings means anything.
library TickObservation {
    /// @notice Folds the tick held since the last record into the sum and holds `tick` from `time` on. An empty
    /// observation starts from `tick` with a zero sum.
    function record(Observation memory self, int24 tick, uint32 time) internal pure returns (Observation memory) {
        return Observation(tick, time, cumulativeAt(self, time));
    }

    /// @notice The sum of tick-seconds up to `time`, which must not precede `self.time`.
    function cumulativeAt(Observation memory self, uint32 time) internal pure returns (int56 cumulative) {
        unchecked {
            cumulative = self.cumulative + int56(self.tick) * int56(uint56(time - self.time));
        }
    }

    /// @notice The mean tick between two sums read `elapsed` seconds apart, rounded toward negative infinity.
    function meanTick(int56 earlier, int56 later, uint32 elapsed) internal pure returns (int24) {
        int56 delta;
        unchecked {
            delta = later - earlier;
        }
        int56 span = int56(uint56(elapsed));
        int56 mean = delta / span;
        if (delta < 0 && delta % span != 0) mean--;
        return int24(mean);
    }
}
