import { encodePacked, keccak256 } from 'viem'
import type { Address, Hex, Job, JobPhase, Range, Seconds, TimelineEvent } from './types'

export function phaseAt(job: Job, now: Seconds): JobPhase {
  if (job.status === 'pending') return 'open'
  if (job.status === 'canceled') return 'canceled'
  return now < job.endsAt ? 'active' : 'expired'
}

/** Whether the hook enforces the floor right now. */
export function isLive(job: Job, now: Seconds): boolean {
  return phaseAt(job, now) === 'active'
}

/** The next epoch boundary, or null for fixed jobs and jobs that are not live. */
export function nextRollAt(job: Job, now: Seconds): Seconds | null {
  if (job.epochLength === 0 || !isLive(job, now)) return null
  const next = job.lastRollAt + job.epochLength
  return next < job.endsAt ? next : null
}

export function isRollDue(job: Job, now: Seconds): boolean {
  const next = nextRollAt(job, now)
  return next !== null && now >= next
}

/** The range a successor must bind into: the pending range if a roll set one. */
export function requiredRange(job: Job): Range {
  return job.pendingRange ?? job.range
}

export type RollState = 'fixed' | 'settled' | 'grace' | 'missed'

export function rollState(job: Job, now: Seconds): RollState {
  if (job.epochLength === 0) return 'fixed'
  if (!job.pendingRange) return 'settled'
  return now <= job.pendingRange.deadline ? 'grace' : 'missed'
}

/** Whether `takeOver` is open: an exit was requested or the holder missed a roll deadline. */
export function isTakeoverOpen(job: Job, now: Seconds, timeline: readonly TimelineEvent[] = []): boolean {
  if (!isLive(job, now)) return false
  if (job.exitRequested || rollState(job, now) === 'missed') return true
  const transition = timeline.findLast((event) => event.jobId === job.id && (
    event.kind === 'rollMissed' || event.kind === 'recentered' || event.kind === 'handedOff' ||
    (event.kind === 'rolled' && event.deadline === 0)
  ))
  return transition?.kind === 'rollMissed'
}

/** `Position.calculatePositionKey` from v4-core. */
export function positionKey(owner: Address, range: Range, salt: Hex): Hex {
  return keccak256(encodePacked(['address', 'int24', 'int24', 'bytes32'], [owner, range.lower, range.upper, salt]))
}

export function sameRange(a: Range, b: Range): boolean {
  return a.lower === b.lower && a.upper === b.upper
}

export function rangeCenter(range: Range): number {
  return (range.lower + range.upper) / 2
}

/** `RangeMath.centeredOn` without the usable-tick clamp, which demo ranges never reach. */
export function centeredOn(tick: number, width: number, tickSpacing: number): Range {
  const compressed = Math.floor(tick / tickSpacing)
  const lower = (compressed - width / tickSpacing / 2) * tickSpacing
  return { lower, upper: lower + width }
}

export function saltFromNumber(n: number): Hex {
  return `0x${n.toString(16).padStart(64, '0')}`
}
