import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { isHex, size } from 'viem'
import { envChainConfig, parseChainConfig } from './chain/config'
import type { ViemClient } from './chain/viemClient'
import type { Action, Actor, Snapshot } from './client/types'
import { DemoClient, SPEEDS } from './demo/demoClient'
import { describeError } from './domain/errors'
import { formatAmount, formatDate, formatDayClock, formatDuration, formatL, formatPrice, formatRangePrices, parseAmount, shortAddress, tickToPrice } from './domain/format'
import { isRollDue, isTakeoverOpen, nextRollAt, phaseAt, requiredRange, saltFromNumber } from './domain/job'
import { earned, paySplit } from './domain/pay'
import type { Address, Job, Pool, TimelineEvent } from './domain/types'

const lifecycle = ['all', 'open', 'active', 'expired', 'canceled'] as const
const eventNames: Record<TimelineEvent['kind'], string> = {
  posted: 'Job posted', canceled: 'Budget refunded', accepted: 'Position bound',
  rolled: 'Range rolled', recentered: 'Position recentered', rollMissed: 'Roll deadline missed',
  exitRequested: 'Exit requested', handedOff: 'Position handed off', standbyRegistered: 'Standby registered',
  standbyRemoved: 'Standby removed', claimed: 'Rewards claimed', standbySkipped: 'Standby skipped',
  withdrawn: 'Liquidity withdrawn', reverted: 'Transaction reverted',
}
const pair = (pool?: Pool) => pool ? `${pool.token0.symbol} / ${pool.token1.symbol}` : 'Uniswap v4 pool'
const account = (snapshot: Snapshot, address: Address | null) =>
  address ? snapshot.labels.get(address) ?? shortAddress(address) : 'Unassigned'
const reward = (snapshot: Snapshot, amount: bigint) =>
  `${formatAmount(amount, snapshot.rewardToken.decimals)} ${snapshot.rewardToken.symbol}`
const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim()

