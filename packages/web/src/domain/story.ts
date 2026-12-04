import type { Snapshot } from '../client/types'
import { shortAddress } from './format'
import { isLive, requiredRange, sameRange } from './job'
import type { Address, Hex, HookError, Job, Range, Seconds, TimelineEvent } from './types'

export interface RangeSegment {
  from: Seconds
  to: Seconds
  range: Range
  kind: 'bound' | 'pending'
}

export interface CoverageSpan {
  from: Seconds
  to: Seconds
  holder: Address | null
  kind: 'covered' | 'paused' | 'remaining'
}

export type VaultLaneStatus =
  | 'bound'
  | 'exit-requested'
  | 'standby-ready'
  | 'standby-short'
  | 'released'

export interface VaultLane {
  address: Address
  label: string
  liquidity: bigint
  floorL: bigint
  status: VaultLaneStatus
  salt: Hex | null
  /** The range the vault's position for this job sits in. */
  range: Range
  lastVeto: { at: Seconds; error: HookError } | null
}

export interface ChartPin {
  at: Seconds
  kind: 'veto' | 'roll' | 'recenter' | 'handoff' | 'exit'
  label: string
  detail: string
}

/** Builds stepped bound and pending range bands over time from job events. */
export function deriveRangeSegments(
  job: Job,
  events: readonly TimelineEvent[],
  startAt: Seconds,
  now: Seconds,
): RangeSegment[] {
  const posted = events.find((e) => e.kind === 'posted')
  let boundRange: Range = posted ? posted.range : job.range
  let boundStart = posted ? Math.max(startAt, posted.at) : startAt
  let pending: { from: Seconds; range: Range } | null = null
  const segments: RangeSegment[] = []

  const closeBound = (to: Seconds) => {
    if (to > boundStart) segments.push({ from: boundStart, to, range: boundRange, kind: 'bound' })
  }

  for (const e of events) {
    if (e.at > now) break
    if (e.kind === 'rolled' && e.deadline > 0 && !sameRange(e.range, boundRange)) {
      pending = { from: Math.max(startAt, e.at), range: e.range }
    } else if (e.kind === 'recentered') {
      if (pending && e.at > pending.from) {
        segments.push({ from: pending.from, to: e.at, range: pending.range, kind: 'pending' })
      }
      closeBound(e.at)
      boundRange = e.range
      boundStart = e.at
      pending = null
    } else if (e.kind === 'handedOff' && pending) {
      if (e.at > pending.from) {
        segments.push({ from: pending.from, to: e.at, range: pending.range, kind: 'pending' })
      }
      closeBound(e.at)
      boundRange = pending.range
      boundStart = e.at
      pending = null
    }
  }

  const end = Math.max(boundStart, now)
  closeBound(end)
  if (pending && end > pending.from) {
    segments.push({ from: pending.from, to: end, range: pending.range, kind: 'pending' })
  } else if (!pending && job.pendingRange && end > job.lastRollAt) {
    segments.push({
      from: Math.max(startAt, job.lastRollAt),
      to: end,
      range: { lower: job.pendingRange.lower, upper: job.pendingRange.upper },
      kind: 'pending',
    })
  }
  return segments
}

/** Builds continuous coverage spans across [startsAt, endsAt] so handoffs read with zero gap. */
export function deriveCoverageSpans(
  job: Job,
  events: readonly TimelineEvent[],
  now: Seconds,
): CoverageSpan[] {
  if (job.startsAt === 0 || job.endsAt <= job.startsAt) return []
  const elapsedEnd = Math.min(now, job.endsAt)
  const spans: CoverageSpan[] = []
  let cursor = job.startsAt
  let holder: Address | null = null
  let paused = false

  const push = (to: Seconds, kind: CoverageSpan['kind'], who: Address | null) => {
    const clamped = Math.min(to, elapsedEnd)
    if (clamped <= cursor) return
    const prev = spans.at(-1)
    if (prev && prev.kind === kind && prev.holder === who && prev.to === cursor) {
      prev.to = clamped
    } else {
      spans.push({ from: cursor, to: clamped, holder: who, kind })
    }
    cursor = clamped
  }

  for (const e of events) {
    if (e.at > elapsedEnd) break
    if (e.kind === 'accepted') {
      holder = e.holder
      cursor = Math.max(cursor, e.at)
      paused = false
    } else if (e.kind === 'handedOff') {
      push(e.at, paused ? 'paused' : 'covered', holder)
      holder = e.to
      paused = false
    } else if (e.kind === 'rollMissed') {
      push(Math.min(e.deadline, e.at), 'covered', holder)
      paused = true
    } else if (e.kind === 'recentered') {
      push(e.at, paused ? 'paused' : 'covered', holder)
      paused = false
    }
  }

  if (holder) {
    const deadline = job.pendingRange?.deadline
    if (!paused && deadline && deadline < job.endsAt && elapsedEnd > deadline) {
      push(deadline, 'covered', holder)
      push(elapsedEnd, 'paused', null)
    } else {
      push(elapsedEnd, paused ? 'paused' : 'covered', paused ? null : holder)
    }
  }

  if (job.endsAt > elapsedEnd) {
    spans.push({ from: elapsedEnd, to: job.endsAt, holder: null, kind: 'remaining' })
  }
  return spans
}

