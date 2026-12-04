import { formatL } from './format'
import type { HookError, HookErrorName } from './types'

export interface ErrorCopy {
  title: string
  detail: string
}

type StaticErrorName = Exclude<HookErrorName, 'BelowFloor' | 'PositionTooSmall' | 'Unknown'>

const COPY: Record<StaticErrorName, ErrorCopy> = {
  PositionAlreadyBound: {
    title: 'Position already bound',
    detail: 'This position already backs a live job. Use a different salt to open a fresh position.',
  },
  NotHolder: { title: 'Not the holder', detail: 'Only the vault that holds the job can do this.' },
  NotIssuer: { title: 'Not the issuer', detail: 'Only the account that posted the job can cancel it.' },
  NotPending: {
    title: 'Job is not open',
    detail: 'The job has already been accepted or canceled, so it can no longer be accepted or canceled.',
  },
  NotActive: { title: 'Job is not live', detail: 'The job is pending, canceled or past its term.' },
  NoExitOpen: {
    title: 'Nothing to take over',
    detail: 'The holder has not requested an exit and has not missed a roll deadline.',
  },
  CallerIsHolder: { title: 'Already the holder', detail: 'A vault cannot take over its own job.' },
  TooEarlyToRoll: {
    title: 'Too early to roll',
    detail: 'The current epoch has not ended. Rolls open at the next epoch boundary.',
  },
  NoPendingRange: { title: 'No pending range', detail: 'The job has no range to recenter into.' },
  BadParams: {
    title: 'Invalid job parameters',
    detail:
      'Check that the pool uses this hook, the width is a positive multiple of the tick spacing, the floor, term and budget are positive, and the grace window is shorter than the epoch.',
  },
  NotOwner: { title: 'Not the vault owner', detail: 'Connect the wallet that owns this vault.' },
}

export function describeError(error: HookError): ErrorCopy {
  switch (error.name) {
    case 'BelowFloor':
      return {
        title: 'Blocked by the floor',
        detail: `Job ${error.jobId} needs ${formatL(error.floorL)} in this position until the term ends. It holds ${formatL(error.currentL)}, so this withdrawal would break the floor. Request an exit and wait for a successor.`,
      }
    case 'PositionTooSmall':
      return {
        title: 'Position too small',
        detail: `The position holds ${formatL(error.liquidity)} and the job's floor is ${formatL(error.floorL)}. Deposit more liquidity in the required range first.`,
      }
    case 'Unknown':
      return { title: 'Transaction failed', detail: error.message }
    default:
      return COPY[error.name]
  }
}

export const ERROR_NAMES = [...Object.keys(COPY), 'BelowFloor', 'PositionTooSmall', 'Unknown']

/** Thrown by the demo simulator, the same way the contract reverts. */
export class Revert extends Error {
  readonly error: HookError
  constructor(error: HookError) {
    super(error.name)
    this.error = error
  }
}
