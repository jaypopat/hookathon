import type { Action, ActionResult, DepthHandoffClient, Snapshot } from '../client/types'
import type { Address, Seconds } from '../domain/types'
import { replay, snapshotOf, type Replay, type UserStep } from './replay'
import { DEMO_END, DEMO_START, SCRIPT } from './script'

export interface Beat {
  at: Seconds
  caption: string
}

export const BEATS: readonly Beat[] = SCRIPT.flatMap((s) => (s.caption ? [{ at: s.at, caption: s.caption }] : []))

/** Demo seconds per real second. */
export const SPEEDS = [
  { label: '1 h/s', value: 3600 },
  { label: '6 h/s', value: 6 * 3600 },
  { label: '1 d/s', value: 86400 },
] as const

export interface ClockState {
  time: Seconds
  start: Seconds
  end: Seconds
  playing: boolean
  speed: number
  pauseAtBeats: boolean
  /** The latest beat at or before `time`. */
  beat: Beat | null
}

function beatAt(time: Seconds): Beat | null {
  let found: Beat | null = null
  for (const beat of BEATS) if (beat.at <= time) found = beat
  return found
}

/**
 * Replays the scripted demo on a clock that can play, step between beats and scrub. Calls made from the UI are
 * kept and replayed at the demo time they were made, so scrubbing back and forth never loses them.
 */
export class DemoClient implements DepthHandoffClient {
  readonly kind = 'demo'
  private readonly listeners = new Set<() => void>()
  private readonly user: UserStep[] = []
  private state: Replay
  private snapshot: Snapshot
  private clock: ClockState
  private frame: number | null = null
  private lastFrameAt = 0

  constructor(start: Seconds = DEMO_START) {
    this.state = replay(start, this.user)
    this.snapshot = snapshotOf(this.state.sim)
    this.clock = {
      time: start,
      start: DEMO_START,
      end: DEMO_END,
      playing: false,
      speed: SPEEDS[1].value,
      pauseAtBeats: true,
      beat: beatAt(start),
    }
  }

  getSnapshot = (): Snapshot => this.snapshot
  getClock = (): ClockState => this.clock

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  private rebuild(time: Seconds, force = false) {
    const applied =
      SCRIPT.filter((s) => s.at <= time).length + this.user.filter((s) => s.at <= time).length
    if (force || applied !== this.state.applied) {
      this.state = replay(time, this.user)
      this.snapshot = snapshotOf(this.state.sim)
    } else {
      this.state.sim.now = time
      this.snapshot = snapshotOf(this.state.sim)
    }
  }

  seek = (time: Seconds) => {
    const t = Math.max(this.clock.start, Math.min(this.clock.end, Math.round(time)))
    this.rebuild(t)
    this.clock = { ...this.clock, time: t, beat: beatAt(t) }
    if (t >= this.clock.end) this.pause()
    this.notify()
  }

  /** Jumps to the next beat, or the end. */
  stepForward = () => {
    this.pause()
    const next = BEATS.find((b) => b.at > this.clock.time)
    this.seek(next ? next.at : this.clock.end)
  }

  /** Jumps to the previous beat, or the start. */
  stepBack = () => {
    this.pause()
    const prev = BEATS.findLast((b) => b.at < this.clock.time)
    this.seek(prev ? prev.at : this.clock.start)
  }

  setSpeed = (speed: number) => {
    this.clock = { ...this.clock, speed }
    this.notify()
  }

  setPauseAtBeats = (pauseAtBeats: boolean) => {
    this.clock = { ...this.clock, pauseAtBeats }
    this.notify()
  }

  play = () => {
    if (this.clock.playing) return
    if (this.clock.time >= this.clock.end) this.seek(this.clock.start)
    this.clock = { ...this.clock, playing: true }
    this.lastFrameAt = performance.now()
    this.frame = requestAnimationFrame(this.tick)
    this.notify()
  }

  pause = () => {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
    if (!this.clock.playing) return
    this.clock = { ...this.clock, playing: false }
    this.notify()
  }

  toggle = () => (this.clock.playing ? this.pause() : this.play())

  private tick = (now: number) => {
    const dt = Math.min(0.1, (now - this.lastFrameAt) / 1000)
    this.lastFrameAt = now
    let target = this.clock.time + dt * this.clock.speed
    const beat = this.clock.pauseAtBeats ? BEATS.find((b) => b.at > this.clock.time && b.at <= target) : undefined
    if (beat) target = beat.at
    this.seek(target)
    if (beat) this.pause()
    else if (this.clock.playing) this.frame = requestAnimationFrame(this.tick)
  }

  async send(actor: Address, action: Action): Promise<ActionResult> {
    this.user.push({ at: this.clock.time, actor, action })
    this.rebuild(this.clock.time, true)
    this.notify()
    return this.state.userResults[this.user.length - 1] ?? { ok: true }
  }

  dispose() {
    this.pause()
    this.listeners.clear()
  }
}
