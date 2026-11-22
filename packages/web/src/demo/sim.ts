import type { Action, ActionResult } from '../client/types'
import { Revert } from '../domain/errors'
import { centeredOn, isLive, isTakeoverOpen, positionKey, rangeCenter, requiredRange, sameRange } from '../domain/job'
import { vestedAt } from '../domain/pay'
import type { Address, Hex, Job, Pool, Position, Range, Seconds, StandbyEntry, TimelineEvent } from '../domain/types'

/** Piecewise-linear tick path, as [time, tick] keyframes sorted by time. */
export type PricePath = readonly (readonly [Seconds, number])[]

export function tickAt(path: PricePath, t: Seconds): number {
  if (t <= path[0][0]) return path[0][1]
  for (let i = 1; i < path.length; i++) {
    const [t1, k1] = path[i]
    if (t <= t1) {
      const [t0, k0] = path[i - 1]
      return k0 + ((k1 - k0) * (t - t0)) / (t1 - t0)
    }
  }
  return path[path.length - 1][1]
}

/** Time-weighted mean tick over [from, to]. Exact for a piecewise-linear path. */
export function meanTick(path: PricePath, from: Seconds, to: Seconds): number {
  if (to <= from) return tickAt(path, from)
  const knots = [from, ...path.map(([t]) => t).filter((t) => t > from && t < to), to]
  let area = 0
  for (let i = 1; i < knots.length; i++) {
    area += ((tickAt(path, knots[i - 1]) + tickAt(path, knots[i])) / 2) * (knots[i] - knots[i - 1])
  }
  return area / (to - from)
}

const positionSlot = (poolId: Hex, key: Hex) => `${poolId}:${key}`

/**
 * An in-memory model of the hook, PoolManager positions and the reference vaults, following SPEC §6 and §15.
 * Calls throw `Revert` with the hook's error, the way the contract reverts. Only the demo uses it.
 */
export class HookSim {
  now: Seconds = 0
  readonly pools = new Map<Hex, Pool>()
  readonly paths = new Map<Hex, PricePath>()
  readonly jobs = new Map<bigint, Job>()
  readonly positions = new Map<string, Position>()
  readonly positionJob = new Map<string, bigint>()
  readonly credits = new Map<Address, bigint>()
  readonly standby = new Map<bigint, StandbyEntry[]>()
  readonly timeline: TimelineEvent[] = []
  /** Jobs whose holder missed a roll deadline and whose pay goes to the issuer. */
  private readonly paused = new Set<bigint>()
  private nextJobId = 1n

  addPool(pool: Pool, path: PricePath) {
    this.pools.set(pool.id, pool)
    this.paths.set(pool.id, path)
  }

  tick(poolId: Hex): number {
    return Math.round(tickAt(this.paths.get(poolId)!, this.now))
  }

  /** Runs `action` as `actor`. A revert is recorded on the timeline and returned, never thrown. */
  run(actor: Address, action: Action): ActionResult {
    try {
      this.dispatch(actor, action)
      return { ok: true }
    } catch (e) {
      if (!(e instanceof Revert)) throw e
      this.timeline.push({
        kind: 'reverted',
        jobId: this.jobOf(actor, action),
        at: this.now,
        account: actor,
        call: action.type,
        error: e.error,
      })
      return { ok: false, error: e.error }
    }
  }

  private dispatch(actor: Address, a: Action) {
    switch (a.type) {
      case 'postJob':
        return this.postJob(actor, a)
      case 'cancelPending':
        return this.cancelPending(actor, a.jobId)
      case 'deposit':
        return this.deposit(actor, a.poolId, a.range, a.liquidity, a.salt)
      case 'withdraw':
        return this.withdraw(actor, a.poolId, a.range, a.liquidity, a.salt)
      case 'accept':
        return this.accept(actor, a.jobId, a.salt)
      case 'recenter':
        return this.recenter(actor, a.jobId, a.salt)
      case 'requestExit':
        return this.requestExit(actor, a.jobId)
      case 'takeOver':
        return this.takeOver(actor, a.jobId, a.salt)
      case 'registerStandby':
        return this.registerStandby(actor, a.jobId, a.salt)
      case 'removeStandby':
        return this.removeStandby(actor, a.jobId)
      case 'claim':
        return this.claim(actor, a.jobId)
      case 'roll':
        return this.roll(a.jobId)
      case 'fillExit':
        return this.fillExit(a.jobId)
    }
  }

