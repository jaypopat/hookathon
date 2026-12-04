import { DonutChart, type DonutSlice } from '@/components/dithercn/donut-chart'
import { EmptyState } from '@/components/dithercn/empty-state'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { DitherColor } from '@/lib/dither'
import type { Snapshot } from '../client/types'
import { formatAmount, shortAddress } from '../domain/format'
import { earned, paySplit } from '../domain/pay'
import type { Address, Job, TimelineEvent } from '../domain/types'

interface PaySplitViewProps {
  job: Job
  snapshot: Snapshot
  events: readonly TimelineEvent[]
}

const SHARE_COLORS: readonly DitherColor[] = ['blue', '--depth-2', 'purple', 'green']

export function PaySplitView({ job, snapshot, events }: PaySplitViewProps) {
  const split = paySplit(job, events, snapshot.now)
  const { decimals, symbol } = snapshot.rewardToken
  const fmt = (amount: bigint) => `${formatAmount(amount, decimals)} ${symbol}`
  const toNumber = (amount: bigint) => Number(amount) / 10 ** decimals
  const nameOf = (account: Address) => snapshot.labels.get(account) ?? shortAddress(account)

  if (split.shares.length === 0) {
    return (
      <EmptyState
        illustration="folder"
        color="blue"
        title="Escrow funded, waiting for a vault"
        description={`${fmt(job.budget)} starts streaming as soon as a vault binds its position.`}
      />
    )
  }

  const colorOf = (index: number, role: string): DitherColor =>
    role === 'issuer' ? 'orange' : (SHARE_COLORS[index % SHARE_COLORS.length] ?? 'blue')

  const slices: DonutSlice[] = [
    ...split.shares.map((share, index) => ({
      label: share.role === 'issuer' ? `${nameOf(share.account)} (refund)` : nameOf(share.account),
      value: toNumber(earned(share)),
      color: colorOf(index, share.role),
    })),
    ...(split.unvested > 0n
      ? [{ label: 'Still streaming', value: toNumber(split.unvested), color: 'grey' as const, fill: 'dotted' as const }]
      : []),
  ]

  return (
    <div className="grid gap-5">
      <div className="flex justify-center">
        <DonutChart
          data={slices}
          label={symbol}
          size={172}
          thickness={0.34}
          format={{ maximumFractionDigits: 0 }}
        />
      </div>

      <Table className="[&_tr>*:first-child]:pl-0 [&_tr>*:last-child]:pr-0">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Account</TableHead>
            <TableHead className="text-right">Earned</TableHead>
            <TableHead className="hidden text-right sm:table-cell">Claimed</TableHead>
            <TableHead className="text-right">Claimable</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {split.shares.map((share) => {
            const total = earned(share)
            const claimable = total > share.claimed ? total - share.claimed : 0n
            return (
              <TableRow key={share.account}>
                <TableCell className="py-2.5 font-medium">
                  {nameOf(share.account)}
                  {share.role === 'issuer' && <span className="ml-2 text-xs text-muted-foreground">refund</span>}
                </TableCell>
                <TableCell className="py-2.5 text-right">{fmt(total)}</TableCell>
                <TableCell className="hidden py-2.5 text-right text-muted-foreground sm:table-cell">
                  {fmt(share.claimed)}
                </TableCell>
                <TableCell className="py-2.5 text-right">{fmt(claimable)}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </div>
  )
}
