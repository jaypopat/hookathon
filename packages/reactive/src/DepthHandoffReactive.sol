// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {DepthHandoffCallback} from "./DepthHandoffCallback.sol";

/// @notice Runs on Reactive Lasna. Turns the hook's ExitRequested events into fillExit callbacks.
/// @dev The system contract bills every react() call, reverted or not, so react() ignores logs instead of
/// reverting on them.
contract DepthHandoffReactive is AbstractReactive {
    /// @notice Lasna emits its CronN events from this address.
    address public constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint64 public constant CALLBACK_GAS_LIMIT = 1_000_000;

    /// @dev Topic0 of the IDepthHandoffHook events. The tests pin these to the interface declarations.
    uint256 internal constant EXIT_REQUESTED = uint256(keccak256("ExitRequested(uint256,address)"));

    address public immutable owner;
    uint256 public immutable originChainId;
    address public immutable hook;

    address public callback;
    uint256 public cronTopic;

    error NotOwner();
    error CallbackAlreadySet();
    error ZeroAddress();

    constructor(uint256 originChainId_, address hook_, uint256 cronTopic_) payable {
        // A zero contract address is the network's wildcard, which would subscribe to every contract's events.
        if (hook_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        originChainId = originChainId_;
        hook = hook_;
        cronTopic = cronTopic_;
        SYSTEM.subscribe(originChainId_, hook_, EXIT_REQUESTED, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        _subscribeCron(cronTopic_);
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
        _subscribeCron(cronTopic_);
    }

    function react(LogRecord calldata log) external onlySystem {
        if (callback == address(0)) return;
        if (log.chainId == originChainId && log.contractAddress == hook) {
            if (log.topic0 == EXIT_REQUESTED) _requestCallback(DepthHandoffCallback.fillExit.selector, log.topic1);
        }
    }

    function _subscribeCron(uint256 cronTopic_) internal {
        SYSTEM.subscribe(block.chainid, CRON, cronTopic_, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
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
