import { BaseError, ContractFunctionRevertedError, decodeErrorResult, type Hex } from 'viem'
import type { HookError } from '../domain/types'
import { errorAbi } from './abi'

function toHookError(decoded: ReturnType<typeof decodeErrorResult<typeof errorAbi>>): HookError {
  switch (decoded.errorName) {
    case 'WrappedError':
      return decodeRevertData(decoded.args[2])
    case 'BelowFloor':
      return { name: 'BelowFloor', jobId: decoded.args[0], currentL: decoded.args[1], floorL: decoded.args[2] }
    case 'PositionTooSmall':
      return { name: 'PositionTooSmall', liquidity: decoded.args[0], floorL: decoded.args[1] }
    case 'PositionAlreadyBound':
    case 'NotHolder':
    case 'NotIssuer':
    case 'NotPending':
    case 'NotActive':
    case 'NoExitOpen':
    case 'CallerIsHolder':
    case 'TooEarlyToRoll':
    case 'NoPendingRange':
    case 'BadParams':
    case 'NotOwner':
      return { name: decoded.errorName }
    default:
      return { name: 'Unknown', message: `The contract reverted with ${decoded.errorName}.` }
  }
}

/** Revert data from a failed call, decoded against every error the hook, vault and PoolManager define. */
export function decodeRevertData(data: Hex): HookError {
  try {
    return toHookError(decodeErrorResult({ abi: errorAbi, data }))
  } catch {
    return { name: 'Unknown', message: `The contract reverted with unrecognized data ${data.slice(0, 10)}.` }
  }
}

/** Any error thrown by viem or the wallet, as a domain error. */
export function decodeError(error: unknown): HookError {
  if (error instanceof BaseError) {
    const revert = error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError && revert.raw) return decodeRevertData(revert.raw)
    return { name: 'Unknown', message: error.shortMessage }
  }
  return { name: 'Unknown', message: error instanceof Error ? error.message : String(error) }
}
