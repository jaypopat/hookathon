// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";

contract DeployDepthHandoff is Script {
    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint160 internal constant FLAGS = Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG;

    function run() external returns (DepthHandoffHook hook) {
        IPoolManager manager = IPoolManager(vm.envAddress("DEPTH_POOL_MANAGER"));
        IERC20 reward = IERC20(vm.envAddress("DEPTH_REWARD_TOKEN"));
        require(address(manager).code.length != 0 && address(reward).code.length != 0, "Missing manager or reward");
        vm.startBroadcast();
        hook = deployHook(manager, reward);
        vm.stopBroadcast();
        console2.log("DepthHandoffHook", address(hook));
    }

    function initializePool() external {
        DepthHandoffHook hook = DepthHandoffHook(vm.envAddress("DEPTH_HOOK"));
        address token0 = vm.envAddress("DEPTH_TOKEN_0");
        address token1 = vm.envAddress("DEPTH_TOKEN_1");
        require(token0 < token1 && token0.code.length != 0 && token1.code.length != 0, "Use two sorted ERC20 addresses");
        int256 tick = vm.envOr("DEPTH_INITIAL_TICK", int256(0));
        require(tick >= TickMath.MIN_TICK && tick < TickMath.MAX_TICK, "Invalid initial tick");
        PoolKey memory key = PoolKey(Currency.wrap(token0), Currency.wrap(token1), 3000, 60, IHooks(address(hook)));
        vm.startBroadcast();
        hook.poolManager().initialize(key, TickMath.getSqrtPriceAtTick(int24(tick)));
        vm.stopBroadcast();
    }

    function deployVault() external {
        DepthHandoffHook hook = DepthHandoffHook(vm.envAddress("DEPTH_HOOK"));
        address owner = vm.envAddress("DEPTH_VAULT_OWNER");
        require(owner != address(0), "Missing vault owner");
        vm.startBroadcast();
        ReferenceVault vault = new ReferenceVault(hook.poolManager(), hook, owner);
        vm.stopBroadcast();
        console2.log("ReferenceVault", address(vault));
    }

    function deployHook(IPoolManager manager, IERC20 reward) internal returns (DepthHandoffHook hook) {
        bytes memory initCode = abi.encodePacked(type(DepthHandoffHook).creationCode, abi.encode(manager, reward));
        bytes32 initHash = keccak256(initCode);
        for (uint256 nonce;; ++nonce) {
            bytes32 salt = bytes32(nonce);
            address predicted =
                address(uint160(uint256(keccak256(abi.encodePacked(hex"ff", CREATE2_DEPLOYER, salt, initHash)))));
            if (uint160(predicted) & Hooks.ALL_HOOK_MASK != FLAGS || predicted.code.length != 0) continue;
            (bool deployed,) = CREATE2_DEPLOYER.call(abi.encodePacked(salt, initCode));
            require(deployed && predicted.code.length != 0, "CREATE2 hook deployment failed");
            return DepthHandoffHook(predicted);
        }
    }
}