function ReplayControls({ demo }: { demo: DemoClient }) {
  const clock = useSyncExternalStore(demo.subscribe, demo.getClock)
  return (
    <section className="replay" aria-label="Demo replay">
      <div><span className="eyebrow">Scenario replay</span><strong>{formatDayClock(clock.time, clock.start)}</strong></div>
      <p>{clock.beat?.caption ?? 'Follow the liquidity handoff from posting through settlement.'}</p>
      <div className="controls">
        <button onClick={demo.stepBack} aria-label="Previous event">←</button>
        <button onClick={demo.toggle}>{clock.playing ? 'Pause' : 'Play'}</button>
        <button onClick={demo.stepForward} aria-label="Next event">→</button>
        <select aria-label="Playback speed" value={clock.speed} onChange={(e) => demo.setSpeed(Number(e.target.value))}>
          {SPEEDS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <label><input type="checkbox" checked={clock.pauseAtBeats} onChange={(e) => demo.setPauseAtBeats(e.target.checked)} /> Pause at events</label>
      </div>
      <input aria-label="Replay time" type="range" min={clock.start} max={clock.end} value={clock.time} onChange={(e) => { demo.pause(); demo.seek(Number(e.target.value)) }} />
    </section>
  )
}

function PriceChart({ job, pool, snapshot }: { job: Job; pool: Pool; snapshot: Snapshot }) {
  const range = requiredRange(job)
  const history = snapshot.priceHistory.get(pool.id) ?? []
  const samples = [...history, [snapshot.now, pool.tick]].filter(([at]) => at <= snapshot.now)
  const ticks = samples.map(([, tick]) => tick)
  const lower = Math.min(range.lower, ...ticks)
  const upper = Math.max(range.upper, ...ticks)
  const span = Math.max(1, upper - lower)
  const start = samples[0]?.[0] ?? snapshot.now
  const duration = Math.max(1, snapshot.now - start)
  const y = (tick: number) => 152 - 136 * (tick - lower) / span
  const points = samples.map(([at, tick]) => `${16 + 608 * (at - start) / duration},${y(tick)}`).join(' ')
  return (
    <figure className="chart">
      <figcaption><span>Pool price and required range</span><strong>{formatPrice(tickToPrice(pool.tick, pool))} {pool.token1.symbol}</strong></figcaption>
      <svg viewBox="0 0 640 168" role="img" aria-label="Pool price history against the current required range">
        <rect className="range-band" x="16" width="608" y={y(range.upper)} height={y(range.lower) - y(range.upper)} />
        <polyline className="price-line" points={points} />
        <circle className="price-dot" cx={16 + 608 * (snapshot.now - start) / duration} cy={y(pool.tick)} r="4" />
      </svg>
      <small>{formatRangePrices(range, pool)} {pool.token1.symbol} · shaded required range</small>
    </figure>
  )
}

function eventDetail(event: TimelineEvent, snapshot: Snapshot) {
  switch (event.kind) {
    case 'accepted': case 'exitRequested': case 'recentered': case 'rollMissed':
      return account(snapshot, event.holder)
    case 'handedOff':
      return `${account(snapshot, event.from)} → ${account(snapshot, event.to)}`
    case 'claimed':
      return `${account(snapshot, event.account)} · ${reward(snapshot, event.amount)}`
    case 'standbyRegistered': case 'standbyRemoved': case 'standbySkipped':
      return account(snapshot, event.vault)
    case 'rolled':
      return `Ticks ${event.range.lower} to ${event.range.upper}`
    case 'reverted':
      return describeError(event.error).title
    case 'withdrawn':
      return `${account(snapshot, event.account)} · ${formatL(event.liquidity)}`
    case 'posted':
      return account(snapshot, event.issuer)
    case 'canceled':
      return reward(snapshot, event.refund)
  }
}

function JobDetail({ job, snapshot }: { job: Job; snapshot: Snapshot }) {
  const pool = snapshot.pools.get(job.poolId)
  const events = snapshot.timeline.filter((entry) => entry.jobId === job.id)
  const split = paySplit(job, events, snapshot.now)
  return (
    <section className="detail" aria-label={`Job ${job.id} details`}>
      <div className="section-heading"><div><span className="eyebrow">Job #{job.id.toString()}</span><h2>{pair(pool)}</h2></div><span className={`phase ${phaseAt(job, snapshot.now)}`}>{phaseAt(job, snapshot.now)}</span></div>
      <div className="metrics">
        <div><span>Liquidity floor</span><strong>{formatL(job.floorL)}</strong></div>
        <div><span>Reward budget</span><strong>{reward(snapshot, job.budget)}</strong></div>
        <div><span>Current holder</span><strong>{account(snapshot, job.holder)}</strong></div>
      </div>
      {pool && <PriceChart job={job} pool={pool} snapshot={snapshot} />}
      <section className="subsection">
        <h3>Pay split</h3>
        {split.shares.length === 0 && <p>Pay starts when a vault accepts the job.</p>}
        {split.shares.map((share) => <div className="ledger-row" key={share.account}><span>{account(snapshot, share.account)}</span><strong>{reward(snapshot, earned(share))}</strong><small>{reward(snapshot, share.claimed)} claimed</small></div>)}
      </section>
      <section className="subsection">
        <h3>Standby queue</h3>
        {(snapshot.standby.get(job.id) ?? []).length === 0 ? <p>No vaults registered.</p> : <ol>{snapshot.standby.get(job.id)?.map((entry) => <li key={entry.vault}>{account(snapshot, entry.vault)}</li>)}</ol>}
      </section>
      <section className="subsection">
        <h3>Job activity</h3>
        <ol className="timeline">{events.toReversed().map((entry, index) => (
          <li key={`${entry.kind}-${entry.at}-${index}`}><time>{formatDate(entry.at)}</time><strong>{eventNames[entry.kind]}</strong><span>{eventDetail(entry, snapshot)}</span></li>
        ))}</ol>
      </section>
    </section>
  )
}

type Send = (actor: Actor, action: Action) => void

function IssuerForm({ snapshot, actor, send, busy, report }: {
  snapshot: Snapshot; actor: Actor; send: Send; busy: boolean; report: (message: string) => void
}) {
  function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const pool = [...snapshot.pools.values()].find((p) => p.id === field(data, 'pool'))
    const budget = parseAmount(field(data, 'budget'), snapshot.rewardToken.decimals)
    const floorL = parseAmount(field(data, 'floor'), 0)
    if (!pool || !budget || !floorL) {
      report('Choose a pool and enter a positive budget and whole-number floor.')
      return
    }
    const width = Number(field(data, 'width'))
    const maxShiftTicks = Math.max(pool.tickSpacing, Math.floor(width / (2 * pool.tickSpacing)) * pool.tickSpacing)
    send(actor, {
      type: 'postJob', poolId: pool.id, budget, floorL, width, maxShiftTicks,
      term: Number(field(data, 'term')) * 86400,
      epochLength: Number(field(data, 'epoch')) * 3600,
      graceWindow: Number(field(data, 'grace')) * 3600,
    })
  }
  return (
    <form className="fields" onSubmit={post}>
      <label>Pool<select name="pool" required>{[...snapshot.pools.values()].map((pool) => <option key={pool.id} value={pool.id}>{pair(pool)} · grid {pool.tickSpacing}</option>)}</select></label>
      <label>Floor (L)<input name="floor" defaultValue="100" required inputMode="numeric" /></label>
      <label>Budget ({snapshot.rewardToken.symbol})<input name="budget" defaultValue="9000" required inputMode="decimal" /></label>
      <label>Width (ticks)<input name="width" type="number" min="1" defaultValue="1200" required /></label>
      <label>Term (days)<input name="term" type="number" min="1" defaultValue="9" required /></label>
      <label>Epoch (hours, 0 for fixed)<input name="epoch" type="number" min="0" defaultValue="24" required /></label>
      <label>Grace (hours)<input name="grace" type="number" min="0" defaultValue="2" required /></label>
      <button className="primary" disabled={busy || snapshot.pools.size === 0}>Post job</button>
    </form>
  )
}