  private jobOf(actor: Address, a: Action): bigint {
    if ('jobId' in a) return a.jobId
    if (a.type === 'withdraw' || a.type === 'deposit') {
      const key = positionKey(actor, a.range, a.salt)
      return this.positionJob.get(positionSlot(a.poolId, key)) ?? this.standbyJobOf(actor, a.poolId, a.range) ?? 0n
    }
    return 0n
  }

  private standbyJobOf(vault: Address, poolId: Hex, range: Range): bigint | undefined {
    for (const [jobId, entries] of this.standby) {
      const job = this.jobs.get(jobId)!
      if (job.poolId === poolId && sameRange(requiredRange(job), range) && entries.some((e) => e.vault === vault)) {
        return jobId
      }
    }
    return undefined
  }

  private job(jobId: bigint): Job {
    const job = this.jobs.get(jobId)
    if (!job) throw new Revert({ name: 'NotActive' })
    return job
  }

  private liveJob(jobId: bigint): Job {
    const job = this.job(jobId)
    if (!isLive(job, this.now)) throw new Revert({ name: 'NotActive' })
    return job
  }

  private emit(event: TimelineEvent) {
    this.timeline.push(event)
  }

  liquidityOf(poolId: Hex, key: Hex): bigint {
    return this.positions.get(positionSlot(poolId, key))?.liquidity ?? 0n
  }

  private isBound(poolId: Hex, key: Hex): boolean {
    const jobId = this.positionJob.get(positionSlot(poolId, key))
    return jobId !== undefined && isLive(this.jobs.get(jobId)!, this.now)
  }

  private postJob(issuer: Address, p: Extract<Action, { type: 'postJob' }>) {
    const pool = this.pools.get(p.poolId)
    if (!pool) throw new Revert({ name: 'BadParams' })
    const s = pool.tickSpacing
    const rolling = p.epochLength > 0
    if (p.width <= 0 || p.width % s !== 0) throw new Revert({ name: 'BadParams' })
    if (p.floorL <= 0n || p.term <= 0 || p.budget <= 0n) throw new Revert({ name: 'BadParams' })
    if (rolling && (p.graceWindow >= p.epochLength || p.maxShiftTicks <= 0 || p.maxShiftTicks % s !== 0)) {
      throw new Revert({ name: 'BadParams' })
    }
    const range = centeredOn(this.tick(p.poolId), p.width, s)
    const id = this.nextJobId++
    this.jobs.set(id, {
      id,
      issuer,
      poolId: p.poolId,
      floorL: p.floorL,
      width: p.width,
      epochLength: p.epochLength,
      graceWindow: rolling ? p.graceWindow : 0,
      maxShiftTicks: rolling ? p.maxShiftTicks : 0,
      term: p.term,
      budget: p.budget,
      status: 'pending',
      startsAt: 0,
      endsAt: 0,
      lastRollAt: 0,
      range,
      pendingRange: null,
      holder: null,
      boundPosition: null,
      boundSalt: null,
      exitRequested: false,
      accountedVested: 0n,
    })
    this.emit({ kind: 'posted', jobId: id, at: this.now, issuer, range, floorL: p.floorL, term: p.term, budget: p.budget })
  }

  private cancelPending(caller: Address, jobId: bigint) {
    const job = this.job(jobId)
    if (caller !== job.issuer) throw new Revert({ name: 'NotIssuer' })
    if (job.status !== 'pending') throw new Revert({ name: 'NotPending' })
    job.status = 'canceled'
    this.emit({ kind: 'canceled', jobId, at: this.now, refund: job.budget })
  }

  private deposit(owner: Address, poolId: Hex, range: Range, liquidity: bigint, salt: Hex) {
    const key = positionKey(owner, range, salt)
    const slot = positionSlot(poolId, key)
    const existing = this.positions.get(slot)
    if (existing) existing.liquidity += liquidity
    else this.positions.set(slot, { key, owner, poolId, range, salt, liquidity })
  }

