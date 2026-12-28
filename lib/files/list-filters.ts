import { Prisma } from '@prisma/client'

import { escapeLike } from '@/lib/database/like'
import { utc } from '@/lib/database/utc'
import { HttpError } from '@/lib/http/errors'
import {
  BATCH_LIMIT,
  UNFILED,
  UNTAGGED,
  VISIBILITY_FILTERS,
} from '@/lib/library/contract'

// JavaScript's dates reach past what PostgreSQL and Prisma can store. Every
// upload lies between these, so a date beyond them matches the same files.
const EARLIEST = Date.parse('0001-01-01T00:00:00.000Z')
const LATEST = Date.parse('9999-12-31T23:59:59.999Z')

function dateValue(value: string, name: string): Date {
  const time = new Date(value).getTime()
  if (Number.isNaN(time))
    throw new HttpError(400, `${name} must be a valid date`)
  return new Date(Math.min(Math.max(time, EARLIEST), LATEST))
}

/**
 * Keep metadata pages and SQL timeline counts on exactly the same predicates.
 * `visualIds` are the files visual search found for `search`, which match it
 * as well as names and image text do.
 */
export function fileListFilters(
  userId: string,
  params: URLSearchParams,
  visualIds: readonly string[] = []
) {
  const conditions: Prisma.FileWhereInput[] = []
  const sqlConditions: Prisma.Sql[] = [Prisma.sql`f."userId" = ${userId}`]
  const add = (where: Prisma.FileWhereInput, sql: Prisma.Sql) => {
    conditions.push(where)
    sqlConditions.push(sql)
  }
  const noMatch = () => add({ id: { in: [] } }, Prisma.sql`FALSE`)

  const idFilters = params.getAll('ids')
  if (idFilters.length) {
    const ids = idFilters[0].split(',')
    if (
      idFilters.length !== 1 ||
      ids.length > BATCH_LIMIT ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !id || id.length > 128 || /[\s\x00-\x1f\x7f]/.test(id))
    )
      throw new HttpError(
        400,
        `ids must contain 1 to ${BATCH_LIMIT} distinct file IDs, each at most 128 characters without whitespace or control characters`
      )
    add({ id: { in: ids } }, Prisma.sql`f.id = ANY(${ids}::text[])`)
  }

  const folder = params.get('folder')
  if (folder) {
    const ownedFolder = Prisma.sql`EXISTS (SELECT 1 FROM "VaultFolder" folder
      WHERE folder.id = f."vaultFolderId" AND folder."userId" = ${userId})`
    if (folder === UNFILED)
      add({ folder: { isNot: { userId } } }, Prisma.sql`NOT ${ownedFolder}`)
    else if (folder.includes('\0')) noMatch()
    else
      add(
        { folderId: folder, folder: { userId } },
        Prisma.sql`f."vaultFolderId" = ${folder} AND ${ownedFolder}`
      )
  }

  const tag = params.get('tag')
  if (tag) {
    if (tag === UNTAGGED)
      add(
        { tags: { none: { excluded: false, tag: { userId } } } },
        Prisma.sql`NOT EXISTS (SELECT 1 FROM "VaultFileTag" ft
          JOIN "VaultTag" tag ON tag.id = ft."tagId"
          WHERE ft."fileId" = f.id AND ft.excluded = false
            AND tag."userId" = f."userId")`
      )
    else if (tag.includes('\0')) noMatch()
    else
      add(
        { tags: { some: { tagId: tag, excluded: false, tag: { userId } } } },
        Prisma.sql`EXISTS (SELECT 1 FROM "VaultFileTag" ft
          JOIN "VaultTag" tag ON tag.id = ft."tagId"
          WHERE ft."fileId" = f.id AND ft."tagId" = ${tag}
            AND ft.excluded = false AND tag."userId" = ${userId})`
      )
  }

  const search = params.get('search') || ''
  if (search && search.includes('\0')) {
    if (visualIds.length)
      add(
        { id: { in: [...visualIds] } },
        Prisma.sql`f.id = ANY(${visualIds}::text[])`
      )
    else noMatch()
  } else if (search) {
    const literal = escapeLike(search)
    const pattern = `%${literal}%`
    // The text index holds lowercase text in groups of three letters or digits.
    // PostgreSQL may read all of it for a search without three in a row, which
    // takes longer than reading the account's files.
    const matches = /[\p{L}\p{N}]{3}/u.test(search)
      ? Prisma.sql`lower(f.name) LIKE lower(${pattern}) OR lower(f."ocrText") LIKE lower(${pattern})`
      : Prisma.sql`f.name ILIKE ${pattern} OR f."ocrText" ILIKE ${pattern}`
    add(
      {
        OR: [
          { name: { contains: literal, mode: 'insensitive' } },
          { ocrText: { contains: literal, mode: 'insensitive' } },
          ...(visualIds.length ? [{ id: { in: [...visualIds] } }] : []),
        ],
      },
      visualIds.length
        ? Prisma.sql`(${matches} OR f.id = ANY(${visualIds}::text[]))`
        : Prisma.sql`(${matches})`
    )
  }

  const rawTypes = params.get('types')?.split(',') || []
  if (rawTypes.length) {
    const types = [...new Set(rawTypes.filter((type) => !type.includes('\0')))]
    if (types.length)
      add(
        { mimeType: { in: types } },
        Prisma.sql`f."mimeType" = ANY(${types}::text[])`
      )
    else noMatch()
  }

  const dateFrom = params.get('dateFrom')
  const dateTo = params.get('dateTo')
  if (dateFrom || dateTo) {
    const uploadedAt: Prisma.DateTimeFilter = {}
    const bounds: Prisma.Sql[] = []
    if (dateFrom) {
      const start = dateValue(dateFrom, 'dateFrom')
      uploadedAt.gte = start
      bounds.push(Prisma.sql`f."uploadedAt" >= ${utc(start)}`)
    }
    if (dateTo) {
      // Parse the final hour on the server's calendar. A bare date starts at
      // UTC midnight, which can still be the previous day on the server.
      const end = dateValue(
        /^\d{4}-\d{2}-\d{2}$/.test(dateTo) ? `${dateTo}T23:59:59.999` : dateTo,
        'dateTo'
      )
      uploadedAt.lte = end
      bounds.push(Prisma.sql`f."uploadedAt" <= ${utc(end)}`)
    }
    add({ uploadedAt }, Prisma.join(bounds, ' AND '))
  }

  const visibility = params.get('visibility')?.split(',') || []
  if (visibility.length) {
    const asked = new Set<unknown>()
    const alternatives: Prisma.FileWhereInput[] = []
    const sqlAlternatives: Prisma.Sql[] = []
    for (const value of visibility) {
      // Visibility names match in any letter case, as they always have.
      const filter = VISIBILITY_FILTERS.find((option) =>
        'visibility' in option
          ? option.visibility === value.toUpperCase()
          : option.value === value
      )
      if (!filter)
        throw new HttpError(
          400,
          'visibility must be public, private, or hasPassword'
        )
      if (asked.has(filter)) continue
      asked.add(filter)
      if ('visibility' in filter) {
        alternatives.push({ visibility: filter.visibility })
        sqlAlternatives.push(
          Prisma.sql`f.visibility = ${filter.visibility}::"FileVisibility"`
        )
      } else {
        alternatives.push({ password: { not: null } })
        sqlAlternatives.push(Prisma.sql`f.password IS NOT NULL`)
      }
    }
    add(
      { OR: alternatives },
      Prisma.sql`(${Prisma.join(sqlAlternatives, ' OR ')})`
    )
  }

  const snapshotValue = params.get('snapshot')
  if (snapshotValue) {
    const snapshot = dateValue(snapshotValue, 'snapshot')
    add(
      { uploadedAt: { lte: snapshot } },
      Prisma.sql`f."uploadedAt" <= ${utc(snapshot)}`
    )
  }

  const where = { userId, ...(conditions.length && { AND: conditions }) }
  return { where, sql: Prisma.join(sqlConditions, ' AND ') }
}
