import { Prisma } from '@prisma/client'

import { planDirectPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '@/lib/library/contract'
import { visualMatchIds } from '@/lib/search/visual/search'

import { getFilesExpirationInfo, isExpiryAction } from './expiry'
import {
  anchoredGalleryPage,
  fileListItem,
  fileSort,
} from './gallery-navigation'
import { fileListFilters } from './list-filters'

/**
 * One page of an account's files as `GET /api/files` answers it: the query's
 * filters, order and paging, each file with its pending expiry. The route
 * and the MCP `search_files` tool both read from here, so they list alike.
 */
export async function fileListPage(userId: string, query: URLSearchParams) {
  const page = Number(query.get('page') || '1')
  const requestedLimit = Number(query.get('limit') || DEFAULT_PAGE_SIZE)
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(requestedLimit) ||
    requestedLimit < 1
  )
    throw new HttpError(400, 'Page and limit must be positive integers')
  const limit = Math.min(requestedLimit, MAX_PAGE_SIZE)
  const galleryAnchor = query.get('galleryAnchor')
  const galleryDirection = query.get('galleryDirection')
  if (
    (galleryAnchor !== null || galleryDirection !== null) &&
    (!galleryAnchor ||
      (galleryDirection !== 'next' && galleryDirection !== 'previous'))
  )
    throw new HttpError(
      400,
      'An image anchor and a next or previous direction are required'
    )
  const sortBy = query.get('sortBy') || 'newest'
  const offset = (page - 1) * limit
  if (!Number.isSafeInteger(offset))
    throw new HttpError(400, 'Page is too large')
  const search = query.get('search') || ''
  const { where, sql } = fileListFilters(
    userId,
    query,
    await visualMatchIds(userId, query.get('search'))
  )

  let resultPage
  if (galleryAnchor && galleryDirection) {
    resultPage = await anchoredGalleryPage({
      where,
      sortBy,
      anchorId: galleryAnchor,
      direction: galleryDirection,
      limit,
    })
    if (!resultPage) throw new HttpError(404, 'Image not found')
  } else {
    const { total, files } = await readFilePage(
      userId,
      sql,
      sortBy,
      Prisma.sql`LIMIT ${limit}::int OFFSET ${offset}::bigint`,
      Boolean(search)
    )
    return {
      files,
      pagination: { total, pageCount: Math.ceil(total / limit), page, limit },
    }
  }

  const expirations = await getFilesExpirationInfo(
    resultPage.files.map((file) => file.id)
  )
  return {
    files: resultPage.files.map((file) =>
      fileListItem(file, expirations.get(file.id) ?? null)
    ),
    pagination: resultPage.pagination,
  }
}

type FileListItem = ReturnType<typeof fileListItem>
type FileRow = Omit<
  FileListItem,
  'uploadedAt' | 'expiresAt' | 'expiryAction'
> & {
  uploadedAt: number
  expiry: { at: number; action: string | null } | null
}

const directPool = planDirectPool(
  process.env.DATABASE_URL ?? '',
  process.env.FLARE_PG_POOL_MAX
)
// A list can take long in a large library. Two at a time, and never the last
// connection, so files and short links don't wait for one.
const POOL_LISTS = directPool.ok ? Math.min(2, directPool.plan.max - 1) : 0
let poolLists = 0

async function viaListPool<T>(statement: Prisma.Sql): Promise<T[]> {
  const viaPrisma = () => prisma.$queryRaw<T[]>(statement)
  if (poolLists >= POOL_LISTS) return viaPrisma()
  poolLists++
  try {
    return await viaDirectPool(
      (query) => query<T>(statement.text, statement.values),
      viaPrisma
    )
  } finally {
    poolLists--
  }
}

// PostgreSQL may keep one plan for every account, which sorts a whole library
// for one page of it. This makes that plan look far too expensive to keep.
// Planning for the values at hand drops it, and nothing ever runs it.
const FRESH_PLAN = Prisma.sql`(${true}::boolean
  OR (SELECT COUNT(*) FROM generate_series(1, 1000000000)) > 0)`

const epochMs = (column: Prisma.Sql) =>
  Prisma.sql`(extract(epoch FROM ${column}) * 1000)::bigint`

/**
 * A page's files as `fileListItem` shapes them, and how many match. PostgreSQL
 * puts each file together with its tags and expiry, which costs a tenth of
 * doing it here from Prisma's rows.
 */
