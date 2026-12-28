import { lstat, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { type FlareConfig, getConfig } from '@/lib/config'
import { faviconVersion } from '@/lib/customization/favicon'
import { prisma } from '@/lib/database/prisma'
import { OCR_MODEL, ocrModelDirectory } from '@/lib/ocr/model'
import {
  VISUAL_MODEL,
  modelDirectory as visualModelDirectory,
} from '@/lib/search/visual/model'
import { safeJoin, validateStoragePath } from '@/lib/security/paths'
import {
  type StorageTarget,
  parseStorageTarget,
  s3StorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { UploadMetadata } from '@/lib/uploads/chunks'

import type { BlockedStorageDeletionItem, OrphanCategory } from './types'

export const CHUNK_TEMP_DIR = join(process.cwd(), 'tmp', 'uploads')
export const LOCAL_MULTIPART_DIR = join(process.cwd(), 'uploads', '.parts')
export const LOCAL_MULTIPART_DIR_PATTERN = /^local-[A-Za-z0-9-]+$/

export function matchesStorageTarget(
  rawTarget: unknown,
  expected: StorageTarget
): boolean {
  const parsed = parseStorageTarget(rawTarget)
  return parsed !== null && sameStorageTarget(parsed, expected)
}

export function managedLocalModels(
  general: FlareConfig['settings']['general']
) {
  return [
    {
      id: OCR_MODEL.id,
      name: OCR_MODEL.name,
      label: 'OCR',
      purpose: 'OCR text recognition',
      enabled: general.ocr.enabled,
      dir: ocrModelDirectory(),
    },
    {
      id: VISUAL_MODEL.id,
      name: VISUAL_MODEL.name,
      label: 'Visual',
      purpose: 'Visual search',
      enabled: general.visualSearch.enabled,
      dir: visualModelDirectory(),
    },
  ]
}

export async function inspectLocalMultipartDir(name: string) {
  const fullDir = safeJoin(LOCAL_MULTIPART_DIR, name)
  const info = await lstat(fullDir)
  if (!info.isDirectory() || info.isSymbolicLink()) return null
  const partNames = await readdir(fullDir)
  const partInfos = await Promise.all(
    partNames.map((part) => lstat(join(fullDir, part)).catch(() => null))
  )
  let size = 0
  let newestMtimeMs = info.mtimeMs
  for (const part of partInfos) {
    if (!part || part.isSymbolicLink() || !part.isFile()) continue
    size += part.size
    if (part.mtimeMs > newestMtimeMs) newestMtimeMs = part.mtimeMs
  }
  return { fullDir, size, newestMtimeMs }
}

function protectedFaviconPaths(favicon: string | null | undefined): string[] {
  if (!favicon) return []
  const version = faviconVersion(favicon)
  return version
    ? ['uploads/favicon.png', `uploads/favicons/${version}.png`]
    : ['uploads/favicon.png']
}

export function normalizeCanonicalPath(raw: string): string | null {
  try {
    const trimmed = raw.trim().replace(/^\/+/, '')
    if (!trimmed) return null
    const prefixed = /^(?:uploads|public)\//.test(trimmed)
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

interface ActiveChunkSessionRef {
  id: string
  fileKey: string | null
  s3UploadId: string
  lastActivity: number
  totalSize: number
  filename: string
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

function extractUserStoragePrefix(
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

interface ChunkSessionInventory {
  sessions: ActiveChunkSessionRef[]
  unreadableCount: number
}

/**
 * Reads all chunked upload session metadata files currently in `tmp/uploads`,
 * reporting how many session files could not be read or parsed safely.
 */
async function readChunkSessionInventory(): Promise<ChunkSessionInventory> {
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
        fileKey: normalizeCanonicalPath(parsed.fileKey),
        s3UploadId: parsed.s3UploadId,
        lastActivity: parsed.lastActivity,
        totalSize: typeof parsed.totalSize === 'number' ? parsed.totalSize : 0,
        filename: typeof parsed.filename === 'string' ? parsed.filename : name,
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

export interface ProtectedReferenceSet {
  /**
   * Canonical `uploads/...` paths currently owned by config, active sessions,
   * or DB rows other than files.
   */
  paths: Set<string>
  /** Known user `urlId` values and historical file/deletion/session prefixes. */
  knownUrlIds: Set<string>
  /** Active chunk session `s3UploadId`s so multipart cleanup skips live uploads. */
  activeUploadIds: Set<string>
  /** Every local chunk session file discovered in `tmp/uploads`. */
  chunkSessions: ActiveChunkSessionRef[]
  /** Session files that could not be read, so what they own is unknown. */
  unreadableSessions: number
}

/**
 * Builds the allowlist of storage paths that Flare currently owns across
 * avatars (versioned & legacy), favicons, data exports, storage deletions
 * (including `writePending`), and active chunked uploads. Files are too many
 * to hold: only their folders are read, and a scan compares their paths itself.
 */
export async function collectProtectedReferences(
  activeTarget: StorageTarget
): Promise<ProtectedReferenceSet> {
  const [fileFolders, users, exportsRows, deletions, config, sessionInventory] =
    await Promise.all([
      prisma.$queryRaw<{ path: string; storageTarget: unknown }[]>`
        SELECT MIN(path) AS path, "storageTarget" FROM "File"
        GROUP BY split_part(ltrim(path, '/'), '/', 1),
          split_part(ltrim(path, '/'), '/', 2), "storageTarget"
      `,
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
  const knownUrlIds = new Set<string>()
  const activeUploadIds = new Set<string>()

  const matchesActiveTarget = (rawTarget: unknown) =>
    matchesStorageTarget(rawTarget, activeTarget)

  const add = (
    candidate: string | null | undefined,
    options: { recordPrefix?: boolean } = {}
  ) => {
    if (!candidate) return
    const normalized = normalizeCanonicalPath(candidate)
    if (!normalized) return
    paths.add(normalized)
    if (options.recordPrefix) {
      const prefix = extractUserStoragePrefix(normalized)
      if (prefix) knownUrlIds.add(prefix)
    }
  }

  for (const { path, storageTarget } of fileFolders) {
    const prefix = extractUserStoragePrefix(path)
    if (prefix && matchesActiveTarget(storageTarget)) knownUrlIds.add(prefix)
  }

  for (const user of users) {
    if (user.urlId) knownUrlIds.add(user.urlId)
    add(user.avatarStoragePath)
    // Legacy avatar paths derived from `User.image` (e.g. `/api/avatars/<file>` or S3 URL).
    if (user.image) {
      const match =
        /\/api\/avatars\/([\w\-.]+)$/.exec(user.image) ??
        (/^https?:\/\//.test(user.image)
          ? /\/avatars\/([\w\-.]+)$/.exec(URL.parse(user.image)?.pathname ?? '')
          : null)
      if (match?.[1]) add(`uploads/avatars/${match[1]}`)
    }
  }

  for (const row of exportsRows) add(row.path)
  for (const row of deletions) {
    add(row.path, { recordPrefix: matchesActiveTarget(row.target) })
  }

  for (const path of protectedFaviconPaths(config.settings.appearance.favicon))
    add(path)

  for (const session of chunkSessions) {
    add(session.fileKey, {
      recordPrefix: matchesActiveTarget(session.storageTarget),
    })
    activeUploadIds.add(session.s3UploadId)
  }

  return {
    paths,
    knownUrlIds,
    activeUploadIds,
    chunkSessions,
    unreadableSessions: sessionInventory.unreadableCount,
  }
}

/**
 * Live single-path re-check against PostgreSQL, saved favicon, and active
 * chunked uploads right before deleting an orphan candidate.
 */
export async function isPathReferencedNow(path: string): Promise<boolean> {
  const canonical = normalizeCanonicalPath(path)
  if (!canonical) return true
  if (
    ['uploads/.models', 'uploads/.flare-health'].some(
      (prefix) => canonical === prefix || canonical.startsWith(`${prefix}/`)
    )
  ) {
    return true
  }

  const withoutPrefix = canonical.slice('uploads/'.length)
  const pathVariants = [canonical, withoutPrefix]

  const [fileHit, deletionHit, exportHit, config, { sessions }] =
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
      readChunkSessionInventory(),
    ])

  if (fileHit || deletionHit || exportHit) return true

  if (sessions.some((session) => session.fileKey === canonical)) {
    return true
  }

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

  return protectedFaviconPaths(config.settings.appearance.favicon).includes(
    canonical
  )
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
