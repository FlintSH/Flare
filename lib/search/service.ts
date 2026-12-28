import { escapeLike } from '@/lib/database/like'
import { type DirectQuery, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { getFilesExpirationInfo, isExpiryAction } from '@/lib/files/expiry'
import {
  fileListItem,
  fileListSelect,
  fileOrderBy,
} from '@/lib/files/gallery-navigation'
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
  uploadedAt: number
  expiresAt: number | null
  expiryAction: string | null
}

type RawSearchLink = Omit<ShortLink, 'createdAt'> & { createdAt: number }

const FILE_ROW_SELECT = `
  json_build_object(
    'id', f.id,
    'name', f.name,
    'urlPath', f."urlPath",
    'mimeType', f."mimeType",
    'size', f.size,
    'uploadedAt', (extract(epoch FROM f."uploadedAt") * 1000)::bigint,
    'visibility', f.visibility,
    'views', f.views,
    'downloads', f.downloads,
    'folderId', folder.id,
    'user', json_build_object('urlId', owner."urlId"),
    'tags', COALESCE(file_tags.tags, '[]'::json),
    'hasPassword', COALESCE(f.password, '') <> '',
    'expiresAt', exp."expiresAt",
    'expiryAction', exp."expiryAction"
  )`

function buildSearchSql(useTrgm: boolean): string {
  const nameCond = useTrgm
    ? 'lower(f."name") LIKE lower($2)'
    : 'f."name" ILIKE $2'
  const ocrCond = useTrgm
    ? 'lower(f."ocrText") LIKE lower($2)'
    : 'f."ocrText" ILIKE $2'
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
    ), file_tags AS (
      SELECT ft."fileId",
        json_agg(json_build_object('id', tag.id, 'name', tag.name)
          ORDER BY tag."normalizedName" ASC) AS tags
      FROM picked p
      JOIN "VaultFileTag" ft ON ft."fileId" = p.id AND ft.excluded = false
      JOIN "VaultTag" tag ON tag.id = ft."tagId" AND tag."userId" = $1
      GROUP BY ft."fileId"
    ), exp AS (
      SELECT DISTINCT ON (p.id)
        p.id AS "fileId",
        (extract(epoch FROM job."scheduledAt") * 1000)::bigint AS "expiresAt",
        job.payload ->> 'action' AS "expiryAction"
      FROM picked p
      JOIN "Event" job ON job.payload ->> 'fileId' = p.id
      WHERE jsonb_typeof(job.payload -> 'fileId') = 'string'
        AND job.type IN ('file.schedule-expiration', 'file.expired')
        AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
        AND job."scheduledAt" IS NOT NULL
      ORDER BY p.id, job."scheduledAt" ASC
    ), owner AS (
      SELECT "urlId" FROM "User" WHERE id = $1
    )
    SELECT
      COALESCE((
        SELECT json_agg(${FILE_ROW_SELECT} ORDER BY p.tier ASC, f."uploadedAt" DESC, f.id ASC)
        FROM picked p
        JOIN "File" f ON f.id = p.id
        LEFT JOIN "VaultFolder" folder
          ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
        LEFT JOIN file_tags ON file_tags."fileId" = f.id
        LEFT JOIN exp ON exp."fileId" = f.id
        LEFT JOIN owner ON true
      ), '[]'::json)::text AS files,
      COALESCE((
        SELECT json_agg(json_build_object(
          'id', l.id,
          'shortCode', l."shortCode",
          'targetUrl', l."targetUrl",
          'clicks', l.clicks,
          'createdAt', (extract(epoch FROM l."createdAt") * 1000)::bigint,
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

const SEARCH_SQL_TRGM = buildSearchSql(true)
const SEARCH_SQL_ILIKE = buildSearchSql(false)

const VISUAL_FILES_SQL = `
  WITH picked AS MATERIALIZED (
    SELECT id FROM unnest($2::text[]) AS id
  ), file_tags AS (
    SELECT ft."fileId",
      json_agg(json_build_object('id', tag.id, 'name', tag.name)
        ORDER BY tag."normalizedName" ASC) AS tags
    FROM picked p
    JOIN "VaultFileTag" ft ON ft."fileId" = p.id AND ft.excluded = false
    JOIN "VaultTag" tag ON tag.id = ft."tagId" AND tag."userId" = $1
    GROUP BY ft."fileId"
  ), exp AS (
    SELECT DISTINCT ON (p.id)
      p.id AS "fileId",
      (extract(epoch FROM job."scheduledAt") * 1000)::bigint AS "expiresAt",
      job.payload ->> 'action' AS "expiryAction"
    FROM picked p
    JOIN "Event" job ON job.payload ->> 'fileId' = p.id
    WHERE jsonb_typeof(job.payload -> 'fileId') = 'string'
      AND job.type IN ('file.schedule-expiration', 'file.expired')
      AND job.status IN ('SCHEDULED', 'PENDING', 'PROCESSING')
      AND job."scheduledAt" IS NOT NULL
    ORDER BY p.id, job."scheduledAt" ASC
  ), owner AS (
    SELECT "urlId" FROM "User" WHERE id = $1
  )
  SELECT COALESCE(json_agg(${FILE_ROW_SELECT}), '[]'::json)::text AS files
  FROM picked p
  JOIN "File" f ON f.id = p.id AND f."userId" = $1
  LEFT JOIN "VaultFolder" folder
    ON folder.id = f."vaultFolderId" AND folder."userId" = f."userId"
  LEFT JOIN file_tags ON file_tags."fileId" = f.id
  LEFT JOIN exp ON exp."fileId" = f.id
  LEFT JOIN owner ON true`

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

async function findOwnContentDirect(
  query: DirectQuery,
  userId: string,
  search: string,
  canFiles: boolean,
  canLinks: boolean
) {
  const pattern = `%${escapeLike(search)}%`
  const useTrgm = /[\p{L}\p{N}]{3}/u.test(search)
  const [row] = await query<{ files: string; links: string; folders: string }>(
    useTrgm ? SEARCH_SQL_TRGM : SEARCH_SQL_ILIKE,
    [
      userId,
      pattern,
      canFiles,
      search.length >= FIND_OCR_MINIMUM,
      FIND_LIMIT,
      canLinks,
    ]
  )
  const files = canFiles
    ? (JSON.parse(row.files) as RawSearchFile[]).map(hydrateFile)
    : null
  const links = canLinks
    ? (JSON.parse(row.links) as RawSearchLink[]).map((link) => ({
        ...link,
        createdAt: new Date(link.createdAt).toISOString(),
      }))
    : null
  const folders = canFiles ? (JSON.parse(row.folders) as FoundFolder[]) : null

  return { files, links, folders }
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

  const direct = await viaDirectPool<Awaited<
    ReturnType<typeof findOwnContentDirect>
  > | null>(
    (directQuery) =>
      findOwnContentDirect(directQuery, user.id, query, canFiles, canLinks),
    async () => null
  )

  if (direct) {
    const { files, links, folders } = direct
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
        const shown = await viaDirectPool(
          async (directQuery) => {
            const [row] = await directQuery<{ files: string }>(
              VISUAL_FILES_SQL,
              [user.id, candidates]
            )
            return (JSON.parse(row.files) as RawSearchFile[]).map(hydrateFile)
          },
          async () => {
            const rows = await prisma.file.findMany({
              where: { userId: user.id, id: { in: candidates } },
              select: fileListSelect(user.id),
            })
            const expirations = await getFilesExpirationInfo(
              rows.map(({ id }) => id)
            )
            return rows.map((file) =>
              fileListItem(file, expirations.get(file.id) ?? null)
            )
          }
        )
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
