import { Prisma } from '@prisma/client'

import { prisma } from '@/lib/database/prisma'
import { fileSort } from '@/lib/files/gallery-navigation'
import { FileListInputError, fileListFilters } from '@/lib/files/list-filters'
import {
  type FileTimeline,
  isDateOrder,
  isGrouping,
} from '@/lib/library/contract'
import { visualMatchIds } from '@/lib/search/visual/search'

const SEARCH_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 60_000 }

/**
 * Run a search read with a transaction-local custom plan so Postgres does not
 * switch to a generic single-threaded index scan after five prepared calls on
 * skewed multi-user libraries.
 */
export function withSearchPlan<T>(
  hasSearch: boolean,
  run: (db: Prisma.TransactionClient | typeof prisma) => Promise<T>
): Promise<T> {
  if (!hasSearch) return run(prisma)
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL plan_cache_mode = 'force_custom_plan'`
    return run(tx)
  }, SEARCH_TRANSACTION_OPTIONS)
}

/** Refuses anything but the name of a time zone, such as `Europe/Berlin`. */
export function checkTimeZone(timezone: string) {
  try {
    if (/^[+-]/.test(timezone)) throw new Error('Expected IANA time zone')
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw new FileListInputError('timezone must be a valid IANA time zone')
  }
}

/** A database-clock read plus one aggregate; no file metadata or IDs are loaded. */
export async function fileTimeline(
  userId: string,
  params: URLSearchParams
): Promise<FileTimeline> {
  const requestedGroup = params.get('groupBy') || 'none'
  if (!isGrouping(requestedGroup))
    throw new FileListInputError('groupBy must be none, month, week, or year')
  const timezone = params.get('timezone') || 'UTC'
  checkTimeZone(timezone)
  // Upload timestamps default to the database clock. Using that same clock
  // avoids hiding new files when a remote database is ahead of the app host.
  const [clock] = await prisma.$queryRaw<{ snapshot: Date }[]>(Prisma.sql`
    SELECT date_trunc('milliseconds', clock_timestamp() AT TIME ZONE 'UTC') AS snapshot
  `)
  const snapshot = clock.snapshot.toISOString()
  const filters = new URLSearchParams(params)
  filters.set('snapshot', snapshot)
  const search = params.get('search') || ''
  const { where, sql } = fileListFilters(
    userId,
    filters,
    await visualMatchIds(userId, params.get('search'))
  )
  const sort = fileSort(params.get('sortBy') || 'newest')
  if (!isDateOrder(sort)) {
    const total = await withSearchPlan(Boolean(search), (db) =>
      db.file.count({ where })
    )
    return {
      total,
      snapshot,
      groupBy: 'none',
      timezone,
      buckets: total
        ? [{ key: 'all', from: null, to: null, count: total, offset: 0 }]
        : [],
    }
  }

  const groupBy = requestedGroup === 'none' ? 'month' : requestedGroup
  const interval = {
    month: Prisma.sql`INTERVAL '1 month'`,
    week: Prisma.sql`INTERVAL '1 week'`,
    year: Prisma.sql`INTERVAL '1 year'`,
  }[groupBy]
  const order = sort.direction === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`
  // Prisma stores DateTime as UTC timestamp without time zone. Truncate in the
  // requested local calendar, then convert both boundaries back to UTC. PostgreSQL
  // weeks start Monday; local interval arithmetic keeps DST weeks/months correct.
  // Truncating straight to the bucket's starting instant converts each row
  // once and sorts 8-byte keys, about a third less work than a local timestamp.
  const rows = await withSearchPlan(Boolean(search), (db) =>
    db.$queryRaw<{ from: Date; to: Date; count: bigint }[]>(Prisma.sql`
      SELECT bucket AT TIME ZONE 'UTC' AS "from",
        ((bucket AT TIME ZONE ${timezone} + ${interval}) AT TIME ZONE ${timezone})
          AT TIME ZONE 'UTC' AS "to",
        count
      FROM (
        SELECT date_trunc(${groupBy}, f."uploadedAt" AT TIME ZONE 'UTC', ${timezone}) AS bucket,
          COUNT(*) AS count
        FROM "File" f WHERE ${sql}
        GROUP BY bucket
      ) buckets
      ORDER BY bucket ${order}
    `)
  )
  let total = 0
  const buckets = rows.map((row) => {
    const offset = total
    const count = Number(row.count)
    total += count
    return {
      key: row.from.toISOString(),
      from: row.from.toISOString(),
      to: row.to.toISOString(),
      count,
      offset,
    }
  })
  return {
    total,
    snapshot,
    groupBy: requestedGroup,
    timezone,
    buckets,
  }
}
