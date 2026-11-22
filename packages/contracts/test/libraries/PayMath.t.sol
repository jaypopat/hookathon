// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PayMath} from "../../src/libraries/PayMath.sol";

contract PayMathTest is Test {
    function test_vestsLinearlyOverTheTerm() public pure {
        assertEq(PayMath.vested(9_000, 0, 9 days), 0);
        assertEq(PayMath.vested(9_000, 3 days, 9 days), 3_000);
        assertEq(PayMath.vested(9_000, 9 days, 9 days), 9_000);
    }

    function test_roundsDownBeforeTheEnd() public pure {
        assertEq(PayMath.vested(10, 1, 3), 3);
        assertEq(PayMath.vested(10, 2, 3), 6);
        assertEq(PayMath.vested(10, 3, 3), 10);
    }

    function test_staysAtTheBudgetAfterTheTerm() public pure {
        assertEq(PayMath.vested(9_000, 30 days, 9 days), 9_000);
    }

    function test_doesNotOverflowOnLargeBudgets() public pure {
        assertEq(PayMath.vested(type(uint256).max, 1, 2), type(uint256).max / 2);
    }

    function testFuzz_neverExceedsBudgetAndNeverDecreases(uint256 budget, uint32 term, uint32 a, uint32 b) public pure {
        term = uint32(bound(term, 1, type(uint32).max));
        (uint32 earlier, uint32 later) = a <= b ? (a, b) : (b, a);
        uint256 atEarlier = PayMath.vested(budget, earlier, term);
        uint256 atLater = PayMath.vested(budget, later, term);
        assertLe(atEarlier, atLater);
        assertLe(atLater, budget);
    }

    function testFuzz_reachesBudgetExactlyAtTheEnd(uint256 budget, uint32 term) public pure {
        term = uint32(bound(term, 1, type(uint32).max));
        assertEq(PayMath.vested(budget, term, term), budget);
    }
}
