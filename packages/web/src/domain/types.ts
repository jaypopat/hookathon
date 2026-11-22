import type { Address, Hex } from 'viem'

export type { Address, Hex }

/** Unix seconds. */
export type Seconds = number

export interface Range {
  lower: number
  upper: number
}

export interface PendingRange extends Range {
  deadline: Seconds
}

/** What the hook stores. Expiry is derived from time, see `phaseAt`. */
export type StoredStatus = 'pending' | 'active' | 'canceled'

/** What a reader sees at a moment in time. */
export type JobPhase = 'open' | 'active' | 'expired' | 'canceled'

export interface Token {
  address: Address
  symbol: string
  decimals: number
}

export interface Pool {
  id: Hex
  token0: Token
  token1: Token
  fee: number
  tickSpacing: number
  hooks: Address
  tick: number
}

export interface Job {
  id: bigint
  issuer: Address
  poolId: Hex
  floorL: bigint
  width: number
  epochLength: Seconds
  graceWindow: Seconds
  maxShiftTicks: number
  term: Seconds
  budget: bigint
  status: StoredStatus
  /** Zero while pending. */
  startsAt: Seconds
  endsAt: Seconds
  lastRollAt: Seconds
  range: Range
  pendingRange: PendingRange | null
  holder: Address | null
  boundPosition: Hex | null
  boundSalt: Hex | null
  exitRequested: boolean
  accountedVested: bigint
}

export interface Position {
  key: Hex
  owner: Address
  poolId: Hex
  range: Range
  salt: Hex
  liquidity: bigint
}

export interface StandbyEntry {
  vault: Address
  salt: Hex
}

/** A custom error from the hook or the reference vault, decoded. */
export type HookError =
  | { name: 'BelowFloor'; jobId: bigint; currentL: bigint; floorL: bigint }
  | { name: 'PositionTooSmall'; liquidity: bigint; floorL: bigint }
  | { name: 'PositionAlreadyBound' }
  | { name: 'NotHolder' }
  | { name: 'NotIssuer' }
  | { name: 'NotPending' }
  | { name: 'NotActive' }
  | { name: 'NoExitOpen' }
  | { name: 'CallerIsHolder' }
  | { name: 'WrongRange' }
  | { name: 'TooEarlyToRoll' }
  | { name: 'NoPendingRange' }
  | { name: 'BadParams' }
  | { name: 'NotOwner' }
  | { name: 'Unknown'; message: string }

export type HookErrorName = HookError['name']

interface EventBase {
  jobId: bigint
  at: Seconds
  tx?: Hex
}

/**
 * The job's history. Kinds marked local are recorded by the client that saw them happen and never come from
 * chain logs: a reverted call leaves no log, and a skipped standby entry emits nothing.
 */
export type TimelineEvent = EventBase &
  (
    | { kind: 'posted'; issuer: Address; range: Range; floorL: bigint; term: Seconds; budget: bigint }
    | { kind: 'canceled'; refund: bigint }
    | {
        kind: 'accepted'
        holder: Address
        position: Hex
        salt: Hex
        startsAt: Seconds
        endsAt: Seconds
        nextRollAt: Seconds
      }
    | { kind: 'rolled'; range: Range; deadline: Seconds; nextRollAt: Seconds }
    | { kind: 'recentered'; holder: Address; oldPosition: Hex; newPosition: Hex; range: Range }
    | { kind: 'rollMissed'; holder: Address; deadline: Seconds }
    | { kind: 'exitRequested'; holder: Address }
    | { kind: 'handedOff'; from: Address; to: Address; oldPosition: Hex; newPosition: Hex }
    | { kind: 'standbyRegistered'; vault: Address; salt: Hex }
    | { kind: 'standbyRemoved'; vault: Address }
    | { kind: 'claimed'; account: Address; amount: bigint }
    /** local */
    | { kind: 'standbySkipped'; vault: Address; liquidity: bigint }
    /** local */
    | { kind: 'withdrawn'; account: Address; liquidity: bigint; range: Range }
    /** local */
    | { kind: 'reverted'; account: Address; call: string; error: HookError }
  )

export type TimelineKind = TimelineEvent['kind']
export type EventOf<K extends TimelineKind> = Extract<TimelineEvent, { kind: K }>
