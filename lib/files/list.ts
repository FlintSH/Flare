import { Prisma } from '@prisma/client'

import {
  type DirectSignInRow,
  resolveDirectSignInRow,
  signInCteSql,
} from '@/lib/auth/account'
import { getToken } from '@/lib/auth/jwt'
import { sessionFromSignIn } from '@/lib/auth/server'
import { planDirectPool, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { AccessError, HttpError } from '@/lib/http/errors'
import { requestPermissions } from '@/lib/integrations/bearer-routes'
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '@/lib/library/contract'
import { hasPermission } from '@/lib/permissions/catalog'
import { visualMatchIds } from '@/lib/search/visual/search'

import { getFilesExpirationInfo, isExpiryAction } from './expiry'
import {
  anchoredGalleryPage,
  fileListItem,
  fileSort,
} from './gallery-navigation'
import { fileListFilters } from './list-filters'

function parseListQuery(query: URLSearchParams) {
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
  return {
    page,
    limit,
    offset,
    sortBy,
    search,
    galleryAnchor,
    galleryDirection: galleryDirection as 'next' | 'previous' | null,
  }
}

/**
 * One page of an account's files as `GET /api/files` answers it: the query's
 * filters, order and paging, each file with its pending expiry. The route
 * and the MCP `search_files` tool both read from here, so they list alike.
 */
export async function fileListPage(userId: string, query: URLSearchParams) {
  const {
    page,
    limit,
    offset,
    sortBy,
    search,
    galleryAnchor,
    galleryDirection,
  } = parseListQuery(query)
  const visualIds = search ? await visualMatchIds(userId, search) : []
  const { where, sql } = fileListFilters(userId, query, visualIds)

  if (galleryAnchor && galleryDirection) {
    const resultPage = await anchoredGalleryPage({
      where,
      sortBy,
      anchorId: galleryAnchor,
      direction: galleryDirection,
      limit,
    })
    if (!resultPage) throw new HttpError(404, 'Image not found')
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

  const { total, filesJson } = await readFilePageRaw(
    userId,
    sql,
    sortBy,
    limit,
    offset,
    Boolean(search)
  )
  return {
    files: hydrateFileRows(filesJson),
    pagination: { total, pageCount: Math.ceil(total / limit), page, limit },
  }
}

const FILTER_PARAM_NAMES = [
  'ids',
  'folder',
  'tag',
  'search',
  'types',
  'dateFrom',
  'dateTo',
  'visibility',
  'snapshot',
] as const

function hasAnyFilterParam(query: URLSearchParams): boolean {
  for (let i = 0; i < FILTER_PARAM_NAMES.length; i++) {
    if (query.has(FILTER_PARAM_NAMES[i])) return true
  }
  return false
}

const unfilteredListSqlCache = new Map<string, string>()
const unfilteredListWithSignInSqlCache = new Map<string, string>()

function getUnfilteredListWithSignInSql(sortBy: string): string {
  const sort = fileSort(sortBy)
  const key = `${sort.field}:${sort.direction}`
  let sql = unfilteredListWithSignInSqlCache.get(key)
  if (!sql) {
    const place = `f."${sort.field}"`
    const direction = sort.direction
    sql = `
      WITH signin AS MATERIALIZED (
        ${signInCteSql('$2', '$5', '$6')}
      ), ids AS MATERIALIZED (
        SELECT f.id FROM "File" f
        WHERE ($1::boolean OR (SELECT COUNT(*) FROM generate_series(1, 1000000000)) > 0)
          AND EXISTS (SELECT 1 FROM signin)
          AND f."userId" = $2
        ORDER BY ${place} ${direction}, f.id LIMIT $3::int OFFSET $4::bigint
      )
      SELECT si.*,
        (SELECT COUNT(*)::int FROM "File" f WHERE si."id" IS NOT NULL AND f."userId" = $2) AS "__total",
        COALESCE((
          SELECT json_agg(row_data)
          FROM (
            SELECT f.id, f.name, f."urlPath", f."mimeType", f.size,
              to_char(f."uploadedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "uploadedAt",
              f.visibility, f.views, f.downloads, folder.id AS "folderId",
              ('{"urlId":' || to_json(si."urlId")::text || '}')::json AS "user",
              COALESCE((
                SELECT json_agg(t) FROM (
                  SELECT tag.id, tag.name
                  FROM "VaultFileTag" ft JOIN "VaultTag" tag ON tag.id = ft."tagId"
                  WHERE ft."fileId" = f.id AND ft.excluded = false
                    AND tag."userId" = f."userId"
                  ORDER BY tag."normalizedName"
                ) t
              ), '[]'::json) AS tags,
              COALESCE(f.password, '') <> '' AS "hasPassword",
              to_char(exp."scheduledAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
              CASE
                WHEN exp."scheduledAt" IS NULL THEN NULL
                WHEN exp.action IN ('DELETE', 'SET_PRIVATE') THEN exp.action
                ELSE 'DELETE'
              END AS "expiryAction"
            FROM ids JOIN "File" f ON f.id = ids.id
            LEFT JOIN "VaultFolder" folder
              ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
            LEFT JOIN LATERAL (
              SELECT job."scheduledAt", job.payload ->> 'action' AS action
              FROM "Event" job
              WHERE job.payload ->> 'fileId' = f.id
                AND jsonb_typeof(job.payload -> 'fileId') = 'string'
                AND job.type IN ('file.schedule-expiration', 'file.expired')
                AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
                AND job."scheduledAt" IS NOT NULL
              ORDER BY job."scheduledAt" ASC LIMIT 1
            ) exp ON true
            ORDER BY ${place} ${direction}, f.id
          ) row_data
        ), '[]')::text AS "__files"
      FROM (SELECT 1) AS _
      LEFT JOIN signin si ON true`
    unfilteredListWithSignInSqlCache.set(key, sql)
  }
  return sql
}

/**
 * 1-RTT fast path for unfiltered browser-session `GET /api/files`: combines
 * live session + account + config-revision lookup with the unfiltered page
 * query in a single PostgreSQL round-trip. Returns `null` when preconditions
 * are not met or the direct pool is unavailable so the caller runs the
 * standard path with identical auth/error ordering.
 */
export async function fileListPageJsonWithSession(
  request: Request,
  query: URLSearchParams
): Promise<string | null> {
  if (
    request.headers.get('authorization') ||
    !request.headers.get('cookie') ||
    query.has('galleryAnchor') ||
    query.has('galleryDirection') ||
    hasAnyFilterParam(query) ||
    poolLists >= POOL_LISTS
  ) {
    return null
  }
  let parsed: ReturnType<typeof parseListQuery>
  try {
    parsed = parseListQuery(query)
  } catch {
    return null
  }
  const token = await getToken(request)
  if (!token?.id || !token.sessionId) return null

  poolLists++
  type CombinedRow = Partial<DirectSignInRow> & {
    __total: number
    __files: string
  }
  let row: CombinedRow | null
  try {
    const sql = getUnfilteredListWithSignInSql(parsed.sortBy)
    row = await viaDirectPool<CombinedRow | null>(
      async (directQuery) => {
        const [first] = await directQuery<CombinedRow>(sql, [
          true,
          token.id,
          parsed.limit,
          parsed.offset,
          token.sessionId,
          token.sessionVersion,
        ])
        return first ?? null
      },
      async () => null
    )
  } finally {
    poolLists--
  }
  if (!row) return null
  if (!row.id || !row.sessionId) throw new AccessError(401, 'Unauthorized')

  const { __total, __files, ...signInRow } = row
  const signIn = await resolveDirectSignInRow(
    token,
    signInRow as DirectSignInRow
  )
  const session = await sessionFromSignIn(token, signIn)
  if (!session?.user || session.user.emailAccessRequired) {
    throw new AccessError(401, 'Unauthorized')
  }
  const required = requestPermissions('GET', '/api/files')
  if (
    !required ||
    required.some((permission) => !hasPermission(session.user, permission))
  ) {
    throw new AccessError(
      403,
      'You do not have permission to perform this action.'
    )
  }
  const pageCount = Math.ceil(__total / parsed.limit)
  return `{"data":${__files},"pagination":{"total":${__total},"pageCount":${pageCount},"page":${parsed.page},"limit":${parsed.limit}},"success":true}`
}

function getUnfilteredListSql(sortBy: string, hasOwner: boolean): string {
  const sort = fileSort(sortBy)
  const key = `${sort.field}:${sort.direction}:${hasOwner ? 1 : 0}`
  let sql = unfilteredListSqlCache.get(key)
  if (!sql) {
    const place = `f."${sort.field}"`
    const direction = sort.direction
    const ownerExpr = hasOwner
      ? '$5::json'
      : `(SELECT ('{"urlId":' || to_json("urlId")::text || '}')::json FROM "User" WHERE id = $2)`
    sql = `
      WITH ids AS MATERIALIZED (
        SELECT f.id FROM "File" f
        WHERE ($1::boolean OR (SELECT COUNT(*) FROM generate_series(1, 1000000000)) > 0)
          AND f."userId" = $2
        ORDER BY ${place} ${direction}, f.id LIMIT $3::int OFFSET $4::bigint
      )
      SELECT (SELECT COUNT(*)::int FROM "File" f WHERE f."userId" = $2) AS total,
        COALESCE(json_agg(row_data), '[]')::text AS files
      FROM (
        SELECT f.id, f.name, f."urlPath", f."mimeType", f.size,
          to_char(f."uploadedAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "uploadedAt",
          f.visibility, f.views, f.downloads, folder.id AS "folderId",
          ${ownerExpr} AS "user",
          COALESCE((
            SELECT json_agg(t) FROM (
              SELECT tag.id, tag.name
              FROM "VaultFileTag" ft JOIN "VaultTag" tag ON tag.id = ft."tagId"
              WHERE ft."fileId" = f.id AND ft.excluded = false
                AND tag."userId" = f."userId"
              ORDER BY tag."normalizedName"
            ) t
          ), '[]'::json) AS tags,
          COALESCE(f.password, '') <> '' AS "hasPassword",
          to_char(exp."scheduledAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
          CASE
            WHEN exp."scheduledAt" IS NULL THEN NULL
            WHEN exp.action IN ('DELETE', 'SET_PRIVATE') THEN exp.action
            ELSE 'DELETE'
          END AS "expiryAction"
        FROM ids JOIN "File" f ON f.id = ids.id
        LEFT JOIN "VaultFolder" folder
          ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
        LEFT JOIN LATERAL (
          SELECT job."scheduledAt", job.payload ->> 'action' AS action
          FROM "Event" job
          WHERE job.payload ->> 'fileId' = f.id
            AND jsonb_typeof(job.payload -> 'fileId') = 'string'
            AND job.type IN ('file.schedule-expiration', 'file.expired')
            AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
            AND job."scheduledAt" IS NOT NULL
          ORDER BY job."scheduledAt" ASC LIMIT 1
        ) exp ON true
        ORDER BY ${place} ${direction}, f.id
      ) row_data`
    unfilteredListSqlCache.set(key, sql)
  }
  return sql
}

async function readUnfilteredFilePageDirect(
  userId: string,
  sortBy: string,
  limit: number,
  offset: number,
  ownerUrlId?: string
): Promise<{ total: number; filesJson: string } | null> {
  if (poolLists >= POOL_LISTS) return null
  poolLists++
  try {
    const hasOwner = typeof ownerUrlId === 'string'
    const sql = getUnfilteredListSql(sortBy, hasOwner)
    const params: unknown[] = hasOwner
      ? [true, userId, limit, offset, JSON.stringify({ urlId: ownerUrlId })]
      : [true, userId, limit, offset]
    return await viaDirectPool<{ total: number; filesJson: string } | null>(
      async (query) => {
        const [row] = await query<{ total: number; files: string }>(sql, params)
        return { total: row.total, filesJson: row.files }
      },
      async () => null
    )
  } finally {
    poolLists--
  }
}

/**
 * Same page as `fileListPage`, returning pre-serialized JSON for the HTTP
 * response path so paginated `GET /api/files` avoids parsing and re-stringifying
 * PostgreSQL's JSON output.
 */
export async function fileListPageJson(
  userId: string,
  query: URLSearchParams,
  ownerUrlId?: string
): Promise<string> {
  const {
    page,
    limit,
    offset,
    sortBy,
    search,
    galleryAnchor,
    galleryDirection,
  } = parseListQuery(query)

  if (!galleryAnchor && !galleryDirection && !hasAnyFilterParam(query)) {
    const direct = await readUnfilteredFilePageDirect(
      userId,
      sortBy,
      limit,
      offset,
      ownerUrlId
    )
    if (direct) {
      const pageCount = Math.ceil(direct.total / limit)
      return `{"data":${direct.filesJson},"pagination":{"total":${direct.total},"pageCount":${pageCount},"page":${page},"limit":${limit}},"success":true}`
    }
  }

  const visualIds = search ? await visualMatchIds(userId, search) : []
  const { where, sql } = fileListFilters(userId, query, visualIds)

  if (galleryAnchor && galleryDirection) {
    const resultPage = await anchoredGalleryPage({
      where,
      sortBy,
      anchorId: galleryAnchor,
      direction: galleryDirection,
      limit,
    })
    if (!resultPage) throw new HttpError(404, 'Image not found')
    const expirations = await getFilesExpirationInfo(
      resultPage.files.map((file) => file.id)
    )
    const files = resultPage.files.map((file) =>
      fileListItem(file, expirations.get(file.id) ?? null)
    )
    return JSON.stringify({
      data: files,
      pagination: resultPage.pagination,
      success: true,
    })
  }

  const { total, filesJson } = await readFilePageRaw(
    userId,
    sql,
    sortBy,
    limit,
    offset,
    Boolean(search),
    ownerUrlId
  )
  const pageCount = Math.ceil(total / limit)
  return `{"data":${filesJson},"pagination":{"total":${total},"pageCount":${pageCount},"page":${page},"limit":${limit}},"success":true}`
}

type FileListItem = ReturnType<typeof fileListItem>
type FileRow = Omit<
  FileListItem,
  'uploadedAt' | 'expiresAt' | 'expiryAction'
> & {
  uploadedAt: string | number
  expiresAt?: string | number | null
  expiryAction?: string | null
  expiry?: { at: number; action: string | null } | null
}

function hydrateFileRows(filesJson: string): FileListItem[] {
  return (JSON.parse(filesJson) as FileRow[]).map(
    ({ expiry, expiresAt, expiryAction, ...file }) => {
      if (expiry !== undefined) {
        return {
          ...file,
          uploadedAt: new Date(file.uploadedAt),
          expiresAt: expiry && new Date(expiry.at),
          expiryAction:
            expiry &&
            (isExpiryAction(expiry.action) ? expiry.action : 'DELETE'),
        }
      }
      const parsedExpiry =
        expiresAt !== null && expiresAt !== undefined
          ? new Date(expiresAt)
          : null
      return {
        ...file,
        uploadedAt: new Date(file.uploadedAt),
        expiresAt: parsedExpiry,
        expiryAction:
          parsedExpiry &&
          (isExpiryAction(expiryAction) ? expiryAction : 'DELETE'),
      }
    }
  )
}

const directPool = planDirectPool(
  process.env.DATABASE_URL ?? '',
  process.env.FLARE_PG_POOL_MAX
)
// A list can take long in a large library. Never take the last connection, so
// files and short links don't wait for one.
const POOL_LISTS = directPool.ok ? Math.max(0, directPool.plan.max - 1) : 0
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

const isoUtc = (column: Prisma.Sql) =>
  Prisma.sql`to_char(${column}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/**
 * A page's files as `fileListItem` shapes them, and how many match. PostgreSQL
 * puts each file together with its tags and expiry, which costs a tenth of
 * doing it here from Prisma's rows.
 */
async function readFilePageRaw(
  userId: string,
  filters: Prisma.Sql,
  sortBy: string,
  limit: number,
  offset: number,
  isSearch: boolean,
  ownerUrlId?: string
): Promise<{ total: number; filesJson: string }> {
  const sort = fileSort(sortBy)
  // Both come from the fixed list of sorts, never from the request.
  const place = Prisma.raw(`f."${sort.field}"`)
  const direction = Prisma.raw(sort.direction)
  const range = Prisma.sql`LIMIT ${limit}::int OFFSET ${offset}::bigint`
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
  const ownerJson =
    typeof ownerUrlId === 'string'
      ? Prisma.sql`${JSON.stringify({ urlId: ownerUrlId })}::json`
      : Prisma.sql`(SELECT ('{"urlId":' || to_json("urlId")::text || '}')::json FROM "User" WHERE id = ${userId})`
  const statement = Prisma.sql`
    WITH ${ids}
    SELECT (SELECT COUNT(*)::int ${total}) AS total,
      COALESCE(json_agg(row_data), '[]')::text AS files
    FROM (
      SELECT f.id, f.name, f."urlPath", f."mimeType", f.size,
        ${isoUtc(Prisma.sql`f."uploadedAt"`)} AS "uploadedAt",
        f.visibility, f.views, f.downloads, folder.id AS "folderId",
        ${ownerJson} AS "user",
        COALESCE((
          SELECT json_agg(t) FROM (
            SELECT tag.id, tag.name
            FROM "VaultFileTag" ft JOIN "VaultTag" tag ON tag.id = ft."tagId"
            WHERE ft."fileId" = f.id AND ft.excluded = false
              AND tag."userId" = f."userId"
            ORDER BY tag."normalizedName"
          ) t
        ), '[]'::json) AS tags,
        COALESCE(f.password, '') <> '' AS "hasPassword",
        ${isoUtc(Prisma.sql`exp."scheduledAt"`)} AS "expiresAt",
        CASE
          WHEN exp."scheduledAt" IS NULL THEN NULL
          WHEN exp.action IN ('DELETE', 'SET_PRIVATE') THEN exp.action
          ELSE 'DELETE'
        END AS "expiryAction"
      FROM ids JOIN "File" f ON f.id = ids.id
      LEFT JOIN "VaultFolder" folder
        ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
      LEFT JOIN LATERAL (
        SELECT job."scheduledAt", job.payload ->> 'action' AS action
        FROM "Event" job
        WHERE job.payload ->> 'fileId' = f.id
          AND jsonb_typeof(job.payload -> 'fileId') = 'string'
          AND job.type IN ('file.schedule-expiration', 'file.expired')
          AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
          AND job."scheduledAt" IS NOT NULL
        ORDER BY job."scheduledAt" ASC LIMIT 1
      ) exp ON true
      ORDER BY ${place} ${direction}, f.id
    ) row_data`
  const [row] = await viaListPool<{ total: number; files: string }>(statement)
  return { total: row.total, filesJson: row.files }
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
