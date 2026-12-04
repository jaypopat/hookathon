import { describe, expect, it } from 'vitest'
import { requiredRange, saltFromNumber } from '../domain/job'
import { SandboxClient } from './sandboxClient'
import { ACTORS, MAIN_JOB_ID } from './script'

const { a, b, c, reactive } = ACTORS
const HOUR = 3600
const mainJob = (client: SandboxClient) => client.getSnapshot().jobs.find((j) => j.id === MAIN_JOB_ID)!

describe('sandbox', () => {
  it('starts with Vault A holding the job and B and C on standby at the floor', () => {
    const snap = new SandboxClient().getSnapshot()
    expect(snap.jobs.find((j) => j.id === MAIN_JOB_ID)?.holder).toBe(a.address)
    expect(snap.standby.get(MAIN_JOB_ID)?.map((e) => e.vault)).toEqual([b.address, c.address])
  })

  it('reverts a withdrawal that would drop the holder below the floor', async () => {
    const client = new SandboxClient()
    const job = mainJob(client)
    const result = await client.send(a.address, {
      type: 'withdraw',
      poolId: job.poolId,
      range: job.range,
      liquidity: 51n,
      salt: job.boundSalt!,
    })
    expect(result).toMatchObject({ ok: false, error: { name: 'BelowFloor' } })
  })

  it('hands the job to the first qualifying standby once the holder asks to exit', async () => {
    const client = new SandboxClient()
    await client.send(a.address, { type: 'requestExit', jobId: MAIN_JOB_ID })
    client.advance(60)
    expect(mainJob(client).holder).toBe(b.address)
    expect(client.getSnapshot().timeline.at(-1)).toMatchObject({ kind: 'handedOff', to: b.address })
  })

  it('skips a standby that slipped below the floor', async () => {
    const client = new SandboxClient()
    const job = mainJob(client)
    await client.send(b.address, {
      type: 'withdraw',
      poolId: job.poolId,
      range: requiredRange(job),
      liquidity: 1n,
      salt: saltFromNumber(1),
    })
    await client.send(a.address, { type: 'requestExit', jobId: MAIN_JOB_ID })
    client.advance(60)
    expect(mainJob(client).holder).toBe(c.address)
  })

  it('rolls the range as Reactive when an epoch ends', () => {
    const client = new SandboxClient()
    client.advance(24 * HOUR)
    const rolls = client.getSnapshot().timeline.filter((e) => e.kind === 'rolled' && e.at > client.seededAt)
    expect(rolls.length).toBeGreaterThan(0)
    expect(client.getSnapshot().timeline.some((e) => e.kind === 'reverted' && e.account === reactive.address)).toBe(false)
  })

  it('resets to the seeded state', async () => {
    const client = new SandboxClient()
    await client.send(a.address, { type: 'requestExit', jobId: MAIN_JOB_ID })
    client.advance(60)
    client.reset()
    expect(mainJob(client).holder).toBe(a.address)
    expect(client.getSnapshot().now).toBe(client.seededAt)
  })
})