  /** The reference vault's plain withdraw. Only `beforeRemoveLiquidity` can stop it. */
  private withdraw(owner: Address, poolId: Hex, range: Range, liquidity: bigint, salt: Hex) {
    const key = positionKey(owner, range, salt)
    const slot = positionSlot(poolId, key)
    const position = this.positions.get(slot)
    const current = position?.liquidity ?? 0n
    const jobId = this.positionJob.get(slot)
    if (jobId !== undefined && liquidity > 0n) {
      const job = this.jobs.get(jobId)!
      if (isLive(job, this.now) && current - liquidity < job.floorL) {
        throw new Revert({ name: 'BelowFloor', jobId, currentL: current, floorL: job.floorL })
      }
    }
    if (!position || liquidity > current) throw new Revert({ name: 'Unknown', message: 'Not enough liquidity in this position.' })
    position.liquidity -= liquidity
    this.emit({
      kind: 'withdrawn',
      jobId: jobId ?? this.standbyJobOf(owner, poolId, range) ?? 0n,
      at: this.now,
      account: owner,
      liquidity,
      range,
    })
  }

  /** Checks that `owner`'s position at `salt` in `range` is vacant and holds the floor, and returns its key. */
  private qualify(job: Job, owner: Address, range: Range, salt: Hex): Hex {
    const key = positionKey(owner, range, salt)
    if (this.isBound(job.poolId, key)) throw new Revert({ name: 'PositionAlreadyBound' })
    const liquidity = this.liquidityOf(job.poolId, key)
    if (liquidity < job.floorL) throw new Revert({ name: 'PositionTooSmall', liquidity, floorL: job.floorL })
    return key
  }

  private bind(job: Job, owner: Address, key: Hex, salt: Hex) {
    this.positionJob.set(positionSlot(job.poolId, key), job.id)
    job.holder = owner
    job.boundPosition = key
    job.boundSalt = salt
  }

  private release(job: Job, key: Hex) {
    this.positionJob.delete(positionSlot(job.poolId, key))
  }

  private payee(job: Job): Address {
    return this.paused.has(job.id) ? job.issuer : job.holder!
  }

  private checkpoint(job: Job) {
    const v = vestedAt(job, this.now)
    const payee = this.payee(job)
    this.credits.set(payee, (this.credits.get(payee) ?? 0n) + v - job.accountedVested)
    job.accountedVested = v
  }

  /** §15.6: at the first checkpoint after a missed deadline, credit the holder up to the deadline and pause. */
  private settleMissed(job: Job) {
    const pending = job.pendingRange
    if (!pending || pending.deadline >= job.endsAt || this.now <= pending.deadline || this.paused.has(job.id)) return
    const now = this.now
    this.now = pending.deadline
    this.checkpoint(job)
    this.now = now
    this.paused.add(job.id)
    this.checkpoint(job)
    this.emit({ kind: 'rollMissed', jobId: job.id, at: now, holder: job.holder!, deadline: pending.deadline })
  }

  private accept(owner: Address, jobId: bigint, salt: Hex) {
    const job = this.job(jobId)
    if (job.status !== 'pending') throw new Revert({ name: 'NotPending' })
    const position = this.qualify(job, owner, job.range, salt)
    this.bind(job, owner, position, salt)
    job.status = 'active'
    job.startsAt = this.now
    job.endsAt = this.now + job.term
    job.lastRollAt = this.now
    this.emit({
      kind: 'accepted',
      jobId,
      at: this.now,
      holder: owner,
      position,
      salt,
      startsAt: job.startsAt,
      endsAt: job.endsAt,
      nextRollAt: job.epochLength > 0 ? this.now + job.epochLength : 0,
    })
  }

  /**
   * §15.5: center on the mean tick since the last roll, clamped to `maxShiftTicks` around the last center.
   * A roll that lands on the current range leaves nothing to recenter, so it sets no pending range.
   */
  private roll(jobId: bigint) {
    const job = this.liveJob(jobId)
    if (job.epochLength === 0 || this.now < job.lastRollAt + job.epochLength) throw new Revert({ name: 'TooEarlyToRoll' })
    this.settleMissed(job)
    this.checkpoint(job)
    const pool = this.pools.get(job.poolId)!
    const center = rangeCenter(requiredRange(job))
    const mean = meanTick(this.paths.get(job.poolId)!, job.lastRollAt, this.now)
    const shift = Math.max(-job.maxShiftTicks, Math.min(job.maxShiftTicks, mean - center))
    const next = centeredOn(Math.floor(center + shift), job.width, pool.tickSpacing)
    job.lastRollAt = this.now
    const nextRollAt = this.now + job.epochLength
    if (sameRange(next, job.range)) {
      job.pendingRange = null
      this.paused.delete(job.id)
      this.emit({ kind: 'rolled', jobId, at: this.now, range: next, deadline: 0, nextRollAt })
      return
    }
    job.pendingRange = { ...next, deadline: this.now + job.graceWindow }
    this.emit({ kind: 'rolled', jobId, at: this.now, range: next, deadline: job.pendingRange.deadline, nextRollAt })
  }

