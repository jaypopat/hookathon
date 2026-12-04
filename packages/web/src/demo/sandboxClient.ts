import type { Action, ActionResult, DepthHandoffClient, Snapshot } from '../client/types'
import { isLive, isRollDue, positionKey, requiredRange, rollState, saltFromNumber } from '../domain/job'
import type { Address, Job, Seconds } from '../domain/types'
import { replay, snapshotOf } from './replay'
import { ACTORS, S, SCRIPT } from './script'
import type { HookSim } from './sim'

/** Day 2 of the main job: Vault A holds it, B and C wait on standby with 100 L each. */
const SEED_AT: Seconds = S + 2 * 86400 + 4 * 3600 + 5 * 60
const SEED_SCRIPT = SCRIPT.filter((step) => step.at <= SEED_AT && step.at !== S + 15 * 60)

/** Sandbox seconds per real second: one day passes in 48 seconds. */
const SPEED = 1800
const TICK_MS = 250

const VAULTS = new Set<Address>([ACTORS.a, ACTORS.b, ACTORS.c, ACTORS.d].map((v) => v.address))

export interface SandboxClock {
  now: Seconds
  playing: boolean
}

/**
 * The hook running live in the browser. Time moves on its own, and two bots stand in for the parts that run
 * off-chain: Reactive rolls ranges and fills exits, and the holding vault re-centers after a roll.
 */
export class SandboxClient implements DepthHandoffClient {
  readonly kind = 'demo'
  readonly seededAt = SEED_AT
  private readonly listeners = new Set<() => void>()
  private sim!: HookSim
  private snapshot!: Snapshot
  private clock!: SandboxClock
  private timer: ReturnType<typeof setInterval> | null = null
  private nextSalt = 100

  constructor() {
    this.load()
  }

  getSnapshot = (): Snapshot => this.snapshot
  getClock = (): SandboxClock => this.clock

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private load() {
    this.sim = replay(SEED_AT, [], SEED_SCRIPT).sim
    this.clock = { now: SEED_AT, playing: this.timer !== null }
    this.publish()
  }

  private publish() {
    this.snapshot = snapshotOf(this.sim)
    this.clock = { ...this.clock, now: this.sim.now }
    for (const listener of this.listeners) listener()
  }

  /** Moves time forward and lets the bots react, in steps short enough that none of them miss a deadline. */
  advance = (seconds: Seconds) => {
    const end = this.sim.now + seconds
    while (this.sim.now < end) {
      this.sim.now = Math.min(end, this.sim.now + 15 * 60)
      this.runBots()
    }
    this.publish()
  }

  play = () => {
    if (this.timer !== null) return
    this.timer = setInterval(() => this.advance((SPEED * TICK_MS) / 1000), TICK_MS)
    this.clock = { ...this.clock, playing: true }
    this.publish()
  }

  pause = () => {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
    this.clock = { ...this.clock, playing: false }
    this.publish()
  }

  toggle = () => (this.timer === null ? this.play() : this.pause())

  reset = () => {
    this.nextSalt = 100
    this.load()
  }

  async send(actor: Address, action: Action): Promise<ActionResult> {
    const result = this.sim.run(actor, action)
    this.runBots()
    this.publish()
    return result
  }

  dispose() {
    this.pause()
    this.listeners.clear()
  }

  private runBots() {
    for (const job of this.sim.jobs.values()) {
      if (!isLive(job, this.sim.now)) continue
      if (isRollDue(job, this.sim.now)) this.sim.run(ACTORS.reactive.address, { type: 'roll', jobId: job.id })
      if (job.exitRequested && this.hasQualifyingStandby(job)) {
        this.sim.run(ACTORS.reactive.address, { type: 'fillExit', jobId: job.id })
      }
      if (job.holder && VAULTS.has(job.holder) && rollState(job, this.sim.now) === 'grace') this.recenter(job)
    }
  }

  private hasQualifyingStandby(job: Job) {
    const range = requiredRange(job)
    return (this.sim.standby.get(job.id) ?? []).some(
      (entry) => this.sim.liquidityOf(job.poolId, positionKey(entry.vault, range, entry.salt)) >= job.floorL,
    )
  }

  /** What a vault's strategy does after a roll: open the same depth in the new range, then move the binding. */
  private recenter(job: Job) {
    const holder = job.holder!
    const pending = requiredRange(job)
    const bound = this.sim.liquidityOf(job.poolId, positionKey(holder, job.range, job.boundSalt!))
    const salt = saltFromNumber(this.nextSalt++)
    const opened = this.sim.run(holder, {
      type: 'deposit',
      poolId: job.poolId,
      range: pending,
      liquidity: bound > job.floorL ? bound : job.floorL,
      salt,
    })
    if (opened.ok) this.sim.run(holder, { type: 'recenter', jobId: job.id, salt })
  }
}
