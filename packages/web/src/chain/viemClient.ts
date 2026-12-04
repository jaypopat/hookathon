import {
  BaseError,
  HttpRequestError,
  RpcRequestError,
  createPublicClient,
  createWalletClient,
  custom,
  decodeFunctionData,
  defineChain,
  encodeAbiParameters,
  hexToBigInt,
  getAddress,
  http,
  isAddress,
  zeroHash,
  keccak256,
  zeroAddress,
  type Abi,
  type Chain,
  type ContractFunctionName,
  type ContractFunctionParameters,
  type ContractFunctionReturnType,
  type EIP1193Provider,
  type Log,
  type PublicClient,
} from 'viem'
import type { Action, ActionResult, Actor, DepthHandoffClient, Snapshot } from '../client/types'
import { positionKey } from '../domain/job'
import type { Address, Hex, Job, Pool, Position, StandbyEntry, TimelineEvent, Token } from '../domain/types'
import { erc20Abi, hookAbi, hookEvents, poolInitialized, poolManagerAbi, POOLS_SLOT, POSITIONS_OFFSET, STATUS, vaultAbi } from './abi'
import type { ChainConfig } from './config'
import { decodeError } from './decode'
import { LogHistory } from './logHistory'

declare global {
  interface Window {
    ethereum?: EIP1193Provider
  }
}

const POLL_MS = 6000
const NATIVE: Omit<Token, 'address'> = { symbol: 'ETH', decimals: 18 }

type WriteMutability = 'nonpayable' | 'payable'
type WriteCall<ContractAbi extends Abi> = {
  [Name in ContractFunctionName<ContractAbi, WriteMutability>]:
    ContractFunctionParameters<ContractAbi, WriteMutability, Name>
}[ContractFunctionName<ContractAbi, WriteMutability>]

type WriteAbi = typeof hookAbi | typeof vaultAbi
type Call = WriteCall<typeof hookAbi> | WriteCall<typeof vaultAbi>

const EMPTY: Snapshot = {
  now: Math.floor(Date.now() / 1000),
  pools: new Map(),
  jobs: [],
  timeline: [],
  positions: [],
  credits: new Map(),
  priceHistory: new Map(),
  standby: new Map(),
  rewardToken: { symbol: '…', decimals: 18 },
  actors: [],
  labels: new Map(),
  loadError: null,
}

function stateSlot(poolId: Hex): Hex {
  return keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId, POOLS_SLOT]))
}

function signed24(word: bigint): number {
  const v = Number(word & 0xffffffn)
  return v >= 0x800000 ? v - 0x1000000 : v
}

type RawJob = ContractFunctionReturnType<typeof hookAbi, 'view', 'getJob'>

function parseJob(id: bigint, raw: RawJob): Job {
  const status = STATUS.at(raw.status)
  if (status === undefined) throw new Error(`Unknown job status ${raw.status}.`)
  const pending = raw.pendingRange.deadline > 0n
  return {
    id,
    issuer: raw.issuer,
    poolId: raw.poolId,
    floorL: raw.floorL,
    width: raw.width,
    epochLength: raw.epochLength,
    graceWindow: raw.graceWindow,
    maxShiftTicks: raw.maxShiftTicks,
    term: raw.term,
    budget: raw.budget,
    status: status === 'none' ? 'canceled' : status,
    startsAt: Number(raw.startsAt),
    endsAt: Number(raw.endsAt),
    lastRollAt: Number(raw.lastRollAt || raw.startsAt),
    range: { lower: raw.range.tickLower, upper: raw.range.tickUpper },
    pendingRange: pending
      ? { lower: raw.pendingRange.tickLower, upper: raw.pendingRange.tickUpper, deadline: Number(raw.pendingRange.deadline) }
      : null,
    holder: raw.holder === zeroAddress ? null : raw.holder,
    boundPosition: raw.boundPosition === zeroHash ? null : raw.boundPosition,
    boundSalt: raw.holder === zeroAddress ? null : raw.boundSalt,
    exitRequested: raw.exitRequested,
    accountedVested: raw.accountedVested,
  }
}

type HookLog = Log<bigint, number, false, (typeof hookEvents)[number], true>
type PoolLog = Log<bigint, number, false, NonNullable<typeof poolInitialized>, true>

