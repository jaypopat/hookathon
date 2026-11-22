import { getAddress, keccak256, slice, toHex } from 'viem'
import type { Action } from '../client/types'
import { SECONDS } from '../domain/format'
import { centeredOn, saltFromNumber } from '../domain/job'
import type { Address, Hex, Pool, Seconds } from '../domain/types'
import type { HookSim, PricePath } from './sim'

const { MINUTE, HOUR, DAY } = SECONDS

function demoAddress(label: string): Address {
  return getAddress(slice(keccak256(toHex(label)), 12))
}

function demoPoolId(label: string): Hex {
  return keccak256(toHex(`pool:${label}`))
}

export const ACTORS = {
  lumen: { address: demoAddress('Lumen treasury'), label: 'Lumen treasury', role: 'issuer' },
  kestrel: { address: demoAddress('Kestrel DAO'), label: 'Kestrel DAO', role: 'issuer' },
  orbit: { address: demoAddress('Orbit Foundation'), label: 'Orbit Foundation', role: 'issuer' },
  a: { address: demoAddress('Vault A'), label: 'Vault A', role: 'vault' },
  b: { address: demoAddress('Vault B'), label: 'Vault B', role: 'vault' },
  c: { address: demoAddress('Vault C'), label: 'Vault C', role: 'vault' },
  d: { address: demoAddress('Vault D'), label: 'Vault D', role: 'vault' },
  reactive: { address: demoAddress('Reactive callback'), label: 'Reactive', role: 'keeper' },
} as const

export const REWARD_TOKEN = { symbol: 'USDC', decimals: 6 }
const usdc = (n: number) => BigInt(n) * 10n ** 6n

/** 2026-12-01 14:00 UTC. Demo time is shown relative to this. */
export const T0: Seconds = Date.UTC(2026, 11, 1, 14) / 1000
/** The main job's term starts here. */
export const S: Seconds = T0 + 20 * MINUTE

const token = (symbol: string, decimals: number) => ({ address: demoAddress(`token:${symbol}`), symbol, decimals })
const USDC = token('USDC', 6)

/** Every LUMEN tick below is this base plus an offset, so prices read near 1.25 USDC. */
const LUMEN_BASE = -276300

export const POOLS = {
  lumen: {
    id: demoPoolId('LUMEN/USDC'),
    token0: token('LUMEN', 18),
    token1: USDC,
    fee: 3000,
    tickSpacing: 60,
    hooks: demoAddress('DepthHandoffHook'),
    tick: LUMEN_BASE + 2220,
  },
  kestrel: {
    id: demoPoolId('KSTL/USDC'),
    token0: token('KSTL', 18),
    token1: USDC,
    fee: 3000,
    tickSpacing: 60,
    hooks: demoAddress('DepthHandoffHook'),
    tick: -301080,
  },
  orbit: {
    id: demoPoolId('ORBIT/WETH'),
    token0: token('ORBIT', 18),
    token1: token('WETH', 18),
    fee: 10000,
    tickSpacing: 200,
    hooks: demoAddress('DepthHandoffHook'),
    tick: -77800,
  },
} satisfies Record<string, Pool>

/** A small symmetric zigzag around `tick` so the price looks alive without moving its mean. */
function hold(from: Seconds, to: Seconds, tick: number, step = 3 * HOUR, amplitude = 9): [Seconds, number][] {
  const points: [Seconds, number][] = []
  for (let t = from, i = 0; t < to; t += step, i++) points.push([t, tick + (i % 2 === 0 ? 0 : i % 4 === 1 ? amplitude : -amplitude)])
  return points
}

/**
 * LUMEN holds near offset 2220, rallies about 460 ticks early on day 0 and settles near 2680. The day-1 mean
 * lands the roll on a range centered at 2640, and every later mean stays in that same 60-tick bucket, so the
 * later rolls leave the range unchanged and B's and C's standby positions keep qualifying.
 */
const LUMEN_PATH: PricePath = [
  [T0 - 15 * DAY, LUMEN_BASE + 2160],
  ...hold(T0 - 2 * DAY, S + 1 * HOUR, LUMEN_BASE + 2220),
  [S + 1 * HOUR, LUMEN_BASE + 2220],
  [S + 1.4 * HOUR, LUMEN_BASE + 2240],
  [S + 2.4 * HOUR, LUMEN_BASE + 2740],
  [S + 7.2 * HOUR, LUMEN_BASE + 2680],
  ...hold(S + 9 * HOUR, S + 10 * DAY, LUMEN_BASE + 2680),
]

