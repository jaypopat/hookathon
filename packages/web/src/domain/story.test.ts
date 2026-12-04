import { describe, expect, it } from 'vitest'
import { replay, snapshotOf } from '../demo/replay'
import { ACTORS, DEMO_END, MAIN_JOB_ID, S, T0 } from '../demo/script'
import {
  deriveChartPins,
  deriveCoverageSpans,
  deriveDailyCoverage,
  deriveRangeSegments,
  deriveVaultLanes,
} from './story'

const DAY = 86400

describe('story derivations', () => {
  it('produces stepped bound ranges before and after the day-1 roll', () => {
    const sim = replay(S + 3 * DAY).sim
    const snapshot = snapshotOf(sim)
    const job = snapshot.jobs.find((j) => j.id === MAIN_JOB_ID)!
    const events = snapshot.timeline.filter((e) => e.jobId === MAIN_JOB_ID)

    const segments = deriveRangeSegments(job, events, T0, snapshot.now)
    const bound = segments.filter((s) => s.kind === 'bound')
    const pending = segments.filter((s) => s.kind === 'pending')

    expect(bound).toHaveLength(2)
    expect(bound[1].range.lower).toBeGreaterThan(bound[0].range.lower)
    expect(pending).toHaveLength(1)
    expect(pending[0].range).toEqual(bound[1].range)
  })

  it('shows zero-gap coverage across the day-3 handoff from Vault A to Vault C', () => {
    const sim = replay(S + 3 * DAY).sim
    const snapshot = snapshotOf(sim)
    const job = snapshot.jobs.find((j) => j.id === MAIN_JOB_ID)!
    const events = snapshot.timeline.filter((e) => e.jobId === MAIN_JOB_ID)

    const spans = deriveCoverageSpans(job, events, snapshot.now)
    expect(spans).toHaveLength(2)
    expect(spans[0]).toMatchObject({ holder: ACTORS.a.address, kind: 'covered' })
    expect(spans[1]).toMatchObject({ holder: null, kind: 'remaining' })
    expect(spans[0].to).toBe(spans[1].from)

    const endSim = replay(DEMO_END).sim
    const endSnap = snapshotOf(endSim)
    const endJob = endSnap.jobs.find((j) => j.id === MAIN_JOB_ID)!
    const endEvents = endSnap.timeline.filter((e) => e.jobId === MAIN_JOB_ID)
    const endSpans = deriveCoverageSpans(endJob, endEvents, endSnap.now)
    expect(endSpans.map((s) => [s.holder, s.kind])).toEqual([
      [ACTORS.a.address, 'covered'],
      [ACTORS.c.address, 'covered'],
    ])
    expect(endSpans[0].to).toBe(endSpans[1].from)
  })

  it('classifies Vault A released, Vault B short standby, and Vault C bound at day 3 handoff', () => {
    const sim = replay(S + 3 * DAY).sim
    const snapshot = snapshotOf(sim)
    const job = snapshot.jobs.find((j) => j.id === MAIN_JOB_ID)!
    const events = snapshot.timeline.filter((e) => e.jobId === MAIN_JOB_ID)

    const lanes = deriveVaultLanes(job, snapshot, events)
    expect(lanes.map((l) => [l.label, l.status, l.liquidity])).toEqual([
      ['Vault A', 'released', 150n],
      ['Vault B', 'standby-short', 99n],
      ['Vault C', 'bound', 100n],
    ])
    expect(lanes[0].lastVeto?.error.name).toBe('BelowFloor')
  })

  it('extracts clickable chart pins and skips no-op rolls', () => {
    const sim = replay(DEMO_END).sim
    const snapshot = snapshotOf(sim)
    const events = snapshot.timeline.filter((e) => e.jobId === MAIN_JOB_ID)
    const pins = deriveChartPins(events, snapshot)
    expect(pins.map((p) => p.kind)).toEqual(['veto', 'roll', 'recenter', 'exit', 'handoff', 'veto'])
  })

  it('buckets coverage into full 24-hour days, Vault A before the day-3 handoff and Vault C after', () => {
    const snap = snapshotOf(replay(DEMO_END).sim)
    const job = snap.jobs.find((j) => j.id === MAIN_JOB_ID)!
    const events = snap.timeline.filter((e) => e.jobId === MAIN_JOB_ID)
    const days = deriveDailyCoverage(job, deriveCoverageSpans(job, events, snap.now))

    expect(days).toHaveLength(Math.ceil((job.endsAt - job.startsAt) / DAY))
    for (const day of days) {
      const covered = [...day.hours.values()].reduce((sum, h) => sum + h, 0)
      expect(covered + day.paused).toBeCloseTo((Math.min(job.endsAt, job.startsAt + day.index * DAY + DAY) - (job.startsAt + day.index * DAY)) / 3600)
      expect(day.paused).toBe(0)
    }
    expect(days.map((d) => [...d.hours.keys()])).toEqual([
      [ACTORS.a.address],
      [ACTORS.a.address],
      [ACTORS.a.address],
      ...days.slice(3).map(() => [ACTORS.c.address]),
    ])
  })
})
