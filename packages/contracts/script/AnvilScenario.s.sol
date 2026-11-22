// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {console2} from "forge-std/console2.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DeployDepthHandoff} from "./DeployDepthHandoff.s.sol";

contract AnvilScenario is DeployDepthHandoff {
    uint128 private constant FLOOR = 100;
    uint256 private constant BUDGET = 9_000e18;
    bytes32 private constant SALT = bytes32(0);

    function seed() external {
        require(block.chainid == 31337, "Anvil only");
        address owner = vm.envAddress("DEPTH_ANVIL_ACTOR");
        vm.startBroadcast(owner);
        PoolManager manager = new PoolManager(owner);
        MockERC20 reward = new MockERC20("Demo Rewards", "RWD", 18);
        MockERC20 tokenA = new MockERC20("Lumen", "LUMEN", 18);
        MockERC20 tokenB = new MockERC20("Demo Dollar", "USD", 18);
        DepthHandoffHook hook = deployHook(manager, IERC20(address(reward)));
        (MockERC20 token0, MockERC20 token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);
        PoolKey memory key =
            PoolKey(Currency.wrap(address(token0)), Currency.wrap(address(token1)), 3000, 60, IHooks(address(hook)));
        manager.initialize(key, TickMath.getSqrtPriceAtTick(0));

        ReferenceVault vaultA = new ReferenceVault(manager, hook, owner);
        ReferenceVault vaultB = new ReferenceVault(manager, hook, owner);
        ReferenceVault vaultC = new ReferenceVault(manager, hook, owner);
        for (uint256 i; i < 3; ++i) {
            address vault = i == 0 ? address(vaultA) : i == 1 ? address(vaultB) : address(vaultC);
            token0.mint(vault, 1_000e18);
            token1.mint(vault, 1_000e18);
        }
        reward.mint(owner, 2 * BUDGET);
        reward.approve(address(hook), 2 * BUDGET);
        uint256 jobId = hook.postJob(key, DepthHandoffHook.JobParams(FLOOR, 1200, 1 days, 1 hours, 600, 9 days, BUDGET));
        vaultA.deposit(key, -600, 600, 150, SALT);
        vaultA.accept(jobId, SALT);

        vaultA.deposit(key, -1200, 1200, 1_000e18, bytes32(uint256(1)));
        PoolSwapTest swapper = new PoolSwapTest(manager);
        token1.mint(owner, 1_000e18);
        token1.approve(address(swapper), 1_000e18);
        swapper.swap(
            key,
            SwapParams(false, -int256(100e18), TickMath.getSqrtPriceAtTick(480)),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
        vm.stopBroadcast();

        console2.log("Hook", address(hook));
        console2.log("Manager", address(manager));
        console2.log("Token 0", address(token0));
        console2.log("Token 1", address(token1));
        console2.log("Vault A", address(vaultA));
        console2.log("Vault B", address(vaultB));
        console2.log("Vault C", address(vaultC));
    }

    function rollAndPrepare() external {
        (DepthHandoffHook hook, PoolKey memory key) = _context();
        ReferenceVault vaultA = _vault("DEPTH_VAULT_A");
        ReferenceVault vaultB = _vault("DEPTH_VAULT_B");
        ReferenceVault vaultC = _vault("DEPTH_VAULT_C");
        vm.startBroadcast(vm.envAddress("DEPTH_ANVIL_ACTOR"));
        hook.roll(1);
        DepthHandoffHook.PendingRange memory pending = hook.getJob(1).pendingRange;
        require(pending.deadline != 0, "Expected the range to move");
        vaultA.deposit(key, pending.tickLower, pending.tickUpper, 150, SALT);
        vaultA.recenter(1, SALT);
        vaultB.deposit(key, pending.tickLower, pending.tickUpper, FLOOR, SALT);
        vaultC.deposit(key, pending.tickLower, pending.tickUpper, FLOOR, SALT);
        vaultB.registerStandby(1, SALT);
        vaultC.registerStandby(1, SALT);
        vaultB.withdraw(key, pending.tickLower, pending.tickUpper, 1, SALT);
        vm.stopBroadcast();
        console2.log("Rolled lower tick", int256(pending.tickLower));
        console2.log("Rolled upper tick", int256(pending.tickUpper));
    }

    function handoff() external {
        (DepthHandoffHook hook, PoolKey memory key) = _context();
        ReferenceVault vaultA = _vault("DEPTH_VAULT_A");
        ReferenceVault vaultC = _vault("DEPTH_VAULT_C");
        DepthHandoffHook.Range memory range = hook.getJob(1).range;
        vm.startBroadcast(vm.envAddress("DEPTH_ANVIL_ACTOR"));
        vaultA.requestExit(1);
        hook.fillExit(1);
        require(hook.getJob(1).holder == address(vaultC), "Standby C should take over");
        vaultA.withdraw(key, range.tickLower, range.tickUpper, 150, SALT);
        vm.stopBroadcast();
    }

    function settle() external {
        (DepthHandoffHook hook,) = _context();
        vm.startBroadcast(vm.envAddress("DEPTH_ANVIL_ACTOR"));
        uint256 outgoing = _vault("DEPTH_VAULT_A").claim(1);
        uint256 incoming = _vault("DEPTH_VAULT_C").claim(1);
        require(outgoing != 0 && incoming != 0 && outgoing + incoming == BUDGET, "Unexpected payout");
        require(hook.rewardToken().balanceOf(address(hook)) == 0, "Escrow remains funded");
        vm.stopBroadcast();
        console2.log("Vault A earned (wei)", outgoing);
        console2.log("Vault C earned (wei)", incoming);
    }

    function _context() private view returns (DepthHandoffHook hook, PoolKey memory key) {
        require(block.chainid == 31337, "Anvil only");
        hook = DepthHandoffHook(vm.envAddress("DEPTH_HOOK"));
        key = PoolKey(
            Currency.wrap(vm.envAddress("DEPTH_TOKEN_0")),
            Currency.wrap(vm.envAddress("DEPTH_TOKEN_1")),
            3000,
            60,
            IHooks(address(hook))
        );
    }

    function _vault(string memory name) private view returns (ReferenceVault) {
        return ReferenceVault(vm.envAddress(name));
    }
}
