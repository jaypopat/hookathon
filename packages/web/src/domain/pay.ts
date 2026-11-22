import type { Address, Job, Seconds, TimelineEvent } from './types'

/** `PayMath.vested`: linear in elapsed time, floored, and exactly `budget` from the end of the term on. */
export function vested(budget: bigint, elapsed: Seconds, term: Seconds): bigint {
  if (elapsed <= 0) return 0n
  if (elapsed >= term) return budget
  return (budget * BigInt(elapsed)) / BigInt(term)
}

export function vestedAt(job: Job, at: Seconds): bigint {
  if (job.status !== 'active' || job.startsAt === 0) return 0n
  return vested(job.budget, Math.min(at, job.endsAt) - job.startsAt, job.term)
}

export interface Stint {
  from: Seconds
  /** Null while the account still holds the job. */
  to: Seconds | null
}

export interface PayShare {
  account: Address
  role: 'holder' | 'issuer'
  stints: Stint[]
  /** Checkpointed into the account's credits. */
  credited: bigint
  /** Vested since the last checkpoint and owed to this account at the next one. */
  accruing: bigint
  claimed: bigint
}

export interface PaySplit {
  shares: PayShare[]
  vested: bigint
  unvested: bigint
}

/**
 * Replays the hook's checkpoints over a job's timeline. A checkpoint credits whoever is being paid with the pay
 * vested since the last one. The holder is paid unless it missed a roll deadline, in which case pay from the
 * deadline on goes to the issuer until the holder recenters or a successor takes over.
 */
export function paySplit(job: Job, timeline: readonly TimelineEvent[], now: Seconds): PaySplit {
  const shares = new Map<Address, PayShare>()
  const share = (account: Address, role: PayShare['role']) => {
    let s = shares.get(account)
    if (!s) {
      s = { account, role, stints: [], credited: 0n, accruing: 0n, claimed: 0n }
      shares.set(account, s)
    }
    return s
  }

  let accounted = 0n
  let payee: Address | null = null
  let holder: Address | null = null
  const checkpoint = (at: Seconds) => {
    if (!payee) return
    const v = vestedAt(job, at)
    share(payee, payee === holder ? 'holder' : 'issuer').credited += v - accounted
    accounted = v
  }

  for (const e of timeline) {
    switch (e.kind) {
      case 'accepted':
        holder = payee = e.holder
        share(e.holder, 'holder').stints.push({ from: e.at, to: null })
        break
      case 'handedOff': {
        checkpoint(e.at)
        const out = share(e.from, 'holder').stints.at(-1)
        if (out) out.to = e.at
        share(e.to, 'holder').stints.push({ from: e.at, to: null })
        holder = payee = e.to
        break
      }
      case 'rollMissed':
        checkpoint(Math.min(e.deadline, e.at))
        payee = job.issuer
        checkpoint(e.at)
        break
      case 'recentered':
        checkpoint(e.at)
        payee = holder
        break
      case 'rolled':
        checkpoint(e.at)
        if (e.deadline === 0) payee = holder
        break
      case 'claimed':
        checkpoint(e.at)
        share(e.account, e.account === job.issuer ? 'issuer' : 'holder').claimed += e.amount
        break
      default:
        break
    }
  }

  const total = vestedAt(job, now)
  const deadline = job.pendingRange?.deadline
  if (holder && payee === holder && deadline !== undefined && deadline < job.endsAt && now > deadline) {
    const untilDeadline = vestedAt(job, deadline)
    if (untilDeadline > accounted) share(holder, 'holder').accruing = untilDeadline - accounted
    share(job.issuer, 'issuer').accruing = total - (untilDeadline > accounted ? untilDeadline : accounted)
    return { shares: [...shares.values()], vested: total, unvested: job.budget - total }
  }
  if (payee && total > accounted) share(payee, payee === holder ? 'holder' : 'issuer').accruing = total - accounted
  return { shares: [...shares.values()], vested: total, unvested: job.budget - total }
}

export function earned(share: PayShare): bigint {
  return share.credited + share.accruing
}
