// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PayMath} from "./libraries/PayMath.sol";
import {RangeMath} from "./libraries/RangeMath.sol";
import {Observation, TickObservation} from "./libraries/TickObservation.sol";

/// @title Depth Handoff
/// @notice Issuers post paid jobs for liquidity in a range. A vault binds a position it owns in PoolManager to a
/// job, and this hook vetoes any removal that would take the bound position below the job's floor until the term
/// ends. A rolling job's range follows the pool's time-weighted tick each epoch, and the holder recenters into the
/// new range within a grace window. A holder that requests an exit is released when another vault binds a
/// qualifying position in its place. The hook never owns positions and never modifies liquidity.
contract DepthHandoffHook is BaseHook {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;
    using TickObservation for Observation;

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

    struct Standby {
        bytes32 salt;
        address previous;
        address next;
    }

    struct StandbyQueue {
        address first;
        address last;
        mapping(address vault => Standby) entries;
    }

    struct JobParams {
        uint128 floorL;
        int24 width;
        uint32 epochLength;
        uint32 graceWindow;
        int24 maxShiftTicks;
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
        int24 tickSpacing;
        int24 maxShiftTicks;
        uint64 lastRollAt;
        int56 cumulativeAtLastRoll;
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
    /// @param nextRollAt When the first roll is due, or 0 for a fixed-range job.
    event Accepted(
        uint256 indexed jobId,
        address indexed holder,
        bytes32 position,
        bytes32 salt,
        uint64 startsAt,
        uint64 endsAt,
        uint64 nextRollAt
    );
    /// @notice The required range is now `[tickLower, tickUpper)` and the holder must recenter into it by
    /// `deadline`. A `deadline` of 0 means the range did not move and nothing is due.
    event Rolled(uint256 indexed jobId, int24 tickLower, int24 tickUpper, uint64 deadline, uint64 nextRollAt);
    event Recentered(
        uint256 indexed jobId,
        address indexed holder,
        bytes32 oldPosition,
        bytes32 newPosition,
        int24 tickLower,
        int24 tickUpper
    );
    event ExitRequested(uint256 indexed jobId, address indexed holder);
    event RollMissed(uint256 indexed jobId, address indexed holder, uint64 deadline);
    event StandbyRegistered(uint256 indexed jobId, address indexed vault, bytes32 salt);
    event StandbyRemoved(uint256 indexed jobId, address indexed vault);
    event HandedOff(
        uint256 indexed jobId, address indexed from, address indexed to, bytes32 oldPosition, bytes32 newPosition
    );
    event Claimed(address indexed account, uint256 amount);

    error BadParams();
    error NotIssuer();
    error NotPending();
    error PositionTooSmall(uint128 liquidity, uint128 floorL);
    error PositionAlreadyBound();
    error BelowFloor(uint256 jobId, uint128 currentL, uint128 floorL);
    error NotActive();
    error NotHolder();
    error NoExitOpen();
    error CallerIsHolder();
    error TooEarlyToRoll();
    error NoPendingRange();

    IERC20 public immutable rewardToken;

    uint256 public jobCount;
    mapping(uint256 jobId => Job) internal jobs;
    /// @notice The job a position was last bound to. An entry whose job is not live is vacant.
    mapping(PoolId poolId => mapping(bytes32 positionKey => uint256 jobId)) public positionJob;
    mapping(address account => uint256 amount) public credits;
    mapping(uint256 jobId => uint64 deadline) private missedDeadline;
    mapping(uint256 jobId => StandbyQueue) private standby;
    /// @notice Each pool's time-weighted tick, recorded after every swap.
    mapping(PoolId poolId => Observation) public observations;

    constructor(IPoolManager manager, IERC20 reward) BaseHook(manager) {
        rewardToken = reward;
    }

    function getHookPermissions() public pure override returns (Hooks.Permissions memory permissions) {
        permissions.beforeRemoveLiquidity = true;
        permissions.afterSwap = true;
    }

    /// @notice Escrows `params.budget` and opens a job whose range is centered on the pool's current tick. A
    /// rolling job (`epochLength > 0`) needs a grace window shorter than its epoch and a positive `maxShiftTicks`
    /// on the pool's tick grid.
    function postJob(PoolKey calldata key, JobParams calldata params) external returns (uint256 jobId) {
        (Range memory range, int24 tick) = _openingRange(key, params);
        _escrow(params.budget);
        PoolId poolId = key.toId();
        if (observations[poolId].time == 0) observations[poolId] = Observation(tick, uint32(block.timestamp), 0);

        jobId = ++jobCount;
        Job storage job = jobs[jobId];
        job.issuer = msg.sender;
        job.status = Status.Pending;
        job.epochLength = params.epochLength;
        job.graceWindow = params.graceWindow;
        job.poolId = poolId;
        job.floorL = params.floorL;
        job.width = params.width;
        job.tickSpacing = key.tickSpacing;
        job.maxShiftTicks = params.maxShiftTicks;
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

    /// @notice Binds the caller's position in the job's range to the job and starts the term.
    function accept(uint256 jobId, bytes32 salt) external {
        Job storage job = jobs[jobId];
        if (job.status != Status.Pending) revert NotPending();
        bytes32 position = _bind(jobId, job, msg.sender, salt);
        job.status = Status.Active;
        job.startsAt = uint64(block.timestamp);
        job.endsAt = uint64(block.timestamp) + job.term;
        job.lastRollAt = uint64(block.timestamp);
        job.cumulativeAtLastRoll = observations[job.poolId].cumulativeAt(uint32(block.timestamp));
        emit Accepted(jobId, msg.sender, position, salt, job.startsAt, job.endsAt, _nextRollAt(job));
    }

    /// @notice Moves a rolling job's required range once an epoch has passed since the last roll. Anyone can call
    /// it. The new range is centered on the pool's mean tick since the last roll, at most `maxShiftTicks` from the
    /// last required range, and the holder has `graceWindow` seconds to recenter into it.
    function roll(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job)) revert NotActive();
        if (!_rollDue(job)) revert TooEarlyToRoll();

        _checkpoint(jobId, job);

        int56 cumulative = observations[job.poolId].cumulativeAt(uint32(block.timestamp));
        int24 meanTick =
            TickObservation.meanTick(job.cumulativeAtLastRoll, cumulative, uint32(block.timestamp - job.lastRollAt));
        (int24 tickLower, int24 tickUpper) =
            RangeMath.rollToward(_requiredRange(job).tickLower, job.width, job.tickSpacing, meanTick, job.maxShiftTicks);
        job.lastRollAt = uint64(block.timestamp);
        job.cumulativeAtLastRoll = cumulative;

        uint64 deadline;
        if (tickLower == job.range.tickLower) {
            delete job.pendingRange;
            delete missedDeadline[jobId];
        } else {
            deadline = uint64(block.timestamp) + job.graceWindow;
            job.pendingRange = PendingRange(tickLower, tickUpper, deadline);
        }
        emit Rolled(jobId, tickLower, tickUpper, deadline, _nextRollAt(job));
    }

    /// @notice Moves the holder's binding onto its position at `salt` in the pending range, which becomes the job's
    /// range, and releases the old position.
    function recenter(uint256 jobId, bytes32 salt) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job)) revert NotActive();
        if (msg.sender != job.holder) revert NotHolder();
        if (job.pendingRange.deadline == 0) revert NoPendingRange();
        bytes32 oldPosition = job.boundPosition;

        _checkpoint(jobId, job);
        bytes32 newPosition = _bind(jobId, job, msg.sender, salt);
        delete positionJob[job.poolId][oldPosition];
        emit Recentered(jobId, msg.sender, oldPosition, newPosition, job.range.tickLower, job.range.tickUpper);
    }

    /// @notice Signals that the holder wants out. The floor still applies until another vault takes over.
    function requestExit(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job)) revert NotActive();
        if (msg.sender != job.holder) revert NotHolder();
        job.exitRequested = true;
        emit ExitRequested(jobId, msg.sender);
    }

    /// @notice Moves a job with an open exit request onto the caller's position in the job's required range, which
    /// is the pending range while one is open. The outgoing holder is credited the pay vested so far and its
    /// position is released. No tokens move.
    function takeOver(uint256 jobId, bytes32 salt) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job)) revert NotActive();
        if (!_exitOpen(jobId, job)) revert NoExitOpen();
        _takeOver(jobId, job, msg.sender, salt);
    }

    function registerStandby(uint256 jobId, bytes32 salt) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job)) revert NotActive();
        if (msg.sender == job.holder) revert CallerIsHolder();
        _validatePosition(job, _positionKey(job, msg.sender, salt));

        StandbyQueue storage queue = standby[jobId];
        if (!_isRegistered(queue, msg.sender)) {
            if (queue.last == address(0)) queue.first = msg.sender;
            else queue.entries[queue.last].next = msg.sender;
            queue.entries[msg.sender].previous = queue.last;
            queue.last = msg.sender;
        }
        queue.entries[msg.sender].salt = salt;
        emit StandbyRegistered(jobId, msg.sender, salt);
    }

    function removeStandby(uint256 jobId) external {
        _removeStandby(jobId, msg.sender);
    }

    function fillExit(uint256 jobId) external {
        Job storage job = jobs[jobId];
        if (!_isLive(job) || !_exitOpen(jobId, job)) return;

        StandbyQueue storage queue = standby[jobId];
        for (address vault = queue.first; vault != address(0); vault = queue.entries[vault].next) {
            bytes32 salt = queue.entries[vault].salt;
            bytes32 position = _positionKey(job, vault, salt);
            if (vault == job.holder || _isLive(jobs[positionJob[job.poolId][position]])) continue;
            if (poolManager.getPositionLiquidity(job.poolId, position) < job.floorL) continue;
            _takeOver(jobId, job, vault, salt);
            return;
        }
    }

    function _takeOver(uint256 jobId, Job storage job, address successor, bytes32 salt) private {
        address from = job.holder;
        if (successor == from) revert CallerIsHolder();
        bytes32 oldPosition = job.boundPosition;

        _checkpoint(jobId, job);
        bytes32 newPosition = _bind(jobId, job, successor, salt);
        delete positionJob[job.poolId][oldPosition];
        job.exitRequested = false;
        _removeStandby(jobId, successor);
        emit HandedOff(jobId, from, successor, oldPosition, newPosition);
    }

    function _isRegistered(StandbyQueue storage queue, address vault) private view returns (bool) {
        return queue.first == vault || queue.entries[vault].previous != address(0);
    }

    function _removeStandby(uint256 jobId, address vault) private {
        StandbyQueue storage queue = standby[jobId];
        if (!_isRegistered(queue, vault)) return;
        Standby memory entry = queue.entries[vault];
        if (entry.previous == address(0)) queue.first = entry.next;
        else queue.entries[entry.previous].next = entry.next;
        if (entry.next == address(0)) queue.last = entry.previous;
        else queue.entries[entry.next].previous = entry.previous;
        delete queue.entries[vault];
        emit StandbyRemoved(jobId, vault);
    }

    /// @notice Credits the job's holder with the pay vested since the last checkpoint, then sends the caller all of
    /// its credits across jobs. Any account may claim against any job id.
    function claim(uint256 jobId) external returns (uint256 amount) {
        Job storage job = jobs[jobId];
        if (job.status == Status.Active) _checkpoint(jobId, job);
        amount = credits[msg.sender];
        if (amount == 0) return 0;
        credits[msg.sender] = 0;
        rewardToken.safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    function getJob(uint256 jobId) external view returns (Job memory) {
        return jobs[jobId];
    }

    /// @notice Whether the job's floor is enforced right now.
    function isLive(uint256 jobId) external view returns (bool) {
        return _isLive(jobs[jobId]);
    }

    /// @notice Whether `roll` would succeed now.
    function rollDue(uint256 jobId) external view returns (bool) {
        return _rollDue(jobs[jobId]);
    }

    /// @dev Reverts a removal that would leave a position bound to a live job below the job's floor. Fee
    /// collection is a zero delta and always passes.
    function _beforeRemoveLiquidity(
        address sender,
        PoolKey calldata key,
        ModifyLiquidityParams calldata params,
        bytes calldata
    ) internal view override returns (bytes4) {
        PoolId poolId = key.toId();
        bytes32 position = Position.calculatePositionKey(sender, params.tickLower, params.tickUpper, params.salt);
        uint256 jobId = positionJob[poolId][position];
        Job storage job = jobs[jobId];
        if (_isLive(job)) {
            uint128 currentL = poolManager.getPositionLiquidity(poolId, position);
            if (int256(uint256(currentL)) + params.liquidityDelta < int256(uint256(job.floorL))) {
                revert BelowFloor(jobId, currentL, job.floorL);
            }
        }
        return IHooks.beforeRemoveLiquidity.selector;
    }

    /// @dev Observation only: records the pool's tick after the swap and returns no delta.
    function _afterSwap(address, PoolKey calldata key, SwapParams calldata, BalanceDelta, bytes calldata)
        internal
        override
        returns (bytes4, int128)
    {
        PoolId poolId = key.toId();
        (, int24 tick,,) = poolManager.getSlot0(poolId);
        observations[poolId] = observations[poolId].record(tick, uint32(block.timestamp));
        return (IHooks.afterSwap.selector, 0);
    }

    /// @dev Binds the caller's position at `salt` in the job's required range, which must be vacant and hold the
    /// floor. The required range becomes the job's range and nothing is left pending.
    function _bind(uint256 jobId, Job storage job, address vault, bytes32 salt) private returns (bytes32 position) {
        position = _positionKey(job, vault, salt);
        _validatePosition(job, position);
        positionJob[job.poolId][position] = jobId;
        job.holder = vault;
        job.boundPosition = position;
        job.boundSalt = salt;
        job.range = _requiredRange(job);
        delete job.pendingRange;
        delete missedDeadline[jobId];
    }

    function _positionKey(Job storage job, address vault, bytes32 salt) private view returns (bytes32) {
        Range memory required = _requiredRange(job);
        return Position.calculatePositionKey(vault, required.tickLower, required.tickUpper, salt);
    }

    function _validatePosition(Job storage job, bytes32 position) private view {
        if (_isLive(jobs[positionJob[job.poolId][position]])) revert PositionAlreadyBound();
        uint128 liquidity = poolManager.getPositionLiquidity(job.poolId, position);
        if (liquidity < job.floorL) revert PositionTooSmall(liquidity, job.floorL);
    }

    /// @dev The range a newly bound position must be in: the pending range while one is open, else the job's range.
    function _requiredRange(Job storage job) private view returns (Range memory) {
        PendingRange storage pending = job.pendingRange;
        return pending.deadline == 0 ? job.range : Range(pending.tickLower, pending.tickUpper);
    }

    function _rollDue(Job storage job) private view returns (bool) {
        uint64 next = _nextRollAt(job);
        return _isLive(job) && next != 0 && block.timestamp >= next;
    }

    function _nextRollAt(Job storage job) private view returns (uint64) {
        uint64 next = job.lastRollAt + job.epochLength;
        return job.epochLength == 0 || next >= job.endsAt ? 0 : next;
    }

    function _exitOpen(uint256 jobId, Job storage job) private view returns (bool) {
        return job.exitRequested || missedDeadline[jobId] != 0 || _deadlinePassed(job);
    }

    function _deadlinePassed(Job storage job) private view returns (bool) {
        uint64 deadline = job.pendingRange.deadline;
        return deadline != 0 && deadline < job.endsAt && block.timestamp > deadline;
    }

    function _checkpoint(uint256 jobId, Job storage job) private {
        uint256 vested = PayMath.vested(job.budget, block.timestamp - job.startsAt, job.term);
        uint64 deadline = missedDeadline[jobId];
        if (deadline == 0 && _deadlinePassed(job)) {
            deadline = job.pendingRange.deadline;
            missedDeadline[jobId] = deadline;
            emit RollMissed(jobId, job.holder, deadline);
        }

        uint256 holderVested = vested;
        if (deadline != 0) {
            holderVested = PayMath.vested(job.budget, deadline - job.startsAt, job.term);
            credits[job.issuer] += vested - (holderVested > job.accountedVested ? holderVested : job.accountedVested);
        }
        if (holderVested > job.accountedVested) credits[job.holder] += holderVested - job.accountedVested;
        job.accountedVested = vested;
    }

    function _openingRange(PoolKey calldata key, JobParams calldata params)
        private
        view
        returns (Range memory range, int24 tick)
    {
        if (address(key.hooks) != address(this)) revert BadParams();
        uint160 sqrtPriceX96;
        (sqrtPriceX96, tick,,) = poolManager.getSlot0(key.toId());
        if (sqrtPriceX96 == 0) revert BadParams();
        if (!RangeMath.isValidWidth(params.width, key.tickSpacing)) revert BadParams();
        if (params.floorL == 0 || params.term == 0 || params.budget == 0) revert BadParams();
        if (
            params.epochLength != 0
                && (params.graceWindow >= params.epochLength
                    || params.maxShiftTicks <= 0
                    || params.maxShiftTicks % key.tickSpacing != 0)
        ) revert BadParams();
        (range.tickLower, range.tickUpper) = RangeMath.centeredOn(tick, params.width, key.tickSpacing);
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