function VaultActions({ job, snapshot, actor, send, busy, report }: {
  job: Job; snapshot: Snapshot; actor: Actor; send: Send; busy: boolean; report: (message: string) => void
}) {
  const [positionSalt, setPositionSalt] = useState(saltFromNumber(0).toString())
  const [liquidity, setLiquidity] = useState(job.floorL.toString())
  const [positionRange, setPositionRange] = useState<'required' | 'bound'>('required')
  const phase = phaseAt(job, snapshot.now)
  const holder = job.holder === actor.address
  const registered = snapshot.standby.get(job.id)?.some((entry) => entry.vault === actor.address)
  const action = (type: 'accept' | 'recenter' | 'registerStandby' | 'takeOver' | 'deposit' | 'withdraw') => {
    if (!isHex(positionSalt) || size(positionSalt) !== 32) {
      report('Enter a 32-byte salt in hexadecimal.')
      return
    }
    if (type === 'deposit' || type === 'withdraw') {
      const amount = parseAmount(liquidity, 0)
      if (amount === null) {
        report('Enter a whole-number liquidity amount.')
        return
      }
      send(actor, { type, poolId: job.poolId, range: positionRange === 'bound' ? job.range : requiredRange(job), liquidity: amount, salt: positionSalt })
    } else send(actor, { type, jobId: job.id, salt: positionSalt })
  }
  return (
    <>
      <div className="fields">
        <label>Position salt<input value={positionSalt} onChange={(e) => setPositionSalt(e.target.value)} /></label>
        <label>Liquidity (L)<input value={liquidity} inputMode="numeric" onChange={(e) => setLiquidity(e.target.value)} /></label>
        <label>Deposit / withdrawal range<select value={positionRange} onChange={(e) => setPositionRange(e.target.value === 'bound' ? 'bound' : 'required')}><option value="required">Required range</option><option value="bound">Current bound range</option></select></label>
      </div>
      <div className="controls">
        <button disabled={busy} onClick={() => action('deposit')}>Deposit</button>
        <button disabled={busy} onClick={() => action('withdraw')}>Withdraw</button>
        {phase === 'open' && <button className="primary" disabled={busy} onClick={() => action('accept')}>Accept job</button>}
        {phase === 'active' && holder && job.pendingRange && <button className="primary" disabled={busy} onClick={() => action('recenter')}>Recenter</button>}
        {phase === 'active' && holder && !job.exitRequested && <button disabled={busy} onClick={() => send(actor, { type: 'requestExit', jobId: job.id })}>Request exit</button>}
        {phase === 'active' && !holder && isTakeoverOpen(job, snapshot.now, snapshot.timeline) && <button className="primary" disabled={busy} onClick={() => action('takeOver')}>Take over</button>}
        {phase === 'active' && !holder && !registered && <button disabled={busy} onClick={() => action('registerStandby')}>Register standby</button>}
        {registered && <button disabled={busy} onClick={() => send(actor, { type: 'removeStandby', jobId: job.id })}>Withdraw consent</button>}
        <button disabled={busy} onClick={() => send(actor, { type: 'claim', jobId: job.id })}>Claim pay</button>
      </div>
    </>
  )
}

