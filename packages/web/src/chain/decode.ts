import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from 'viem'
import type { HookError } from '../domain/types'
import { errorAbi } from './abi'

type Decoded = { errorName: string; args?: readonly unknown[] }

/** PoolManager wraps a hook's revert in `WrappedError`. Unwrap to the hook's own error. */
function unwrap(decoded: Decoded): Decoded {
  if (decoded.errorName !== 'WrappedError' || !decoded.args) return decoded
  const reason = decoded.args[2] as Hex
  try {
    return unwrap(decodeErrorResult({ abi: errorAbi, data: reason }))
  } catch {
    return decoded
  }
}

function toHookError({ errorName, args = [] }: Decoded): HookError {
  switch (errorName) {
    case 'BelowFloor':
      return { name: 'BelowFloor', jobId: args[0] as bigint, currentL: args[1] as bigint, floorL: args[2] as bigint }
    case 'PositionTooSmall':
      return { name: 'PositionTooSmall', liquidity: args[0] as bigint, floorL: args[1] as bigint }
    case 'PositionAlreadyBound':
    case 'NotHolder':
    case 'NotIssuer':
    case 'NotPending':
    case 'NotActive':
    case 'NoExitOpen':
    case 'CallerIsHolder':
    case 'WrongRange':
    case 'TooEarlyToRoll':
    case 'BadParams':
    case 'NotOwner':
      return { name: errorName }
    default:
      return { name: 'Unknown', message: `The contract reverted with ${errorName}.` }
  }
}

/** Revert data from a failed call, decoded against every error the hook, vault and PoolManager define. */
export function decodeRevertData(data: Hex): HookError {
  try {
    return toHookError(unwrap(decodeErrorResult({ abi: errorAbi, data })))
  } catch {
    return { name: 'Unknown', message: `The contract reverted with unrecognized data ${data.slice(0, 10)}.` }
  }
}

/** Any error thrown by viem or the wallet, as a domain error. */
export function decodeError(error: unknown): HookError {
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      if (revert.data) return toHookError(unwrap(revert.data))
      if (revert.raw) return decodeRevertData(revert.raw)
    }
    return { name: 'Unknown', message: error.shortMessage }
  }
  return { name: 'Unknown', message: error instanceof Error ? error.message : String(error) }
}
