// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @title Depth Handoff
/// @notice Issuers post paid jobs for liquidity in a range. A vault binds a position it owns in PoolManager to a
/// job, and this hook vetoes any removal that would take the bound position below the job's floor until the term
/// ends. A holder that requests an exit is released when another vault binds a qualifying position in its place.
/// The hook never owns positions and never modifies liquidity.
contract DepthHandoffHook is BaseHook {
    /// @notice Stored lifecycle. An Active job expires at `endsAt` with no further call.
    enum Status {
        None,
        Pending,
        Active,
        Canceled
    }

    struct Range {
        int24 tickLower;
        int24 tickUpper;
    }

    struct PendingRange {
        int24 tickLower;
        int24 tickUpper;
        uint64 deadline;
    }

    struct JobParams {
        uint128 floorL;
        int24 width;
        uint32 epochLength;
        uint32 graceWindow;
        uint32 term;
        uint256 budget;
    }

    struct Job {
        address issuer;
        Status status;
        uint32 epochLength;
        uint32 graceWindow;
        PoolId poolId;
        uint128 floorL;
        int24 width;
        uint32 term;
        uint64 startsAt;
        uint64 endsAt;
        uint256 budget;
        Range range;
        PendingRange pendingRange;
        address holder;
        bool exitRequested;
        bytes32 boundPosition;
        bytes32 boundSalt;
        uint256 accountedVested;
    }

    IERC20 public immutable rewardToken;

    uint256 public jobCount;
    mapping(uint256 jobId => Job) internal jobs;
    /// @notice The job a position was last bound to. An entry whose job is not live is vacant.
    mapping(PoolId poolId => mapping(bytes32 positionKey => uint256 jobId)) public positionJob;
    mapping(address account => uint256 amount) public credits;

    constructor(IPoolManager manager, IERC20 reward) BaseHook(manager) {
        rewardToken = reward;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory permissions) {
        permissions.beforeRemoveLiquidity = true;
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return jobs[jobId];
    }

    /// @notice Whether the job's floor is enforced right now.
    function isLive(uint256 jobId) external view returns (bool) {
        return _isLive(jobs[jobId]);
    }

    function _beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        internal
        pure
        override
        returns (bytes4)
    {
        return IHooks.beforeRemoveLiquidity.selector;
    }

    function _isLive(Job storage job) private view returns (bool) {
        return job.status == Status.Active && block.timestamp < job.endsAt;
    }
}
