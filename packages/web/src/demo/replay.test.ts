import { describe, expect, it } from 'vitest'
import { phaseAt } from '../domain/job'
import { earned, paySplit } from '../domain/pay'
import type { EventOf, TimelineEvent } from '../domain/types'
import { replay } from './replay'
import { ACTORS, DEMO_END, MAIN_JOB_ID, S } from './script'

const DAY = 86400
const usdc = (n: number) => BigInt(n) * 10n ** 6n
const BASE = -276300
const { a, b, c } = ACTORS

const mainEvents = (timeline: readonly TimelineEvent[]) => timeline.filter((e) => e.jobId === MAIN_JOB_ID)
const ofKind = <K extends TimelineEvent['kind']>(timeline: readonly TimelineEvent[], kind: K) =>
  timeline.filter((e): e is EventOf<K> => e.kind === kind)

describe('demo replay', () => {
  const end = replay(DEMO_END).sim
  const main = mainEvents(end.timeline)

  it('pays A 3,000 and C 6,000, exactly 9,000 in total', () => {
    const claims = ofKind(main, 'claimed')
    expect(claims.map((e) => [e.account, e.amount])).toEqual([
      [a.address, usdc(3000)],
      [c.address, usdc(6000)],
    ])
    expect(claims.reduce((sum, e) => sum + e.amount, 0n)).toBe(usdc(9000))
  })

  it('agrees with the pay split the views compute from the timeline', () => {
    const job = end.jobs.get(MAIN_JOB_ID)!
    const split = paySplit(job, main, end.now)
    expect(split.shares.map((s) => [s.account, earned(s), s.claimed])).toEqual([
      [a.address, usdc(3000), usdc(3000)],
      [c.address, usdc(6000), usdc(6000)],
    ])
  })

  it("vetoes A's full withdrawal and C's 1-unit withdrawal with BelowFloor", () => {
    const reverts = ofKind(main, 'reverted')
    expect(reverts.map((e) => [e.account, e.error])).toEqual([
      [a.address, { name: 'BelowFloor', jobId: MAIN_JOB_ID, currentL: 150n, floorL: 100n }],
      [c.address, { name: 'BelowFloor', jobId: MAIN_JOB_ID, currentL: 100n, floorL: 100n }],
    ])
  })

  it('moves the range once on day 1 and leaves it unchanged on every later roll', () => {
    const rolls = ofKind(main, 'rolled')
    expect(rolls).toHaveLength(8)
    expect(rolls[0].range).toEqual({ lower: BASE + 2040, upper: BASE + 3240 })
    expect(rolls[0].deadline).toBe(rolls[0].at + 4 * 3600)
    expect(rolls.slice(1).every((r) => r.deadline === 0 && r.range.lower === BASE + 2040)).toBe(true)
    const recenter = ofKind(main, 'recentered')
    expect(recenter).toHaveLength(1)
    expect(recenter[0].at).toBeLessThan(rolls[0].deadline)
  })

  it('registers B and C after the day-1 roll, skips B at 99 L and hands off to C on day 3', () => {
    const roll = ofKind(main, 'rolled')[0]
    const registered = ofKind(main, 'standbyRegistered')
    expect(registered.map((e) => e.vault)).toEqual([b.address, c.address])
    expect(registered.every((e) => e.at > roll.at && e.at < S + 3 * DAY)).toBe(true)
    expect(ofKind(main, 'standbySkipped').map((e) => [e.vault, e.liquidity])).toEqual([[b.address, 99n]])
    const handoff = ofKind(main, 'handedOff')
    expect(handoff.map((e) => [e.from, e.to, e.at])).toEqual([[a.address, c.address, S + 3 * DAY]])
  })

  it('shows open, active, expired and canceled jobs on the board', () => {
    const mid = replay(S + 2 * DAY).sim
    const phases = [...mid.jobs.values()].map((j) => phaseAt(j, mid.now))
    expect(phases).toEqual(['expired', 'canceled', 'active', 'open'])
    expect(phaseAt(end.jobs.get(MAIN_JOB_ID)!, end.now)).toBe('expired')
  })

  it('is deterministic', () => {
    const t = S + 3 * DAY + 15 * 60
    expect(replay(t).sim.timeline).toEqual(replay(t).sim.timeline)
  })
})
