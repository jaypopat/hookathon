import { Avatar } from '@/components/dithercn/avatar'
import { EmptyState } from '@/components/dithercn/empty-state'
import { ProgressBar } from '@/components/dithercn/progress-bar'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { DitherColor } from '@/lib/dither'
import { cn } from '@/lib/utils'
import type { Action, Snapshot } from '../client/types'
import { formatL } from '../domain/format'
import { isTakeoverOpen } from '../domain/job'
import { deriveVaultLanes, type VaultLane } from '../domain/story'
import type { Address, Job, TimelineEvent } from '../domain/types'

interface VaultFloorViewProps {
  job: Job
  snapshot: Snapshot
  events: readonly TimelineEvent[]
  busy: boolean
  onAction: (vault: Address, action: Action, done: string) => void
}

const STATUS: Record<VaultLane['status'], { label: string; color: DitherColor; text: string }> = {
  bound: { label: 'Holding', color: 'blue', text: 'text-depth' },
  'exit-requested': { label: 'Leaving, still locked', color: 'orange', text: 'text-warn' },
  'standby-ready': { label: 'Standby', color: '--depth-2', text: 'text-muted-foreground' },
  'standby-short': { label: 'Below floor', color: 'pink', text: 'text-hazard' },
  released: { label: 'Released', color: 'grey', text: 'text-muted-foreground' },
}

export function VaultFloorView({
  job,
  snapshot,
  events,
  busy,
  onAction,
}: VaultFloorViewProps) {
  const lanes = deriveVaultLanes(job, snapshot, events)
  const maxL = lanes.reduce((max, lane) => (lane.liquidity > max ? lane.liquidity : max), job.floorL)
  const scaleMax = Number(maxL) * 1.18
  const floorPct = (Number(job.floorL) / scaleMax) * 100

  if (lanes.length === 0) {
    return (
      <EmptyState
        illustration="box"
        color="blue"
        title="No vaults bound yet"
        description="Once a vault deposits at least the floor in range and accepts, it appears here."
      />
    )
  }

  return (
    <section aria-label="Vault liquidity against the floor">
      <ul className="divide-y border-b">
        {lanes.map((lane) => {
          const status = STATUS[lane.status]
          const isBound = lane.status === 'bound' || lane.status === 'exit-requested'
          return (
            <li key={lane.address} className="py-4 first:pt-2">
              <div className="flex items-center gap-3">
                <Avatar name={lane.label} size={32} color={status.color} ring={isBound} />
                <strong className="text-sm font-semibold">{lane.label}</strong>
                <span className={cn('text-xs', status.text)}>{status.label}</span>
                <span className="ml-auto text-sm font-medium">{formatL(lane.liquidity)}</span>
                <VaultMenu
                  lane={lane}
                  job={job}
                  takeoverOpen={isTakeoverOpen(job, snapshot.now, snapshot.timeline)}
                  disabled={busy}
                  onAction={onAction}
                />
              </div>

              <div className="relative mt-3.5">
                <ProgressBar
                  label={`${lane.label} liquidity`}
                  hideLabel
                  value={Number(lane.liquidity)}
                  max={scaleMax}
                  valueText={formatL(lane.liquidity)}
                  color={status.color}
                />
                <span
                  aria-hidden="true"
                  className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-foreground/80"
                  style={{ left: `${floorPct}%` }}
                />
              </div>

              {lane.lastVeto && lane.lastVeto.error.name === 'BelowFloor' && (
                <p className="veto-enter mt-2.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-hazard">
                  <span className="font-medium">Hook reverted withdrawal</span>
                  <code className="font-mono text-[11px] text-muted-foreground">
                    BelowFloor(jobId={lane.lastVeto.error.jobId.toString()}, currentL=
                    {lane.lastVeto.error.currentL.toString()}, floorL=
                    {lane.lastVeto.error.floorL.toString()})
                  </code>
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

const STEP = 10n

function VaultMenu({
  lane,
  job,
  takeoverOpen,
  disabled,
  onAction,
}: {
  lane: VaultLane
  job: Job
  takeoverOpen: boolean
  disabled: boolean
  onAction: (vault: Address, action: Action, done: string) => void
}) {
  const { address, label, salt, range, liquidity, status } = lane
  const isBound = status === 'bound' || status === 'exit-requested'
  const onStandby = status === 'standby-ready' || status === 'standby-short'
  const act = (action: Action, done: string) => () => onAction(address, action, done)
  const move = (type: 'deposit' | 'withdraw', amount: bigint) =>
    salt ? ({ type, poolId: job.poolId, range, liquidity: amount, salt } as const) : null
  const add = move('deposit', STEP)
  const remove = move('withdraw', STEP)
  const breach = isBound ? move('withdraw', liquidity - job.floorL + 1n) : null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="-my-1 -mr-1.5" disabled={disabled} aria-label={`${label} actions`}>
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-muted-foreground">Act as {label}</DropdownMenuLabel>
        {add && <DropdownMenuItem onSelect={act(add, `${label} added 10 L`)}>Add 10 L</DropdownMenuItem>}
        {remove && <DropdownMenuItem onSelect={act(remove, `${label} removed 10 L`)}>Remove 10 L</DropdownMenuItem>}
        {breach && (
          <DropdownMenuItem variant="destructive" onSelect={act(breach, `${label} withdrew`)}>
            Withdraw below the floor
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        {status === 'bound' && (
          <DropdownMenuItem onSelect={act({ type: 'requestExit', jobId: job.id }, `${label} asked to exit`)}>
            Request exit
          </DropdownMenuItem>
        )}
        {onStandby && takeoverOpen && salt && (
          <DropdownMenuItem onSelect={act({ type: 'takeOver', jobId: job.id, salt }, `${label} took over the job`)}>
            Take over
          </DropdownMenuItem>
        )}
        {onStandby && (
          <DropdownMenuItem onSelect={act({ type: 'removeStandby', jobId: job.id }, `${label} left standby`)}>
            Leave standby
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={act({ type: 'claim', jobId: job.id }, `${label} claimed its pay`)}>
          Claim pay
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
