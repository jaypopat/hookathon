// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";

/// @notice Linear vesting of a job's budget over its term.
library PayMath {
    /// @notice Cumulative pay vested `elapsed` seconds into a `term`-second job. Reaches `budget` exactly at the
    /// end of the term and stays there.
    function vested(uint256 budget, uint256 elapsed, uint256 term) internal pure returns (uint256) {
        if (elapsed >= term) return budget;
        return FullMath.mulDiv(budget, elapsed, term);
    }
}
