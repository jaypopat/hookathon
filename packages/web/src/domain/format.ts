import type { Address, Pool, Range, Seconds } from './types'

const MINUTE = 60
const HOUR = 3600
const DAY = 86400

/** A token amount with thousands grouping and at most `maxFraction` decimals, trailing zeros dropped. */
export function formatAmount(value: bigint, decimals: number, maxFraction = 2): string {
  const negative = value < 0n
  const abs = negative ? -value : value
  const unit = 10n ** BigInt(decimals)
  const whole = abs / unit
  const shown = Math.min(maxFraction, decimals)
  const fraction = ((abs % unit) * 10n ** BigInt(shown)) / unit
  const fractionText = shown === 0 ? '' : fraction.toString().padStart(shown, '0').replace(/0+$/, '')
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '−' : ''}${grouped}${fractionText ? `.${fractionText}` : ''}`
}

export function parseAmount(text: string, decimals: number): bigint | null {
  const clean = text.replaceAll(',', '').trim()
  if (!/^\d+(\.\d*)?$/.test(clean)) return null
  const [whole, fraction = ''] = clean.split('.')
  if (fraction.length > decimals) return null
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0')
}

/** Liquidity units, grouped. */
export function formatL(value: bigint): string {
  return `${formatAmount(value, 0)} L`
}

/** "9d", "1d 4h", "4h 20m", "45s". Zero and negative render as "now". */
export function formatDuration(seconds: Seconds): string {
  if (seconds <= 0) return 'now'
  const d = Math.floor(seconds / DAY)
  const h = Math.floor((seconds % DAY) / HOUR)
  const m = Math.floor((seconds % HOUR) / MINUTE)
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`
  if (m > 0) return `${m}m`
  return `${Math.floor(seconds)}s`
}

/** Elapsed time since `origin` on a day clock: "Day 3, 04:20". Day 0 is the first day. */
export function formatDayClock(at: Seconds, origin: Seconds): string {
  const offset = at - origin
  const sign = offset < 0 ? '−' : ''
  const abs = Math.abs(offset)
  const day = Math.floor(abs / DAY)
  const h = Math.floor((abs % DAY) / HOUR)
  const m = Math.floor((abs % HOUR) / MINUTE)
  return `${sign}Day ${day}, ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export function formatDate(at: Seconds): string {
  return new Date(at * 1000).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  })
}

/** Price of token0 in token1 at `tick`, adjusted for decimals. */
export function tickToPrice(tick: number, pool: Pool): number {
  return 1.0001 ** tick * 10 ** (pool.token0.decimals - pool.token1.decimals)
}

/** Four significant digits, grouped, without exponent notation for ordinary prices. */
export function formatPrice(price: number): string {
  if (price === 0) return '0'
  const digits = Math.max(0, 3 - Math.floor(Math.log10(Math.abs(price))))
  return price.toLocaleString('en-US', { maximumFractionDigits: Math.min(digits, 8), minimumFractionDigits: 0 })
}

export function formatRangePrices(range: Range, pool: Pool): string {
  return `${formatPrice(tickToPrice(range.lower, pool))}–${formatPrice(tickToPrice(range.upper, pool))}`
}

export function shortAddress(address: Address): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}

export function shortHex(hex: string): string {
  return `${hex.slice(0, 8)}…${hex.slice(-6)}`
}

export const SECONDS = { MINUTE, HOUR, DAY } as const
