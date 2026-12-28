import { Prisma } from '@prisma/client'

import { prisma } from '@/lib/database/prisma'
import { fileSort } from '@/lib/files/gallery-navigation'
import { fileListFilters } from '@/lib/files/list-filters'
import { HttpError } from '@/lib/http/errors'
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

/**
 * Browsers name some zones as they were called years ago, such as
 * `Asia/Calcutta`, and PostgreSQL can run on zone data without those names.
 */
const zoneMissing = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.meta?.code === '22023'

/** The timeline in the requested zone, or in UTC if PostgreSQL doesn't know that zone. */
export async function fileTimeline(
  userId: string,
  params: URLSearchParams
): Promise<FileTimeline> {
  return readTimeline(userId, params).catch((error) => {
    if (!zoneMissing(error)) throw error
    const inUtc = new URLSearchParams(params)
    inUtc.set('timezone', 'UTC')
    return readTimeline(userId, inUtc)
  })
}

/** A database-clock read plus one aggregate; no file metadata or IDs are loaded. */
async function readTimeline(
  userId: string,
  params: URLSearchParams
): Promise<FileTimeline> {
  const requestedGroup = params.get('groupBy') || 'none'
  if (!isGrouping(requestedGroup))
    throw new HttpError(400, 'groupBy must be none, month, week, or year')
  const timezone = params.get('timezone') || 'UTC'
  try {
    if (/^[+-]/.test(timezone)) throw new Error('Expected IANA time zone')
    new Intl.DateTimeFormat('en', { timeZone: timezone })
  } catch {
    throw new HttpError(400, 'timezone must be a valid IANA time zone')
  }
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
  // Prisma stores DateTime as UTC timestamp without time zone. Work out where
  // the buckets start in the requested local calendar once, from the oldest file
  // to the newest, and let width_bucket place each file between those instants.
  // PostgreSQL weeks start Monday; local interval arithmetic keeps DST
  // weeks/months correct. Begin one bucket early for a repeated midnight.
  // Include one extra boundary at the end: if a midnight was skipped, its
  // UTC instant can read back as 01:00 and shift a calculated end by an hour.
  const rows = await withSearchPlan(Boolean(search), (db) =>
    db.$queryRaw<{ from: Date; to: Date; count: bigint }[]>(Prisma.sql`
      WITH edges AS MATERIALIZED (
        SELECT array_agg(
          start AT TIME ZONE ${timezone} AT TIME ZONE 'UTC' ORDER BY start
        ) AS starts
        FROM (
          SELECT
            min("uploadedAt") AT TIME ZONE 'UTC' AT TIME ZONE ${timezone} AS oldest,
            max("uploadedAt") AT TIME ZONE 'UTC' AT TIME ZONE ${timezone} AS newest
          FROM "File" WHERE "userId" = ${userId}
        ) span,
        generate_series(
          date_trunc(${groupBy}, oldest) - ${interval}, newest + ${interval}, ${interval}
        ) start
      )
      SELECT (SELECT starts FROM edges)[number] AS "from",
        (SELECT starts FROM edges)[number + 1] AS "to",
        count
      FROM (
        SELECT width_bucket(f."uploadedAt", (SELECT starts FROM edges)) AS number,
          COUNT(*) AS count
        FROM "File" f WHERE ${sql}
        GROUP BY number
      ) numbered
      ORDER BY number ${order}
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
