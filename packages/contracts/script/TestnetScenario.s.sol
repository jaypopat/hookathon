// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {DepthHandoffHook} from "../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../src/reference/ReferenceVault.sol";
import {DeployDepthHandoff} from "./DeployDepthHandoff.s.sol";

contract TestnetScenario is DeployDepthHandoff {
    address private constant MANAGER = 0x00B036B58a818B1BC34d502D3fE730Db729e62AC;
    address private constant SWAPPER = 0x9140a78c1A137c7fF1c151EC8231272aF78a99A4;
    uint128 private constant FLOOR = 100;
    uint256 private constant BUDGET = 9_000 ether;

    modifier onlyUnichainSepolia() {
        require(block.chainid == 1301, "Use Unichain Sepolia");
        _;
    }

    function seed() external onlyUnichainSepolia {
        address owner = vm.envAddress("DEPTH_ACTOR");
        IPoolManager manager = IPoolManager(MANAGER);
        vm.startBroadcast();
        MockERC20 reward = new MockERC20("Depth Demo Reward", "RWD", 18);
        MockERC20 tokenA = new MockERC20("Depth Demo Lumen", "LUMEN", 18);
        MockERC20 tokenB = new MockERC20("Depth Demo Dollar", "USD", 18);
        DepthHandoffHook hook = deployHook(manager, IERC20(address(reward)));
        (MockERC20 token0, MockERC20 token1) = address(tokenA) < address(tokenB) ? (tokenA, tokenB) : (tokenB, tokenA);
        PoolKey memory key = _pool(hook, address(token0), address(token1));
        manager.initialize(key, TickMath.getSqrtPriceAtTick(0));
        ReferenceVault incumbent = new ReferenceVault(manager, hook, owner);
        ReferenceVault standby = new ReferenceVault(manager, hook, owner);
        token0.mint(address(incumbent), 1_000 ether);
        token1.mint(address(incumbent), 1_000 ether);
        token0.mint(address(standby), 1_000 ether);
        token1.mint(address(standby), 1_000 ether);
        token1.mint(owner, 1_000 ether);
        token1.approve(SWAPPER, 1_000 ether);
        reward.mint(owner, BUDGET);
        reward.approve(address(hook), BUDGET);
        incumbent.deposit(key, -1200, 1200, 1_000 ether, bytes32(uint256(1)));
        vm.stopBroadcast();
        console2.log("DEPTH_HOOK", address(hook));
        console2.log("DEPTH_TOKEN_0", address(token0));
        console2.log("DEPTH_TOKEN_1", address(token1));
        console2.log("DEPTH_VAULT_A", address(incumbent));
        console2.log("DEPTH_VAULT_B", address(standby));
    }

    function startJob() external onlyUnichainSepolia {
        (DepthHandoffHook hook, PoolKey memory key) = _context();
        ReferenceVault incumbent = ReferenceVault(vm.envAddress("DEPTH_VAULT_A"));
        vm.startBroadcast();
        uint256 jobId =
            hook.postJob(key, DepthHandoffHook.JobParams(FLOOR, 1200, 3 minutes, 165, 600, 20 minutes, BUDGET));
        incumbent.deposit(key, -600, 600, 150, bytes32(0));
        incumbent.accept(jobId, bytes32(0));
        PoolSwapTest(SWAPPER)
            .swap(
                key,
                SwapParams(false, -int256(100 ether), TickMath.getSqrtPriceAtTick(480)),
                PoolSwapTest.TestSettings(false, false),
                ""
            );
        vm.stopBroadcast();
        console2.log("DEPTH_JOB_ID", jobId);
    }

    function requestHandoff() external onlyUnichainSepolia {
        (DepthHandoffHook hook, PoolKey memory key) = _context();
        uint256 jobId = vm.envUint("DEPTH_JOB_ID");
        DepthHandoffHook.Job memory job = hook.getJob(jobId);
        require(job.lastRollAt > job.startsAt, "Wait for the first Reactive roll");
        ReferenceVault incumbent = ReferenceVault(vm.envAddress("DEPTH_VAULT_A"));
        ReferenceVault standby = ReferenceVault(vm.envAddress("DEPTH_VAULT_B"));
        vm.startBroadcast();
        if (job.pendingRange.deadline != 0) {
            incumbent.deposit(key, job.pendingRange.tickLower, job.pendingRange.tickUpper, 150, bytes32(0));
        }
        if (job.pendingRange.deadline != 0) incumbent.recenter(jobId, bytes32(0));
        DepthHandoffHook.Range memory range = hook.getJob(jobId).range;
        standby.deposit(key, range.tickLower, range.tickUpper, FLOOR, bytes32(0));
        standby.registerStandby(jobId, bytes32(0));
        incumbent.requestExit(jobId);
        vm.stopBroadcast();
    }

    function _context() private view returns (DepthHandoffHook hook, PoolKey memory key) {
        hook = DepthHandoffHook(vm.envAddress("DEPTH_HOOK"));
        key = _pool(hook, vm.envAddress("DEPTH_TOKEN_0"), vm.envAddress("DEPTH_TOKEN_1"));
    }

    function _pool(DepthHandoffHook hook, address token0, address token1) private pure returns (PoolKey memory) {
        return PoolKey(Currency.wrap(token0), Currency.wrap(token1), 3000, 60, IHooks(address(hook)));
    }
}
