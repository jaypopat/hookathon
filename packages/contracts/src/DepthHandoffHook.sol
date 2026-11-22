// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {RangeMath} from "./libraries/RangeMath.sol";

/// @title Depth Handoff
/// @notice Issuers post paid jobs for liquidity in a range. A vault binds a position it owns in PoolManager to a
/// job, and this hook vetoes any removal that would take the bound position below the job's floor until the term
/// ends. A holder that requests an exit is released when another vault binds a qualifying position in its place.
/// The hook never owns positions and never modifies liquidity.
contract DepthHandoffHook is BaseHook {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;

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

    event JobPosted(
        uint256 indexed jobId,
        address indexed issuer,
        PoolId indexed poolId,
        int24 tickLower,
        int24 tickUpper,
        uint128 floorL,
        uint32 term,
        uint256 budget
    );
    event JobCanceled(uint256 indexed jobId, uint256 refund);

    error BadParams();
    error NotIssuer();
    error NotPending();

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

    /// @notice Escrows `params.budget` and opens a job whose range is centered on the pool's current tick.
    /// @dev Rolling ranges (`epochLength > 0`) are not supported yet and are rejected.
    function postJob(PoolKey calldata key, JobParams calldata params) external returns (uint256 jobId) {
        Range memory range = _openingRange(key, params);
        _escrow(params.budget);

        jobId = ++jobCount;
        Job storage job = jobs[jobId];
        job.issuer = msg.sender;
        job.status = Status.Pending;
        job.epochLength = params.epochLength;
        job.graceWindow = params.graceWindow;
        job.poolId = key.toId();
        job.floorL = params.floorL;
        job.width = params.width;
        job.term = params.term;
        job.budget = params.budget;
        job.range = range;
        emit JobPosted(
            jobId, msg.sender, job.poolId, range.tickLower, range.tickUpper, params.floorL, params.term, params.budget
        );
    }

    /// @notice Refunds the whole budget of a job nobody has accepted.
    function cancelPending(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (msg.sender != job.issuer) revert NotIssuer();
        if (job.status != Status.Pending) revert NotPending();
        job.status = Status.Canceled;
        rewardToken.safeTransfer(msg.sender, job.budget);
        emit JobCanceled(jobId, job.budget);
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

    function _openingRange(PoolKey calldata key, JobParams calldata params) private view returns (Range memory) {
        if (address(key.hooks) != address(this)) revert BadParams();
        (uint160 sqrtPriceX96, int24 tick,,) = poolManager.getSlot0(key.toId());
        if (sqrtPriceX96 == 0) revert BadParams();
        if (!RangeMath.isValidWidth(params.width, key.tickSpacing)) revert BadParams();
        if (params.floorL == 0 || params.term == 0 || params.budget == 0) revert BadParams();
        if (params.epochLength != 0) revert BadParams();
        (int24 tickLower, int24 tickUpper) = RangeMath.centeredOn(tick, params.width, key.tickSpacing);
        return Range(tickLower, tickUpper);
    }

    /// @dev Pulls exactly `amount` of the reward token, which rules out fee-on-transfer tokens.
    function _escrow(uint256 amount) private {
        uint256 balanceBefore = rewardToken.balanceOf(address(this));
        rewardToken.safeTransferFrom(msg.sender, address(this), amount);
        if (rewardToken.balanceOf(address(this)) - balanceBefore != amount) revert BadParams();
    }

    function _isLive(Job storage job) private view returns (bool) {
        return job.status == Status.Active && block.timestamp < job.endsAt;
    }
}
