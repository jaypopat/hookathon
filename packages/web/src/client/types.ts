import type {
  Address,
  Hex,
  HookError,
  Job,
  Pool,
  Position,
  Range,
  Seconds,
  StandbyEntry,
  TimelineEvent,
} from '../domain/types'

export interface Actor {
  address: Address
  label: string
  role: 'issuer' | 'vault' | 'keeper'
}

/** Everything the views read, at one moment. */
export interface Snapshot {
  now: Seconds
  pools: ReadonlyMap<Hex, Pool>
  jobs: readonly Job[]
  /** Oldest first. */
  timeline: readonly TimelineEvent[]
  /** Positions the client knows about: bound, standby, and the actors' own. */
  positions: readonly Position[]
  credits: ReadonlyMap<Address, bigint>
  /** Pool tick over time, as [time, tick] samples oldest first. */
  priceHistory: ReadonlyMap<Hex, readonly (readonly [Seconds, number])[]>
  standby: ReadonlyMap<bigint, readonly StandbyEntry[]>
  rewardToken: { symbol: string; decimals: number }
  actors: readonly Actor[]
  labels: ReadonlyMap<Address, string>
  /** Set when the last load failed. */
  loadError: string | null
}

export interface JobParamsInput {
  poolId: Hex
  floorL: bigint
  width: number
  epochLength: Seconds
  graceWindow: Seconds
  maxShiftTicks: number
  term: Seconds
  budget: bigint
}

export type Action =
  | ({ type: 'postJob' } & JobParamsInput)
  | { type: 'cancelPending'; jobId: bigint }
  | { type: 'deposit'; poolId: Hex; range: Range; liquidity: bigint; salt: Hex }
  | { type: 'withdraw'; poolId: Hex; range: Range; liquidity: bigint; salt: Hex }
  | { type: 'accept'; jobId: bigint; salt: Hex }
  | { type: 'recenter'; jobId: bigint; salt: Hex }
  | { type: 'requestExit'; jobId: bigint }
  | { type: 'takeOver'; jobId: bigint; salt: Hex }
  | { type: 'registerStandby'; jobId: bigint; salt: Hex }
  | { type: 'removeStandby'; jobId: bigint }
  | { type: 'claim'; jobId: bigint }
  | { type: 'roll'; jobId: bigint }
  | { type: 'fillExit'; jobId: bigint }

export type ActionType = Action['type']

export type ActionResult = { ok: true; tx?: Hex } | { ok: false; error: HookError }

export interface DepthHandoffClient {
  readonly kind: 'demo' | 'chain'
  getSnapshot(): Snapshot
  subscribe(listener: () => void): () => void
  /** Sends `action` as `actor`. Vault actions go through the vault contract; issuer actions from the wallet. */
  send(actor: Address, action: Action): Promise<ActionResult>
  dispose(): void
}
