import { encodeErrorResult, toFunctionSelector } from 'viem'
import { describe, expect, it } from 'vitest'
import { describeError, ERROR_NAMES } from '../domain/errors'
import { errorAbi } from './abi'
import { parseChainConfig } from './config'
import { decodeRevertData } from './decode'

const HOOK = '0x0000000000000000000000000000000000000a00'

describe('decodeRevertData', () => {
  it('unwraps BelowFloor from the WrappedError PoolManager raises around a hook revert', () => {
    const reason = encodeErrorResult({ abi: errorAbi, errorName: 'BelowFloor', args: [3n, 150n, 100n] })
    const wrapped = encodeErrorResult({
      abi: errorAbi,
      errorName: 'WrappedError',
      args: [HOOK, toFunctionSelector('beforeRemoveLiquidity(address,(address,address,uint24,int24,address),(int24,int24,int256,bytes32),bytes)'), reason, '0xa9e35b2f'],
    })
    expect(decodeRevertData(wrapped)).toEqual({ name: 'BelowFloor', jobId: 3n, currentL: 150n, floorL: 100n })
  })

  it('decodes errors with arguments and without', () => {
    expect(decodeRevertData(encodeErrorResult({ abi: errorAbi, errorName: 'PositionTooSmall', args: [99n, 100n] }))).toEqual({
      name: 'PositionTooSmall',
      liquidity: 99n,
      floorL: 100n,
    })
    expect(decodeRevertData(encodeErrorResult({ abi: errorAbi, errorName: 'NotOwner' }))).toEqual({ name: 'NotOwner' })
  })

  it('reports unknown revert data instead of throwing', () => {
    expect(decodeRevertData('0xdeadbeef').name).toBe('Unknown')
  })

  it('has copy for every spec error', () => {
    for (const name of ['BelowFloor', 'NotHolder', 'NotPending', 'NotActive', 'PositionTooSmall', 'PositionAlreadyBound', 'NoPendingRange', 'NoExitOpen', 'TooEarlyToRoll', 'BadParams']) {
      expect(ERROR_NAMES).toContain(name)
      expect(errorAbi.some((e) => e.name === name)).toBe(true)
    }
    expect(describeError({ name: 'BelowFloor', jobId: 3n, currentL: 100n, floorL: 100n }).detail).toContain('100 L')
  })
})

describe('parseChainConfig', () => {
  it('needs an RPC URL and a hook address', () => {
    expect(parseChainConfig({}).ok).toBe(false)
    expect(parseChainConfig({ rpcUrl: 'http://127.0.0.1:8545' })).toEqual({ ok: false, error: 'Set the hook address.' })
    expect(parseChainConfig({ rpcUrl: 'http://127.0.0.1:8545', hook: 'nope' })).toEqual({ ok: false, error: 'The hook address is not an address.' })
  })

  it('defaults to the Unichain Sepolia PoolManager', () => {
    const parsed = parseChainConfig({ rpcUrl: 'http://127.0.0.1:8545', hook: HOOK, fromBlock: '12' })
    expect(parsed).toMatchObject({ ok: true, config: { poolManager: '0x00B036B58a818B1BC34d502D3fE730Db729e62AC', fromBlock: 12n, vault: null } })
  })

  it('respects the public Unichain Sepolia log range limit', () => {
    const config = { rpcUrl: 'https://sepolia.unichain.org/', hook: HOOK }
    expect(parseChainConfig(config)).toMatchObject({ ok: true, config: { logChunk: 1000n } })
    expect(parseChainConfig({ ...config, logChunk: '10000' })).toMatchObject({ ok: true, config: { logChunk: 1000n } })
    expect(parseChainConfig({ ...config, logChunk: '250' })).toMatchObject({ ok: true, config: { logChunk: 250n } })
  })
})
