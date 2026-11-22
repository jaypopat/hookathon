// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractCallback} from "@reactive/src/base/AbstractCallback.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {IDepthHandoffHook} from "./interfaces/IDepthHandoffHook.sol";

/// @notice Runs on the hook's chain and turns Reactive callbacks into hook calls.
/// @dev Before delivery the network overwrites each callback's first argument with the address of the reactive
/// contract that requested it. Only the chain's callback proxy may call in, and only for our reactive contract.
/// The proxy bills every delivered callback to this contract, so it needs a reserve on the proxy.
contract DepthHandoffCallback is AbstractCallback {
    IDepthHandoffHook public immutable hook;

    constructor(IDepthHandoffHook hook_, IPayable callbackProxy_, address reactive_)
        payable
        AbstractCallback(callbackProxy_, reactive_)
    {
        hook = hook_;
    }

    /// @dev The hook's fillExit does nothing when no exit is open, so a repeated callback is harmless.
    function fillExit(address reactive, uint256 jobId) external onlyServiceProvider onlyCallbackSender(reactive) {
        hook.fillExit(jobId);
    }

    /// @dev Checks rollDue first, so a repeated or early callback costs a view call instead of a reverted roll.
    function roll(address reactive, uint256 jobId) external onlyServiceProvider onlyCallbackSender(reactive) {
        if (hook.rollDue(jobId)) hook.roll(jobId);
    }
}
