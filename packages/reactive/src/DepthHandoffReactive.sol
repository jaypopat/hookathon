// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {DepthHandoffCallback} from "./DepthHandoffCallback.sol";

/// @notice Runs on Reactive Lasna. Turns the hook's ExitRequested events into fillExit callbacks, and uses Lasna
/// cron ticks to request a roll for each job whose epoch boundary has passed.
/// @dev A reactive contract cannot read the hook, so it learns each job's next roll time from the hook's Accepted
/// and Rolled events. The system contract bills every react() call, reverted or not, so react() ignores logs
/// instead of reverting on them.
contract DepthHandoffReactive is AbstractReactive {
    /// @notice Roll bookkeeping for one job.
    struct Schedule {
        /// The latest epoch boundary the hook reported. It only moves forward, so stale logs are ignored.
        uint64 nextRollAt;
        /// When the next roll request goes out.
        uint64 dueAt;
        /// Roll requests sent since nextRollAt was learned. A Rolled event resets it.
        uint8 requests;
        /// 1-based index in `scheduled`, 0 when the job is not scheduled.
        uint32 slot;
    }

    /// @notice Lasna emits its CronN events from this address.
    address public constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint64 public constant CALLBACK_GAS_LIMIT = 1_000_000;
    /// @notice How long an unanswered roll request waits before it is sent again.
    uint64 public constant RETRY_AFTER = 5 minutes;
    /// @notice Unanswered roll requests after which a job leaves the schedule. Its next Rolled event brings it back.
    uint8 public constant MAX_ROLL_REQUESTS = 3;

    /// @dev Topic0 of the IDepthHandoffHook events. The tests pin these to the interface declarations.
    uint256 internal constant EXIT_REQUESTED = uint256(keccak256("ExitRequested(uint256,address)"));
    uint256 internal constant ACCEPTED =
        uint256(keccak256("Accepted(uint256,address,bytes32,bytes32,uint64,uint64,uint64)"));
    uint256 internal constant ROLLED = uint256(keccak256("Rolled(uint256,int24,int24,uint64,uint64)"));

    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable hook;
    /// @notice Scheduled jobs examined per cron tick, which also caps the roll requests per tick.
    uint256 public immutable maxJobsPerTick;

    address public callback;
    uint256 public cronTopic;
    mapping(uint256 jobId => Schedule) public schedules;
    uint256[] internal scheduled;
    /// @notice Where the next cron tick resumes in `scheduled`.
    uint256 public cursor;

    error NotOwner();
    error CallbackAlreadySet();
    error ZeroAddress();
    error ZeroJobsPerTick();

    constructor(uint256 originChainId_, address hook_, uint256 cronTopic_, uint256 maxJobsPerTick_) payable {
        // A zero contract address is the network's wildcard, which would subscribe to every contract's events.
        if (hook_ == address(0)) revert ZeroAddress();
        if (maxJobsPerTick_ == 0) revert ZeroJobsPerTick();
        owner = msg.sender;
        originChainId = originChainId_;
        hook = hook_;
        maxJobsPerTick = maxJobsPerTick_;
        cronTopic = cronTopic_;
        _subscribe(originChainId_, hook_, EXIT_REQUESTED);
        _subscribe(originChainId_, hook_, ACCEPTED);
        _subscribe(originChainId_, hook_, ROLLED);
        _subscribe(block.chainid, CRON, cronTopic_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice Links the callback contract once. It is deployed after this one because it needs our address.
    function setCallback(address callback_) external onlyOwner {
        if (callback_ == address(0)) revert ZeroAddress();
        if (callback != address(0)) revert CallbackAlreadySet();
        callback = callback_;
    }

    /// @notice Moves the cron subscription, for example from Cron100 during a demo back to Cron1000.
    function setCronTopic(uint256 cronTopic_) external onlyOwner {
        uint256 old = cronTopic;
        cronTopic = cronTopic_;
        SYSTEM.unsubscribe(block.chainid, CRON, old, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        _subscribe(block.chainid, CRON, cronTopic_);
    }

    function scheduledJobs() external view returns (uint256[] memory) {
        return scheduled;
    }

    function react(LogRecord calldata log) external onlySystem {
        if (callback == address(0)) return;
        if (log.chainId == originChainId && log.contractAddress == hook) {
            if (log.topic0 == EXIT_REQUESTED) {
                _requestCallback(DepthHandoffCallback.fillExit.selector, log.topic1);
            } else if ((log.topic0 == ACCEPTED || log.topic0 == ROLLED) && log.data.length >= 32) {
                // Both events end their data with nextRollAt.
                _learn(log.topic1, uint64(uint256(bytes32(log.data[log.data.length - 32:]))));
            }
        } else if (log.chainId == block.chainid && log.contractAddress == CRON && log.topic0 == cronTopic) {
            _tick();
        }
    }

    function _learn(uint256 jobId, uint64 nextRollAt) internal {
        Schedule storage s = schedules[jobId];
        if (nextRollAt == 0) {
            if (s.slot != 0) _unschedule(jobId);
            return;
        }
        if (nextRollAt <= s.nextRollAt) return;
        s.nextRollAt = nextRollAt;
        s.dueAt = nextRollAt;
        s.requests = 0;
        if (s.slot == 0) {
            scheduled.push(jobId);
            s.slot = uint32(scheduled.length);
        }
    }

    /// @dev Examines at most maxJobsPerTick scheduled jobs, resuming where the last tick stopped, so every job is
    /// examined within ceil(scheduled / maxJobsPerTick) ticks.
    function _tick() internal {
        uint256 budget = scheduled.length < maxJobsPerTick ? scheduled.length : maxJobsPerTick;
        uint256 i = cursor;
        for (; budget > 0; --budget) {
            if (i >= scheduled.length) {
                if (scheduled.length == 0) break;
                i = 0;
            }
            uint256 jobId = scheduled[i];
            Schedule storage s = schedules[jobId];
            if (block.timestamp < s.dueAt) {
                ++i;
            } else if (s.requests == MAX_ROLL_REQUESTS) {
                // The last scheduled job moves into slot i and is examined next.
                _unschedule(jobId);
            } else {
                s.requests += 1;
                s.dueAt = uint64(block.timestamp) + RETRY_AFTER;
                _requestCallback(DepthHandoffCallback.roll.selector, jobId);
                ++i;
            }
        }
        cursor = i;
    }

    /// @dev Keeps nextRollAt, so a stale log cannot schedule the job again.
    function _unschedule(uint256 jobId) internal {
        uint256 index = schedules[jobId].slot - 1;
        uint256 last = scheduled[scheduled.length - 1];
        scheduled[index] = last;
        schedules[last].slot = uint32(index + 1);
        scheduled.pop();
        schedules[jobId].slot = 0;
    }

    function _subscribe(uint256 chainId, address emitter, uint256 topic0) internal {
        SYSTEM.subscribe(chainId, emitter, topic0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    /// @dev The network overwrites the zero address in the payload with this contract's address.
    function _requestCallback(bytes4 selector, uint256 jobId) internal {
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: originChainId,
                recipient: callback,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: abi.encodeWithSelector(selector, address(0), jobId)
            })
        );
    }
}
