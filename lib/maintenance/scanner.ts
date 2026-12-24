import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { recordAudit } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { getStorageProvider } from '@/lib/storage'
import {
  type StorageTarget,
  parseStorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import { CHUNK_SESSION_TTL_MS } from '@/lib/uploads/chunks'

import { formatStorageTargetSummary } from './health'
import {
  LOCAL_MULTIPART_DIR,
  classifyStoragePath,
  collectProtectedReferences,
  normalizeCanonicalPath,
} from './references'
import {
  type StoredMissingFile,
  type StoredOrphanCandidate,
  type StoredStorageScan,
  readStoredScan,
  saveStoredScan,
} from './store'
import { ORPHAN_GRACE_MS, SCAN_TTL_MS, type TempUploadArtifact } from './types'

const MAX_STORED_ORPHANS = 2000
const MAX_STORED_MISSING = 500
const MAX_STORED_TEMP = 500
const FILE_PAGE = 5_000

async function measureDirSummary(
  dir: string
): Promise<{ size: number; newestMtimeMs: number }> {
  let size = 0
  let newestMtimeMs = 0
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return { size: 0, newestMtimeMs: 0 }
  }
  for (const name of entries) {
    try {
      const info = await lstat(join(dir, name))
      if (info.isSymbolicLink() || !info.isFile()) continue
      size += info.size
      if (info.mtimeMs > newestMtimeMs) newestMtimeMs = info.mtimeMs
    } catch {
      /* Ignore concurrently removed part. */
    }
  }
  return { size, newestMtimeMs }
}

/**
 * Compares every file record with the listed paths: which objects belong to a
 * file, and which files have no object. Reads the records a page at a time,
 * and only the missing files shown whole, so memory doesn't grow with them.
 *
 * Files with unknown/null storage provenance are NEVER assumed to live on the
 * active backend, and files uploaded after the scan started are skipped so
 * in-flight uploads never look missing.
 */
async function compareFiles(
  listed: ReadonlySet<string>,
  target: StorageTarget,
  startedAt: number,
  missingCheckSkipped: boolean
) {
  const referenced = new Set<string>()
  let total = 0
  let otherTargetFileCount = 0
  let unknownTargetFileCount = 0
  let activeTargetFileCount = 0
  let missingTotalCount = 0
  let newestMissing: { id: string; uploadedAt: Date }[] = []
  let after = ''
  for (;;) {
    const page = await prisma.file.findMany({
      where: { id: { gt: after } },
      orderBy: { id: 'asc' },
      take: FILE_PAGE,
      select: { id: true, path: true, uploadedAt: true, storageTarget: true },
    })
    total += page.length
    for (const file of page) {
      const canonical = normalizeCanonicalPath(file.path)
      const present = canonical !== null && listed.has(canonical)
      if (present) referenced.add(canonical)
      if (file.uploadedAt.getTime() >= startedAt) continue
      const recordedTarget = parseStorageTarget(file.storageTarget)
      if (!recordedTarget) {
        unknownTargetFileCount++
        continue
      }
      if (!sameStorageTarget(recordedTarget, target)) {
        otherTargetFileCount++
        continue
      }
      activeTargetFileCount++
      if (missingCheckSkipped || present) continue
      missingTotalCount++
      newestMissing.push({ id: file.id, uploadedAt: file.uploadedAt })
    }
    newestMissing = newestMissing
      .sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())
      .slice(0, MAX_STORED_MISSING)
    if (page.length < FILE_PAGE) break
    after = page[page.length - 1].id
  }

  const missing = await prisma.file.findMany({
    where: { id: { in: newestMissing.map((file) => file.id) } },
    select: {
      id: true,
      name: true,
      path: true,
      size: true,
      uploadedAt: true,
      userId: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: { uploadedAt: 'desc' },
  })
  const missingFiles: StoredMissingFile[] = missing.map((file) => ({
    fileId: file.id,
    name: file.name,
    path: file.path,
    sizeMb: file.size,
    uploadedAt: file.uploadedAt.toISOString(),
    ownerId: file.userId,
    ownerLabel: file.user.name || file.user.email || file.userId,
  }))
  return {
    referenced,
    total,
    otherTargetFileCount,
    unknownTargetFileCount,
    activeTargetFileCount,
    missingTotalCount,
    missingFiles,
  }
}

/**
 * Runs a bounded, read-only dry-run storage integrity scan covering:
 * - Orphaned objects in the active backend (respecting the 24h+ grace floor)
 * - Missing storage objects for DB files explicitly pinned to the active backend
 * - Abandoned chunk sessions, local multipart dirs, Flare `.tmp` remnants, and S3 multipart uploads
 */
