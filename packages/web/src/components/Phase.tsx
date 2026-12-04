import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import type { JobPhase } from '../domain/types'

const PHASE: Record<JobPhase, { label: string; className: string }> = {
  open: { label: 'Open', className: 'text-foreground [&>i]:bg-transparent [&>i]:ring-[1.5px] [&>i]:ring-current [&>i]:ring-inset' },
  active: { label: 'Active', className: 'border-depth/30 bg-depth-wash text-depth' },
  expired: { label: 'Expired', className: 'text-muted-foreground' },
  canceled: { label: 'Canceled', className: 'text-muted-foreground' },
}

export function Phase({ phase }: { phase: JobPhase }) {
  const { label, className } = PHASE[phase]
  return (
    <Badge variant="outline" className={cn('gap-1.5', className)}>
      <i aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {label}
    </Badge>
  )
}
