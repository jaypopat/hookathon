import { Avatar } from '@/components/dithercn/avatar'
import { EmptyState } from '@/components/dithercn/empty-state'
import { Sparkline } from '@/components/dithercn/sparkline'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Snapshot } from '../client/types'
import { formatAmount, formatDuration, formatL, formatRangePrices, shortAddress, tickToPrice } from '../domain/format'
import { phaseAt, requiredRange } from '../domain/job'
import type { Job, JobPhase } from '../domain/types'
import { Phase } from './Phase'

const FILTERS: readonly { id: 'all' | JobPhase; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'open', label: 'Open' },
  { id: 'expired', label: 'Expired' },
  { id: 'canceled', label: 'Canceled' },
]

interface JobsDirectoryProps {
  snapshot: Snapshot
  filter: 'all' | JobPhase
  onFilter: (next: 'all' | JobPhase) => void
  onSelect: (jobId: bigint) => void
  onOpenPost: () => void
}

export function JobsDirectory({
  snapshot,
  filter,
  onFilter,
  onSelect,
  onOpenPost,
}: JobsDirectoryProps) {
  const jobs = snapshot.jobs.filter(
    (job) => filter === 'all' || phaseAt(job, snapshot.now) === filter,
  )
  const activeCount = snapshot.jobs.filter((j) => phaseAt(j, snapshot.now) === 'active').length
  const totalBudget = snapshot.jobs
    .filter((j) => phaseAt(j, snapshot.now) !== 'canceled')
    .reduce((sum, j) => sum + j.budget, 0n)

  const accountName = (addr: Job['holder']) =>
    addr ? snapshot.labels.get(addr) ?? shortAddress(addr) : 'Nobody yet'

  return (
    <section aria-labelledby="directory-title">
      <header className="flex flex-col items-start justify-between gap-4 border-b pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 id="directory-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Liquidity jobs
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            <strong className="font-semibold text-foreground">{activeCount}</strong> active of{' '}
            <strong className="font-semibold text-foreground">{snapshot.jobs.length}</strong> jobs ·{' '}
            <strong className="font-semibold text-foreground">
              {formatAmount(totalBudget, snapshot.rewardToken.decimals)} {snapshot.rewardToken.symbol}
            </strong>{' '}
            in escrow
          </p>
        </div>
        <Button size="sm" onClick={onOpenPost}>
          Post a job
        </Button>
      </header>

      <Tabs value={filter} onValueChange={(v) => onFilter(v as 'all' | JobPhase)} className="mt-4">
        <TabsList variant="line" className="-ml-[3px]" aria-label="Filter by status">
          {FILTERS.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {jobs.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            illustration="search"
            color="blue"
            title="No jobs match this filter"
            description="Switch filters or post a new liquidity floor job."
          />
        </div>
      ) : (
        <Table className="mt-3 [&_tr>*:first-child]:pl-0 [&_tr>*:last-child]:pr-0">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Pool</TableHead>
              <TableHead className="hidden lg:table-cell">Trend</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Floor</TableHead>
              <TableHead className="hidden md:table-cell">Price range</TableHead>
              <TableHead className="text-right">Budget</TableHead>
              <TableHead className="hidden md:table-cell">Held by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {jobs.map((job) => {
              const pool = snapshot.pools.get(job.poolId)
              const phase = phaseAt(job, snapshot.now)
              const history = snapshot.priceHistory.get(job.poolId) ?? []
              const spark = pool
                ? [...history.slice(-24), [snapshot.now, pool.tick] as const].map(([, t]) =>
                    tickToPrice(t, pool),
                  )
                : []
              const holderName = accountName(job.holder)
              return (
                <TableRow
                  key={job.id.toString()}
                  className="cursor-pointer transition-colors duration-150"
                  onClick={() => onSelect(job.id)}
                >
                  <TableCell className="py-3">
                    <button
                      type="button"
                      className="block text-left font-semibold"
                      onClick={(event) => {
                        event.stopPropagation()
                        onSelect(job.id)
                      }}
                    >
                      {pool ? `${pool.token0.symbol} / ${pool.token1.symbol}` : 'v4 pool'}
                    </button>
                    <span className="text-xs text-muted-foreground">
                      #{job.id.toString()} · {formatDuration(job.term)} {job.epochLength > 0 ? 'rolling' : 'fixed'}
                    </span>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">
                    {spark.length > 1 && pool && (
                      <Sparkline
                        data={spark}
                        label={`${pool.token0.symbol} price trend`}
                        height={24}
                        color={phase === 'active' ? 'blue' : 'grey'}
                        animate={false}
                        className="w-20"
                      />
                    )}
                  </TableCell>
                  <TableCell>
                    <Phase phase={phase} />
                  </TableCell>
                  <TableCell className="text-right font-medium">{formatL(job.floorL)}</TableCell>
                  <TableCell className="hidden text-muted-foreground md:table-cell">
                    {pool ? `${formatRangePrices(requiredRange(job), pool)} ${pool.token1.symbol}` : 'Unknown'}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatAmount(job.budget, snapshot.rewardToken.decimals)}{' '}
                    <span className="text-muted-foreground">{snapshot.rewardToken.symbol}</span>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <span className="inline-flex items-center gap-2">
                      {job.holder && (
                        <Avatar
                          name={holderName}
                          size={22}
                          color={phase === 'active' ? 'blue' : 'grey'}
                        />
                      )}
                      <span>{holderName}</span>
                    </span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </section>
  )
}