export async function runStorageIntegrityScan(): Promise<StoredStorageScan> {
  const startedAt = Date.now()
  const cutoffMs = startedAt - ORPHAN_GRACE_MS

  const [config, storage, previousScan, newestFileRow] = await Promise.all([
    getConfig(),
    getStorageProvider(),
    readStoredScan(),
    prisma.file.findFirst({
      orderBy: { uploadedAt: 'desc' },
      select: { uploadedAt: true },
    }),
  ])
  const target = storage.target
  const refs = await collectProtectedReferences(target)
  const targetSummary = formatStorageTargetSummary(
    storage.kind,
    config.settings.general.storage.s3
  )
  const newestFileUploadedAt = newestFileRow?.uploadedAt.getTime() ?? null

  const listing = await storage.listObjects({
    maxObjects: 50_000,
    deadlineMs: 25_000,
    knownUrlIds: refs.knownUrlIds,
  })

  // The missing-object check is only reliable when the listing was NOT truncated.
  const missingCheckSkipped = listing.truncated
  const {
    referenced: referencedByFiles,
    total: fileCount,
    otherTargetFileCount,
    unknownTargetFileCount,
    activeTargetFileCount,
    missingTotalCount,
    missingFiles,
  } = await compareFiles(
    new Set(listing.objects.map((obj) => obj.path)),
    target,
    startedAt,
    missingCheckSkipped
  )

  const orphans: StoredOrphanCandidate[] = []
  const prefixMap = new Map<string, { count: number; bytes: number }>()
  let orphansTotalCount = 0
  let orphansTotalBytes = 0
  let orphansNewerThanNewestFileCount = 0
  let referencedObjects = 0
  let referencedFileObjects = 0
  let referencedBytes = 0
  let skippedRecentCount = 0
  const tempArtifacts: TempUploadArtifact[] = []
  let tempArtifactsTotalCount = 0
  let tempArtifactsTotalBytes = 0
  const addTempArtifact = (artifact: TempUploadArtifact) => {
    tempArtifactsTotalCount++
    tempArtifactsTotalBytes += artifact.size
    if (tempArtifacts.length < MAX_STORED_TEMP) tempArtifacts.push(artifact)
  }

  for (const obj of listing.objects) {
    const isFile = referencedByFiles.has(obj.path)
    if (isFile || refs.paths.has(obj.path)) {
      referencedObjects++
      referencedBytes += obj.size
      if (isFile) referencedFileObjects++
      continue
    }
    if (obj.modifiedAt.getTime() > cutoffMs) {
      skippedRecentCount++
      continue
    }
    const { category, prefix } = classifyStoragePath(obj.path)
    if (category === 'temp') {
      addTempArtifact({
        id: `tmp:${obj.path}`,
        kind: 'temp_file',
        size: obj.size,
        modifiedAt: obj.modifiedAt.toISOString(),
        label: obj.path,
      })
      continue
    }

    orphansTotalCount++
    orphansTotalBytes += obj.size
    if (
      newestFileUploadedAt !== null &&
      obj.modifiedAt.getTime() > newestFileUploadedAt
    ) {
      orphansNewerThanNewestFileCount++
    }
    const bucket = prefixMap.get(prefix) ?? { count: 0, bytes: 0 }
    bucket.count++
    bucket.bytes += obj.size
    prefixMap.set(prefix, bucket)

    orphans.push({
      id: randomUUID(),
      path: obj.path,
      category,
      size: obj.size,
      modifiedAt: obj.modifiedAt.toISOString(),
      prefix,
    })
  }

  orphans.sort((a, b) => b.size - a.size)
  orphans.splice(MAX_STORED_ORPHANS)
  const orphanPrefixes = [...prefixMap.entries()]
    .map(([prefix, stats]) => ({ prefix, ...stats }))
    .sort((a, b) => b.bytes - a.bytes)

  // Inspect expired local chunk sessions & orphaned local multipart directories.
  // Track every upload ID referenced by a session metadata file (active or expired)
  // so an expired session is not double-counted alongside its multipart directory.
  const trackedLocalUploadIds = new Set<string>()
  for (const session of refs.chunkSessions) {
    trackedLocalUploadIds.add(session.s3UploadId)
    if (startedAt - session.lastActivity > CHUNK_SESSION_TTL_MS) {
      addTempArtifact({
        id: `session:${session.id}`,
        kind: 'expired_chunk_session',
        size: session.totalSize,
        modifiedAt: new Date(session.lastActivity).toISOString(),
        label: `Expired chunk upload (${session.filename})`,
      })
    }
  }

  if (storage.kind === 'local') {
    const mpDirs = await readdir(LOCAL_MULTIPART_DIR).catch(() => [])
    for (const dirName of mpDirs) {
      if (!/^local-[A-Za-z0-9-]+$/.test(dirName)) continue
      if (trackedLocalUploadIds.has(dirName)) continue
      const fullDir = join(LOCAL_MULTIPART_DIR, dirName)
      let dirInfo: Awaited<ReturnType<typeof lstat>>
      try {
        dirInfo = await lstat(fullDir)
      } catch {
        continue
      }
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) continue
      const summary = await measureDirSummary(fullDir)
      const newest = Math.max(dirInfo.mtimeMs, summary.newestMtimeMs)
      if (newest > cutoffMs) continue
      addTempArtifact({
        id: `local-mp:${dirName}`,
        kind: 'orphaned_multipart_dir',
        size: summary.size,
        modifiedAt: new Date(newest).toISOString(),
        label: `Abandoned local upload parts (${dirName})`,
      })
    }
  }

  // Inspect S3 incomplete multipart uploads (strictly filtered to Flare keys).
  let s3MultipartSupported: boolean | null = null
  let s3MultipartTruncated = false
  if (storage.kind === 's3' && storage.listIncompleteMultipartUploads) {
    const mpResult = await storage.listIncompleteMultipartUploads({
      maxUploads: 500,
      deadlineMs: 10_000,
      knownUrlIds: refs.knownUrlIds,
      olderThan: new Date(cutoffMs),
      excludeUploadIds: refs.activeUploadIds,
    })
    s3MultipartSupported = mpResult.supported
    s3MultipartTruncated = mpResult.truncated
    if (mpResult.supported) {
      for (const upload of mpResult.uploads) {
        addTempArtifact({
          id: `s3-mp:${upload.uploadId}`,
          kind: 's3_multipart_upload',
          size: 0,
          modifiedAt: upload.initiatedAt.toISOString(),
          label: `Incomplete S3 upload (${upload.path})`,
        })
      }
    }
  }

  // Safety guards: unmounted volume / wrong bucket & suspected DB restore.
  const suspectedUnmount =
    !missingCheckSkipped &&
    activeTargetFileCount > 0 &&
    (listing.objects.length === 0 ||
      missingTotalCount / activeTargetFileCount > 0.5)

  const restoreReasons: string[] = []
  if (orphansTotalCount > 0 && fileCount === 0) {
    restoreReasons.push(
      'Storage contains objects while PostgreSQL has no file records.'
    )
  } else if (orphansTotalCount > 0 && referencedFileObjects === 0) {
    restoreReasons.push(
      'Storage contains unreferenced objects and none of the files tracked in PostgreSQL were found in this storage target.'
    )
  }
  if (
    orphansTotalBytes > 0 &&
    referencedBytes > 0 &&
    orphansTotalBytes / referencedBytes > 0.25
  ) {
    restoreReasons.push(
      'Orphaned storage exceeds 25% of all referenced file bytes.'
    )
  }
  if (
    orphansTotalCount > 0 &&
    newestFileUploadedAt !== null &&
    orphansNewerThanNewestFileCount / orphansTotalCount > 0.5
  ) {
    restoreReasons.push(
      'More than half of orphaned objects are newer than the latest uploaded file in PostgreSQL.'
    )
  }
  const suspectedRestore = restoreReasons.length > 0

  // Delta since previous scan on the same storage target.
  const delta =
    previousScan && sameStorageTarget(previousScan.target, target)
      ? {
          previousScannedAt: previousScan.scannedAt,
          orphanCountDelta: orphansTotalCount - previousScan.orphansTotalCount,
        }
      : null

  const finishedAt = Date.now()
  const scan: StoredStorageScan = {
    scanId: randomUUID(),
    scannedAt: new Date(finishedAt).toISOString(),
    expiresAt: new Date(finishedAt + SCAN_TTL_MS).toISOString(),
    durationMs: finishedAt - startedAt,
    provider: storage.kind,
    target,
    targetSummary,
    truncated: listing.truncated,
    objectsScanned: listing.objects.length,
    referencedObjects,
    skippedRecentCount,
    skippedSymlinks: listing.skippedSymlinks,
    otherTargetFileCount,
    unknownTargetFileCount,
    suspectedUnmount,
    suspectedRestore,
    restoreReasons,
    orphansTotalCount,
    orphansTotalBytes,
    orphans,
    orphanPrefixes,
    missingCheckSkipped,
    missingTotalCount,
    missingFiles,
    tempArtifactsTotalCount,
    tempArtifactsTotalBytes,
    tempArtifacts,
    s3MultipartSupported,
    s3MultipartTruncated,
    unrecognizedS3Prefixes: listing.unrecognizedPrefixes,
    delta,
  }

  await saveStoredScan(scan)
  await recordAudit({
    category: 'settings',
    action: 'maintenance.scan',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: {
      scanId: scan.scanId,
      provider: scan.provider,
      objectsScanned: scan.objectsScanned,
      orphansTotalCount: scan.orphansTotalCount,
      orphansTotalBytes: scan.orphansTotalBytes,
      missingTotalCount: scan.missingTotalCount,
      unknownTargetFileCount: scan.unknownTargetFileCount,
      tempArtifactsTotalCount: scan.tempArtifactsTotalCount,
      truncated: scan.truncated,
      suspectedUnmount: scan.suspectedUnmount,
      suspectedRestore: scan.suspectedRestore,
    },
  })
  return scan
}
