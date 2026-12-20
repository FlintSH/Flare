import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { type FlareConfig, getConfig } from '@/lib/config'
import { faviconVersion } from '@/lib/customization/favicon'
import { prisma } from '@/lib/database/prisma'
import { safeJoin, validateStoragePath } from '@/lib/security/paths'
import {
  type StorageTarget,
  parseStorageTarget,
  s3StorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { UploadMetadata } from '@/lib/uploads/chunks'

import type { BlockedStorageDeletionItem, OrphanCategory } from './types'

export const CHUNK_TEMP_DIR = join(
  /* turbopackIgnore: true */ process.cwd(),
  'tmp',
  'uploads'
)
export const LOCAL_MULTIPART_DIR = join(
  /* turbopackIgnore: true */ process.cwd(),
  'tmp',
  'local-multipart'
)

export function normalizeCanonicalPath(raw: string): string | null {
  try {
    const trimmed = raw.trim().replace(/^\/+/, '')
    if (!trimmed) return null
    const prefixed = trimmed.startsWith('uploads/')
      ? trimmed
      : trimmed.startsWith('public/')
        ? trimmed
        : `uploads/${trimmed}`
    return validateStoragePath(prefixed)
  } catch {
    return null
  }
}

/**
 * Matches only Flare's own local write-and-rename temporary files
 * (`<path>.<uuid>.tmp` created by `LocalStorageProvider`), never arbitrary user
 * files whose original filename happens to end in `.tmp`.
 */
export const TEMP_ASSEMBLY_PATTERN =
  /\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i

/**
 * Classifies a canonical `uploads/...` path into a maintenance orphan bucket
 * and returns a grouped prefix string for summary display.
 */
export function classifyStoragePath(path: string): {
  category: OrphanCategory
  prefix: string
} {
  if (TEMP_ASSEMBLY_PATTERN.test(path)) {
    return { category: 'temp', prefix: 'temp (.tmp)' }
  }
  if (path.startsWith('uploads/avatars/')) {
    return { category: 'avatar', prefix: 'avatars/' }
  }
  if (path === 'uploads/favicon.png' || path.startsWith('uploads/favicons/')) {
    return { category: 'favicon', prefix: 'favicons/' }
  }
  if (path.startsWith('uploads/.exports/')) {
    return { category: 'export', prefix: '.exports/' }
  }
  const rest = path.slice('uploads/'.length)
  const firstSlash = rest.indexOf('/')
  const prefix =
    firstSlash === -1 ? '(uploads root)' : `${rest.slice(0, firstSlash)}/`
  return { category: 'upload', prefix }
}

export interface ActiveChunkSessionRef {
  id: string
  metadataPath: string
  fileKey: string | null
  s3UploadId: string
  lastActivity: number
  totalSize: number
  filename: string
  userId: string
  storageTarget: unknown
}

const RESERVED_STORAGE_PREFIXES = new Set([
  'avatars',
  'favicons',
  'favicon.png',
  '.exports',
  '.models',
  '.flare-health',
])

export function extractUserStoragePrefix(
  canonicalPath: string | null | undefined
): string | null {
  if (!canonicalPath) return null
  const normalized = normalizeCanonicalPath(canonicalPath)
  if (!normalized || !normalized.startsWith('uploads/')) return null
  const rest = normalized.slice('uploads/'.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  const first = rest.slice(0, slash)
  if (!first || RESERVED_STORAGE_PREFIXES.has(first)) return null
  return first
}

export interface ChunkSessionInventory {
  sessions: ActiveChunkSessionRef[]
  unreadableCount: number
}

/**
 * Reads all chunked upload session metadata files currently in `tmp/uploads`,
 * reporting how many session files could not be read or parsed safely.
 */
export async function readChunkSessionInventory(): Promise<ChunkSessionInventory> {
  let entries: string[]
  try {
    entries = await readdir(CHUNK_TEMP_DIR)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { sessions: [], unreadableCount: 0 }
    }
    throw error
  }
  const sessions: ActiveChunkSessionRef[] = []
  let unreadableCount = 0
  for (const name of entries) {
    if (!/^meta-[a-z0-9]+$/.test(name)) continue
    try {
      const fullPath = safeJoin(CHUNK_TEMP_DIR, name)
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- reads small JSON session metadata files sequentially
      const parsed = JSON.parse(
        await readFile(fullPath, 'utf8')
      ) as Partial<UploadMetadata>
      if (
        typeof parsed.fileKey !== 'string' ||
        typeof parsed.s3UploadId !== 'string' ||
        typeof parsed.lastActivity !== 'number'
      ) {
        unreadableCount++
        continue
      }
      sessions.push({
        id: name.slice('meta-'.length),
        metadataPath: fullPath,
        fileKey: normalizeCanonicalPath(parsed.fileKey),
        s3UploadId: parsed.s3UploadId,
        lastActivity: parsed.lastActivity,
        totalSize: typeof parsed.totalSize === 'number' ? parsed.totalSize : 0,
        filename: typeof parsed.filename === 'string' ? parsed.filename : name,
        userId: typeof parsed.userId === 'string' ? parsed.userId : '',
        storageTarget: parsed.storageTarget ?? null,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        /* Session finished and was removed between readdir and readFile. */
        continue
      }
      unreadableCount++
    }
  }
  return { sessions, unreadableCount }
}

export async function readChunkSessionRefs(): Promise<ActiveChunkSessionRef[]> {
  const { sessions } = await readChunkSessionInventory()
  return sessions
}

export interface ProtectedReferenceSet {
  /** Canonical `uploads/...` paths currently owned by DB rows, config, or active sessions. */
  paths: Set<string>
  /** Canonical `uploads/...` paths referenced specifically by `File` rows. */
  filePaths: Set<string>
  /** Known user `urlId` values and historical file/deletion/session prefixes. */
  knownUrlIds: Set<string>
  /** Active chunk session `s3UploadId`s so multipart cleanup skips live uploads. */
  activeUploadIds: Set<string>
  /** Every local chunk session file discovered in `tmp/uploads`. */
  chunkSessions: ActiveChunkSessionRef[]
}

/**
 * Builds the complete allowlist of storage paths that Flare currently owns
 * across files, avatars (versioned & legacy), favicons, data exports,
 * storage deletions (including `writePending`), and active chunked uploads.
 */
export async function collectProtectedReferences(
  activeTarget?: StorageTarget
): Promise<ProtectedReferenceSet> {
  const [files, users, exportsRows, deletions, config, sessionInventory] =
    await Promise.all([
      prisma.file.findMany({ select: { path: true, storageTarget: true } }),
      prisma.user.findMany({
        select: { id: true, urlId: true, avatarStoragePath: true, image: true },
      }),
      prisma.dataExport.findMany({
        where: { path: { not: null } },
        select: { path: true },
      }),
      prisma.storageDeletion.findMany({
        select: { path: true, target: true },
      }),
      getConfig(),
      readChunkSessionInventory(),
    ])
  const chunkSessions = sessionInventory.sessions

  const paths = new Set<string>()
  const filePaths = new Set<string>()
  const knownUrlIds = new Set<string>()
  const activeUploadIds = new Set<string>()

  const matchesActiveTarget = (rawTarget: unknown): boolean => {
    if (!activeTarget) return true
    const parsed = parseStorageTarget(rawTarget)
    return parsed !== null && sameStorageTarget(parsed, activeTarget)
  }

  const add = (
    candidate: string | null | undefined,
    options: { recordPrefix?: boolean; isFile?: boolean } = {}
  ) => {
    if (!candidate) return
    const normalized = normalizeCanonicalPath(candidate)
    if (!normalized) return
    paths.add(normalized)
    if (options.isFile) filePaths.add(normalized)
    if (options.recordPrefix) {
      const prefix = extractUserStoragePrefix(normalized)
      if (prefix) knownUrlIds.add(prefix)
    }
  }

  for (const file of files) {
    add(file.path, {
      recordPrefix: matchesActiveTarget(file.storageTarget),
      isFile: true,
    })
  }

  for (const user of users) {
    if (user.urlId) knownUrlIds.add(user.urlId)
    add(user.avatarStoragePath)
    // Legacy avatar paths derived from `User.image` (e.g. `/api/avatars/<file>` or S3 URL).
    if (user.image) {
      const apiMatch = /\/api\/avatars\/([\w\-.]+)$/.exec(user.image)
      if (apiMatch?.[1]) add(`uploads/avatars/${apiMatch[1]}`)
      else if (
        user.image.startsWith('http://') ||
        user.image.startsWith('https://')
      ) {
        try {
          const parsed = new URL(user.image)
          const avatarMatch = /\/avatars\/([\w\-.]+)$/.exec(parsed.pathname)
          if (avatarMatch?.[1]) add(`uploads/avatars/${avatarMatch[1]}`)
        } catch {
          /* Ignore malformed external URL. */
        }
      }
    }
  }

  for (const row of exportsRows) add(row.path)
  for (const row of deletions) {
    add(row.path, { recordPrefix: matchesActiveTarget(row.target) })
  }

  const savedFavicon = config.settings.appearance.favicon
  if (savedFavicon) {
    add('uploads/favicon.png')
    const version = faviconVersion(savedFavicon)
    if (version) add(`uploads/favicons/${version}.png`)
  }

  for (const session of chunkSessions) {
    add(session.fileKey, {
      recordPrefix: matchesActiveTarget(session.storageTarget),
    })
    activeUploadIds.add(session.s3UploadId)
  }

  return { paths, filePaths, knownUrlIds, activeUploadIds, chunkSessions }
}

/**
 * Live single-path re-check against PostgreSQL, saved favicon, and active
 * chunked uploads right before deleting an orphan candidate.
 */
export async function isPathReferencedNow(path: string): Promise<boolean> {
  const canonical = normalizeCanonicalPath(path)
  if (!canonical) return true
  if (
    canonical === 'uploads/.models' ||
    canonical.startsWith('uploads/.models/') ||
    canonical === 'uploads/.flare-health' ||
    canonical.startsWith('uploads/.flare-health/')
  ) {
    return true
  }

  const withoutPrefix = canonical.slice('uploads/'.length)
  const pathVariants = [canonical, withoutPrefix]

  const [fileHit, deletionHit, exportHit, config, chunkSessions] =
    await Promise.all([
      prisma.file.findFirst({
        where: { path: { in: pathVariants } },
        select: { id: true },
      }),
      prisma.storageDeletion.findFirst({
        where: { path: { in: pathVariants } },
        select: { id: true },
      }),
      prisma.dataExport.findFirst({
        where: { path: { in: pathVariants } },
        select: { id: true },
      }),
      getConfig(),
      readChunkSessionRefs(),
    ])

  if (fileHit || deletionHit || exportHit) return true

  // Check active chunk sessions.
  if (chunkSessions.some((session) => session.fileKey === canonical)) {
    return true
  }

  // Check avatars (versioned & legacy).
  if (canonical.startsWith('uploads/avatars/')) {
    const filename = canonical.slice('uploads/avatars/'.length)
    const avatarHit = await prisma.user.findFirst({
      where: {
        OR: [
          { avatarStoragePath: { in: pathVariants } },
          { image: `/api/avatars/${filename}` },
          { image: { endsWith: `/avatars/${filename}` } },
        ],
      },
      select: { id: true },
    })
    if (avatarHit) return true
  }

  // Check active & legacy favicon.
  if (
    canonical === 'uploads/favicon.png' ||
    canonical.startsWith('uploads/favicons/')
  ) {
    const savedFavicon = config.settings.appearance.favicon
    if (savedFavicon) {
      if (canonical === 'uploads/favicon.png') return true
      const version = faviconVersion(savedFavicon)
      if (version && canonical === `uploads/favicons/${version}.png`) {
        return true
      }
    }
  }

  return false
}

type SavedStorageConfig = FlareConfig['settings']['general']['storage']

/**
 * Matches `getStorageProviderForTarget` in `lib/storage/target-provider.ts`:
 * local targets remain reachable even when S3 is active, and S3 targets remain
 * reachable when saved S3 settings still name the same bucket/region/endpoint.
 */
export function isTargetReachableByWorker(
  target: StorageTarget,
  savedStorage: SavedStorageConfig
): boolean {
  if (target.provider === 'local') return true
  if (!savedStorage.s3.bucket.trim()) return false
  return sameStorageTarget(s3StorageTarget(savedStorage.s3), target)
}

export type StorageDeletionDisposition =
  | { kind: 'active_write_pending' }
  | { kind: 'blocked'; reason: BlockedStorageDeletionItem['reason'] }
  | { kind: 'reachable' }

export function classifyStorageDeletionRow(
  row: {
    provider: string
    target: unknown
    status: string
    writePending: boolean
    createdAt: Date
  },
  savedStorage: SavedStorageConfig,
  staleWriteBefore: Date
): StorageDeletionDisposition {
  if (row.writePending) {
    return row.createdAt.getTime() <= staleWriteBefore.getTime()
      ? { kind: 'blocked', reason: 'stale_write_pending' }
      : { kind: 'active_write_pending' }
  }
  const parsedTarget = parseStorageTarget(row.target)
  if (
    row.status === 'blocked' ||
    row.provider === 'unknown' ||
    !parsedTarget ||
    parsedTarget.provider !== row.provider
  ) {
    return { kind: 'blocked', reason: 'unknown_target' }
  }
  if (!isTargetReachableByWorker(parsedTarget, savedStorage)) {
    return { kind: 'blocked', reason: 'target_changed' }
  }
  return { kind: 'reachable' }
}
