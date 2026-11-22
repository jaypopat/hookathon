// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Places a job's required range on the tick grid.
library RangeMath {
    /// @notice Whether `width` can be a range on a pool with `tickSpacing`: positive, on the grid, and no wider
    /// than the usable ticks.
    function isValidWidth(int24 width, int24 tickSpacing) internal pure returns (bool) {
        return width > 0 && width % tickSpacing == 0
            && width <= TickMath.maxUsableTick(tickSpacing) - TickMath.minUsableTick(tickSpacing);
    }

    /// @notice A `width`-tick range centered on `tick` rounded down to `tickSpacing`. A range that would cross
    /// the usable tick bounds is shifted inside them. Assumes `isValidWidth(width, tickSpacing)`.
    function centeredOn(int24 tick, int24 width, int24 tickSpacing)
        internal
        pure
        returns (int24 tickLower, int24 tickUpper)
    {
        int256 compressed = tick / tickSpacing;
        if (tick < 0 && tick % tickSpacing != 0) compressed--;

        int256 lower = (compressed - width / tickSpacing / 2) * tickSpacing;
        int256 minLower = TickMath.minUsableTick(tickSpacing);
        int256 maxLower = TickMath.maxUsableTick(tickSpacing) - width;
        if (lower < minLower) lower = minLower;
        if (lower > maxLower) lower = maxLower;

        tickLower = int24(lower);
        tickUpper = int24(lower + width);
    }

    /// @notice The range `centeredOn` gives for `target` once `target` is moved to within `maxShift` ticks of the
    /// tick the range at `tickLower` is centered on. A `maxShift` on the grid keeps the move exact after rounding.
    /// Assumes `isValidWidth(width, tickSpacing)` and a positive `maxShift`.
    function rollToward(int24 tickLower, int24 width, int24 tickSpacing, int24 target, int24 maxShift)
        internal
        pure
        returns (int24, int24)
    {
        int256 center = int256(tickLower) + width / tickSpacing / 2 * tickSpacing;
        int256 clamped = target;
        if (clamped > center + maxShift) clamped = center + maxShift;
        if (clamped < center - maxShift) clamped = center - maxShift;
        return centeredOn(int24(clamped), width, tickSpacing);
    }
}
