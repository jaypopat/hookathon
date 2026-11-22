// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {BaseHook} from "@openzeppelin/uniswap-hooks/src/base/BaseHook.sol";

/// Proves the toolchain wiring: v4-core, its test helpers and OpenZeppelin's BaseHook all resolve and compile.
contract ScaffoldTest is Test, Deployers {
    function test_poolManagerDeploys() public {
        deployFreshManagerAndRouters();
        assertGt(address(manager).code.length, 0);
        assertTrue(BaseHook.getHookPermissions.selector != bytes4(0));
    }
}
