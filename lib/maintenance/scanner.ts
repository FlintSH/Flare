import { randomUUID } from 'node:crypto'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { recordAudit } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { getStorageProvider } from '@/lib/storage'
import {
  captureStorageTarget,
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
  type MaintenanceLease,
  type StoredMissingFile,
  type StoredOrphanCandidate,
  type StoredQuotaDrift,
  type StoredStorageScan,
  appendMaintenanceHistory,
  readStoredScan,
  saveStoredScan,
} from './store'
import {
  ORPHAN_GRACE_HOURS,
  type PrefixBreakdown,
  SCAN_TTL_MS,
  type TempUploadArtifact,
} from './types'

const MAX_STORED_ORPHANS = 2000
const MAX_STORED_MISSING = 500
const MAX_STORED_TEMP = 500
const MAX_STORED_DRIFTS = 500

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
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- small directory stat scan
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
 * Runs a bounded, read-only dry-run storage integrity scan covering:
 * - Orphaned objects in the active backend (respecting the 24h+ grace floor)
 * - Missing storage objects for DB files explicitly pinned to the active backend
 * - Abandoned chunk sessions, local multipart dirs, Flare `.tmp` remnants, and S3 multipart uploads
 * - Per-account `User.storageUsed` quota drift
 */
export async function runStorageIntegrityScan(options: {
  graceHours?: number
  actorName: string
  lease?: MaintenanceLease
}): Promise<StoredStorageScan> {
  const startedAt = Date.now()
  const graceHours = options.graceHours ?? ORPHAN_GRACE_HOURS
  const graceMs = graceHours * 60 * 60 * 1000
  const cutoffMs = startedAt - graceMs

  const [config, storage, previousScan, newestFileRow] = await Promise.all([
    getConfig(),
    getStorageProvider(),
    readStoredScan(),
    prisma.file.findFirst({
      orderBy: { uploadedAt: 'desc' },
      select: { uploadedAt: true },
    }),
  ])
  const target = captureStorageTarget(storage)
  const refs = await collectProtectedReferences(target)
  const targetSummary = formatStorageTargetSummary(
    storage.kind,
    config.settings.general.storage.s3
  )
  const newestFileUploadedAt = newestFileRow?.uploadedAt.getTime() ?? null

  if (!storage.listObjects) {
    throw new Error('Active storage provider does not support object listing.')
  }

  const listing = await storage.listObjects({
    maxObjects: 50_000,
    deadlineMs: 25_000,
    knownUrlIds: refs.knownUrlIds,
  })

  const listedPathSet = new Set<string>()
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

  for (const obj of listing.objects) {
    listedPathSet.add(obj.path)
    if (refs.paths.has(obj.path)) {
      referencedObjects++
      referencedBytes += obj.size
      if (refs.filePaths.has(obj.path)) referencedFileObjects++
      continue
    }
    if (obj.modifiedAt.getTime() > cutoffMs) {
      skippedRecentCount++
      continue
    }
    const { category, prefix } = classifyStoragePath(obj.path)
    if (category === 'temp') {
      tempArtifactsTotalCount++
      tempArtifactsTotalBytes += obj.size
      if (tempArtifacts.length < MAX_STORED_TEMP) {
        tempArtifacts.push({
          id: `tmp:${obj.path}`,
          kind: 'temp_file',
          size: obj.size,
          modifiedAt: obj.modifiedAt.toISOString(),
          label: obj.path,
        })
      }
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

    if (orphans.length < MAX_STORED_ORPHANS) {
      orphans.push({
        id: randomUUID(),
        path: obj.path,
        category,
        size: obj.size,
        modifiedAt: obj.modifiedAt.toISOString(),
        prefix,
      })
    }
  }

  orphans.sort((a, b) => b.size - a.size)
  const orphanPrefixes: PrefixBreakdown[] = [...prefixMap.entries()]
    .map(([prefix, stats]) => ({ prefix, ...stats }))
    .sort((a, b) => b.bytes - a.bytes)

  // Inspect expired local chunk sessions & orphaned local multipart directories.
  // Track every upload ID referenced by a session metadata file (active or expired)
  // so an expired session is not double-counted alongside its multipart directory.
  const trackedLocalUploadIds = new Set<string>()
  for (const session of refs.chunkSessions) {
    trackedLocalUploadIds.add(session.s3UploadId)
    const expired = startedAt - session.lastActivity > CHUNK_SESSION_TTL_MS
    if (expired) {
      tempArtifactsTotalCount++
      tempArtifactsTotalBytes += session.totalSize
      if (tempArtifacts.length < MAX_STORED_TEMP) {
        tempArtifacts.push({
          id: `session:${session.id}`,
          kind: 'expired_chunk_session',
          size: session.totalSize,
          modifiedAt: new Date(session.lastActivity).toISOString(),
          label: `Expired chunk upload (${session.filename})`,
        })
      }
    }
  }

  if (storage.kind === 'local') {
    let mpDirs: string[] = []
    try {
      mpDirs = await readdir(LOCAL_MULTIPART_DIR)
    } catch {
      mpDirs = []
    }
    for (const dirName of mpDirs) {
      if (!/^local-[A-Za-z0-9-]+$/.test(dirName)) continue
      if (trackedLocalUploadIds.has(dirName)) continue
      const fullDir = join(LOCAL_MULTIPART_DIR, dirName)
      let dirInfo: Awaited<ReturnType<typeof lstat>>
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded local multipart dir scan
        dirInfo = await lstat(fullDir)
      } catch {
        continue
      }
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) continue
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded local multipart dir measurement
      const summary = await measureDirSummary(fullDir)
      const newest = Math.max(dirInfo.mtimeMs, summary.newestMtimeMs)
      if (newest > cutoffMs) continue
      tempArtifactsTotalCount++
      tempArtifactsTotalBytes += summary.size
      if (tempArtifacts.length < MAX_STORED_TEMP) {
        tempArtifacts.push({
          id: `local-mp:${dirName}`,
          kind: 'orphaned_multipart_dir',
          size: summary.size,
          modifiedAt: new Date(newest).toISOString(),
          label: `Abandoned local upload parts (${dirName})`,
        })
      }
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
        if (refs.activeUploadIds.has(upload.uploadId)) continue
        if (upload.initiatedAt.getTime() > cutoffMs) continue
        tempArtifactsTotalCount++
        if (tempArtifacts.length < MAX_STORED_TEMP) {
          tempArtifacts.push({
            id: `s3-mp:${upload.uploadId}`,
            kind: 's3_multipart_upload',
            size: 0,
            modifiedAt: upload.initiatedAt.toISOString(),
            label: `Incomplete S3 upload (${upload.path})`,
          })
        }
      }
    }
  }

  // Missing-object check against active target (only reliable when listing was NOT truncated).
  // Files with unknown/null storage provenance are NEVER assumed to live on the active backend,
  // and files uploaded after the scan started are skipped so in-flight uploads never look missing.
  const missingCheckSkipped = listing.truncated
  let otherTargetFileCount = 0
  let unknownTargetFileCount = 0
  let activeTargetFileCount = 0
  let missingTotalCount = 0
  const missingFiles: StoredMissingFile[] = []

  const allFiles = await prisma.file.findMany({
    select: {
      id: true,
      name: true,
      path: true,
      size: true,
      uploadedAt: true,
      storageTarget: true,
      userId: true,
      user: { select: { name: true, email: true } },
    },
    orderBy: { uploadedAt: 'desc' },
  })

  for (const file of allFiles) {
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
    if (missingCheckSkipped) continue
    const canonical = normalizeCanonicalPath(file.path)
    if (!canonical || !listedPathSet.has(canonical)) {
      missingTotalCount++
      if (missingFiles.length < MAX_STORED_MISSING) {
        missingFiles.push({
          fileId: file.id,
          name: file.name,
          path: file.path,
          sizeMb: file.size,
          uploadedAt: file.uploadedAt.toISOString(),
          ownerId: file.userId,
          ownerLabel: file.user.name || file.user.email || file.userId,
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
  if (orphansTotalCount > 0 && allFiles.length === 0) {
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

  // Quota drift list.
  const driftRows = await prisma.$queryRaw<
    {
      id: string
      name: string | null
      email: string | null
      recorded_mb: number
      actual_mb: number
      total_count: bigint | number
    }[]
  >`
    SELECT
      u.id,
      u.name,
      u.email,
      u."storageUsed" AS recorded_mb,
      COALESCE(f.actual_mb, 0) AS actual_mb,
      COUNT(*) OVER() AS total_count
    FROM "User" u
    LEFT JOIN (
      SELECT "userId", SUM(size) AS actual_mb
      FROM "File"
      GROUP BY "userId"
    ) f ON f."userId" = u.id
    WHERE ABS(u."storageUsed" - COALESCE(f.actual_mb, 0)) > 0.01
       OR u."storageUsed" < 0
    ORDER BY ABS(u."storageUsed" - COALESCE(f.actual_mb, 0)) DESC
    LIMIT ${MAX_STORED_DRIFTS}
  `

  const quotaDriftCount =
    driftRows.length > 0
      ? Number(driftRows[0].total_count ?? driftRows.length)
      : 0
  let quotaDriftTotalDeltaMb = 0
  const quotaDrifts: StoredQuotaDrift[] = driftRows.map((row) => {
    const delta = Number(row.recorded_mb) - Number(row.actual_mb)
    quotaDriftTotalDeltaMb += Math.abs(delta)
    return {
      userId: row.id,
      label: row.name || row.email || row.id,
      recordedMb: Math.round(Number(row.recorded_mb) * 100) / 100,
      actualMb: Math.round(Number(row.actual_mb) * 100) / 100,
      deltaMb: Math.round(delta * 100) / 100,
    }
  })

  // Delta since previous scan on the same storage target.
  const delta =
    previousScan && sameStorageTarget(previousScan.target, target)
      ? {
          previousScannedAt: previousScan.scannedAt,
          orphanCountDelta: orphansTotalCount - previousScan.orphansTotalCount,
          orphanBytesDelta: orphansTotalBytes - previousScan.orphansTotalBytes,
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
    graceHours,
    truncated: listing.truncated,
    objectsScanned: listing.objects.length,
    referencedObjects,
    referencedBytes,
    skippedRecentCount,
    skippedSymlinks: listing.skippedSymlinks,
    otherTargetFileCount,
    unknownTargetFileCount,
    suspectedUnmount,
    suspectedRestore,
    restoreReasons,
    orphansTotalCount,
    orphansTotalBytes,
    orphansCapped: orphansTotalCount > orphans.length,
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
    quotaDriftCount,
    quotaDriftTotalDeltaMb: Math.round(quotaDriftTotalDeltaMb * 100) / 100,
    quotaDrifts,
    unrecognizedS3Prefixes: listing.unrecognizedPrefixes,
    delta,
  }

  await options.lease?.ensureOwned()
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
      quotaDriftCount: scan.quotaDriftCount,
      truncated: scan.truncated,
      suspectedUnmount: scan.suspectedUnmount,
      suspectedRestore: scan.suspectedRestore,
    },
  })
  await appendMaintenanceHistory({
    action: 'scan',
    actorName: options.actorName,
    outcome: scan.truncated ? 'partial' : 'success',
    summary: `Scanned ${scan.objectsScanned.toLocaleString()} objects: ${scan.orphansTotalCount} orphaned, ${scan.missingTotalCount} missing, ${scan.tempArtifactsTotalCount} temp.`,
  })

  return scan
}