const KESTREL_PATH: PricePath = hold(T0 - 2 * DAY, T0 + 12 * DAY, -301080, 4 * HOUR, 14)
const ORBIT_PATH: PricePath = hold(T0 - 15 * DAY, T0 + 12 * DAY, -77800, 5 * HOUR, 40)

export interface ScriptStep {
  at: Seconds
  actor: Address
  /** A function when the action depends on state, such as the range a roll chose. */
  action: Action | ((sim: HookSim) => Action)
  /** Narration for the demo bar. Steps with a caption are the beats that step and auto-pause stop at. */
  caption?: string
}

const MAIN_JOB = 3n
const salt = saltFromNumber

const mainRange = (sim: HookSim) => sim.jobs.get(MAIN_JOB)!.range
const pendingRange = (sim: HookSim) => {
  const p = sim.jobs.get(MAIN_JOB)!.pendingRange!
  return { lower: p.lower, upper: p.upper }
}

function background(): ScriptStep[] {
  const { orbit, lumen, kestrel, d } = ACTORS
  return [
    {
      at: T0 - 14 * DAY,
      actor: orbit.address,
      action: {
        type: 'postJob',
        poolId: POOLS.orbit.id,
        floorL: 400n,
        width: 2400,
        epochLength: 0,
        graceWindow: 0,
        maxShiftTicks: 0,
        term: 7 * DAY,
        budget: usdc(3500),
      },
    },
    {
      at: T0 - 14 * DAY + HOUR,
      actor: d.address,
      action: (sim) => ({ type: 'deposit', poolId: POOLS.orbit.id, range: sim.jobs.get(1n)!.range, liquidity: 420n, salt: salt(1) }),
    },
    { at: T0 - 14 * DAY + 2 * HOUR, actor: d.address, action: { type: 'accept', jobId: 1n, salt: salt(1) } },
    { at: T0 - 6 * DAY, actor: d.address, action: { type: 'claim', jobId: 1n } },
    {
      at: T0 - 3 * DAY,
      actor: lumen.address,
      action: {
        type: 'postJob',
        poolId: POOLS.lumen.id,
        floorL: 100n,
        width: 600,
        epochLength: 0,
        graceWindow: 0,
        maxShiftTicks: 0,
        term: 9 * DAY,
        budget: usdc(9000),
      },
    },
    { at: T0 - 2 * DAY, actor: lumen.address, action: { type: 'cancelPending', jobId: 2n } },
    {
      at: T0 + 3 * HOUR,
      actor: kestrel.address,
      action: {
        type: 'postJob',
        poolId: POOLS.kestrel.id,
        floorL: 250n,
        width: 1800,
        epochLength: 12 * HOUR,
        graceWindow: 2 * HOUR,
        maxShiftTicks: 900,
        term: 14 * DAY,
        budget: usdc(12000),
      },
    },
  ]
}

