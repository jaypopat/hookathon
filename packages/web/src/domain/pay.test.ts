import { describe, expect, it } from 'vitest'
import { formatAmount, formatDayClock, formatDuration, parseAmount } from './format'
import { earned, paySplit, vested } from './pay'
import type { Address, Job, TimelineEvent } from './types'

const DAY = 86400
const usdc = (n: number) => BigInt(n) * 10n ** 6n
const ISSUER = '0x00000000000000000000000000000000000000aa' as Address
const A = '0x000000000000000000000000000000000000000a' as Address
const C = '0x000000000000000000000000000000000000000c' as Address
const KEY = `0x${'1'.repeat(64)}` as const

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 1n,
    issuer: ISSUER,
    poolId: KEY,
    floorL: 100n,
    width: 1200,
    epochLength: DAY,
    graceWindow: 4 * 3600,
    maxShiftTicks: 600,
    term: 9 * DAY,
    budget: usdc(9000),
    status: 'active',
    startsAt: 1000,
    endsAt: 1000 + 9 * DAY,
    lastRollAt: 1000,
    range: { lower: 0, upper: 1200 },
    pendingRange: null,
    holder: C,
    boundPosition: KEY,
    boundSalt: KEY,
    exitRequested: false,
    accountedVested: 0n,
    ...overrides,
  }
}

const accepted = (at: number): TimelineEvent => ({
  kind: 'accepted',
  jobId: 1n,
  at,
  holder: A,
  position: KEY,
  salt: KEY,
  startsAt: at,
  endsAt: at + 9 * DAY,
  nextRollAt: at + DAY,
})

describe('vested', () => {
  it('is linear, floored, and exactly the budget at the end of the term', () => {
    expect(vested(10n, 1, 3)).toBe(3n)
    expect(vested(usdc(9000), 3 * DAY, 9 * DAY)).toBe(usdc(3000))
    expect(vested(usdc(9000), 9 * DAY, 9 * DAY)).toBe(usdc(9000))
    expect(vested(usdc(9000), 20 * DAY, 9 * DAY)).toBe(usdc(9000))
    expect(vested(usdc(9000), 0, 9 * DAY)).toBe(0n)
  })
})

describe('paySplit', () => {
  const handoff: TimelineEvent[] = [
    accepted(1000),
    { kind: 'exitRequested', jobId: 1n, at: 1000 + 3 * DAY - 300, holder: A },
    { kind: 'handedOff', jobId: 1n, at: 1000 + 3 * DAY, from: A, to: C, oldPosition: KEY, newPosition: KEY },
  ]

  it('splits 3,000 and 6,000 across a day-3 handoff and totals exactly 9,000', () => {
    const split = paySplit(job(), handoff, 1000 + 10 * DAY)
    const byAccount = new Map(split.shares.map((s) => [s.account, earned(s)]))
    expect(byAccount.get(A)).toBe(usdc(3000))
    expect(byAccount.get(C)).toBe(usdc(6000))
    expect(split.shares.reduce((sum, s) => sum + earned(s), 0n)).toBe(usdc(9000))
    expect(split.unvested).toBe(0n)
    expect(split.shares.find((s) => s.account === A)?.stints).toEqual([{ from: 1000, to: 1000 + 3 * DAY }])
  })

  it('shows the current holder accruing mid-term and the rest unvested', () => {
    const split = paySplit(job(), handoff, 1000 + 4 * DAY)
    const c = split.shares.find((s) => s.account === C)!
    expect(c.credited).toBe(0n)
    expect(c.accruing).toBe(usdc(1000))
    expect(split.unvested).toBe(usdc(5000))
  })

  it('pays the issuer from a missed deadline until the holder recenters', () => {
    const deadline = 1000 + DAY + 4 * 3600
    const timeline: TimelineEvent[] = [
      accepted(1000),
      { kind: 'rolled', jobId: 1n, at: 1000 + DAY, range: { lower: 60, upper: 1260 }, deadline, nextRollAt: 1000 + 2 * DAY },
      { kind: 'rollMissed', jobId: 1n, at: deadline + 2 * 3600, holder: A, deadline },
      { kind: 'recentered', jobId: 1n, at: deadline + 8 * 3600, holder: A, oldPosition: KEY, newPosition: KEY, range: { lower: 60, upper: 1260 } },
    ]
    const split = paySplit(job({ holder: A }), timeline, 1000 + 9 * DAY)
    const issuer = split.shares.find((s) => s.account === ISSUER)!
    expect(issuer.role).toBe('issuer')
    const elapsed = deadline - 1000
    expect(earned(issuer)).toBe(vested(usdc(9000), elapsed + 8 * 3600, 9 * DAY) - vested(usdc(9000), elapsed, 9 * DAY))
    expect(split.shares.reduce((sum, s) => sum + earned(s), 0n)).toBe(usdc(9000))
  })

  it('counts claims without changing what was earned', () => {
    const timeline = [...handoff, { kind: 'claimed', jobId: 1n, at: 1000 + 9 * DAY + 60, account: A, amount: usdc(3000) } as TimelineEvent]
    const a = paySplit(job(), timeline, 1000 + 10 * DAY).shares.find((s) => s.account === A)!
    expect(a.claimed).toBe(usdc(3000))
    expect(earned(a)).toBe(usdc(3000))
  })
})

describe('pay display', () => {
  it('formats reward amounts with grouping and trimmed decimals', () => {
    expect(formatAmount(usdc(9000), 6)).toBe('9,000')
    expect(formatAmount(usdc(3000) + 500_000n, 6)).toBe('3,000.5')
    expect(formatAmount(1_234_567_891n, 6)).toBe('1,234.56')
    expect(formatAmount(10_000n, 6)).toBe('0.01')
    expect(formatAmount(0n, 6)).toBe('0')
  })

  it('parses what it formats', () => {
    expect(parseAmount('9,000', 6)).toBe(usdc(9000))
    expect(parseAmount('0.5', 6)).toBe(500_000n)
    expect(parseAmount('1.1234567', 6)).toBeNull()
    expect(parseAmount('abc', 6)).toBeNull()
  })

  it('formats durations and the day clock', () => {
    expect(formatDuration(9 * DAY)).toBe('9d')
    expect(formatDuration(DAY + 4 * 3600)).toBe('1d 4h')
    expect(formatDuration(4 * 3600 + 20 * 60)).toBe('4h 20m')
    expect(formatDuration(-5)).toBe('now')
    expect(formatDayClock(1000 + 3 * DAY + 20 * 60, 1000)).toBe('Day 3, 00:20')
  })
})
