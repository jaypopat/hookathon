// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {DepthHandoffReactive} from "../../src/DepthHandoffReactive.sol";
import {DepthHandoffCallback} from "../../src/DepthHandoffCallback.sol";
import {FakeCron, FakeSystem, MockHook} from "./Mocks.sol";

/// @notice Deploys both contracts against a mock hook and plays the Reactive Network between them in one EVM.
/// Hook logs count as Unichain Sepolia logs and cron logs as Lasna logs.
abstract contract LocalNetwork is Test {
    uint256 internal constant LASNA = 5318007;
    uint256 internal constant UNICHAIN_SEPOLIA = 1301;
    address internal constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address internal constant CRON = 0x0000000000000000000000000000000000fffFfF;
    address internal constant PROXY = 0x775c9B990ADe401060B78D0e98684eEf8d2466C1;
    uint256 internal constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;
    uint256 internal constant CRON100 = uint256(keccak256("Cron100(uint256)"));
    uint256 internal constant CRON1000 = uint256(keccak256("Cron1000(uint256)"));
    /// @dev The Unichain Sepolia proxy keeps _extraGas + _maxChargeGas for itself (measured in WP0).
    uint256 internal constant PROXY_RESERVED_GAS = 130_000;
    uint256 internal constant MAX_JOBS_PER_TICK = 10;

    FakeSystem internal system;
    FakeCron internal cron;
    MockHook internal hook;
    DepthHandoffReactive internal reactive;
    DepthHandoffCallback internal callback;
    uint256 internal delivered;

    function setUp() public virtual {
        vm.chainId(LASNA);
        vm.etch(SYSTEM, address(new FakeSystem()).code);
        vm.etch(CRON, address(new FakeCron()).code);
        system = FakeSystem(SYSTEM);
        cron = FakeCron(CRON);
        hook = new MockHook();
        reactive = new DepthHandoffReactive(UNICHAIN_SEPOLIA, address(hook), CRON100, MAX_JOBS_PER_TICK);
        callback = new DepthHandoffCallback(hook, IPayable(payable(PROXY)), address(reactive));
        reactive.setCallback(address(callback));
        vm.recordLogs();
    }

    /// @notice One network step. Every log recorded since the last step that matches a subscription of the reactive
    /// contract goes to react(), in order.
    function relayLogs() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            IReactive.LogRecord memory record = toRecord(logs[i]);
            if (!system.matches(address(reactive), record)) continue;
            vm.prank(SYSTEM);
            reactive.react(record);
        }
    }

    /// @notice Delivers every callback requested since the last delivery the way the proxy does: with the
    /// requester's address injected as the first argument and the proxy's reserve taken off the gas limit.
    function deliverCallbacks() internal {
        for (; delivered < system.requestCount(); ++delivered) {
            FakeSystem.Request memory r = system.request(delivered);
            assertEq(r.config.chainId, UNICHAIN_SEPOLIA, "callback chain");
            vm.prank(PROXY);
            (bool ok,) =
                r.config.recipient.call{gas: r.config.gasLimit - PROXY_RESERVED_GAS}(inject(r.config.payload, r.sender));
            assertTrue(ok, "callback reverted");
        }
    }

    function relay() internal {
        relayLogs();
        deliverCallbacks();
    }

    /// @notice Hands one log straight to react(), skipping subscription matching, to test react()'s own filter.
    function react(uint256 chainId, address emitter, uint256 topic0, uint256 topic1, bytes memory data) internal {
        IReactive.LogRecord memory record;
        record.chainId = chainId;
        record.contractAddress = emitter;
        record.topic0 = topic0;
        record.topic1 = topic1;
        record.data = data;
        record.opCode = 2;
        vm.prank(SYSTEM);
        reactive.react(record);
    }

    /// @notice Decodes callback request `i` into the callback it calls and the job it names.
    function requested(uint256 i) internal view returns (bytes4 selector, uint256 jobId) {
        bytes memory payload = system.request(i).config.payload;
        assertEq(payload.length, 68, "payload is (address, uint256)");
        selector = bytes4(payload);
        address injected;
        assembly {
            injected := mload(add(payload, 36))
            jobId := mload(add(payload, 68))
        }
        assertEq(injected, address(0), "first argument reserved for the network");
    }

    function toRecord(Vm.Log memory log) internal view returns (IReactive.LogRecord memory r) {
        r.chainId = log.emitter == CRON ? LASNA : UNICHAIN_SEPOLIA;
        r.contractAddress = log.emitter;
        r.opCode = log.topics.length;
        if (log.topics.length > 0) r.topic0 = uint256(log.topics[0]);
        if (log.topics.length > 1) r.topic1 = uint256(log.topics[1]);
        if (log.topics.length > 2) r.topic2 = uint256(log.topics[2]);
        if (log.topics.length > 3) r.topic3 = uint256(log.topics[3]);
        r.data = log.data;
        r.blockNumber = block.number;
    }

    function inject(bytes memory payload, address sender) internal pure returns (bytes memory out) {
        out = bytes.concat(payload);
        assembly {
            mstore(add(out, 36), sender)
        }
    }
}
