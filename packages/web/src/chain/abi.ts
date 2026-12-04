import { erc20Abi } from 'viem'
import { customRevertAbi, depthHandoffHookAbi as hookAbi, poolManagerAbi, referenceVaultAbi as vaultAbi } from './abi.generated'

export { erc20Abi, hookAbi, poolManagerAbi, vaultAbi }

export const errorAbi = [...hookAbi, ...vaultAbi, ...poolManagerAbi, ...customRevertAbi].filter((item) => item.type === 'error')

export const poolInitialized = poolManagerAbi.find((item) => item.type === 'event' && item.name === 'Initialize')

export const hookEvents = hookAbi.filter((item) => item.type === 'event')

/** v4-core `StateLibrary`: where pool state and positions live in PoolManager storage. */
export const POOLS_SLOT = 6n
export const POSITIONS_OFFSET = 6n

/** The hook's `Status` enum. */
export const STATUS = ['none', 'pending', 'active', 'canceled'] as const