export interface DayCoverage {
  /** Zero-based day of the term. */
  index: number
  /** Hours each vault held the job that day. */
  hours: Map<Address, number>
  /** Hours the job sat uncovered after a missed roll. */
  paused: number
}

/** Splits coverage spans into one bucket per day of the term. */
export function deriveDailyCoverage(job: Job, spans: readonly CoverageSpan[]): DayCoverage[] {
  const DAY = 86400
  const count = Math.ceil((job.endsAt - job.startsAt) / DAY)
  const days: DayCoverage[] = Array.from({ length: Math.max(0, count) }, (_, index) => ({
    index,
    hours: new Map(),
    paused: 0,
  }))
  for (const span of spans) {
    if (span.kind === 'remaining') continue
    for (const day of days) {
      const start = job.startsAt + day.index * DAY
      const overlap = Math.min(span.to, start + DAY) - Math.max(span.from, start)
      if (overlap <= 0) continue
      const hours = overlap / 3600
      if (span.kind === 'paused' || !span.holder) day.paused += hours
      else day.hours.set(span.holder, (day.hours.get(span.holder) ?? 0) + hours)
    }
  }
  return days
}

/** Unified view of every vault participating in a job (holder, standby queue, prior holders). */
export function deriveVaultLanes(
  job: Job,
  snapshot: Snapshot,
  events: readonly TimelineEvent[],
): VaultLane[] {
  const req = requiredRange(job)
  const live = isLive(job, snapshot.now)
  const standbyList = snapshot.standby.get(job.id) ?? []
  const standbyMap = new Map(standbyList.map((entry) => [entry.vault, entry.salt]))

  const order: Address[] = []
  const seen = new Set<Address>()
  const add = (addr: Address | null) => {
    if (!addr || seen.has(addr)) return
    seen.add(addr)
    order.push(addr)
  }

  for (const e of events) {
    if (e.kind === 'accepted') add(e.holder)
    else if (e.kind === 'standbyRegistered') add(e.vault)
    else if (e.kind === 'handedOff') {
      add(e.from)
      add(e.to)
    }
  }
  add(job.holder)
  for (const s of standbyList) add(s.vault)

  const latestVetoByAccount = new Map<Address, { at: Seconds; error: HookError }>()
  for (const e of events) {
    if (e.kind === 'reverted' && e.error.name === 'BelowFloor') {
      latestVetoByAccount.set(e.account, { at: e.at, error: e.error })
    }
  }

  const liquidityFor = (owner: Address, salt: Hex | null, preferRange: Range): bigint => {
    const matching = snapshot.positions.filter(
      (p) =>
        p.poolId === job.poolId &&
        p.owner === owner &&
        sameRange(p.range, preferRange) &&
        (salt === null || p.salt === salt),
    )
    if (matching.length > 0) return matching.reduce((sum, p) => sum + p.liquidity, 0n)
    const anyInPool = snapshot.positions.filter((p) => p.poolId === job.poolId && p.owner === owner)
    return anyInPool.reduce((sum, p) => sum + p.liquidity, 0n)
  }

  return order.map((address) => {
    const isHolder = job.holder === address
    const standbySalt = standbyMap.get(address) ?? null
    const salt = isHolder ? job.boundSalt : standbySalt
    const targetRange = isHolder ? job.range : req
    const liquidity = liquidityFor(address, salt, targetRange)

    let status: VaultLaneStatus
    if (isHolder && live) {
      status = job.exitRequested ? 'exit-requested' : 'bound'
    } else if (standbySalt !== null) {
      status = liquidity >= job.floorL ? 'standby-ready' : 'standby-short'
    } else {
      status = 'released'
    }

    return {
      address,
      label: snapshot.labels.get(address) ?? shortAddress(address),
      liquidity,
      floorL: job.floorL,
      status,
      salt,
      range: targetRange,
      lastVeto: latestVetoByAccount.get(address) ?? null,
    }
  })
}

/** Key clickable milestones for the price chart (skips no-op rolls that didn't move the band). */
export function deriveChartPins(events: readonly TimelineEvent[], snapshot: Snapshot): ChartPin[] {
  const name = (addr: Address) => snapshot.labels.get(addr) ?? shortAddress(addr)
  const pins: ChartPin[] = []
  for (const e of events) {
    if (e.kind === 'reverted' && e.error.name === 'BelowFloor') {
      pins.push({ at: e.at, kind: 'veto', label: 'Veto', detail: `${name(e.account)} blocked by floor` })
    } else if (e.kind === 'rolled' && e.deadline > 0) {
      pins.push({ at: e.at, kind: 'roll', label: 'Roll', detail: 'TWAP range shifted' })
    } else if (e.kind === 'recentered') {
      pins.push({ at: e.at, kind: 'recenter', label: 'Recenter', detail: `${name(e.holder)} recentered` })
    } else if (e.kind === 'handedOff') {
      pins.push({ at: e.at, kind: 'handoff', label: 'Handoff', detail: `${name(e.from)} → ${name(e.to)}` })
    } else if (e.kind === 'exitRequested') {
      pins.push({ at: e.at, kind: 'exit', label: 'Exit', detail: `${name(e.holder)} requested exit` })
    }
  }
  return pins
}
