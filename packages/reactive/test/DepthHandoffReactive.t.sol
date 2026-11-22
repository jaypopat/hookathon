// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractPayer} from "@reactive/src/base/AbstractPayer.sol";
import {DepthHandoffReactive} from "../src/DepthHandoffReactive.sol";
import {DepthHandoffCallback} from "../src/DepthHandoffCallback.sol";
import {IDepthHandoffHook} from "../src/interfaces/IDepthHandoffHook.sol";
import {FakeSystem} from "./utils/Mocks.sol";
import {LocalNetwork} from "./utils/LocalNetwork.sol";

contract DepthHandoffReactiveTest is LocalNetwork {
    /// SPEC §15.8 fixes ExitRequested exactly.
    uint256 constant EXIT_REQUESTED = uint256(keccak256("ExitRequested(uint256,address)"));

    function test_ExitRequestedMatchesTheSpec() public pure {
        assertEq(uint256(IDepthHandoffHook.ExitRequested.selector), EXIT_REQUESTED);
    }

    function test_SubscribesToTheHookEventsAndCron() public view {
        FakeSystem.Subscription[] memory subs = system.subscriptionsOf(address(reactive));
        assertEq(subs.length, 4);
        assertSubscription(subs[0], UNICHAIN_SEPOLIA, address(hook), EXIT_REQUESTED);
        assertSubscription(subs[1], UNICHAIN_SEPOLIA, address(hook), uint256(IDepthHandoffHook.Accepted.selector));
        assertSubscription(subs[2], UNICHAIN_SEPOLIA, address(hook), uint256(IDepthHandoffHook.Rolled.selector));
        assertSubscription(subs[3], LASNA, CRON, CRON100);
    }

    function test_RejectsZeroHook() public {
        vm.expectRevert(DepthHandoffReactive.ZeroAddress.selector);
        new DepthHandoffReactive(UNICHAIN_SEPOLIA, address(0), CRON100, MAX_JOBS_PER_TICK);
    }

    function test_RejectsZeroJobsPerTick() public {
        vm.expectRevert(DepthHandoffReactive.ZeroJobsPerTick.selector);
        new DepthHandoffReactive(UNICHAIN_SEPOLIA, address(hook), CRON100, 0);
    }

    function test_ReactRejectsCallersOtherThanTheSystem() public {
        DepthHandoffReactive.LogRecord memory record;
        vm.expectRevert(abi.encodeWithSelector(AbstractPayer.NotAuthorized.selector, address(this), SYSTEM));
        reactive.react(record);
    }

    function test_ExitRequestedRequestsFillExit() public {
        hook.requestExit(42);
        relayLogs();

        assertEq(system.requestCount(), 1);
        FakeSystem.Request memory r = system.request(0);
        assertEq(r.sender, address(reactive));
        assertEq(r.config.chainId, UNICHAIN_SEPOLIA);
        assertEq(r.config.recipient, address(callback));
        assertGe(r.config.gasLimit, 100_000, "the network drops callbacks under 100k gas");
        (bytes4 selector, uint256 jobId) = requested(0);
        assertEq(selector, DepthHandoffCallback.fillExit.selector);
        assertEq(jobId, 42);
    }

    function test_IgnoresHookTopicsFromOtherContractsOrChains() public {
        uint256 accepted = uint256(IDepthHandoffHook.Accepted.selector);
        bytes memory nextRollAt = abi.encode(block.timestamp + 1 days);
        react(UNICHAIN_SEPOLIA, makeAddr("other contract"), EXIT_REQUESTED, 1, "");
        react(UNICHAIN_SEPOLIA, makeAddr("other contract"), accepted, 1, nextRollAt);
        react(84532, address(hook), EXIT_REQUESTED, 1, "");
        react(84532, address(hook), accepted, 1, nextRollAt);
        react(
            UNICHAIN_SEPOLIA,
            address(hook),
            uint256(keccak256("HandedOff(uint256,address,address,bytes32,bytes32)")),
            1,
            ""
        );
        // A truncated Accepted is dropped instead of reverting.
        react(UNICHAIN_SEPOLIA, address(hook), accepted, 1, hex"01");

        assertEq(system.requestCount(), 0);
        assertEq(reactive.scheduledJobs().length, 0);
    }

    function test_DoesNothingUntilTheCallbackIsSet() public {
        DepthHandoffReactive unwired =
            new DepthHandoffReactive(UNICHAIN_SEPOLIA, address(hook), CRON100, MAX_JOBS_PER_TICK);
        DepthHandoffReactive.LogRecord memory record;
        record.chainId = UNICHAIN_SEPOLIA;
        record.contractAddress = address(hook);
        record.topic0 = EXIT_REQUESTED;
        record.topic1 = 1;
        vm.prank(SYSTEM);
        unwired.react(record);
        assertEq(system.requestCount(), 0);
    }

    function test_CallbackIsSetOnceByTheOwner() public {
        DepthHandoffReactive fresh =
            new DepthHandoffReactive(UNICHAIN_SEPOLIA, address(hook), CRON100, MAX_JOBS_PER_TICK);
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(DepthHandoffReactive.NotOwner.selector);
        fresh.setCallback(address(callback));

        vm.expectRevert(DepthHandoffReactive.ZeroAddress.selector);
        fresh.setCallback(address(0));

        fresh.setCallback(address(callback));
        vm.expectRevert(DepthHandoffReactive.CallbackAlreadySet.selector);
        fresh.setCallback(makeAddr("second callback"));
        assertEq(fresh.callback(), address(callback));
    }

    function test_OwnerMovesTheCronSubscription() public {
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(DepthHandoffReactive.NotOwner.selector);
        reactive.setCronTopic(CRON1000);

        reactive.setCronTopic(CRON1000);

        FakeSystem.Subscription[] memory subs = system.subscriptionsOf(address(reactive));
        assertEq(subs.length, 4);
        assertSubscription(subs[3], LASNA, CRON, CRON1000);
        assertEq(reactive.cronTopic(), CRON1000);
    }

    function test_IgnoresCronLogsOtherThanItsTopic() public {
        hook.accept(1, 1 days);
        relayLogs();
        vm.warp(block.timestamp + 1 days);

        react(LASNA, CRON, CRON1000, block.number, "");
        react(LASNA, makeAddr("not cron"), CRON100, block.number, "");
        react(UNICHAIN_SEPOLIA, CRON, CRON100, block.number, "");
        assertEq(system.requestCount(), 0);

        react(LASNA, CRON, CRON100, block.number, "");
        assertEq(system.requestCount(), 1);
    }

    function assertSubscription(FakeSystem.Subscription memory s, uint256 chainId, address emitter, uint256 topic0)
        internal
        pure
    {
        assertEq(s.chainId, chainId, "chain");
        assertEq(s.contractAddress, emitter, "contract");
        assertEq(s.topics[0], topic0, "topic0");
        assertEq(s.topics[1], REACTIVE_IGNORE, "topic1");
        assertEq(s.topics[2], REACTIVE_IGNORE, "topic2");
        assertEq(s.topics[3], REACTIVE_IGNORE, "topic3");
    }
}
