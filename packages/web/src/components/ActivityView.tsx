import { LIVE_TESTNET } from '../chain/testnetPreset'
import type { Snapshot } from '../client/types'
import { describeError } from '../domain/errors'
import { formatAmount, formatDate, formatL, shortAddress } from '../domain/format'
import type { TimelineEvent } from '../domain/types'

interface ActivityViewProps {
  events: readonly TimelineEvent[]
  snapshot: Snapshot
}

const TONE = {
  neutral: 'bg-muted-foreground/40',
  accent: 'bg-depth',
  info: 'bg-depth-2',
  warn: 'bg-warn',
  danger: 'bg-hazard',
} as const

const LABELS: Record<TimelineEvent['kind'], { title: string; tone: keyof typeof TONE }> = {
  posted: { title: 'Job posted', tone: 'neutral' },
  canceled: { title: 'Budget refunded', tone: 'neutral' },
  accepted: { title: 'Position bound', tone: 'accent' },
  rolled: { title: 'Range rolled', tone: 'info' },
  recentered: { title: 'Position recentered', tone: 'accent' },
  rollMissed: { title: 'Roll deadline missed', tone: 'warn' },
  exitRequested: { title: 'Exit requested', tone: 'warn' },
  handedOff: { title: 'Handed off', tone: 'accent' },
  standbyRegistered: { title: 'Standby registered', tone: 'info' },
  standbyRemoved: { title: 'Standby removed', tone: 'neutral' },
  claimed: { title: 'Rewards claimed', tone: 'accent' },
  standbySkipped: { title: 'Standby skipped', tone: 'danger' },
  withdrawn: { title: 'Liquidity withdrawn', tone: 'neutral' },
  reverted: { title: 'Hook vetoed call', tone: 'danger' },
}

export function ActivityView({ events, snapshot }: ActivityViewProps) {
  const name = (addr: string) => snapshot.labels.get(addr as `0x${string}`) ?? shortAddress(addr as `0x${string}`)
  const reward = (amount: bigint) =>
    `${formatAmount(amount, snapshot.rewardToken.decimals)} ${snapshot.rewardToken.symbol}`

  const detailOf = (event: TimelineEvent) => {
    switch (event.kind) {
      case 'accepted':
      case 'exitRequested':
      case 'recentered':
      case 'rollMissed':
        return name(event.holder)
      case 'handedOff':
        return `${name(event.from)} → ${name(event.to)}`
      case 'claimed':
        return `${name(event.account)}, ${reward(event.amount)}`
      case 'standbyRegistered':
      case 'standbyRemoved':
        return name(event.vault)
      case 'standbySkipped':
        return `${name(event.vault)} (${formatL(event.liquidity)})`
      case 'rolled':
        return event.deadline === 0
          ? 'TWAP stayed inside the range'
          : `Ticks ${event.range.lower}..${event.range.upper}`
      case 'reverted':
        return `${name(event.account)}, ${describeError(event.error).title}`
      case 'withdrawn':
        return `${name(event.account)}, ${formatL(event.liquidity)}`
      case 'posted':
        return `${name(event.issuer)}, ${reward(event.budget)}`
      case 'canceled':
        return reward(event.refund)
    }
  }

  if (events.length === 0) {
    return <p className="text-muted-foreground">No events recorded yet.</p>
  }

  return (
    <ol className="divide-y border-y text-sm">
      {events.toReversed().map((event, index) => {
        const meta = LABELS[event.kind]
        return (
          <li
            key={`${event.kind}-${event.at}-${index}`}
            className="grid grid-cols-[8px_1fr_auto] items-baseline gap-x-3.5 gap-y-0.5 py-3 sm:grid-cols-[8px_10rem_1fr_auto]"
          >
            <span aria-hidden="true" className={`size-1.5 -translate-y-px rounded-full ${TONE[meta.tone]}`} />
            <span className="font-medium">{meta.title}</span>
            <span className="col-start-2 row-start-2 min-w-0 text-muted-foreground sm:col-start-3 sm:row-start-1">
              {detailOf(event)}
            </span>
            {event.tx ? (
              <a
                className="col-start-3 row-start-1 font-mono text-xs text-muted-foreground hover:text-depth sm:col-start-4"
                href={`${LIVE_TESTNET.explorerTxBase}${event.tx}`}
                target="_blank"
                rel="noreferrer"
              >
                {event.tx.slice(0, 10)}
              </a>
            ) : (
              <span className="col-start-3 row-start-1 text-xs whitespace-nowrap text-muted-foreground sm:col-start-4">
                {formatDate(event.at)}
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}
