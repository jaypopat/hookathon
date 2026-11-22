// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {DepthHandoffFixture} from "./utils/DepthHandoffFixture.sol";

contract HookDeploymentTest is DepthHandoffFixture {
    using StateLibrary for IPoolManager;

    function test_requestsOnlyBeforeRemoveLiquidityAndAnObservingAfterSwap() public view {
        Hooks.Permissions memory permissions = hook.getHookPermissions();
        assertTrue(permissions.beforeRemoveLiquidity);
        assertTrue(permissions.afterSwap);
        assertFalse(permissions.afterSwapReturnDelta);
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, HOOK_FLAGS);
    }

    function test_holdsItsManagerAndRewardToken() public view {
        assertEq(address(hook.poolManager()), address(manager));
        assertEq(address(hook.rewardToken()), address(reward));
    }

    function test_refusesAnAddressMissingEitherFlag() public {
        expectInvalidAt(address(uint160(Hooks.AFTER_SWAP_FLAG) | (0x5555 << 144)));
        expectInvalidAt(address(uint160(Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG) | (0x5556 << 144)));
    }

    function test_initializesAPoolWithTheHook() public view {
        assertEq(address(key.hooks), address(hook));
        (uint160 price,,,) = manager.getSlot0(key.toId());
        assertEq(price, SQRT_PRICE_1_1);
    }

    function expectInvalidAt(address at) internal {
        bytes memory creation =
            abi.encodePacked(vm.getCode("DepthHandoffHook.sol:DepthHandoffHook"), abi.encode(manager, reward));
        vm.etch(at, creation);
        (bool ok, bytes memory reason) = at.call("");
        assertFalse(ok);
        assertEq(bytes4(reason), Hooks.HookAddressNotValid.selector);
    }
}
