import { useId, useRef } from 'react'
import { DitherPattern } from '@/lib/dither'
import { cn } from '@/lib/utils'
import type { Snapshot } from '../client/types'
import { formatDate, formatPrice, formatRangePrices, tickToPrice } from '../domain/format'
import { requiredRange } from '../domain/job'
import { deriveChartPins, deriveRangeSegments } from '../domain/story'
import type { Job, Pool, Seconds, TimelineEvent } from '../domain/types'

interface RangeRollChartProps {
  job: Job
  pool: Pool
  events: readonly TimelineEvent[]
  snapshot: Snapshot
}

const W = 680
const H = 250
const PAD = { top: 16, right: 64, bottom: 22, left: 10 }
const PLOT_W = W - PAD.left - PAD.right
const PLOT_H = H - PAD.top - PAD.bottom

export function RangeRollChart({ job, pool, events, snapshot }: RangeRollChartProps) {
  const patternId = `dh${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const svgRef = useRef<SVGSVGElement>(null)
  const crossLineRef = useRef<SVGLineElement>(null)
  const crossDotRef = useRef<SVGCircleElement>(null)
  const readoutRef = useRef<HTMLDivElement>(null)

  const range = requiredRange(job)
  const history = snapshot.priceHistory.get(pool.id) ?? []
  const posted = events.find((e) => e.kind === 'posted')
  const windowStart = posted ? posted.at : job.startsAt || (history[0]?.[0] ?? snapshot.now)

  const samples = [...history, [snapshot.now, pool.tick] as const].filter(
    ([at]) => at >= windowStart - 3600 && at <= snapshot.now,
  )
  const start = samples[0]?.[0] ?? windowStart
  const duration = Math.max(1, snapshot.now - start)

  const segments = deriveRangeSegments(job, events, start, snapshot.now)
  const pins = deriveChartPins(events, snapshot).filter((p) => p.at >= start && p.at <= snapshot.now)

  const allTicks = [
    range.lower,
    range.upper,
    ...samples.map(([, tick]) => tick),
    ...segments.flatMap((s) => [s.range.lower, s.range.upper]),
  ]
  const rawMin = Math.min(...allTicks)
  const rawMax = Math.max(...allTicks)
  const padTick = Math.max(120, Math.round((rawMax - rawMin) * 0.14))
  const minTick = rawMin - padTick
  const maxTick = rawMax + padTick
  const tickSpan = Math.max(1, maxTick - minTick)

  const xOf = (at: Seconds) => PAD.left + PLOT_W * ((at - start) / duration)
  const yOf = (tick: number) => PAD.top + PLOT_H * (1 - (tick - minTick) / tickSpan)

  const polylinePoints = samples.map(([at, tick]) => `${xOf(at).toFixed(1)},${yOf(tick).toFixed(1)}`).join(' ')

  const tickAtTime = (at: Seconds): number => {
    if (samples.length === 0) return pool.tick
    if (at <= samples[0][0]) return samples[0][1]
    for (let i = 1; i < samples.length; i++) {
      if (at <= samples[i][0]) {
        const [t0, k0] = samples[i - 1]
        const [t1, k1] = samples[i]
        return t1 === t0 ? k1 : k0 + ((k1 - k0) * (at - t0)) / (t1 - t0)
      }
    }
    return samples[samples.length - 1][1]
  }

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current
    const line = crossLineRef.current
    const dot = crossDotRef.current
    const readout = readoutRef.current
    if (!svg || !line || !dot || !readout || samples.length === 0) return

    const rect = svg.getBoundingClientRect()
    const relX = ((event.clientX - rect.left) / rect.width) * W
    const clampedX = Math.max(PAD.left, Math.min(PAD.left + PLOT_W, relX))
    const at = Math.round(start + ((clampedX - PAD.left) / PLOT_W) * duration)
    const tick = Math.round(tickAtTime(at))
    const cy = yOf(tick)

    line.setAttribute('x1', clampedX.toFixed(1))
    line.setAttribute('x2', clampedX.toFixed(1))
    line.style.opacity = '1'

    dot.setAttribute('cx', clampedX.toFixed(1))
    dot.setAttribute('cy', cy.toFixed(1))
    dot.style.opacity = '1'

    const inRange = tick >= range.lower && tick <= range.upper
    readout.textContent = `${formatDate(at)} UTC · ${formatPrice(tickToPrice(tick, pool))} ${pool.token1.symbol} (${inRange ? 'in band' : 'outside'})`
    readout.style.opacity = '1'
  }

  const handlePointerLeave = () => {
    if (crossLineRef.current) crossLineRef.current.style.opacity = '0'
    if (crossDotRef.current) crossDotRef.current.style.opacity = '0'
    if (readoutRef.current) readoutRef.current.style.opacity = '0'
  }

  const yGridTicks = [
    minTick + tickSpan * 0.15,
    minTick + tickSpan * 0.5,
    minTick + tickSpan * 0.85,
  ]
  const inBandNow = pool.tick >= range.lower && pool.tick <= range.upper

  return (
    <section aria-label="Price and required range">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">
            {formatPrice(tickToPrice(pool.tick, pool))} {pool.token1.symbol}
          </span>{' '}
          <span className={cn(!inBandNow && 'text-hazard')}>
            {inBandNow ? 'inside' : 'outside'} {formatRangePrices(range, pool)}
          </span>
        </span>
        <div ref={readoutRef} className="opacity-0 transition-opacity duration-120" aria-live="polite" />
      </div>

      <svg
        ref={svgRef}
        className="block h-auto w-full touch-pan-y"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Pool price against stepped required liquidity range"
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        <defs>
          <DitherPattern id={`${patternId}-bound`} level={0.18} cell={2.5} color="--depth" background="--depth-wash" />
          <DitherPattern id={`${patternId}-pending`} level={0.09} cell={2.5} color="--depth" />
        </defs>

        {yGridTicks.map((tick) => {
          const y = yOf(tick)
          return (
            <g key={tick}>
              <line
                className="stroke-border"
                x1={PAD.left}
                x2={PAD.left + PLOT_W}
                y1={y}
                y2={y}
              />
              <text className="fill-muted-foreground text-[10.5px]" x={PAD.left + PLOT_W + 8} y={y + 3.5}>
                {formatPrice(tickToPrice(tick, pool))}
              </text>
            </g>
          )
        })}

        {segments.map((seg, i) => {
          const x1 = xOf(seg.from)
          const x2 = xOf(seg.to)
          const yTop = yOf(seg.range.upper)
          const yBot = yOf(seg.range.lower)
          const width = Math.max(1, x2 - x1)
          const height = Math.max(1, yBot - yTop)
          return (
            <g key={`${seg.kind}-${seg.from}-${i}`}>
              <rect
                fill={`url(#${patternId}-${seg.kind})`}
                x={x1}
                y={yTop}
                width={width}
                height={height}
              />
              <line
                className={seg.kind === 'pending' ? 'range-edge-pending' : 'range-edge'}
                x1={x1}
                x2={x2}
                y1={yTop}
                y2={yTop}
              />
              <line
                className={seg.kind === 'pending' ? 'range-edge-pending' : 'range-edge'}
                x1={x1}
                x2={x2}
                y1={yBot}
                y2={yBot}
              />
            </g>
          )
        })}

        {polylinePoints && <polyline className="price-stroke" points={polylinePoints} />}

        <circle
          className="fill-background stroke-foreground stroke-[1.5]"
          cx={xOf(snapshot.now)}
          cy={yOf(pool.tick)}
          r="5.5"
        />
        <circle
          className="fill-foreground"
          cx={xOf(snapshot.now)}
          cy={yOf(pool.tick)}
          r="2.8"
        />

        {pins.map((pin, index) => {
          const px = xOf(pin.at)
          const py = yOf(tickAtTime(pin.at))
          return (
            <g key={`${pin.kind}-${pin.at}-${index}`} className={`chart-pin pin-${pin.kind}`}>
              <title>{`${pin.label}: ${pin.detail}`}</title>
              <line className="pin-stem" x1={px} x2={px} y1={py} y2={PAD.top + PLOT_H} />
              <circle className="pin-dot" cx={px} cy={py} r="4" />
            </g>
          )
        })}

        <line
          ref={crossLineRef}
          className="pointer-events-none stroke-muted-foreground opacity-0 transition-opacity duration-120"
          x1={PAD.left}
          x2={PAD.left}
          y1={PAD.top}
          y2={PAD.top + PLOT_H}
        />
        <circle
          ref={crossDotRef}
          className="pointer-events-none fill-foreground opacity-0 transition-opacity duration-120"
          cx={PAD.left}
          cy={PAD.top}
          r="3.5"
        />
      </svg>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <svg width="14" height="10" aria-hidden="true">
            <rect width="14" height="10" fill={`url(#${patternId}-bound)`} />
            <path d="M0 .5h14M0 9.5h14" className="range-edge" />
          </svg>
          Required range
        </span>
        {segments.some((seg) => seg.kind === 'pending') && (
          <span className="inline-flex items-center gap-1.5">
            <svg width="14" height="10" aria-hidden="true">
              <rect width="14" height="10" fill={`url(#${patternId}-pending)`} />
              <path d="M0 .5h14M0 9.5h14" className="range-edge-pending" />
            </svg>
            Next range
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-3.5 rounded-full bg-foreground" />
          Spot
        </span>
      </div>
    </section>
  )
}
