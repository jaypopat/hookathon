const RECENT_BLOCKS = 12n

/** Revisit the latest blocks while retaining older logs and completed backfill requests. */
export class LogHistory<T extends { blockNumber: bigint }> {
  private readonly confirmed: T[] = []
  private readonly chunkSize: bigint
  private nextBlock: bigint

  constructor(fromBlock: bigint, chunkSize: bigint) {
    this.nextBlock = fromBlock
    this.chunkSize = chunkSize
  }

  async read(latest: bigint, fetch: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>): Promise<T[]> {
    const confirmedThrough = latest - RECENT_BLOCKS
    const recent: T[] = []
    for (let from = this.nextBlock; from <= latest;) {
      const chunkEnd = from + this.chunkSize - 1n
      const to = chunkEnd < latest ? chunkEnd : latest
      const logs = await fetch(from, to)
      for (const log of logs) {
        if (log.blockNumber <= confirmedThrough) this.confirmed.push(log)
        else recent.push(log)
      }
      const confirmedEnd = to < confirmedThrough ? to : confirmedThrough
      if (confirmedEnd >= from) this.nextBlock = confirmedEnd + 1n
      from = to + 1n
    }
    return [...this.confirmed, ...recent]
  }
}