  private recenter(owner: Address, jobId: bigint, salt: Hex) {
    const job = this.liveJob(jobId)
    if (owner !== job.holder) throw new Revert({ name: 'NotHolder' })
    if (!job.pendingRange) throw new Revert({ name: 'NoPendingRange' })
    const range: Range = { lower: job.pendingRange.lower, upper: job.pendingRange.upper }
    const newPosition = this.qualify(job, owner, range, salt)
    this.settleMissed(job)
    this.checkpoint(job)
    this.paused.delete(job.id)
    const oldPosition = job.boundPosition!
    this.bind(job, owner, newPosition, salt)
    this.release(job, oldPosition)
    job.range = range
    job.pendingRange = null
    this.emit({ kind: 'recentered', jobId, at: this.now, holder: owner, oldPosition, newPosition, range })
  }

  private requestExit(caller: Address, jobId: bigint) {
    const job = this.liveJob(jobId)
    if (caller !== job.holder) throw new Revert({ name: 'NotHolder' })
    job.exitRequested = true
    this.emit({ kind: 'exitRequested', jobId, at: this.now, holder: caller })
  }

  private takeOver(successor: Address, jobId: bigint, salt: Hex) {
    const job = this.liveJob(jobId)
    if (!isTakeoverOpen(job, this.now) && !this.paused.has(jobId)) throw new Revert({ name: 'NoExitOpen' })
    const from = job.holder!
    if (successor === from) throw new Revert({ name: 'CallerIsHolder' })
    const range = requiredRange(job)
    const newPosition = this.qualify(job, successor, range, salt)
    this.settleMissed(job)
    this.checkpoint(job)
    this.paused.delete(job.id)
    const oldPosition = job.boundPosition!
    this.bind(job, successor, newPosition, salt)
    this.release(job, oldPosition)
    job.range = { lower: range.lower, upper: range.upper }
    job.pendingRange = null
    job.exitRequested = false
    this.removeStandby(successor, jobId)
    this.emit({ kind: 'handedOff', jobId, at: this.now, from, to: successor, oldPosition, newPosition })
  }

  private registerStandby(vault: Address, jobId: bigint, salt: Hex) {
    const job = this.liveJob(jobId)
    if (vault === job.holder) throw new Revert({ name: 'CallerIsHolder' })
    this.qualify(job, vault, requiredRange(job), salt)
    const entries = this.standby.get(jobId) ?? []
    const slot = entries.findIndex((entry) => entry.vault === vault)
    if (slot === -1) this.standby.set(jobId, [...entries, { vault, salt }])
    else this.standby.set(jobId, entries.map((entry, index) => index === slot ? { vault, salt } : entry))
    this.emit({ kind: 'standbyRegistered', jobId, at: this.now, vault, salt })
  }

  private removeStandby(vault: Address, jobId: bigint) {
    const entries = this.standby.get(jobId) ?? []
    if (!entries.some((e) => e.vault === vault)) return
    this.standby.set(jobId, entries.filter((e) => e.vault !== vault))
    this.emit({ kind: 'standbyRemoved', jobId, at: this.now, vault })
  }

  /** Idempotent: does nothing unless a takeover is open. Takes over for the first entry that qualifies. */
  private fillExit(jobId: bigint) {
    const job = this.job(jobId)
    if (!isLive(job, this.now) || (!isTakeoverOpen(job, this.now) && !this.paused.has(jobId))) return
    const range = requiredRange(job)
    for (const entry of this.standby.get(jobId) ?? []) {
      const key = positionKey(entry.vault, range, entry.salt)
      const liquidity = this.liquidityOf(job.poolId, key)
      if (entry.vault === job.holder || this.isBound(job.poolId, key) || liquidity < job.floorL) {
        this.emit({ kind: 'standbySkipped', jobId, at: this.now, vault: entry.vault, liquidity })
        continue
      }
      this.takeOver(entry.vault, jobId, entry.salt)
      return
    }
  }

  private claim(account: Address, jobId: bigint) {
    const job = this.jobs.get(jobId)
    if (job?.status === 'active') {
      this.settleMissed(job)
      this.checkpoint(job)
    }
    const amount = this.credits.get(account) ?? 0n
    if (amount === 0n) return
    this.credits.set(account, 0n)
    this.emit({ kind: 'claimed', jobId, at: this.now, account, amount })
  }
}
