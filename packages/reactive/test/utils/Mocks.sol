// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {IDepthHandoffHook} from "../../src/interfaces/IDepthHandoffHook.sol";

/// @notice Stands in for the Reactive system contract at 0x8888…8888. It keeps subscriptions with the network's
/// matching rules and records callback requests.
contract FakeSystem {
    uint256 internal constant REACTIVE_IGNORE = 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad;

    struct Subscription {
        address subscriber;
        uint256 chainId;
        address contractAddress;
        uint256[4] topics;
    }

    struct Request {
        address sender;
        ISystemContract.CallbackConfiguration_V_1_0 config;
    }

    Subscription[] internal subscriptions;
    Request[] internal requests;

    function subscribe(uint256 chainId, address contractAddress, uint256 t0, uint256 t1, uint256 t2, uint256 t3)
        external
    {
        subscriptions.push(Subscription(msg.sender, chainId, contractAddress, [t0, t1, t2, t3]));
    }

    function unsubscribe(uint256 chainId, address contractAddress, uint256 t0, uint256 t1, uint256 t2, uint256 t3)
        external
    {
        bytes32 target = keccak256(abi.encode(Subscription(msg.sender, chainId, contractAddress, [t0, t1, t2, t3])));
        for (uint256 i; i < subscriptions.length; ++i) {
            if (keccak256(abi.encode(subscriptions[i])) != target) continue;
            subscriptions[i] = subscriptions[subscriptions.length - 1];
            subscriptions.pop();
            return;
        }
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        requests.push(Request(msg.sender, config));
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function subscriptionsOf(address subscriber) external view returns (Subscription[] memory found) {
        uint256 n;
        found = new Subscription[](subscriptions.length);
        for (uint256 i; i < subscriptions.length; ++i) {
            if (subscriptions[i].subscriber == subscriber) found[n++] = subscriptions[i];
        }
        assembly {
            mstore(found, n)
        }
    }

    /// @notice Whether the network would hand `log` to `subscriber`. Zero chain id and zero address are wildcards,
    /// and so is REACTIVE_IGNORE in any topic.
    function matches(address subscriber, IReactive.LogRecord memory log) external view returns (bool) {
        uint256[4] memory topics = [log.topic0, log.topic1, log.topic2, log.topic3];
        for (uint256 i; i < subscriptions.length; ++i) {
            Subscription storage s = subscriptions[i];
            if (s.subscriber != subscriber) continue;
            if (s.chainId != 0 && s.chainId != log.chainId) continue;
            if (s.contractAddress != address(0) && s.contractAddress != log.contractAddress) continue;
            bool topicsMatch = true;
            for (uint256 t; t < 4; ++t) {
                if (s.topics[t] != REACTIVE_IGNORE && s.topics[t] != topics[t]) topicsMatch = false;
            }
            if (topicsMatch) return true;
        }
        return false;
    }

    function requestCount() external view returns (uint256) {
        return requests.length;
    }

    function request(uint256 i) external view returns (Request memory) {
        return requests[i];
    }
}

/// @notice Emits the cron events that Lasna emits from 0x…fffFfF.
contract FakeCron {
    event Cron100(uint256 indexed number);
    event Cron1000(uint256 indexed number);

    function cron100() external {
        emit Cron100(block.number);
    }

    function cron1000() external {
        emit Cron1000(block.number);
    }
}

/// @notice Follows the hook's rules for the calls the callback makes: `roll` reverts unless `rollDue`, and
/// `fillExit` does nothing without an open exit.
contract MockHook is IDepthHandoffHook {
    error TooEarlyToRoll();

    uint32 public constant GRACE = 1 hours;

    struct Job {
        uint32 epochLength;
        uint64 nextRollAt;
        bool exitOpen;
    }

    mapping(uint256 jobId => Job) public jobs;
    mapping(uint256 jobId => uint256) public rollCount;
    mapping(uint256 jobId => uint256) public fillCount;

    /// @param epochLength 0 makes a fixed-range job that never rolls.
    function accept(uint256 jobId, uint32 epochLength) external {
        uint64 nextRollAt = epochLength == 0 ? 0 : uint64(block.timestamp) + epochLength;
        jobs[jobId] = Job(epochLength, nextRollAt, false);
        emit Accepted(jobId, msg.sender, bytes32(0), bytes32(0), uint64(block.timestamp), type(uint64).max, nextRollAt);
    }

    function requestExit(uint256 jobId) external {
        jobs[jobId].exitOpen = true;
        emit ExitRequested(jobId, msg.sender);
    }

    function rollDue(uint256 jobId) public view returns (bool) {
        uint64 nextRollAt = jobs[jobId].nextRollAt;
        return nextRollAt != 0 && block.timestamp >= nextRollAt;
    }

    function roll(uint256 jobId) external {
        if (!rollDue(jobId)) revert TooEarlyToRoll();
        Job storage job = jobs[jobId];
        job.nextRollAt = uint64(block.timestamp) + job.epochLength;
        rollCount[jobId] += 1;
        emit Rolled(jobId, -600, 600, uint64(block.timestamp) + GRACE, job.nextRollAt);
    }

    function fillExit(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (!job.exitOpen) return;
        job.exitOpen = false;
        fillCount[jobId] += 1;
    }

    /// @notice Emits a Rolled event without touching state, to replay stale or out-of-order logs.
    function emitRolled(uint256 jobId, uint64 nextRollAt) external {
        emit Rolled(jobId, 0, 0, 0, nextRollAt);
    }
}
