import { formatL } from './format'
import type { HookError, HookErrorName } from './types'

export interface ErrorCopy {
  title: string
  detail: string
}

type Describe = { [N in HookErrorName]: (e: Extract<HookError, { name: N }>) => ErrorCopy }

const COPY: Describe = {
  BelowFloor: (e) => ({
    title: 'Blocked by the floor',
    detail: `Job ${e.jobId} needs ${formatL(e.floorL)} in this position until the term ends. It holds ${formatL(e.currentL)}, so this withdrawal would break the floor. Request an exit and wait for a successor.`,
  }),
  PositionTooSmall: (e) => ({
    title: 'Position too small',
    detail: `The position holds ${formatL(e.liquidity)} and the job's floor is ${formatL(e.floorL)}. Deposit more liquidity in the required range first.`,
  }),
  PositionAlreadyBound: () => ({
    title: 'Position already bound',
    detail: 'This position already backs a live job. Use a different salt to open a fresh position.',
  }),
  NotHolder: () => ({ title: 'Not the holder', detail: 'Only the vault that holds the job can do this.' }),
  NotIssuer: () => ({ title: 'Not the issuer', detail: 'Only the account that posted the job can cancel it.' }),
  NotPending: () => ({
    title: 'Job is not open',
    detail: 'The job has already been accepted or canceled, so it can no longer be accepted or canceled.',
  }),
  NotActive: () => ({ title: 'Job is not live', detail: 'The job is pending, canceled or past its term.' }),
  NoExitOpen: () => ({
    title: 'Nothing to take over',
    detail: 'The holder has not requested an exit and has not missed a roll deadline.',
  }),
  CallerIsHolder: () => ({ title: 'Already the holder', detail: 'A vault cannot take over its own job.' }),
  WrongRange: () => ({
    title: 'Wrong range',
    detail: "The position is not in the job's required range. After a roll, bind into the pending range.",
  }),
  TooEarlyToRoll: () => ({
    title: 'Too early to roll',
    detail: 'The current epoch has not ended. Rolls open at the next epoch boundary.',
  }),
  NoPendingRange: () => ({ title: 'No pending range', detail: 'The job has no range to recenter into.' }),
  BadParams: () => ({
    title: 'Invalid job parameters',
    detail:
      'Check that the pool uses this hook, the width is a positive multiple of the tick spacing, the floor, term and budget are positive, and the grace window is shorter than the epoch.',
  }),
  NotOwner: () => ({ title: 'Not the vault owner', detail: 'Connect the wallet that owns this vault.' }),
  Unknown: (e) => ({ title: 'Transaction failed', detail: e.message }),
}

export function describeError(error: HookError): ErrorCopy {
  return (COPY[error.name] as (e: HookError) => ErrorCopy)(error)
}

export const ERROR_NAMES = Object.keys(COPY) as HookErrorName[]

/** Thrown by the demo simulator, the same way the contract reverts. */
export class Revert extends Error {
  readonly error: HookError
  constructor(error: HookError) {
    super(error.name)
    this.error = error
  }
}
