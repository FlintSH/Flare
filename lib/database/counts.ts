import { neverSaved, viaDirectPool } from '@/lib/database/pg'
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
 * for a lock here and two servers can't deadlock. A total at the end of its
 * column stays there: an overflow would fail the write for every row.
 */
function totals<Total extends string>(table: string, columns: Total[]) {
  type Counts = Map<string, Record<Total, number>>
  const names = columns.map((name) => `"${name}"`)
  const setClauses = names
    .map((name) => `${name} = LEAST(t.${name}::bigint + e.${name}, 2147483647)`)
    .join(', ')
  const tail = `saved AS (
      UPDATE "${table}" t
      SET ${setClauses}
      FROM e JOIN free ON free."id" = e."id"
      WHERE t."id" = e."id"
      RETURNING t."id"
    ), missed AS MATERIALIZED (
      SELECT e."id" FROM e
      WHERE NOT EXISTS (SELECT 1 FROM saved s WHERE s."id" = e."id")
    )
    SELECT t."id" FROM "${table}" t JOIN missed m ON m."id" = t."id"`
  const text = `WITH e AS MATERIALIZED (
      SELECT *, set_config('synchronous_commit', 'off', true)
      FROM jsonb_to_recordset($1::text::jsonb)
        AS x("id" text, ${names.map((name) => `${name} int`).join(', ')})
    ), free AS MATERIALIZED (
      SELECT t."id" FROM "${table}" t JOIN e ON e."id" = t."id"
      ORDER BY t."id" FOR NO KEY UPDATE OF t SKIP LOCKED
    ), ${tail}`
  const singleColumns = names
    .map((name, index) => `$${index + 2}::int AS ${name}`)
    .join(', ')
  const singleText = `WITH e AS MATERIALIZED (
      SELECT $1::text AS "id", ${singleColumns}, set_config('synchronous_commit', 'off', true)
    ), free AS MATERIALIZED (
      SELECT t."id" FROM "${table}" t JOIN e ON e."id" = t."id"
      FOR NO KEY UPDATE OF t SKIP LOCKED
    ), ${tail}`

  const newBatch = () => ({
    counts: new Map() as Counts,
    visitors: new Set<() => void>(),
  })
  let next = newBatch()
  let writing: Promise<void> | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  /** A write failed. Until `retry` starts the next one, no visitor waits. */
  let failing = false

  function emptyRow(): Record<Total, number> {
    const row = {} as Record<Total, number>
    for (const name of columns) row[name] = 0
    return row
  }

  function addOne(id: string, total: Total) {
    let row = next.counts.get(id)
    if (!row) {
      row = emptyRow()
      next.counts.set(id, row)
    }
    row[total] += 1
  }

  function add(id: string, counted: Partial<Record<Total, number>>) {
    let row = next.counts.get(id)
    if (!row) {
      row = emptyRow()
      next.counts.set(id, row)
    }
    for (const name of columns) {
      const delta = counted[name]
      if (delta) row[name] += delta
    }
  }

  /**
   * PostgreSQL never said whether it saved a write. That write isn't tried
   * again, so nothing is counted twice.
   */
  const mayHaveLost = () =>
    loggers.db.warn(`May have lost some ${columns.join(' and ')}`)

  /**
   * The transaction tells a write that surely failed from one whose commit
   * went unanswered. A PostgreSQL that is stopping says so instead of
   * committing, and a transaction Prisma no longer finds was rolled back. One
   * that expired may have been saved, if its time ran out during the commit.
   * It gets a minute, since a slow database can reach Prisma's 5 seconds.
   */
  function saveWithPrisma(rows: string) {
    let skipped: { id: string }[] | undefined
    return prisma
      .$transaction(
        async (tx) =>
          (skipped = await tx.$queryRawUnsafe<{ id: string }[]>(text, rows)),
        { maxWait: 10_000, timeout: 60_000 }
      )
      .catch((error) => {
        const rolledBack = /due to administrator command|Transaction not found/
        if (!skipped || rolledBack.test(error.message)) throw error
        mayHaveLost()
        return skipped
      })
  }

  /** Adds `counts` to their rows and returns the IDs of those it skipped. */
  async function save(counts: Counts): Promise<Iterable<string>> {
    let serialized: string | undefined
    const serialize = () =>
      (serialized ??= JSON.stringify(
        Array.from(counts, ([id, row]) => ({ id, ...row }))
      ))
    const skipped = await viaDirectPool<{ id: string }[]>(
      (query) => {
        if (counts.size === 1) {
          const [[id, row]] = counts
          const values: unknown[] = [id]
          for (const name of columns) values.push(row[name])
          return query(singleText, values, 'write')
        }
        return query(text, [serialize()], 'write')
      },
      () => saveWithPrisma(serialize()),
      async (error) => {
        if (neverSaved(error)) return saveWithPrisma(serialize())
        mayHaveLost()
        return []
      }
    )
    return skipped.map(({ id }) => id)
  }

  async function write() {
    do {
      const { counts, visitors } = next
      next = newBatch()
      let unsaved: Iterable<string>
      try {
        unsaved = await save(counts)
      } catch (error) {
        loggers.db.error(`Could not save ${columns.join(' and ')} yet`, error)
        unsaved = counts.keys()
        failing = true
      }
      for (const go of visitors) go()
      for (const id of unsaved) add(id, counts.get(id)!)
    } while (next.visitors.size && !failing)
    writing = undefined
    for (const go of next.visitors) go()
    if (next.counts.size)
      retry = setTimeout(start, failing ? FAILED_MS : LOCKED_MS)
  }

  function start() {
    clearTimeout(retry)
    failing = false
    writing ??= write()
  }

  return {
    /**
     * Counts one. Resolves once it is saved, so whoever looks next sees it,
     * and never rejects: a row that is locked, a failed write or a slow
     * database delays the total, not the visitor.
     */
    count(id: string, total: Total): Promise<void> {
      addOne(id, total)
      if (failing) return Promise.resolve()
      return new Promise((resolve) => {
        const { visitors } = next
        const go = () => {
          clearTimeout(enough)
          visitors.delete(go)
          resolve()
        }
        const enough = setTimeout(go, WAIT_MS)
        enough.unref?.()
        visitors.add(go)
        start()
      })
    },
    async settled() {
      const end = Date.now() + SETTLE_MS
      while ((writing || next.counts.size) && Date.now() < end) {
        start()
        await Promise.race([writing, sleep(end - Date.now())])
        if (next.counts.size) await sleep(failing ? WAIT_MS : LOCKED_MS)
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
