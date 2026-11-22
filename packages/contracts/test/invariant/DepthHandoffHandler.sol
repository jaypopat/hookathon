// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolId} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {DepthHandoffHook} from "../../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../../src/reference/ReferenceVault.sol";

/// @notice Drives random job lifecycles through a fixed set of vault positions and records what the invariants
/// need: money in, money out, a clock, and any withdrawal that succeeded below a live floor.
contract DepthHandoffHandler is Test {
    using StateLibrary for IPoolManager;

    int24 internal constant LOWER = -600;
    int24 internal constant UPPER = 600;
    uint256 internal constant SALTS = 2;
    uint256 internal constant MAX_OPEN_JOBS = 3;

    DepthHandoffHook internal immutable hook;
    IPoolManager internal immutable manager;
    address internal immutable issuer;
    PoolKey internal poolKey;
    ReferenceVault[] internal vaults;

    uint256 public currentTime;
    uint256 public totalFunded;
    uint256 public totalPaidOut;
    uint256 public floorBreaches;

    modifier onClock() {
        vm.warp(currentTime);
        _;
    }

    constructor(DepthHandoffHook depthHandoff, PoolKey memory key, address jobIssuer, ReferenceVault[] memory actors) {
        hook = depthHandoff;
        manager = depthHandoff.poolManager();
        poolKey = key;
        issuer = jobIssuer;
        vaults = actors;
        currentTime = block.timestamp;
    }

    function post(uint128 floorL, uint32 term, uint256 budget) external onClock {
        if (openJobs() >= MAX_OPEN_JOBS) return;
        DepthHandoffHook.JobParams memory params = DepthHandoffHook.JobParams({
            floorL: uint128(bound(floorL, 1e18, 200e18)),
            width: UPPER - LOWER,
            epochLength: 0,
            graceWindow: 0,
            maxShiftTicks: 0,
            term: uint32(bound(term, 1 hours, 30 days)),
            budget: bound(budget, 1, 1e24)
        });
        vm.prank(issuer);
        hook.postJob(poolKey, params);
        totalFunded += params.budget;
    }

    function cancel(uint256 jobSeed) external onClock {
        uint256 jobId = pickJob(jobSeed);
        vm.prank(issuer);
        try hook.cancelPending(jobId) {
            totalPaidOut += hook.getJob(jobId).budget;
        } catch {}
    }

    function deposit(uint256 vaultSeed, uint256 saltSeed, uint128 liquidity) external onClock {
        (ReferenceVault vault, bytes32 salt) = pickPosition(vaultSeed, saltSeed);
        vm.prank(vault.owner());
        vault.deposit(poolKey, LOWER, UPPER, uint128(bound(liquidity, 1e18, 200e18)), salt);
    }

    function withdraw(uint256 vaultSeed, uint256 saltSeed, uint128 liquidity) external onClock {
        (ReferenceVault vault, bytes32 salt) = pickPosition(vaultSeed, saltSeed);
        bytes32 position = Position.calculatePositionKey(address(vault), LOWER, UPPER, salt);
        uint128 held = manager.getPositionLiquidity(poolKey.toId(), position);
        if (held == 0) return;
        liquidity = liquidity % 3 == 0 ? held : uint128(bound(liquidity, 0, held));
        uint256 jobId = hook.positionJob(poolKey.toId(), position);
        bool breachesFloor = hook.isLive(jobId) && held - liquidity < hook.getJob(jobId).floorL;

        vm.prank(vault.owner());
        try vault.withdraw(poolKey, LOWER, UPPER, liquidity, salt) {
            if (breachesFloor) floorBreaches++;
        } catch {}
    }

    function accept(uint256 vaultSeed, uint256 saltSeed, uint256 jobSeed) external onClock {
        uint256 jobId = pickJob(jobSeed);
        (ReferenceVault vault, bytes32 salt) = pickPosition(vaultSeed, saltSeed);
        fundFloor(vault, salt, jobId);
        vm.prank(vault.owner());
        try vault.accept(jobId, salt) {} catch {}
    }

    function requestExit(uint256 jobSeed) external onClock {
        uint256 jobId = pickJob(jobSeed);
        address holder = hook.getJob(jobId).holder;
        if (holder == address(0)) return;
        vm.prank(ReferenceVault(holder).owner());
        try ReferenceVault(holder).requestExit(jobId) {} catch {}
    }

    function takeOver(uint256 vaultSeed, uint256 saltSeed, uint256 jobSeed) external onClock {
        uint256 jobId = pickJob(jobSeed);
        (ReferenceVault vault, bytes32 salt) = pickPosition(vaultSeed, saltSeed);
        fundFloor(vault, salt, jobId);
        vm.prank(vault.owner());
        try vault.takeOver(jobId, salt) {} catch {}
    }

    function claim(uint256 vaultSeed, uint256 jobSeed) external onClock {
        ReferenceVault vault = vaults[vaultSeed % vaults.length];
        uint256 jobId = bound(jobSeed, 0, hook.jobCount());
        vm.prank(vault.owner());
        totalPaidOut += vault.claim(jobId);
    }

    function warp(uint32 elapsed) external {
        currentTime += bound(elapsed, 1, 6 hours);
    }

    function vaultCount() external view returns (uint256) {
        return vaults.length;
    }

    function vaultAt(uint256 index) external view returns (ReferenceVault) {
        return vaults[index];
    }

    function positionAt(uint256 index, uint256 salt) external view returns (bytes32) {
        return Position.calculatePositionKey(address(vaults[index]), LOWER, UPPER, bytes32(salt));
    }

    function salts() external pure returns (uint256) {
        return SALTS;
    }

    function openJobs() internal view returns (uint256 open) {
        for (uint256 jobId = 1; jobId <= hook.jobCount(); jobId++) {
            if (hook.isLive(jobId) || hook.getJob(jobId).status == DepthHandoffHook.Status.Pending) open++;
        }
    }

    /// @dev Tops the position up to the job's floor, as a vault would before binding it.
    function fundFloor(ReferenceVault vault, bytes32 salt, uint256 jobId) internal {
        uint128 floorL = hook.getJob(jobId).floorL;
        bytes32 position = Position.calculatePositionKey(address(vault), LOWER, UPPER, salt);
        uint128 held = manager.getPositionLiquidity(poolKey.toId(), position);
        if (held >= floorL) return;
        vm.prank(vault.owner());
        vault.deposit(poolKey, LOWER, UPPER, floorL - held, salt);
    }

    function pickJob(uint256 seed) internal view returns (uint256) {
        uint256 count = hook.jobCount();
        return count == 0 ? 0 : bound(seed, 1, count);
    }

    function pickPosition(uint256 vaultSeed, uint256 saltSeed) internal view returns (ReferenceVault, bytes32) {
        return (vaults[vaultSeed % vaults.length], bytes32(saltSeed % SALTS));
    }
}
