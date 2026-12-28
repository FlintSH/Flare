import {
  type DirectSignInRow,
  resolveDirectSignInRow,
  signInCteSql,
} from '@/lib/auth/account'
import type { AuthJWT } from '@/lib/auth/jwt'
import { type Session, sessionFromSignIn } from '@/lib/auth/server'
import { escapeLike } from '@/lib/database/like'
import { type DirectQuery, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { viaSpareConnection } from '@/lib/database/spare-connection'
import { getFilesExpirationInfo, isExpiryAction } from '@/lib/files/expiry'
import {
  fileListItem,
  fileListSelect,
  fileOrderBy,
} from '@/lib/files/gallery-navigation'
import { AccessError } from '@/lib/http/errors'
import { searchOwnShortLinks } from '@/lib/links/service'
import type { ShortLink } from '@/lib/links/url'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'

import { FIND_LIMIT, FIND_OCR_MINIMUM, type FoundFolder } from './contract'
import { visualMatches } from './visual/search'

type SearchFileItem = ReturnType<typeof fileListItem>

type RawSearchFile = Omit<
  SearchFileItem,
  'uploadedAt' | 'expiresAt' | 'expiryAction'
> & {
  uploadedAt: string
  expiresAt: string | null
  expiryAction: string | null
}

const ISO_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`

const fileRowSelect = (ownerExpr: string) => `
  json_build_object(
    'id', f.id,
    'name', f.name,
    'urlPath', f."urlPath",
    'mimeType', f."mimeType",
    'size', f.size,
    'uploadedAt', to_char(f."uploadedAt", ${ISO_FMT}),
    'visibility', f.visibility,
    'views', f.views,
    'downloads', f.downloads,
    'folderId', folder.id,
    'user', ${ownerExpr},
    'tags', COALESCE((
      SELECT json_agg(json_build_object('id', tag.id, 'name', tag.name)
        ORDER BY tag."normalizedName" ASC)
      FROM "VaultFileTag" ft
      JOIN "VaultTag" tag ON tag.id = ft."tagId"
      WHERE ft."fileId" = f.id AND ft.excluded = false
        AND tag."userId" = f."userId"
    ), '[]'::json),
    'hasPassword', COALESCE(f.password, '') <> '',
    'expiresAt', to_char(exp."scheduledAt", ${ISO_FMT}),
    'expiryAction', CASE
      WHEN exp."scheduledAt" IS NULL THEN NULL
      WHEN exp.action IN ('DELETE', 'SET_PRIVATE') THEN exp.action
      ELSE 'DELETE'
    END
  )`

const EXPIRY_LATERAL = `
  LEFT JOIN LATERAL (
    SELECT job."scheduledAt", job.payload ->> 'action' AS action
    FROM "Event" job
    WHERE job.payload ->> 'fileId' = f.id
      AND jsonb_typeof(job.payload -> 'fileId') = 'string'
      AND job.type IN ('file.schedule-expiration', 'file.expired')
      AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
      AND job."scheduledAt" IS NOT NULL
    ORDER BY job."scheduledAt" ASC LIMIT 1
  ) exp ON true`

function buildSearchSql(useTrgm: boolean, hasOwner: boolean): string {
  const nameCond = useTrgm
    ? 'lower(f."name") LIKE lower($2)'
    : 'f."name" ILIKE $2'
  const ocrCond = useTrgm
    ? 'lower(f."ocrText") LIKE lower($2)'
    : 'f."ocrText" ILIKE $2'
  // As text first: Bun.SQL encodes a string for a json parameter once more.
  const rowSelect = fileRowSelect(
    hasOwner
      ? '$7::text::json'
      : `(SELECT json_build_object('urlId', "urlId") FROM "User" WHERE id = $1)`
  )
  return `
    WITH named AS MATERIALIZED (
      SELECT f.id, 1 AS tier, f."uploadedAt"
      FROM "File" f
      WHERE $3::boolean AND f."userId" = $1 AND ${nameCond}
      ORDER BY f."uploadedAt" DESC, f.id ASC
      LIMIT $5::int
    ), ocr AS MATERIALIZED (
      SELECT f.id, 2 AS tier, f."uploadedAt"
      FROM "File" f
      WHERE $3::boolean AND $4::boolean
        AND (SELECT count(*) FROM named) < $5::int
        AND f."userId" = $1 AND ${ocrCond}
        AND NOT EXISTS (SELECT 1 FROM named n WHERE n.id = f.id)
      ORDER BY f."uploadedAt" DESC, f.id ASC
      LIMIT $5::int - (SELECT count(*) FROM named)
    ), picked AS MATERIALIZED (
      SELECT id, tier, "uploadedAt" FROM named
      UNION ALL
      SELECT id, tier, "uploadedAt" FROM ocr
    )
    SELECT
      (SELECT count(*)::int FROM picked) AS "fileCount",
      COALESCE((
        SELECT json_agg(${rowSelect} ORDER BY p.tier ASC, f."uploadedAt" DESC, f.id ASC)
        FROM picked p
        JOIN "File" f ON f.id = p.id
        LEFT JOIN "VaultFolder" folder
          ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
        ${EXPIRY_LATERAL}
      ), '[]'::json)::text AS files,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', l.id,
          'shortCode', l."shortCode",
          'targetUrl', l."targetUrl",
          'clicks', l.clicks,
          'createdAt', to_char(l."createdAt", ${ISO_FMT}),
          'userId', l."userId"
        ) ORDER BY l."createdAt" DESC)
        FROM (
          SELECT id, "shortCode", "targetUrl", clicks, "createdAt", "userId"
          FROM "ShortenedUrl"
          WHERE $6::boolean AND "userId" = $1
            AND ("shortCode" ILIKE $2 OR "targetUrl" ILIKE $2)
          ORDER BY "createdAt" DESC
          LIMIT $5::int
        ) l
      ), '[]'::json)::text AS links,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', vf.id,
          'name', vf.name,
          'parentId', vf."parentId"
        ) ORDER BY vf."normalizedName" ASC, vf.id ASC)
        FROM (
          SELECT id, name, "parentId", "normalizedName"
          FROM "VaultFolder"
          WHERE $3::boolean AND "userId" = $1 AND name ILIKE $2
          ORDER BY "normalizedName" ASC, id ASC
          LIMIT $5::int
        ) vf
      ), '[]'::json)::text AS folders`
}

const SEARCH_SQL_TRGM = buildSearchSql(true, false)
const SEARCH_SQL_ILIKE = buildSearchSql(false, false)
const SEARCH_SQL_TRGM_OWNER = buildSearchSql(true, true)
const SEARCH_SQL_ILIKE_OWNER = buildSearchSql(false, true)

function buildSearchWithSignInSql(useTrgm: boolean): string {
  const nameCond = useTrgm
    ? 'lower(f."name") LIKE lower($2)'
    : 'f."name" ILIKE $2'
  const ocrCond = useTrgm
    ? 'lower(f."ocrText") LIKE lower($2)'
    : 'f."ocrText" ILIKE $2'
  const rowSelect = fileRowSelect(`json_build_object('urlId', si."urlId")`)
  return `
    WITH signin AS MATERIALIZED (
      ${signInCteSql('$1', '$5', '$6')}
    ), named AS MATERIALIZED (
      SELECT f.id, 1 AS tier, f."uploadedAt"
      FROM "File" f
      WHERE EXISTS (SELECT 1 FROM signin) AND f."userId" = $1 AND ${nameCond}
      ORDER BY f."uploadedAt" DESC, f.id ASC
      LIMIT $4::int
    ), ocr AS MATERIALIZED (
      SELECT f.id, 2 AS tier, f."uploadedAt"
      FROM "File" f
      WHERE EXISTS (SELECT 1 FROM signin) AND $3::boolean
        AND (SELECT count(*) FROM named) < $4::int
        AND f."userId" = $1 AND ${ocrCond}
        AND NOT EXISTS (SELECT 1 FROM named n WHERE n.id = f.id)
      ORDER BY f."uploadedAt" DESC, f.id ASC
      LIMIT $4::int - (SELECT count(*) FROM named)
    ), picked AS MATERIALIZED (
      SELECT id, tier, "uploadedAt" FROM named
      UNION ALL
      SELECT id, tier, "uploadedAt" FROM ocr
    )
    SELECT si.*,
      (SELECT count(*)::int FROM picked) AS "__fileCount",
      COALESCE((
        SELECT json_agg(${rowSelect} ORDER BY p.tier ASC, f."uploadedAt" DESC, f.id ASC)
        FROM picked p
        JOIN "File" f ON f.id = p.id
        LEFT JOIN "VaultFolder" folder
          ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
        ${EXPIRY_LATERAL}
      ), '[]'::json)::text AS "__files",
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', l.id,
          'shortCode', l."shortCode",
          'targetUrl', l."targetUrl",
          'clicks', l.clicks,
          'createdAt', to_char(l."createdAt", ${ISO_FMT}),
          'userId', l."userId"
        ) ORDER BY l."createdAt" DESC)
        FROM (
          SELECT id, "shortCode", "targetUrl", clicks, "createdAt", "userId"
          FROM "ShortenedUrl"
          WHERE si."id" IS NOT NULL AND "userId" = $1
            AND ("shortCode" ILIKE $2 OR "targetUrl" ILIKE $2)
          ORDER BY "createdAt" DESC
          LIMIT $4::int
        ) l
      ), '[]'::json)::text AS "__links",
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', vf.id,
          'name', vf.name,
          'parentId', vf."parentId"
        ) ORDER BY vf."normalizedName" ASC, vf.id ASC)
        FROM (
          SELECT id, name, "parentId", "normalizedName"
          FROM "VaultFolder"
          WHERE si."id" IS NOT NULL AND "userId" = $1 AND name ILIKE $2
          ORDER BY "normalizedName" ASC, id ASC
          LIMIT $4::int
        ) vf
      ), '[]'::json)::text AS "__folders"
    FROM (SELECT 1) AS _
    LEFT JOIN signin si ON true`
}

const SEARCH_WITH_SIGNIN_TRGM = buildSearchWithSignInSql(true)
const SEARCH_WITH_SIGNIN_ILIKE = buildSearchWithSignInSql(false)

/**
 * 1-RTT fast path for browser-session `POST /api/search`: combines live
 * session + account + config-revision lookup with the search query in one
 * PostgreSQL round-trip, gated on `EXISTS (SELECT 1 FROM signin)`.
 * Returns `null` when the direct pool is unavailable so the caller runs the
 * standard path.
 */
export async function findOwnContentJsonWithSignIn(
  token: AuthJWT,
  query: string,
  afterSession: (session: Session) => Promise<void>
): Promise<string | null> {
  if (!token.sessionId || query.includes('\0')) return null
  const pattern = `%${escapeLike(query)}%`
  const useTrgm = /[\p{L}\p{N}]{3}/u.test(query)
  type CombinedRow = Partial<DirectSignInRow> & {
    __fileCount: number
    __files: string
    __links: string
    __folders: string
  }
  const row = await viaSpareConnection<CombinedRow | null>(
    async (directQuery) => {
      const [first] = await directQuery<CombinedRow>(
        useTrgm ? SEARCH_WITH_SIGNIN_TRGM : SEARCH_WITH_SIGNIN_ILIKE,
        [
          token.id,
          pattern,
          query.length >= FIND_OCR_MINIMUM,
          FIND_LIMIT,
          token.sessionId,
          token.sessionVersion,
        ]
      )
      return first ?? null
    },
    async () => null
  )
  if (!row) return null
  if (!row.id || !row.sessionId) {
    throw new AccessError(401, 'Authentication required')
  }
  const { __fileCount, __files, __links, __folders, ...signInRow } = row
  const signIn = await resolveDirectSignInRow(
    token,
    signInRow as DirectSignInRow
  )
  const session = await sessionFromSignIn(token, signIn)
  if (!session?.user || session.user.emailAccessRequired) {
    throw new AccessError(401, 'Authentication required')
  }
  await afterSession(session)

  const { user } = session
  const canFiles = hasPermission(user, 'files.read')
  const canLinks = hasPermission(user, 'links.read')
  const linksJson = canLinks ? __links : 'null'
  const foldersJson = canFiles ? __folders : 'null'
  if (!canFiles && !canLinks) {
    return `{"data":{"files":null,"links":null,"folders":null}}`
  }
  if (
    !canFiles ||
    __fileCount >= FIND_LIMIT ||
    query.length < FIND_OCR_MINIMUM
  ) {
    return `{"data":{"files":${canFiles ? __files : 'null'},"links":${linksJson},"folders":${foldersJson}}}`
  }

  const visual = await visualMatches(user.id, query)
  if (!visual.length) {
    return `{"data":{"files":${__files},"links":${linksJson},"folders":${foldersJson}}}`
  }
  const files = (JSON.parse(__files) as RawSearchFile[]).map(hydrateFile)
  const taken = new Set(files.map(({ id }) => id))
  const candidates = visual
    .map(({ fileId }) => fileId)
    .filter((id) => !taken.has(id))
    .slice(0, FIND_LIMIT * 4)
  if (!candidates.length) {
    return `{"data":{"files":${__files},"links":${linksJson},"folders":${foldersJson}}}`
  }
  const shown = await fetchVisualFiles(
    user.id,
    candidates,
    signIn.account.urlId
  )
  const byId = new Map(shown.map((file) => [file.id, file]))
  const alike = candidates.flatMap((id) => byId.get(id) ?? [])
  files.push(...alike.slice(0, FIND_LIMIT - files.length))
  return `{"data":{"files":${JSON.stringify(files)},"links":${linksJson},"folders":${foldersJson}}}`
}

const VISUAL_FILE_ROW_SELECT = fileRowSelect(
  `COALESCE($3::text::json, (SELECT json_build_object('urlId', "urlId") FROM "User" WHERE id = $1))`
)

const VISUAL_FILES_SQL = `
  WITH picked AS MATERIALIZED (
    SELECT value AS id FROM jsonb_array_elements_text($2::text::jsonb)
  )
  SELECT COALESCE(json_agg(${VISUAL_FILE_ROW_SELECT}), '[]'::json)::text AS files
  FROM picked p
  JOIN "File" f ON f.id = p.id AND f."userId" = $1
  LEFT JOIN "VaultFolder" folder
    ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
  ${EXPIRY_LATERAL}`

function hydrateFile(row: RawSearchFile): SearchFileItem {
  return {
    ...row,
    uploadedAt: new Date(row.uploadedAt),
    expiresAt: row.expiresAt !== null ? new Date(row.expiresAt) : null,
    expiryAction:
      row.expiresAt !== null
        ? isExpiryAction(row.expiryAction)
          ? row.expiryAction
          : 'DELETE'
        : null,
  }
}

interface DirectSearchRow {
  fileCount: number
  files: string
  links: string
  folders: string
}

async function runDirectSearch(
  query: DirectQuery,
  userId: string,
  search: string,
  canFiles: boolean,
  canLinks: boolean,
  ownerUrlId?: string
): Promise<DirectSearchRow> {
  const pattern = `%${escapeLike(search)}%`
  const useTrgm = /[\p{L}\p{N}]{3}/u.test(search)
  const hasOwner = typeof ownerUrlId === 'string'
  const sql = hasOwner
    ? useTrgm
      ? SEARCH_SQL_TRGM_OWNER
      : SEARCH_SQL_ILIKE_OWNER
    : useTrgm
      ? SEARCH_SQL_TRGM
      : SEARCH_SQL_ILIKE
  const params: unknown[] = [
    userId,
    pattern,
    canFiles,
    search.length >= FIND_OCR_MINIMUM,
    FIND_LIMIT,
    canLinks,
  ]
  if (hasOwner) params.push(JSON.stringify({ urlId: ownerUrlId }))
  const [row] = await query<DirectSearchRow>(sql, params)
  return row
}

async function fetchVisualFiles(
  userId: string,
  candidates: string[],
  ownerUrlId?: string
): Promise<SearchFileItem[]> {
  return viaDirectPool(
    async (directQuery) => {
      const ownerJson =
        typeof ownerUrlId === 'string'
          ? JSON.stringify({ urlId: ownerUrlId })
          : null
      const [row] = await directQuery<{ files: string }>(VISUAL_FILES_SQL, [
        userId,
        JSON.stringify(candidates),
        ownerJson,
      ])
      return (JSON.parse(row.files) as RawSearchFile[]).map(hydrateFile)
    },
    async () => {
      const rows = await prisma.file.findMany({
        where: { userId, id: { in: candidates } },
        select: fileListSelect(userId),
      })
      const expirations = await getFilesExpirationInfo(rows.map(({ id }) => id))
      return rows.map((file) =>
        fileListItem(file, expirations.get(file.id) ?? null)
      )
    }
  )
}

/**
 * Same search as `findOwnContent`, returning the pre-serialized `{"data":...}`
 * JSON string directly when PostgreSQL's direct pool answered with no visual
 * merge required, avoiding parse + Date + stringify churn on `POST /api/search`.
 */
export async function findOwnContentJson(
  user: PermissionSubject & { id: string },
  query: string,
  ownerUrlId?: string
): Promise<string> {
  const canFiles = hasPermission(user, 'files.read')
  const canLinks = hasPermission(user, 'links.read')
  if ((!canFiles && !canLinks) || query.includes('\0')) {
    return `{"data":{"files":${canFiles ? '[]' : 'null'},"links":${canLinks ? '[]' : 'null'},"folders":${canFiles ? '[]' : 'null'}}}`
  }

  const row = await viaSpareConnection<DirectSearchRow | null>(
    (directQuery) =>
      runDirectSearch(
        directQuery,
        user.id,
        query,
        canFiles,
        canLinks,
        ownerUrlId
      ),
    async () => null
  )

  if (!row) return JSON.stringify({ data: await findOwnContent(user, query) })

  const linksJson = canLinks ? row.links : 'null'
  const foldersJson = canFiles ? row.folders : 'null'
  if (
    !canFiles ||
    row.fileCount >= FIND_LIMIT ||
    query.length < FIND_OCR_MINIMUM
  ) {
    return `{"data":{"files":${canFiles ? row.files : 'null'},"links":${linksJson},"folders":${foldersJson}}}`
  }

  const visual = await visualMatches(user.id, query)
  if (!visual.length) {
    return `{"data":{"files":${row.files},"links":${linksJson},"folders":${foldersJson}}}`
  }

  const files = (JSON.parse(row.files) as RawSearchFile[]).map(hydrateFile)
  const taken = new Set(files.map(({ id }) => id))
  const candidates = visual
    .map(({ fileId }) => fileId)
    .filter((id) => !taken.has(id))
    .slice(0, FIND_LIMIT * 4)
  if (!candidates.length) {
    return `{"data":{"files":${row.files},"links":${linksJson},"folders":${foldersJson}}}`
  }

  const shown = await fetchVisualFiles(user.id, candidates, ownerUrlId)
  const byId = new Map(shown.map((file) => [file.id, file]))
  const alike = candidates.flatMap((id) => byId.get(id) ?? [])
  files.push(...alike.slice(0, FIND_LIMIT - files.length))
  return `{"data":{"files":${JSON.stringify(files)},"links":${linksJson},"folders":${foldersJson}}}`
}

/**
 * What Find shows for a few typed characters: the account's own files
 * (by name, and by the text found in images once the query is long enough
 * to be worth scanning for), links and folders, a handful of each. Each
 * group needs what the account would need to list it anywhere else.
 */
export async function findOwnContent(
  user: PermissionSubject & { id: string },
  query: string
) {
  const canFiles = hasPermission(user, 'files.read')
  const canLinks = hasPermission(user, 'links.read')
  if ((!canFiles && !canLinks) || query.includes('\0')) {
    return {
      files: canFiles ? [] : null,
      links: canLinks ? [] : null,
      folders: canFiles ? [] : null,
    }
  }

  const row = await viaSpareConnection<DirectSearchRow | null>(
    (directQuery) =>
      runDirectSearch(directQuery, user.id, query, canFiles, canLinks),
    async () => null
  )

  if (row) {
    const files = canFiles
      ? (JSON.parse(row.files) as RawSearchFile[]).map(hydrateFile)
      : null
    const links = canLinks ? (JSON.parse(row.links) as ShortLink[]) : null
    const folders = canFiles ? (JSON.parse(row.folders) as FoundFolder[]) : null
    if (
      canFiles &&
      files &&
      files.length < FIND_LIMIT &&
      query.length >= FIND_OCR_MINIMUM
    ) {
      const taken = new Set(files.map(({ id }) => id))
      const candidates = (await visualMatches(user.id, query))
        .map(({ fileId }) => fileId)
        .filter((id) => !taken.has(id))
        .slice(0, FIND_LIMIT * 4)
      if (candidates.length) {
        const shown = await fetchVisualFiles(user.id, candidates)
        const byId = new Map(shown.map((file) => [file.id, file]))
        const alike = candidates.flatMap((id) => byId.get(id) ?? [])
        files.push(...alike.slice(0, FIND_LIMIT - files.length))
      }
    }
    return { files, links, folders }
  }

  const contains = { contains: escapeLike(query), mode: 'insensitive' as const }

  const [files, links, folders] = await Promise.all([
    canFiles ? findOwnFiles(user.id, query) : [],
    canLinks ? searchOwnShortLinks(user.id, query, FIND_LIMIT) : [],
    canFiles
      ? prisma.vaultFolder.findMany({
          where: { userId: user.id, name: contains },
          orderBy: [{ normalizedName: 'asc' }, { id: 'asc' }],
          take: FIND_LIMIT,
          select: { id: true, name: true, parentId: true },
        })
      : [],
  ])

  const expirations = await getFilesExpirationInfo(files.map(({ id }) => id))
  return {
    files: canFiles
      ? files.map((file) =>
          fileListItem(file, expirations.get(file.id) ?? null)
        )
      : null,
    links: canLinks ? links : null,
    folders: canFiles ? folders : null,
  }
}

/**
 * Files named like the query first, newest first; then, from three
 * characters, newer files whose image text matches; then images and videos
 * that look like what the query describes, closest first, to fill the rest.
 */
async function findOwnFiles(userId: string, query: string) {
  const contains = { contains: escapeLike(query), mode: 'insensitive' as const }
  const select = fileListSelect(userId)
  const named = await prisma.file.findMany({
    where: { userId, name: contains },
    orderBy: fileOrderBy('newest'),
    take: FIND_LIMIT,
    select,
  })
  if (named.length === FIND_LIMIT || query.length < FIND_OCR_MINIMUM)
    return named
  const read = await prisma.file.findMany({
    where: {
      userId,
      ocrText: contains,
      id: { notIn: named.map(({ id }) => id) },
    },
    orderBy: fileOrderBy('newest'),
    take: FIND_LIMIT - named.length,
    select,
  })
  const found = [...named, ...read]
  if (found.length === FIND_LIMIT) return found
  const taken = new Set(found.map(({ id }) => id))
  const candidates = (await visualMatches(userId, query))
    .map(({ fileId }) => fileId)
    .filter((id) => !taken.has(id))
    .slice(0, FIND_LIMIT * 4)
  if (!candidates.length) return found
  // Read back from the files table: only the account's files that still exist.
  const shown = await prisma.file.findMany({
    where: { userId, id: { in: candidates } },
    select,
  })
  const byId = new Map(shown.map((file) => [file.id, file]))
  const alike = candidates.flatMap((id) => byId.get(id) ?? [])
  return [...found, ...alike.slice(0, FIND_LIMIT - found.length)]
}
