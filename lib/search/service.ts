import { escapeLike } from '@/lib/database/like'
import { prisma } from '@/lib/database/prisma'
import { getFilesExpirationInfo } from '@/lib/files/expiry'
import {
  fileListItem,
  fileListSelect,
  fileOrderBy,
} from '@/lib/files/gallery-navigation'
import { searchOwnShortLinks } from '@/lib/links/service'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'

import { FIND_LIMIT, FIND_OCR_MINIMUM } from './contract'
import { visualMatches } from './visual/search'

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
  if (query.includes('\0')) {
    return {
      files: canFiles ? [] : null,
      links: canLinks ? [] : null,
      folders: canFiles ? [] : null,
    }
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
  // The model starts while names and text are matched.
  const looks =
    query.length < FIND_OCR_MINIMUM
      ? Promise.resolve([])
      : visualMatches(userId, query)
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
  const candidates = (await looks)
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