export default function App() {
  const [demo] = useState(() => new DemoClient())
  const [chain, setChain] = useState<ViemClient | null>(null)
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const [filter, setFilter] = useState<(typeof lifecycle)[number]>('all')
  const [selectedId, selectJob] = useState<bigint | null>(null)
  const [actorAddress, selectActor] = useState<Address | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, report] = useState('')
  const [defaults] = useState(envChainConfig)
  const client = chain ?? demo
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot)
  const jobs = snapshot.jobs.filter((job) => filter === 'all' || phaseAt(job, snapshot.now) === filter)
  const selected = jobs.find((job) => job.id === selectedId) ?? jobs[0]
  const actor = snapshot.actors.find((person) => person.address === actorAddress) ?? snapshot.actors[0]

  useEffect(() => () => chain?.dispose(), [chain])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  async function configure(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const result = parseChainConfig({
      rpcUrl: field(data, 'rpc'), hook: field(data, 'hook'), poolManager: field(data, 'manager'),
      vault: field(data, 'vault'), fromBlock: field(data, 'block'),
    })
    if (!result.ok) {
      report(result.error)
      return
    }
    try {
      const { ViemClient } = await import('./chain/viemClient')
      demo.pause()
      setChain(new ViemClient(result.config))
      report('')
    } catch (error) {
      report(error instanceof Error ? error.message : String(error))
    }
  }

  const send: Send = async (person, action) => {
    setBusy(true)
    report('Submitting…')
    try {
      const result = await client.send(person.address, action)
      if (result.ok) report(result.tx ? `Confirmed · ${result.tx}` : 'Action applied to the replay.')
      else {
        const error = describeError(result.error)
        report(`${error.title}. ${error.detail}`)
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <header className="masthead">
        <a href="#board" className="wordmark"><span aria-hidden="true">↔</span> Depth Handoff</a>
        <div className="controls">
          <span className="source">{chain ? 'On-chain' : 'Simulated replay'}</span>
          <button onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? 'Dark' : 'Light'} theme</button>
          {chain && <button onClick={() => { setChain(null); report('') }}>Return to replay</button>}
        </div>
      </header>
      <main>
        <header className="intro">
          <span className="eyebrow">Uniswap v4 · Reactive Network</span>
          <h1>Liquidity jobs</h1>
          <p>Fund a liquidity floor. Track its coverage as vaults hand it off.</p>
        </header>
        {!chain && <ReplayControls demo={demo} />}
        <details className="network">
          <summary>Network and wallet</summary>
          <form className="fields" onSubmit={configure}>
            <label>RPC URL<input name="rpc" defaultValue={defaults.rpcUrl} placeholder="http://127.0.0.1:8545" required /></label>
            <label>Hook address<input name="hook" defaultValue={defaults.hook} required /></label>
            <label>PoolManager<input name="manager" defaultValue={defaults.poolManager} placeholder="Unichain Sepolia default" /></label>
            <label>Reference vault<input name="vault" defaultValue={defaults.vault} /></label>
            <label>Start block<input name="block" defaultValue={defaults.fromBlock} inputMode="numeric" /></label>
            <button className="primary">Load network</button>
            {chain && <button type="button" onClick={() => void chain.connect().catch((error: unknown) => report(String(error)))}>Connect wallet</button>}
          </form>
        </details>
        {(message || snapshot.loadError) && <p className="feedback" role="status">{snapshot.loadError ?? message}</p>}
        <div className="workspace" id="board">
          <section className="board">
            <div className="section-heading"><h2>Job board</h2><span>{jobs.length} {jobs.length === 1 ? 'job' : 'jobs'}</span></div>
            <div className="filters" aria-label="Job status">{lifecycle.map((status) => (
              <button key={status} aria-pressed={filter === status} onClick={() => setFilter(status)}>{status}</button>
            ))}</div>
            {jobs.length === 0 && <p className="empty">No jobs in this view.</p>}
            {jobs.map((job) => {
              const pool = snapshot.pools.get(job.poolId)
              const next = nextRollAt(job, snapshot.now)
              const phase = phaseAt(job, snapshot.now)
              return (
                <button className="job-row" key={job.id.toString()} aria-pressed={job.id === selected?.id} onClick={() => selectJob(job.id)}>
                  <span className="job-row-top"><strong>{pair(pool)}</strong><span className={`phase ${phase}`}>{phase}</span></span>
                  <span className="job-row-meta">#{job.id.toString()} · {formatL(job.floorL)} · {reward(snapshot, job.budget)}</span>
                  <span className="job-row-meta">{pool ? `${formatRangePrices(requiredRange(job), pool)} ${pool.token1.symbol} · ` : ''}{formatDuration(job.term)} term</span>
                  <span className="job-row-meta">{account(snapshot, job.holder)}{next !== null && ` · Roll ${formatDuration(next - snapshot.now)}`}</span>
                </button>
              )
            })}
          </section>
          <div className="main-column">
            {selected && <JobDetail job={selected} snapshot={snapshot} />}
            <section className="operations">
              <div className="section-heading">
                <h2>Manage {actor?.role === 'issuer' ? 'jobs' : 'liquidity'}</h2>
                {actor && <select aria-label="Acting account" value={actor.address} onChange={(e) => selectActor(snapshot.actors.find((person) => person.address === e.target.value)?.address ?? null)}>
                  {snapshot.actors.map((person) => <option key={person.address} value={person.address}>{person.label}</option>)}
                </select>}
              </div>
              {!actor && <p>Connect a wallet or configure a reference vault to send transactions.</p>}
              {actor?.role === 'issuer' && <>
                <IssuerForm snapshot={snapshot} actor={actor} send={send} busy={busy} report={report} />
                {selected?.issuer === actor.address && phaseAt(selected, snapshot.now) === 'open' && <button disabled={busy} onClick={() => send(actor, { type: 'cancelPending', jobId: selected.id })}>Cancel job #{selected.id.toString()}</button>}
                {selected?.issuer === actor.address && selected.status === 'active' && <button disabled={busy} onClick={() => send(actor, { type: 'claim', jobId: selected.id })}>Claim issuer credits</button>}
              </>}
              {selected && actor?.role === 'vault' && <VaultActions key={`${actor.address}-${selected.id}`} job={selected} snapshot={snapshot} actor={actor} send={send} busy={busy} report={report} />}
              {selected && actor && <div className="controls keeper">
                {isRollDue(selected, snapshot.now) && <button disabled={busy} onClick={() => send(actor, { type: 'roll', jobId: selected.id })}>Roll range</button>}
                {isTakeoverOpen(selected, snapshot.now, snapshot.timeline) && <button disabled={busy} onClick={() => send(actor, { type: 'fillExit', jobId: selected.id })}>Fill exit</button>}
              </div>}
            </section>
          </div>
        </div>
      </main>
    </>
  )
}
