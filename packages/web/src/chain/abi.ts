import { parseAbi } from 'viem'

/**
 * Hand-written ABI fragments for SPEC §7 with the §15.3 and §15.8 amendments. This is the only file that knows
 * the contract surface, so swapping in the generated ABI from `packages/contracts/out` touches nothing else.
 *
 * Shipped by WP1 (`DepthHandoffHook.sol` at 80b8c00): postJob, cancelPending, accept, requestExit, takeOver,
 * claim, getJob, jobCount, credits, rewardToken and their events and errors.
 *
 * Expected from WP2 and WP3 and written here from the spec ahead of them, so their exact shape is a guess:
 * `JobParams.maxShiftTicks`, the three `Job` fields after `accountedVested`, `nextRollAt` on `Accepted`, and
 * roll, rollDue, recenter, registerStandby, removeStandby, fillExit, Rolled, Recentered, RollMissed,
 * StandbyRegistered, StandbyRemoved, WrongRange and TooEarlyToRoll.
 */
export const hookAbi = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'struct JobParams { uint128 floorL; int24 width; uint32 epochLength; uint32 graceWindow; int24 maxShiftTicks; uint32 term; uint256 budget; }',
  'struct Range { int24 tickLower; int24 tickUpper; }',
  'struct PendingRange { int24 tickLower; int24 tickUpper; uint64 deadline; }',
  'struct Job { address issuer; uint8 status; uint32 epochLength; uint32 graceWindow; bytes32 poolId; uint128 floorL; int24 width; uint32 term; uint64 startsAt; uint64 endsAt; uint256 budget; Range range; PendingRange pendingRange; address holder; bool exitRequested; bytes32 boundPosition; bytes32 boundSalt; uint256 accountedVested; int24 maxShiftTicks; uint64 lastRollAt; int56 cumulativeAtLastRoll; }',

  'function postJob(PoolKey key, JobParams params) returns (uint256 jobId)',
  'function cancelPending(uint256 jobId)',
  'function accept(uint256 jobId, bytes32 salt)',
  'function recenter(uint256 jobId, bytes32 newSalt)',
  'function requestExit(uint256 jobId)',
  'function takeOver(uint256 jobId, bytes32 salt)',
  'function registerStandby(uint256 jobId, bytes32 salt)',
  'function removeStandby(uint256 jobId)',
  'function fillExit(uint256 jobId)',
  'function roll(uint256 jobId)',
  'function claim(uint256 jobId) returns (uint256 amount)',
  'function getJob(uint256 jobId) view returns (Job)',
  'function isLive(uint256 jobId) view returns (bool)',
  'function rollDue(uint256 jobId) view returns (bool)',
  'function jobCount() view returns (uint256)',
  'function credits(address account) view returns (uint256)',
  'function rewardToken() view returns (address)',

  'event JobPosted(uint256 indexed jobId, address indexed issuer, bytes32 indexed poolId, int24 tickLower, int24 tickUpper, uint128 floorL, uint32 term, uint256 budget)',
  'event JobCanceled(uint256 indexed jobId, uint256 refund)',
  'event Accepted(uint256 indexed jobId, address indexed holder, bytes32 position, bytes32 salt, uint64 startsAt, uint64 endsAt, uint64 nextRollAt)',
  'event Rolled(uint256 indexed jobId, int24 newLower, int24 newUpper, uint64 deadline, uint64 nextRollAt)',
  'event Recentered(uint256 indexed jobId, address indexed holder, bytes32 oldPosition, bytes32 newPosition, int24 tickLower, int24 tickUpper)',
  'event RollMissed(uint256 indexed jobId, address indexed holder, uint64 deadline)',
  'event ExitRequested(uint256 indexed jobId, address indexed holder)',
  'event HandedOff(uint256 indexed jobId, address indexed from, address indexed to, bytes32 oldPosition, bytes32 newPosition)',
  'event StandbyRegistered(uint256 indexed jobId, address indexed vault, bytes32 salt)',
  'event StandbyRemoved(uint256 indexed jobId, address indexed vault)',
  'event Claimed(address indexed account, uint256 amount)',

  'error BadParams()',
  'error NotIssuer()',
  'error NotPending()',
  'error PositionTooSmall(uint128 liquidity, uint128 floorL)',
  'error PositionAlreadyBound()',
  'error BelowFloor(uint256 jobId, uint128 currentL, uint128 floorL)',
  'error NotActive()',
  'error NotHolder()',
  'error NoExitOpen()',
  'error CallerIsHolder()',
  'error WrongRange()',
  'error TooEarlyToRoll()',
])

/** `ReferenceVault`: owner-operated passthroughs, plus the plain deposit and withdraw. */
export const vaultAbi = parseAbi([
  'struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }',
  'function owner() view returns (address)',
  'function deposit(PoolKey key, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes32 salt)',
  'function withdraw(PoolKey key, int24 tickLower, int24 tickUpper, uint128 liquidity, bytes32 salt)',
  'function accept(uint256 jobId, bytes32 salt)',
  'function recenter(uint256 jobId, bytes32 newSalt)',
  'function requestExit(uint256 jobId)',
  'function takeOver(uint256 jobId, bytes32 salt)',
  'function registerStandby(uint256 jobId, bytes32 salt)',
  'function removeStandby(uint256 jobId)',
  'function claim(uint256 jobId) returns (uint256 amount)',
  'error NotOwner()',
  'error NotPoolManager()',
])

export const poolManagerAbi = parseAbi([
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)',
  'function extsload(bytes32 slot) view returns (bytes32)',
  'error WrappedError(address target, bytes4 selector, bytes reason, bytes details)',
])

export const erc20Abi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
])

/** Every custom error a call through the vault or the hook can surface. */
export const errorAbi = [...hookAbi, ...vaultAbi, ...poolManagerAbi].filter((item) => item.type === 'error')

export const hookEvents = hookAbi.filter((item) => item.type === 'event')

/** v4-core `StateLibrary`: where pool state and positions live in PoolManager storage. */
export const POOLS_SLOT = 6n
export const POSITIONS_OFFSET = 6n

/** The hook's `Status` enum. */
export const STATUS = ['none', 'pending', 'active', 'canceled'] as const
