import type { Action, ActionResult, Actor, Snapshot } from '../client/types'
import type { Address, Pool, Position, Seconds } from '../domain/types'
import { HookSim, tickAt } from './sim'
import { ACTORS, DEMO_START, POOLS, REWARD_TOKEN, SCRIPT, seedPools, type ScriptStep } from './script'

/** A call made from the UI during a demo, replayed at the demo time it was made. */
export interface UserStep {
  at: Seconds
  actor: Address
  action: Action
}

export interface Replay {
  sim: HookSim
  /** Results of the user steps, by index into the `user` array passed in. */
  userResults: (ActionResult | undefined)[]
  /** How many entries were applied. Equal counts mean the same state apart from `now`. */
  applied: number
}

/**
 * Builds the demo state at time `t` from nothing: every scripted step and every user step at or before `t`, in
 * time order, with scripted steps first on a tie. Deterministic, which is what makes scrubbing free of drift.
 */
export function replay(t: Seconds, user: readonly UserStep[] = [], script: readonly ScriptStep[] = SCRIPT): Replay {
  const sim = new HookSim()
  seedPools(sim)
  const entries = [
    ...script.map((step) => ({ at: step.at, step, user: -1 })),
    ...user.map((step, i) => ({ at: step.at, step, user: i })),
  ]
    .filter((e) => e.at <= t)
    .sort((x, y) => x.at - y.at || (x.user < 0 ? -1 : 0) - (y.user < 0 ? -1 : 0))
  const userResults: (ActionResult | undefined)[] = []
  for (const entry of entries) {
    sim.now = entry.at
    const action = typeof entry.step.action === 'function' ? entry.step.action(sim) : entry.step.action
    const result = sim.run(entry.step.actor, action)
    if (entry.user >= 0) userResults[entry.user] = result
  }
  sim.now = t
  return { sim, userResults, applied: entries.length }
}

const ACTOR_LIST: Actor[] = Object.values(ACTORS).map((a) => ({ ...a }))
const LABELS = new Map<Address, string>(ACTOR_LIST.map((a) => [a.address, a.label]))

const HISTORY_STEP = 1800
const HISTORY_FROM = DEMO_START - 2 * 86400

function history(sim: HookSim, poolId: `0x${string}`): [number, number][] {
  const path = sim.paths.get(poolId)!
  const out: [number, number][] = []
  for (let t = HISTORY_FROM; t < sim.now; t += HISTORY_STEP) out.push([t, tickAt(path, t)])
  out.push([sim.now, tickAt(path, sim.now)])
  return out
}

export function snapshotOf(sim: HookSim): Snapshot {
  const pools = new Map<`0x${string}`, Pool>()
  for (const pool of Object.values(POOLS)) pools.set(pool.id, { ...pool, tick: sim.tick(pool.id) })
  const positions: Position[] = [...sim.positions.values()].map((p) => ({ ...p, range: { ...p.range } }))
  return {
    now: sim.now,
    pools,
    jobs: [...sim.jobs.values()].map((j) => ({
      ...j,
      range: { ...j.range },
      pendingRange: j.pendingRange && { ...j.pendingRange },
    })),
    timeline: [...sim.timeline],
    positions,
    credits: new Map(sim.credits),
    priceHistory: new Map(Object.values(POOLS).map((p) => [p.id, history(sim, p.id)])),
    standby: new Map([...sim.standby].map(([k, v]) => [k, [...v]])),
    rewardToken: REWARD_TOKEN,
    actors: ACTOR_LIST,
    labels: LABELS,
    loadError: null,
  }
}
