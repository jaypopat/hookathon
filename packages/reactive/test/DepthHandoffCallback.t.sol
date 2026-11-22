// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {DepthHandoffCallback} from "../src/DepthHandoffCallback.sol";
import {MockHook} from "./utils/Mocks.sol";

contract DepthHandoffCallbackTest is Test {
    address constant PROXY = 0x775c9B990ADe401060B78D0e98684eEf8d2466C1;
    uint256 constant JOB = 7;
    uint32 constant EPOCH = 1 days;

    MockHook hook;
    DepthHandoffCallback callback;
    address reactive = makeAddr("our reactive contract");

    function setUp() public {
        hook = new MockHook();
        callback = new DepthHandoffCallback(hook, IPayable(payable(PROXY)), reactive);
        hook.accept(JOB, EPOCH);
    }

    function test_RejectsCallersOtherThanTheProxy() public {
        address stranger = makeAddr("stranger");
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, PROXY));
        callback.fillExit(reactive, JOB);
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, stranger, PROXY));
        callback.roll(reactive, JOB);
    }

    function test_RejectsCallbacksFromAnotherReactiveContract() public {
        address foreign = makeAddr("foreign reactive contract");
        vm.startPrank(PROXY);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, foreign, reactive));
        callback.fillExit(foreign, JOB);
        vm.expectRevert(abi.encodeWithSelector(AbstractCallback.CallbackNotAuthorized.selector, foreign, reactive));
        callback.roll(foreign, JOB);
    }

    function test_FillExitFillsOnceAndIgnoresRepeats() public {
        hook.requestExit(JOB);
        vm.startPrank(PROXY);
        callback.fillExit(reactive, JOB);
        callback.fillExit(reactive, JOB);
        assertEq(hook.fillCount(JOB), 1);
    }

    function test_RollRollsWhenDue() public {
        vm.warp(block.timestamp + EPOCH);
        vm.prank(PROXY);
        callback.roll(reactive, JOB);
        assertEq(hook.rollCount(JOB), 1);
    }

    function test_RollIsANoOpWhenNotDue() public {
        vm.prank(PROXY);
        callback.roll(reactive, JOB);
        assertEq(hook.rollCount(JOB), 0);
    }

    function test_RepeatedRollCallbackRollsOnce() public {
        vm.warp(block.timestamp + EPOCH);
        vm.startPrank(PROXY);
        callback.roll(reactive, JOB);
        callback.roll(reactive, JOB);
        assertEq(hook.rollCount(JOB), 1);
    }
}
