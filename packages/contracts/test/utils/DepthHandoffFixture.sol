// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Deployers, MockERC20} from "@uniswap/v4-core/test/utils/Deployers.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {Position} from "@uniswap/v4-core/src/libraries/Position.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {DepthHandoffHook} from "../../src/DepthHandoffHook.sol";
import {ReferenceVault} from "../../src/reference/ReferenceVault.sol";

/// @notice A PoolManager, a pool whose hook is a DepthHandoffHook at a flag-valid address, a funded issuer, and
/// helpers that drive ReferenceVaults through their owners.
abstract contract DepthHandoffFixture is Test, Deployers {
    using StateLibrary for IPoolManager;

    uint128 internal constant FLOOR = 100e18;
    int24 internal constant WIDTH = 1200;
    int24 internal constant LOWER = -600;
    int24 internal constant UPPER = 600;
    uint32 internal constant TERM = 9 days;
    uint256 internal constant BUDGET = 9_000e18;
    bytes32 internal constant SALT = bytes32(0);
    uint32 internal constant EPOCH = 1 days;
    uint32 internal constant GRACE = 1 hours;
    int24 internal constant MAX_SHIFT = 600;

    uint160 internal constant HOOK_FLAGS = Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.AFTER_SWAP_FLAG;
    address internal constant HOOK_ADDRESS = address(HOOK_FLAGS | (0x4444 << 144));

    DepthHandoffHook internal hook;
    MockERC20 internal reward;
    address internal issuer = makeAddr("issuer");
    mapping(ReferenceVault vault => address owner) internal ownerOf;

    function setUp() public virtual {
        deployFreshManagerAndRouters();
        deployMintAndApprove2Currencies();
        reward = new MockERC20("Reward", "RWD", 18);
        hook = deployHook(IERC20(address(reward)), HOOK_ADDRESS);
        (key,) = initPool(currency0, currency1, IHooks(address(hook)), 3000, 60, SQRT_PRICE_1_1);

        reward.mint(issuer, 1_000_000e18);
        vm.prank(issuer);
        reward.approve(address(hook), type(uint256).max);
    }

    function defaultParams() internal pure returns (DepthHandoffHook.JobParams memory) {
        return DepthHandoffHook.JobParams({
            floorL: FLOOR, width: WIDTH, epochLength: 0, graceWindow: 0, maxShiftTicks: 0, term: TERM, budget: BUDGET
        });
    }

    /// @dev A daily roll with an hour's grace and a clamp of half the width.
    function rollingParams() internal pure returns (DepthHandoffHook.JobParams memory params) {
        params = defaultParams();
        params.epochLength = EPOCH;
        params.graceWindow = GRACE;
        params.maxShiftTicks = MAX_SHIFT;
    }

    function postJob() internal returns (uint256) {
        return postJob(defaultParams());
    }

    function postJob(DepthHandoffHook.JobParams memory params) internal returns (uint256) {
        vm.prank(issuer);
        return hook.postJob(key, params);
    }

    function newVault(string memory name) internal returns (ReferenceVault vault) {
        address owner = makeAddr(string.concat(name, " owner"));
        vault = new ReferenceVault(manager, hook, owner);
        vm.label(address(vault), name);
        ownerOf[vault] = owner;
        MockERC20(Currency.unwrap(currency0)).mint(address(vault), 1_000e18);
        MockERC20(Currency.unwrap(currency1)).mint(address(vault), 1_000e18);
    }

    function deposit(ReferenceVault vault, uint128 liquidity) internal {
        deposit(vault, liquidity, SALT);
    }

    function deposit(ReferenceVault vault, uint128 liquidity, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.deposit(key, LOWER, UPPER, liquidity, salt);
    }

    function withdraw(ReferenceVault vault, uint128 liquidity) internal {
        vm.prank(ownerOf[vault]);
        vault.withdraw(key, LOWER, UPPER, liquidity, SALT);
    }

    function accept(ReferenceVault vault, uint256 jobId) internal {
        accept(vault, jobId, SALT);
    }

    function accept(ReferenceVault vault, uint256 jobId, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.accept(jobId, salt);
    }

    function requestExit(ReferenceVault vault, uint256 jobId) internal {
        vm.prank(ownerOf[vault]);
        vault.requestExit(jobId);
    }

    function takeOver(ReferenceVault vault, uint256 jobId) internal {
        vm.prank(ownerOf[vault]);
        vault.takeOver(jobId, SALT);
    }

    function claim(ReferenceVault vault, uint256 jobId) internal returns (uint256) {
        vm.prank(ownerOf[vault]);
        return vault.claim(jobId);
    }

    function rewardOf(ReferenceVault vault) internal view returns (uint256) {
        return reward.balanceOf(ownerOf[vault]);
    }

    function liquidityOf(ReferenceVault vault) internal view returns (uint128) {
        return manager.getPositionLiquidity(key.toId(), positionKey(vault));
    }

    function positionKey(ReferenceVault vault) internal pure returns (bytes32) {
        return Position.calculatePositionKey(address(vault), LOWER, UPPER, SALT);
    }

    function boundJob(ReferenceVault vault) internal view returns (uint256) {
        return hook.positionJob(key.toId(), positionKey(vault));
    }

    /// @dev PoolManager wraps a hook's revert with the hook's address and the callback selector.
    function expectBelowFloor(uint256 jobId, uint128 currentL) internal {
        vm.expectRevert(
            abi.encodeWithSelector(
                CustomRevert.WrappedError.selector,
                address(hook),
                IHooks.beforeRemoveLiquidity.selector,
                abi.encodeWithSelector(DepthHandoffHook.BelowFloor.selector, jobId, currentL, FLOOR),
                abi.encodeWithSelector(Hooks.HookCallFailed.selector)
            )
        );
    }

    function balance0(address account) internal view returns (uint256) {
        return currency0.balanceOf(account);
    }

    function balance1(address account) internal view returns (uint256) {
        return currency1.balanceOf(account);
    }

    function depositAt(ReferenceVault vault, int24 lower, int24 upper, uint128 liquidity, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.deposit(key, lower, upper, liquidity, salt);
    }

    function withdrawAt(ReferenceVault vault, int24 lower, int24 upper, uint128 liquidity, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.withdraw(key, lower, upper, liquidity, salt);
    }

    function liquidityAt(ReferenceVault vault, int24 lower, int24 upper, bytes32 salt) internal view returns (uint128) {
        return
            manager.getPositionLiquidity(key.toId(), Position.calculatePositionKey(address(vault), lower, upper, salt));
    }

    function boundJobAt(ReferenceVault vault, int24 lower, int24 upper, bytes32 salt) internal view returns (uint256) {
        return hook.positionJob(key.toId(), Position.calculatePositionKey(address(vault), lower, upper, salt));
    }

    function takeOver(ReferenceVault vault, uint256 jobId, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.takeOver(jobId, salt);
    }

    function roll(uint256 jobId) internal {
        vm.prank(makeAddr("keeper"));
        hook.roll(jobId);
    }

    function recenter(ReferenceVault vault, uint256 jobId, bytes32 salt) internal {
        vm.prank(ownerOf[vault]);
        vault.recenter(jobId, salt);
    }

    /// @dev Funds `vault`'s position at `salt` in the job's pending range with `liquidity` and recenters onto it.
    function recenterWith(ReferenceVault vault, uint256 jobId, uint128 liquidity, bytes32 salt) internal {
        DepthHandoffHook.PendingRange memory pending = hook.getJob(jobId).pendingRange;
        depositAt(vault, pending.tickLower, pending.tickUpper, liquidity, salt);
        recenter(vault, jobId, salt);
    }

    /// @dev Full-range liquidity owned by the test router, which no job can bind, so swaps have depth to move.
    function addBackgroundLiquidity() internal {
        modifyLiquidityRouter.modifyLiquidity(
            key,
            ModifyLiquidityParams({
                tickLower: TickMath.minUsableTick(key.tickSpacing),
                tickUpper: TickMath.maxUsableTick(key.tickSpacing),
                liquidityDelta: 1_000e18,
                salt: 0
            }),
            ZERO_BYTES
        );
    }

    /// @dev Swaps the pool's price to `tick`. A target on a tick-bitmap boundary can land one tick below it when
    /// approached from above, so tests pick targets off the spacing grid.
    function moveTo(int24 tick) internal {
        (uint160 price,,,) = manager.getSlot0(key.toId());
        uint160 limit = TickMath.getSqrtPriceAtTick(tick);
        if (limit == price) return;
        swapRouter.swap(
            key,
            SwapParams({zeroForOne: limit < price, amountSpecified: -1e36, sqrtPriceLimitX96: limit}),
            PoolSwapTest.TestSettings({takeClaims: false, settleUsingBurn: false}),
            ZERO_BYTES
        );
    }

    function currentTick() internal view returns (int24 tick) {
        (, tick,,) = manager.getSlot0(key.toId());
    }

    function deployHook(IERC20 rewardToken, address at) internal returns (DepthHandoffHook) {
        deployCodeTo("DepthHandoffHook.sol:DepthHandoffHook", abi.encode(manager, rewardToken), at);
        return DepthHandoffHook(at);
    }
}
