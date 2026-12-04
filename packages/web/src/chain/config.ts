import { getAddress, isAddress, type Address } from 'viem'

export interface ChainConfig {
  rpcUrl: string
  hook: Address
  poolManager: Address
  /** A ReferenceVault the connected wallet owns. Vault actions go through it. */
  vault: Address | null
  /** The hook's deploy block, where log queries start. */
  fromBlock: bigint
  /** Largest block span per `eth_getLogs` call. Public RPCs cap it. */
  logChunk: bigint
}

/** The raw settings, as typed into the network form or read from `VITE_*` variables. */
export interface RawChainConfig {
  rpcUrl?: string
  hook?: string
  poolManager?: string
  vault?: string
  fromBlock?: string
  logChunk?: string
}

/** Unichain Sepolia, SPEC §15.1. */
export const UNICHAIN_SEPOLIA_POOL_MANAGER = getAddress('0x00b036b58a818b1bc34d502d3fe730db729e62ac')
const UNICHAIN_SEPOLIA_LOG_LIMIT = 1_000n

export function parseChainConfig(raw: RawChainConfig): { ok: true; config: ChainConfig } | { ok: false; error: string } {
  const rpcUrl = raw.rpcUrl?.trim()
  if (!rpcUrl || !/^https?:\/\//.test(rpcUrl)) return { ok: false, error: 'Set an RPC URL that starts with http:// or https://.' }
  const address = (value: string | undefined, what: string) => {
    const v = value?.trim()
    if (!v) return null
    if (!isAddress(v, { strict: false })) throw new Error(`${what} is not an address.`)
    return getAddress(v)
  }
  const integer = (value: string | undefined, fallback: bigint, what: string) => {
    const v = value?.trim()
    if (!v) return fallback
    if (!/^\d+$/.test(v)) throw new Error(`${what} must be a whole number.`)
    return BigInt(v)
  }
  try {
    const hook = address(raw.hook, 'The hook address')
    if (!hook) return { ok: false, error: 'Set the hook address.' }
    const logChunk = integer(raw.logChunk, 10_000n, 'The log chunk size')
    if (logChunk === 0n) return { ok: false, error: 'The log chunk size must be positive.' }
    const usesPublicUnichainRpc = new URL(rpcUrl).hostname === 'sepolia.unichain.org'
    return {
      ok: true,
      config: {
        rpcUrl,
        hook,
        poolManager: address(raw.poolManager, 'The PoolManager address') ?? UNICHAIN_SEPOLIA_POOL_MANAGER,
        vault: address(raw.vault, 'The vault address'),
        fromBlock: integer(raw.fromBlock, 0n, 'The start block'),
        logChunk: usesPublicUnichainRpc && logChunk > UNICHAIN_SEPOLIA_LOG_LIMIT ? UNICHAIN_SEPOLIA_LOG_LIMIT : logChunk,
      },
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

export function envChainConfig(): RawChainConfig {
  const env = import.meta.env
  return {
    rpcUrl: env.VITE_RPC_URL,
    hook: env.VITE_HOOK_ADDRESS,
    poolManager: env.VITE_POOL_MANAGER,
    vault: env.VITE_VAULT_ADDRESS,
    fromBlock: env.VITE_FROM_BLOCK,
    logChunk: env.VITE_LOG_CHUNK,
  }
}