async function readFilePage(
  userId: string,
  filters: Prisma.Sql,
  sortBy: string,
  range: Prisma.Sql,
  isSearch: boolean
): Promise<{ total: number; files: FileListItem[] }> {
  const sort = fileSort(sortBy)
  // Both come from the fixed list of sorts, never from the request.
  const place = Prisma.raw(`f."${sort.field}"`)
  const direction = Prisma.raw(sort.direction)
  // The IDs come first, so a page far down doesn't read the rows before it.
  // A search reads every file to find its matches, so its total and its page
  // share one pass.
  const [ids, total] = isSearch
    ? [
        Prisma.sql`hits AS MATERIALIZED (
          SELECT f.id, ${place} AS place FROM "File" f
          WHERE ${FRESH_PLAN} AND ${filters}
        ), ids AS MATERIALIZED (
          SELECT id FROM hits ORDER BY place ${direction}, id ${range}
        )`,
        Prisma.sql`FROM hits`,
      ]
    : [
        Prisma.sql`ids AS MATERIALIZED (
          SELECT f.id FROM "File" f WHERE ${FRESH_PLAN} AND ${filters}
          ORDER BY ${place} ${direction}, f.id ${range}
        )`,
        Prisma.sql`FROM "File" f WHERE ${filters}`,
      ]
  const statement = Prisma.sql`
    WITH ${ids}
    SELECT (SELECT COUNT(*)::int ${total}) AS total,
      COALESCE(json_agg(json_build_object(
        'id', f.id, 'name', f.name, 'urlPath', f."urlPath",
        'mimeType', f."mimeType", 'size', f.size,
        'uploadedAt', ${epochMs(Prisma.sql`f."uploadedAt"`)},
        'visibility', f.visibility, 'views', f.views, 'downloads', f.downloads,
        'folderId', folder.id,
        'user', json_build_object(
          'urlId', (SELECT "urlId" FROM "User" WHERE id = ${userId})),
        'tags', COALESCE((
          SELECT json_agg(json_build_object('id', tag.id, 'name', tag.name)
            ORDER BY tag."normalizedName")
          FROM "VaultFileTag" ft JOIN "VaultTag" tag ON tag.id = ft."tagId"
          WHERE ft."fileId" = f.id AND ft.excluded = false
            AND tag."userId" = f."userId"), '[]'),
        'hasPassword', COALESCE(f.password, '') <> '',
        'expiry', (
          SELECT json_build_object(
            'at', ${epochMs(Prisma.sql`job."scheduledAt"`)},
            'action', job.payload ->> 'action')
          FROM "Event" job
          WHERE job.payload ->> 'fileId' = f.id
            AND jsonb_typeof(job.payload -> 'fileId') = 'string'
            AND job.type IN ('file.schedule-expiration', 'file.expired')
            AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
            AND job."scheduledAt" IS NOT NULL
          ORDER BY job."scheduledAt" LIMIT 1)
      ) ORDER BY ${place} ${direction}, f.id), '[]')::text AS files
    FROM ids JOIN "File" f ON f.id = ids.id
    LEFT JOIN "VaultFolder" folder
      ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"`
  const [row] = await viaListPool<{ total: number; files: string }>(statement)
  return {
    total: row.total,
    files: (JSON.parse(row.files) as FileRow[]).map(({ expiry, ...file }) => ({
      ...file,
      uploadedAt: new Date(file.uploadedAt),
      expiresAt: expiry && new Date(expiry.at),
      expiryAction:
        expiry && (isExpiryAction(expiry.action) ? expiry.action : 'DELETE'),
    })),
  }
}

export async function accountFileTypes(userId: string): Promise<string[]> {
  // Step through the (userId, mimeType) index from one type to the next. A
  // library has a handful of types, so this reads a row for each of them
  // rather than every file.
  const rows = await prisma.$queryRaw<{ mimeType: string }[]>`
    WITH RECURSIVE types AS (
      (SELECT "mimeType" FROM "File" WHERE "userId" = ${userId}
        ORDER BY "mimeType" LIMIT 1)
      UNION ALL
      SELECT (SELECT next."mimeType" FROM "File" next
        WHERE next."userId" = ${userId} AND next."mimeType" > types."mimeType"
        ORDER BY next."mimeType" LIMIT 1)
      FROM types WHERE types."mimeType" IS NOT NULL
    )
    SELECT "mimeType" FROM types WHERE "mimeType" IS NOT NULL
  `
  return rows.map((row) => row.mimeType).sort()
}
