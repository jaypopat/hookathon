// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {DepthHandoffHook} from "../DepthHandoffHook.sol";

/// @title Reference curator vault
/// @notice An owner-operated vault that holds its positions directly in PoolManager. Deposits are paid from the
/// vault's ERC-20 balance and withdrawals pay out to the owner. Withdrawals carry no job logic: the pool's hook is
/// the only thing that can veto them.
contract ReferenceVault is IUnlockCallback {
    using SafeERC20 for IERC20;

    error NotOwner();
    error NotPoolManager();

    IPoolManager public immutable poolManager;
    DepthHandoffHook public immutable hook;
    address public immutable owner;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IPoolManager manager, DepthHandoffHook depthHandoff, address vaultOwner) {
        poolManager = manager;
        hook = depthHandoff;
        owner = vaultOwner;
    }

    function deposit(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes32 salt)
        external
        onlyOwner
    {
        _modifyLiquidity(key, ModifyLiquidityParams(tickLower, tickUpper, int256(uint256(liquidity)), salt));
    }

    /// @notice Removes `liquidity` and sends the tokens and accrued fees to the owner. Zero collects fees only.
    function withdraw(PoolKey calldata key, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes32 salt)
        external
        onlyOwner
    {
        _modifyLiquidity(key, ModifyLiquidityParams(tickLower, tickUpper, -int256(uint256(liquidity)), salt));
    }

    function accept(uint256 jobId, bytes32 salt) external onlyOwner {
        hook.accept(jobId, salt);
    }

    function recenter(uint256 jobId, bytes32 salt) external onlyOwner {
        hook.recenter(jobId, salt);
    }

    function requestExit(uint256 jobId) external onlyOwner {
        hook.requestExit(jobId);
    }

    function takeOver(uint256 jobId, bytes32 salt) external onlyOwner {
        hook.takeOver(jobId, salt);
    }

    function registerStandby(uint256 jobId, bytes32 salt) external onlyOwner {
        hook.registerStandby(jobId, salt);
    }

    function removeStandby(uint256 jobId) external onlyOwner {
        hook.removeStandby(jobId);
    }

    /// @notice Claims this vault's pay through `jobId` and forwards it to the owner.
    function claim(uint256 jobId) external onlyOwner returns (uint256 amount) {
        amount = hook.claim(jobId);
        if (amount != 0) hook.rewardToken().safeTransfer(owner, amount);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (PoolKey memory key, ModifyLiquidityParams memory params) = abi.decode(data, (PoolKey, ModifyLiquidityParams));
        (BalanceDelta delta,) = poolManager.modifyLiquidity(key, params, "");
        _settle(key.currency0, delta.amount0());
        _settle(key.currency1, delta.amount1());
        return "";
    }

    function _modifyLiquidity(PoolKey calldata key, ModifyLiquidityParams memory params) private {
        poolManager.unlock(abi.encode(key, params));
    }

    function _settle(Currency currency, int128 amount) private {
        if (amount < 0) {
            poolManager.sync(currency);
            IERC20(Currency.unwrap(currency)).safeTransfer(address(poolManager), uint128(-amount));
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, owner, uint128(amount));
        }
    }
}
