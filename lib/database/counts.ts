import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

/** When a row somebody else had locked, or a write that failed, is tried again. */
const LOCKED_MS = 100
const FAILED_MS = 5_000
/** The longest a visitor waits for the write. */
const WAIT_MS = 1_000
/** The longest a stopping server waits for the last writes. */
const SETTLE_MS = 5_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Totals of one table. Whatever is counted while a write runs goes out in the
 * next one, for all rows together, so a burst costs a few commits.
 *
 * PostgreSQL answers before the commit is on disk: if it crashes, the last
 * moment's counts can be lost. `set_config` holds for the whole transaction,
 * so this statement must never share one. It sits in `e` because every row of
 * `e` is read; in a WHERE it can be skipped.
 *
 * A row somebody else has locked is skipped and tried again, so nothing waits
 * for a lock here and two servers can't deadlock.
 */
function totals<Total extends string>(table: string, columns: Total[]) {
  type Counts = Map<string, Record<Total, number>>
  const names = columns.map((name) => `"${name}"`)
  const text = `WITH e AS MATERIALIZED (
      SELECT *, set_config('synchronous_commit', 'off', true)
      FROM jsonb_to_recordset($1::text::jsonb)
        AS x("id" text, ${names.map((name) => `${name} int`).join(', ')})
    ), free AS MATERIALIZED (
      SELECT t."id" FROM "${table}" t JOIN e ON e."id" = t."id"
      ORDER BY t."id" FOR NO KEY UPDATE OF t SKIP LOCKED
    ), saved AS (
      UPDATE "${table}" t
      SET ${names.map((name) => `${name} = t.${name} + e.${name}`).join(', ')}
      FROM e JOIN free ON free."id" = e."id"
      WHERE t."id" = e."id"
      RETURNING t."id"
    )
    SELECT t."id" FROM "${table}" t JOIN e ON e."id" = t."id"
    WHERE t."id" NOT IN (SELECT "id" FROM saved)`

  const newBatch = () => ({
    counts: new Map() as Counts,
    visitors: [] as (() => void)[],
  })
  let next = newBatch()
  let writing: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined

  function add(id: string, counted: Partial<Record<Total, number>>) {
    const row = next.counts.get(id)
    next.counts.set(
      id,
      Object.fromEntries(
        columns.map((name) => [name, (row?.[name] ?? 0) + (counted[name] ?? 0)])
      ) as Record<Total, number>
    )
  }

  /** Adds `counts` to their rows and returns the IDs of those it skipped. */
  async function save(counts: Counts): Promise<Iterable<string>> {
    const rows = JSON.stringify(
      Array.from(counts, ([id, row]) => ({ id, ...row }))
    )
    const skipped = await viaDirectPool<{ id: string }[]>(
      (query) => query(text, [rows], 'write'),
      () => prisma.$queryRawUnsafe(text, rows),
      // The write may have been saved before its connection broke, and
      // nothing is counted twice.
      async () => []
    )
    return skipped.map(({ id }) => id)
  }

  async function write() {
    let pause: number
    do {
      const { counts, visitors } = next
      next = newBatch()
      pause = LOCKED_MS
      let unsaved: Iterable<string>
      try {
        unsaved = await save(counts)
      } catch (error) {
        loggers.db.error(`Could not save ${columns.join(' and ')} yet`, error)
        unsaved = counts.keys()
        pause = FAILED_MS
      }
      for (const go of visitors) go()
      for (const id of unsaved) add(id, counts.get(id)!)
    } while (next.visitors.length)
    writing = undefined
    if (next.counts.size) retry = setTimeout(start, pause)
  }

  function start() {
    clearTimeout(retry)
    writing ??= write()
  }

  return {
    /**
     * Counts one. Resolves once it is saved, so whoever looks next sees it,
     * and never rejects: a row that is locked, a failed write or a slow
     * database delays the total, not the visitor.
     */
    count(id: string, total: Total): Promise<void> {
      add(id, { [total]: 1 } as Partial<Record<Total, number>>)
      return new Promise((resolve) => {
        const enough = setTimeout(resolve, WAIT_MS)
        next.visitors.push(() => {
          clearTimeout(enough)
          resolve()
        })
        start()
      })
    },
    async settled() {
      const end = Date.now() + SETTLE_MS
      while ((writing || next.counts.size) && Date.now() < end) {
        start()
        await Promise.race([writing, sleep(end - Date.now())])
        if (next.counts.size) await sleep(LOCKED_MS)
      }
    },
  }
}

const files = totals('File', ['views', 'downloads'])
const links = totals('ShortenedUrl', ['clicks'])

export const countFile = files.count
export const countClick = (id: string) => links.count(id, 'clicks')

/** Saves what is still waiting. Called when the server stops. */
export async function countsSettled() {
  await Promise.all([files.settled(), links.settled()])
}