/** Reads jobs and logs from an RPC, and sends calls through the injected wallet. */
export class ViemClient implements DepthHandoffClient {
  readonly kind = 'chain'
  private readonly listeners = new Set<() => void>()
  private readonly public: PublicClient
  private readonly config: ChainConfig
  private snapshot: Snapshot = EMPTY
  private chain: Chain | null = null
  private wallet: Address | null = null
  private provider: EIP1193Provider | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private loading: Promise<void> | null = null
  private readonly hookHistory: LogHistory<HookLog>
  private readonly poolHistory: LogHistory<PoolLog>
  private readonly blockTimes = new Map<bigint, number>()
  private readonly tokens = new Map<Address, Token>()
  private readonly claimJobs = new Map<Hex, bigint>()
  /** Ticks seen while this client polls. The chain keeps no history this client can read cheaply. */
  private readonly ticks = new Map<Hex, [number, number][]>()
  /** Reverts this client saw. They leave no logs, so the timeline would never show them otherwise. */
  private readonly localEvents: TimelineEvent[] = []

  constructor(config: ChainConfig) {
    this.config = config
    this.hookHistory = new LogHistory(config.fromBlock, config.logChunk)
    this.poolHistory = new LogHistory(config.fromBlock, config.logChunk)
    this.public = createPublicClient({ transport: http(config.rpcUrl) })
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), POLL_MS)
  }

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  dispose() {
    if (this.timer) clearInterval(this.timer)
    this.listeners.clear()
  }

  get walletAddress() {
    return this.wallet
  }

  /** Asks the chosen (or default injected) browser wallet for an account. */
  async connect(injected?: EIP1193Provider): Promise<Address> {
    const provider = injected ?? this.provider ?? window.ethereum
    if (!provider) throw new Error('No browser wallet found. Install MetaMask, Rabby, or Rainbow.')
    const [account] = await provider.request({ method: 'eth_requestAccounts' })
    if (typeof account !== 'string' || !isAddress(account)) throw new Error('The wallet returned no valid account.')
    this.provider = provider
    this.wallet = getAddress(account)
    await this.refresh()
    return this.wallet
  }

  disconnect(): void {
    this.wallet = null
    this.provider = null
    void this.refresh()
  }

  refresh(): Promise<void> {
    this.loading ??= this.load()
      .catch((e: unknown) => {
        const rateLimited = e instanceof BaseError && e.walk(
          (cause) => (cause instanceof HttpRequestError || cause instanceof RpcRequestError) && cause.status === 429,
        )
        const loadError = rateLimited
          ? 'The provider is rate-limiting requests. Retrying automatically.'
          : e instanceof Error ? e.message.split('\n')[0] : String(e)
        this.snapshot = { ...this.snapshot, loadError }
        this.notify()
      })
      .finally(() => {
        this.loading = null
      })
    return this.loading
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  private async getChain(): Promise<Chain> {
    if (this.chain) return this.chain
    const id = await this.public.getChainId()
    this.chain = defineChain({
      id,
      name: id === 1301 ? 'Unichain Sepolia' : id === 31337 ? 'Anvil' : `Chain ${id}`,
      nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
      rpcUrls: { default: { http: [this.config.rpcUrl] } },
    })
    return this.chain
  }

  private async blockTime(blockNumber: bigint): Promise<number> {
    const cached = this.blockTimes.get(blockNumber)
    if (cached !== undefined) return cached
    const block = await this.public.getBlock({ blockNumber })
    this.blockTimes.set(blockNumber, Number(block.timestamp))
    return Number(block.timestamp)
  }

  private async token(address: Address): Promise<Token> {
    if (address === zeroAddress) return { address, ...NATIVE }
    const cached = this.tokens.get(address)
    if (cached) return cached
    const [symbol, decimals] = await Promise.all([
      this.public.readContract({ address, abi: erc20Abi, functionName: 'symbol' }),
      this.public.readContract({ address, abi: erc20Abi, functionName: 'decimals' }),
    ])
    const token = { address, symbol, decimals }
    this.tokens.set(address, token)
    return token
  }

  private async extsload(slot: Hex): Promise<bigint> {
    const word = await this.public.readContract({
      address: this.config.poolManager,
      abi: poolManagerAbi,
      functionName: 'extsload',
      args: [slot],
    })
    return hexToBigInt(word)
  }

  private async poolTick(poolId: Hex): Promise<number> {
    return signed24((await this.extsload(stateSlot(poolId))) >> 160n)
  }

  private async positionLiquidity(poolId: Hex, key: Hex): Promise<bigint> {
    const base = hexToBigInt(stateSlot(poolId)) + POSITIONS_OFFSET
    const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [key, base]))
    return (await this.extsload(slot)) & ((1n << 128n) - 1n)
  }

  /** `Claimed` carries no job id. Recover it from the `claim(jobId)` call, on the hook or through a vault. */
  private async claimJob(tx: Hex): Promise<bigint> {
    const cached = this.claimJobs.get(tx)
    if (cached !== undefined) return cached
    let jobId = 0n
    try {
      const { input } = await this.public.getTransaction({ hash: tx })
      const call = decodeFunctionData({ abi: hookAbi, data: input })
      if (call.functionName === 'claim') jobId = call.args[0]
    } catch {
      jobId = 0n
    }
    this.claimJobs.set(tx, jobId)
    return jobId
  }

  private async toEvent(log: HookLog): Promise<TimelineEvent | null> {
    const at = await this.blockTime(log.blockNumber)
    const tx = log.transactionHash
    switch (log.eventName) {
      case 'JobPosted': {
        const a = log.args
        return {
          kind: 'posted',
          jobId: a.jobId,
          at,
          tx,
          issuer: a.issuer,
          range: { lower: a.tickLower, upper: a.tickUpper },
          floorL: a.floorL,
          term: a.term,
          budget: a.budget,
        }
      }
      case 'JobCanceled':
        return { kind: 'canceled', jobId: log.args.jobId, at, tx, refund: log.args.refund }
      case 'Accepted': {
        const a = log.args
        return {
          kind: 'accepted',
          jobId: a.jobId,
          at,
          tx,
          holder: a.holder,
          position: a.position,
          salt: a.salt,
          startsAt: Number(a.startsAt),
          endsAt: Number(a.endsAt),
          nextRollAt: Number(a.nextRollAt),
        }
      }
      case 'Rolled': {
        const a = log.args
        return {
          kind: 'rolled',
          jobId: a.jobId,
          at,
          tx,
          range: { lower: a.tickLower, upper: a.tickUpper },
          deadline: Number(a.deadline),
          nextRollAt: Number(a.nextRollAt),
        }
      }
      case 'Recentered': {
        const a = log.args
        return {
          kind: 'recentered',
          jobId: a.jobId,
          at,
          tx,
          holder: a.holder,
          oldPosition: a.oldPosition,
          newPosition: a.newPosition,
          range: { lower: a.tickLower, upper: a.tickUpper },
        }
      }
      case 'RollMissed':
        return { kind: 'rollMissed', jobId: log.args.jobId, at, tx, holder: log.args.holder, deadline: Number(log.args.deadline) }
      case 'ExitRequested':
        return { kind: 'exitRequested', jobId: log.args.jobId, at, tx, holder: log.args.holder }
      case 'HandedOff': {
        const a = log.args
        return { kind: 'handedOff', jobId: a.jobId, at, tx, from: a.from, to: a.to, oldPosition: a.oldPosition, newPosition: a.newPosition }
      }
      case 'StandbyRegistered':
        return { kind: 'standbyRegistered', jobId: log.args.jobId, at, tx, vault: log.args.vault, salt: log.args.salt }
      case 'StandbyRemoved':
        return { kind: 'standbyRemoved', jobId: log.args.jobId, at, tx, vault: log.args.vault }
      case 'Claimed':
        return { kind: 'claimed', jobId: await this.claimJob(tx), at, tx, account: log.args.account, amount: log.args.amount }
      default:
        return null
    }
  }

  private async load() {
    const { hook, poolManager } = this.config
    const latest = await this.public.getBlock()
    const now = Number(latest.timestamp)

    const count = await this.public.readContract({ address: hook, abi: hookAbi, functionName: 'jobCount', blockNumber: latest.number })
    const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1))
    const jobs = await Promise.all(
      ids.map(async (id) => parseJob(id, await this.public.readContract({
        address: hook, abi: hookAbi, functionName: 'getJob', args: [id], blockNumber: latest.number,
      }))),
    )

    const logs = await this.hookHistory.read(
      latest.number,
      (fromBlock, toBlock) => this.public.getLogs({ address: hook, events: hookEvents, fromBlock, toBlock, strict: true }),
    )
    const events = (await Promise.all(logs.map((log) => this.toEvent(log)))).filter((e) => e !== null)
    const timeline = [...events, ...this.localEvents].sort((x, y) => x.at - y.at)

    const initialize = poolInitialized
    if (!initialize) throw new Error('PoolManager ABI is missing Initialize.')
    const initLogs = await this.poolHistory.read(
      latest.number,
      (fromBlock, toBlock) =>
        this.public.getLogs({
          address: poolManager,
          event: initialize,
          fromBlock,
          toBlock,
          strict: true,
        }),
    )
    const pools = new Map<Hex, Pool>()
    for (const log of initLogs) {
      const a = log.args
      if (a.hooks.toLowerCase() !== hook.toLowerCase()) continue
      const [token0, token1, tick] = await Promise.all([this.token(a.currency0), this.token(a.currency1), this.poolTick(a.id)])
      pools.set(a.id, { id: a.id, token0, token1, fee: a.fee, tickSpacing: a.tickSpacing, hooks: a.hooks, tick })
      const seen = this.ticks.get(a.id) ?? []
      if (seen.at(-1)?.[0] !== now) seen.push([now, tick])
      this.ticks.set(a.id, seen)
    }

    const standby = new Map<bigint, StandbyEntry[]>()
    for (const e of timeline) {
      if (e.kind === 'standbyRegistered') {
        const entries = standby.get(e.jobId) ?? []
        const slot = entries.findIndex((entry) => entry.vault === e.vault)
        const entry = { vault: e.vault, salt: e.salt }
        if (slot === -1) entries.push(entry)
        else entries[slot] = entry
        standby.set(e.jobId, entries)
      }
      if (e.kind === 'standbyRemoved' || e.kind === 'handedOff') {
        const vault = e.kind === 'handedOff' ? e.to : e.vault
        standby.set(e.jobId, (standby.get(e.jobId) ?? []).filter((s) => s.vault !== vault))
      }
    }

    const positions: Position[] = []
    const addPosition = async (job: Job, owner: Address, salt: Hex) => {
      const range = job.pendingRange && owner !== job.holder ? job.pendingRange : job.range
      const key = positionKey(owner, range, salt)
      if (positions.some((p) => p.poolId === job.poolId && p.key === key)) return
      positions.push({ key, owner, poolId: job.poolId, range: { lower: range.lower, upper: range.upper }, salt, liquidity: await this.positionLiquidity(job.poolId, key) })
    }
    await Promise.all(
      jobs.flatMap((job) => [
        ...(job.holder && job.boundSalt ? [addPosition(job, job.holder, job.boundSalt)] : []),
        ...(standby.get(job.id) ?? []).map((s) => addPosition(job, s.vault, s.salt)),
      ]),
    )

    const accounts = new Set<Address>([
      ...(this.wallet ? [this.wallet] : []),
      ...(this.config.vault ? [this.config.vault] : []),
      ...jobs.flatMap((j) => (j.holder ? [j.holder, j.issuer] : [j.issuer])),
    ])
    const credits = new Map<Address, bigint>()
    await Promise.all(
      [...accounts].map(async (account) =>
        credits.set(account, await this.public.readContract({ address: hook, abi: hookAbi, functionName: 'credits', args: [account] })),
      ),
    )

    const reward = await this.token(await this.public.readContract({ address: hook, abi: hookAbi, functionName: 'rewardToken' }))

    const actors: Actor[] = []
    const labels = new Map<Address, string>()
    if (this.wallet) {
      actors.push({ address: this.wallet, label: 'Your wallet', role: 'issuer' })
      labels.set(this.wallet, 'Your wallet')
    }
    if (this.config.vault) {
      actors.push({ address: this.config.vault, label: 'Your vault', role: 'vault' })
      labels.set(this.config.vault, 'Your vault')
    }

    this.snapshot = {
      now,
      pools,
      jobs,
      timeline,
      positions,
      credits,
      priceHistory: new Map(this.ticks),
      standby,
      rewardToken: { symbol: reward.symbol, decimals: reward.decimals },
      actors,
      labels,
      loadError: null,
    }
    this.notify()
  }

  private callFor(actor: Address, action: Action): Call {
    const { hook } = this.config
    const vault = this.config.vault
    const vaultTarget = () => {
      if (!vault) throw new Error('Set a vault address in the network settings first.')
      return { address: vault, abi: vaultAbi }
    }
    const poolKey = (poolId: Hex) => {
      const pool = this.snapshot.pools.get(poolId)
      if (!pool) throw new Error('That pool is not initialized with this hook.')
      return { currency0: pool.token0.address, currency1: pool.token1.address, fee: pool.fee, tickSpacing: pool.tickSpacing, hooks: pool.hooks }
    }
    switch (action.type) {
      case 'postJob': {
        const { poolId, floorL, width, epochLength, graceWindow, maxShiftTicks, term, budget } = action
        return {
          address: hook,
          abi: hookAbi,
          functionName: 'postJob',
          args: [poolKey(poolId), { floorL, width, epochLength, graceWindow, maxShiftTicks, term, budget }],
        }
      }
      case 'cancelPending':
      case 'roll':
      case 'fillExit':
        return { address: hook, abi: hookAbi, functionName: action.type, args: [action.jobId] }
      case 'claim':
        return actor === vault
          ? { ...vaultTarget(), functionName: action.type, args: [action.jobId] }
          : { address: hook, abi: hookAbi, functionName: action.type, args: [action.jobId] }
      case 'deposit':
      case 'withdraw':
        return { ...vaultTarget(), functionName: action.type, args: [poolKey(action.poolId), action.range.lower, action.range.upper, action.liquidity, action.salt] }
      case 'accept':
      case 'recenter':
      case 'takeOver':
      case 'registerStandby':
        return { ...vaultTarget(), functionName: action.type, args: [action.jobId, action.salt] }
      case 'requestExit':
      case 'removeStandby':
        return { ...vaultTarget(), functionName: action.type, args: [action.jobId] }
    }
  }

  private jobOf(actor: Address, action: Action): bigint {
    if ('jobId' in action) return action.jobId
    if (action.type !== 'deposit' && action.type !== 'withdraw') return 0n
    const key = positionKey(actor, action.range, action.salt)
    return this.snapshot.jobs.find((j) => j.poolId === action.poolId && j.boundPosition === key)?.id ?? 0n
  }

  async send(actor: Address, action: Action): Promise<ActionResult> {
    try {
      if (!this.wallet) await this.connect()
      const account = this.wallet
      const provider = this.provider ?? window.ethereum
      if (!account || !provider) throw new Error('Connect a browser wallet first.')
      const chain = await this.getChain()
      const wallet = createWalletClient({ account, chain, transport: custom(provider) })
      if ((await wallet.getChainId()) !== chain.id) {
        try {
          await wallet.switchChain({ id: chain.id })
        } catch {
          await wallet.addChain({ chain })
        }
      }
      if (action.type === 'postJob') await this.approveBudget(wallet, account, action.budget)
      const call = { ...this.callFor(actor, action), account, chain }
      await this.public.simulateContract<WriteAbi, Call['functionName'], Call['args'], Chain, Address>(call)
      const hash = await wallet.writeContract<WriteAbi, Call['functionName'], Call['args'], Chain>(call)
      const receipt = await this.public.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error('The transaction reverted after submission.')
      await this.refresh()
      return { ok: true, tx: hash }
    } catch (e) {
      const error = decodeError(e)
      const jobId = this.jobOf(actor, action)
      const event = { kind: 'reverted', jobId, at: this.snapshot.now, account: actor, call: action.type, error } satisfies TimelineEvent
      this.localEvents.push(event)
      this.snapshot = { ...this.snapshot, timeline: [...this.snapshot.timeline, event] }
      this.notify()
      return { ok: false, error }
    }
  }

  private async approveBudget(wallet: ReturnType<typeof createWalletClient>, account: Address, budget: bigint) {
    const token = await this.public.readContract({ address: this.config.hook, abi: hookAbi, functionName: 'rewardToken' })
    const allowance = await this.public.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, this.config.hook] })
    if (allowance >= budget) return
    const hash = await wallet.writeContract({
      account,
      chain: await this.getChain(),
      address: token,
      abi: erc20Abi,
      functionName: 'approve',
      args: [this.config.hook, budget],
    })
    await this.public.waitForTransactionReceipt({ hash })
  }
}
