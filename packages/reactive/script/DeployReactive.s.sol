// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {Script, console2} from "forge-std/Script.sol";
import {IPayable} from "@reactive/src/interfaces/IPayable.sol";
import {DepthHandoffReactive} from "../src/DepthHandoffReactive.sol";
import {DepthHandoffCallback} from "../src/DepthHandoffCallback.sol";
import {IDepthHandoffHook} from "../src/interfaces/IDepthHandoffHook.sol";

contract DeployReactive is Script {
    function deployReactive() external {
        require(block.chainid == 5318007, "Use Reactive Lasna");
        address hook = vm.envAddress("DEPTH_HOOK");
        uint256 cronTopic = uint256(keccak256(bytes(vm.envOr("DEPTH_CRON_EVENT", string("Cron100(uint256)")))));
        vm.startBroadcast();
        DepthHandoffReactive reactive = new DepthHandoffReactive{value: vm.envUint("DEPTH_REACTIVE_FUNDING")}(
            vm.envOr("DEPTH_ORIGIN_CHAIN_ID", uint256(1301)),
            hook,
            cronTopic,
            vm.envOr("DEPTH_JOBS_PER_TICK", uint256(8))
        );
        vm.stopBroadcast();
        console2.log("DEPTH_REACTIVE", address(reactive));
    }

    function deployCallback() external {
        require(block.chainid == vm.envOr("DEPTH_ORIGIN_CHAIN_ID", uint256(1301)), "Use the hook chain");
        address hook = vm.envAddress("DEPTH_HOOK");
        require(hook.code.length != 0, "Missing hook");
        address proxy = vm.envOr("DEPTH_CALLBACK_PROXY", address(0x775c9B990ADe401060B78D0e98684eEf8d2466C1));
        require(proxy.code.length != 0, "Missing callback proxy");
        vm.startBroadcast();
        DepthHandoffCallback callback = new DepthHandoffCallback{value: vm.envUint("DEPTH_CALLBACK_FUNDING")}(
            IDepthHandoffHook(hook), IPayable(payable(proxy)), vm.envAddress("DEPTH_REACTIVE")
        );
        vm.stopBroadcast();
        console2.log("DEPTH_CALLBACK", address(callback));
    }

    function linkCallback() external {
        require(block.chainid == 5318007, "Use Reactive Lasna");
        DepthHandoffReactive reactive = DepthHandoffReactive(payable(vm.envAddress("DEPTH_REACTIVE")));
        address callback = vm.envAddress("DEPTH_CALLBACK");
        if (reactive.callback() == callback) return;
        vm.startBroadcast();
        reactive.setCallback(callback);
        vm.stopBroadcast();
    }
}
