// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice The part of the Depth Handoff hook that the Reactive contracts use (SPEC §15.8).
/// @dev The reactive contract reads `jobId` from topic1 of every event below, and reads `nextRollAt` from the last
/// 32-byte word of the data of `Accepted` and `Rolled`. A `nextRollAt` of 0 means the job has no roll scheduled.
interface IDepthHandoffHook {
    event Accepted(
        uint256 indexed jobId,
        address indexed holder,
        bytes32 position,
        bytes32 salt,
        uint64 startsAt,
        uint64 endsAt,
        uint64 nextRollAt
    );
    event Rolled(uint256 indexed jobId, int24 tickLower, int24 tickUpper, uint64 deadline, uint64 nextRollAt);
    event ExitRequested(uint256 indexed jobId, address indexed holder);

    function roll(uint256 jobId) external;

    function rollDue(uint256 jobId) external view returns (bool);

    function fillExit(uint256 jobId) external;
}
