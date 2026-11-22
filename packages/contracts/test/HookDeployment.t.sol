// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract HookDeploymentTest is DepthHandoffFixture {
    using StateLibrary for IPoolManager;

    function test_onlyRequestsBeforeRemoveLiquidity() public view {
        Hooks.Permissions memory permissions = hook.getHookPermissions();
        assertTrue(permissions.beforeRemoveLiquidity);
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG);
    }

    function test_holdsItsManagerAndRewardToken() public view {
        assertEq(address(hook.poolManager()), address(manager));
        assertEq(address(hook.rewardToken()), address(reward));
    }

    function test_refusesAnAddressWithoutItsFlag() public {
        address unflagged = address(uint160(Hooks.AFTER_SWAP_FLAG) | (0x5555 << 144));
        bytes memory creation =
            abi.encodePacked(vm.getCode("DepthHandoffHook.sol:DepthHandoffHook"), abi.encode(manager, reward));
        vm.etch(unflagged, creation);
        (bool ok, bytes memory reason) = unflagged.call("");
        assertFalse(ok);
        assertEq(bytes4(reason), Hooks.HookAddressNotValid.selector);
    }

    function test_initializesAPoolWithTheHook() public view {
        assertEq(address(key.hooks), address(hook));
        (uint160 price,,,) = manager.getSlot0(key.toId());
        assertEq(price, SQRT_PRICE_1_1);
    }
}
