import { expect, it, vi } from 'vitest'
import { LogHistory } from './logHistory'

it('resumes an interrupted backfill and replaces recent logs after a reorg', async () => {
  const history = new LogHistory<{ blockNumber: bigint; id: string }>(1n, 20n)
  const old = { blockNumber: 5n, id: 'old' }
  const recent = { blockNumber: 29n, id: 'recent' }
  const replacement = { ...recent, id: 'replacement' }
  const fetch = vi.fn<(from: bigint, to: bigint) => Promise<(typeof old)[]>>()
    .mockResolvedValueOnce([old])
    .mockRejectedValueOnce(new Error('429'))
    .mockResolvedValueOnce([recent])
    .mockResolvedValueOnce([replacement])

  await expect(history.read(30n, fetch)).rejects.toThrow('429')
  expect(await history.read(35n, fetch)).toEqual([old, recent])
  expect(await history.read(41n, fetch)).toEqual([old, replacement])
  expect(fetch.mock.calls).toEqual([[1n, 20n], [21n, 30n], [19n, 35n], [24n, 41n]])
})