/** SPEC §12 with §15.10 timing. The main job is job 3. */
function mainStory(): ScriptStep[] {
  const { lumen, a, b, c, reactive } = ACTORS
  const pool = POOLS.lumen.id
  const steps: ScriptStep[] = [
    {
      at: T0,
      actor: lumen.address,
      action: {
        type: 'postJob',
        poolId: pool,
        floorL: 100n,
        width: 1200,
        epochLength: DAY,
        graceWindow: 4 * HOUR,
        maxShiftTicks: 600,
        term: 9 * DAY,
        budget: usdc(9000),
      },
      caption: 'Lumen posts a 9-day job: a 100 L floor, ±600 ticks around the price, re-centered daily, for 9,000 USDC.',
    },
    {
      at: T0 + 10 * MINUTE,
      actor: a.address,
      action: (sim) => ({ type: 'deposit', poolId: pool, range: mainRange(sim), liquidity: 150n, salt: salt(1) }),
    },
    {
      at: S,
      actor: a.address,
      action: { type: 'accept', jobId: MAIN_JOB, salt: salt(1) },
      caption: 'Vault A accepts with 150 L. The term clock starts and the hook now guards the position.',
    },
    {
      at: S + 15 * MINUTE,
      actor: a.address,
      action: (sim) => ({ type: 'withdraw', poolId: pool, range: mainRange(sim), liquidity: 150n, salt: salt(1) }),
      caption: "A calls its own plain withdraw for all 150 L. PoolManager runs the hook, and it reverts with BelowFloor.",
    },
    {
      at: S + DAY + 30,
      actor: reactive.address,
      action: { type: 'roll', jobId: MAIN_JOB },
      caption: 'Day 1. The price has rallied. Reactive rolls the job, and the new range centers on the time-weighted price.',
    },
    {
      at: S + DAY + 40 * MINUTE,
      actor: a.address,
      action: (sim) => ({ type: 'deposit', poolId: pool, range: pendingRange(sim), liquidity: 150n, salt: salt(2) }),
    },
    {
      at: S + DAY + 45 * MINUTE,
      actor: a.address,
      action: { type: 'recenter', jobId: MAIN_JOB, salt: salt(2) },
      caption: 'A re-centers inside the 4-hour grace window. The old position stayed bound until this moment, so coverage never gapped.',
    },
    {
      at: S + DAY + HOUR,
      actor: a.address,
      action: { type: 'withdraw', poolId: pool, range: centeredOn(POOLS.lumen.tick, 1200, 60), liquidity: 150n, salt: salt(1) },
    },
    {
      at: S + DAY + 6 * HOUR,
      actor: b.address,
      action: (sim) => ({ type: 'deposit', poolId: pool, range: mainRange(sim), liquidity: 100n, salt: salt(1) }),
    },
    {
      at: S + DAY + 6 * HOUR + 5 * MINUTE,
      actor: b.address,
      action: { type: 'registerStandby', jobId: MAIN_JOB, salt: salt(1) },
      caption: 'Vault B opens 100 L in the new range and registers as standby.',
    },
    {
      at: S + 2 * DAY + 4 * HOUR,
      actor: c.address,
      action: (sim) => ({ type: 'deposit', poolId: pool, range: mainRange(sim), liquidity: 100n, salt: salt(1) }),
    },
    {
      at: S + 2 * DAY + 4 * HOUR + 5 * MINUTE,
      actor: c.address,
      action: { type: 'registerStandby', jobId: MAIN_JOB, salt: salt(1) },
      caption: 'Vault C does the same, second in line.',
    },
    {
      at: S + 2 * DAY + 14 * HOUR,
      actor: b.address,
      action: (sim) => ({ type: 'withdraw', poolId: pool, range: mainRange(sim), liquidity: 1n, salt: salt(1) }),
      caption: 'B pulls 1 L for another strategy. Its standby position now holds 99 L.',
    },
    {
      at: S + 3 * DAY - 5 * MINUTE,
      actor: a.address,
      action: { type: 'requestExit', jobId: MAIN_JOB },
      caption: 'Day 3. A needs its tokens back for a redemption and requests an exit. The floor still applies.',
    },
    {
      at: S + 3 * DAY,
      actor: reactive.address,
      action: { type: 'fillExit', jobId: MAIN_JOB },
      caption: 'Reactive fills the exit. B is skipped at 99 L, and C takes the job with 100 L. No tokens move.',
    },
    {
      at: S + 3 * DAY + 10 * MINUTE,
      actor: a.address,
      action: (sim) => ({ type: 'withdraw', poolId: pool, range: mainRange(sim), liquidity: 150n, salt: salt(2) }),
      caption: 'A is released and withdraws everything.',
    },
    {
      at: S + 3 * DAY + 20 * MINUTE,
      actor: c.address,
      action: (sim) => ({ type: 'withdraw', poolId: pool, range: mainRange(sim), liquidity: 1n, salt: salt(1) }),
      caption: "C tries to withdraw a single unit. It reverts: the floor moved with the job.",
    },
    {
      at: S + 9 * DAY + 10 * MINUTE,
      actor: a.address,
      action: { type: 'claim', jobId: MAIN_JOB },
      caption: 'The term is over. A claims 3,000 USDC for its three days.',
    },
    {
      at: S + 9 * DAY + 15 * MINUTE,
      actor: c.address,
      action: { type: 'claim', jobId: MAIN_JOB },
      caption: 'C claims 6,000 USDC for the other six. Together exactly 9,000.',
    },
  ]
  for (let day = 2; day <= 8; day++) {
    steps.push({ at: S + day * DAY + 30, actor: reactive.address, action: { type: 'roll', jobId: MAIN_JOB } })
  }
  return steps
}

export const DEMO_START: Seconds = T0 - 30 * MINUTE
export const DEMO_END: Seconds = S + 9 * DAY + 45 * MINUTE

/** Every scripted step, sorted by time. Stable for steps at the same time. */
export const SCRIPT: readonly ScriptStep[] = [...background(), ...mainStory()].sort((x, y) => x.at - y.at)

export function seedPools(sim: HookSim) {
  sim.addPool(POOLS.lumen, LUMEN_PATH)
  sim.addPool(POOLS.kestrel, KESTREL_PATH)
  sim.addPool(POOLS.orbit, ORBIT_PATH)
}

export const MAIN_JOB_ID = MAIN_JOB
