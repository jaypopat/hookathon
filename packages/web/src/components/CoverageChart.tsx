import { BarChart, type ChartSeries } from '@/components/dithercn/bar-chart'
import type { DitherColor } from '@/lib/dither'
import type { Snapshot } from '../client/types'
import { shortAddress } from '../domain/format'
import { deriveCoverageSpans, deriveDailyCoverage, type DayCoverage } from '../domain/story'
import type { Address, Job, TimelineEvent } from '../domain/types'

const HOLDER_COLORS: readonly DitherColor[] = ['blue', '--depth-2', 'purple', 'green']
const DAY = 86400

interface CoverageChartProps {
  job: Job
  snapshot: Snapshot
  events: readonly TimelineEvent[]
}

export function CoverageChart({ job, snapshot, events }: CoverageChartProps) {
  const spans = deriveCoverageSpans(job, events, snapshot.now)
  const days = deriveDailyCoverage(job, spans)
  const holders = [...new Set(spans.flatMap((s) => (s.holder ? [s.holder] : [])))]
  const anyPaused = days.some((d) => d.paused > 0)
  const handoffCount = events.filter((e) => e.kind === 'handedOff').length
  const today = Math.min(days.length - 1, Math.max(0, Math.floor((snapshot.now - job.startsAt) / DAY)))

  const labelOf = (addr: Address) => snapshot.labels.get(addr) ?? shortAddress(addr)
  const [firstSeries, ...restSeries]: ChartSeries<DayCoverage>[] = [
    ...holders.map((addr, i) => ({
      label: labelOf(addr),
      value: (d: DayCoverage) => d.hours.get(addr) ?? 0,
      color: HOLDER_COLORS[i % HOLDER_COLORS.length],
    })),
    ...(anyPaused ? [{ label: 'Uncovered', value: (d: DayCoverage) => d.paused, color: 'orange' }] : []),
  ]

  if (!firstSeries || days.length === 0) return null

  const coverageNote = anyPaused
    ? 'Paused after a missed roll'
    : handoffCount > 0
      ? `0s gap across ${handoffCount} ${handoffCount === 1 ? 'handoff' : 'handoffs'}`
      : 'Continuous coverage'

  return (
    <section aria-label="Hours held each day">
      <p className="mb-3 text-xs text-muted-foreground">{coverageNote}</p>
      <BarChart<DayCoverage>
        data={days}
        x={(d) => `D${d.index}`}
        layout="stacked"
        series={[firstSeries, ...restSeries]}
        highlight={today}
        height={230}
        legend
        format={(v) => `${Math.round(v)}h`}
      />
    </section>
  )
}
