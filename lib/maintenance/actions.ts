import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { type AuditInput, recordAudit } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { retryMail } from '@/lib/email/outbox'
import { clearVideoPosterMemoryCache } from '@/lib/files/video-poster'
import { HttpError } from '@/lib/http/errors'
import { IntegrationError, retryDelivery } from '@/lib/integrations/service'
import { OCR_MODEL, ocrModelDirectory } from '@/lib/ocr/model'
import {
  VISUAL_MODEL,
  modelDirectory as visualModelDirectory,
} from '@/lib/search/visual/model'
import { safeJoin, validateStoragePath } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import {
  type StorageTarget,
  captureStorageTarget,
  parseStorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import type { StorageObjectInfo } from '@/lib/storage/types'
import { sweepExpiredSessions } from '@/lib/uploads/chunks'
import { removeAbandonedSpools } from '@/lib/users/export-archive'

import {
  ADMINISTRATOR_VIEWER,
  getMaintenanceSnapshot,
  invalidateMaintenanceDirCache,
} from './health'
import {
  LOCAL_MULTIPART_DIR,
  TEMP_ASSEMBLY_PATTERN,
  classifyStorageDeletionRow,
  collectProtectedReferences,
  isPathReferencedNow,
} from './references'
import type { MaintenanceActionInput } from './schema'
import {
  type StoredStorageScan,
  readStoredScan,
  runExclusively,
  saveLastProbe,
  updateStoredScan,
} from './store'
import {
  type MaintenanceActionResult,
  ORPHAN_GRACE_MS,
  STALE_WRITE_PENDING_MS,
  type StorageProbeResult,
} from './types'

const BATCH_DEADLINE_MS = 25_000
const TIME_LIMIT_REACHED =
  'Batch time limit reached; run again for remaining items'
const WEBHOOK_RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
/** Matches `deliverWebhook` in `lib/integrations/webhooks.ts`: all 3xx and 4xx except 408 and 429 are permanent. */
const PERMANENT_WEBHOOK_ERROR_PATTERN =
  /\bHTTP\s+(?:3\d\d|4(?!08\b|29\b)\d\d)\b/i

/** What an action did, and the details its audit event records. */
type ActionOutcome = Omit<MaintenanceActionResult, 'action' | 'snapshot'> & {
  details: AuditInput['details']
}

async function streamToBuffer(
  stream: NodeJS.ReadableStream,
  maxBytes = 16_384
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw new Error('Health probe returned unexpected size')
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

async function runStorageProbe(): Promise<ActionOutcome> {
  const startedAt = Date.now()
  const probePath = `uploads/.flare-health/probe-${randomUUID()}.txt`
  const payload = randomBytes(1024)
  let writeMs: number | null = null
  let readMs: number | null = null
  let deleteMs: number | null = null
  let errorMessage: string | null = null

  try {
    const storage = await getStorageProvider()
    const writeStart = Date.now()
    await storage.uploadFile(payload, probePath, 'application/octet-stream')
    writeMs = Date.now() - writeStart

    const readStart = Date.now()
    const stream = await storage.getFileStream(probePath)
    const received = await streamToBuffer(stream)
    readMs = Date.now() - readStart
    if (!received.equals(payload)) {
      throw new Error('Read-back bytes did not match probe payload.')
    }

    const deleteStart = Date.now()
    await storage.deleteFile(probePath)
    deleteMs = Date.now() - deleteStart
  } catch (error) {
    errorMessage =
      error instanceof Error ? error.message : 'Storage probe failed.'
    if (writeMs !== null && deleteMs === null) {
      await getStorageProvider()
        .then((storage) => storage.deleteFile(probePath))
        .catch(() => {})
    }
  }

  const probe: StorageProbeResult = {
    ok: errorMessage === null,
    checkedAt: new Date().toISOString(),
    writeMs,
    readMs,
    deleteMs,
    totalMs: Date.now() - startedAt,
    error: errorMessage,
  }
  await saveLastProbe(probe)
  const { ok, totalMs } = probe
  return {
    ok,
    affected: ok ? 1 : 0,
    probe,
    summary: ok
      ? `Storage probe passed in ${totalMs} ms.`
      : `Storage probe failed: ${errorMessage}`,
    details: { ok, writeMs, readMs, deleteMs, totalMs },
  }
}

/** The saved scan, if deleting what it found is still safe. */
async function requireCurrentScan(
  scanId: string,
  activeTarget: StorageTarget
): Promise<StoredStorageScan> {
  const scan = await readStoredScan()
  if (!scan || scan.scanId !== scanId)
    throw new HttpError(
      409,
      'This scan is no longer current. Run a fresh storage scan first.'
    )
  if (Date.now() > new Date(scan.expiresAt).getTime())
    throw new HttpError(
      409,
      'This scan expired. Run a fresh storage scan first.'
    )
  if (scan.truncated)
    throw new HttpError(409, 'Cleanup is blocked after an incomplete scan.')
  if (scan.suspectedUnmount)
    throw new HttpError(
      409,
      'Cleanup is blocked while storage may be unmounted or pointed at the wrong bucket.'
    )
  if (!sameStorageTarget(scan.target, activeTarget))
    throw new HttpError(
      409,
      'Storage configuration changed since this scan. Run a new scan first.'
    )
  return scan
}

async function runDeleteOrphans(
  input: Extract<MaintenanceActionInput, { action: 'delete_orphans' }>
): Promise<ActionOutcome> {
  const storage = await getStorageProvider()
  const scan = await requireCurrentScan(
    input.scanId,
    captureStorageTarget(storage)
  )
  const uniqueIds = [...new Set(input.candidateIds)]
  if (
    scan.suspectedRestore &&
    input.typedConfirm?.trim() !== String(uniqueIds.length)
  ) {
    throw new HttpError(
      400,
      `Type ${uniqueIds.length} to confirm deletion while the database-restore guard is active.`
    )
  }

  const candidateMap = new Map(scan.orphans.map((item) => [item.id, item]))
  const deletedIds = new Set<string>()
  let deleted = 0
  let skipped = 0
  let failed = 0
  let reclaimedBytes = 0
  const skipReasonSet = new Set<string>()
  const deadline = Date.now() + BATCH_DEADLINE_MS

  for (const id of uniqueIds) {
    if (Date.now() >= deadline) {
      skipped++
      skipReasonSet.add(TIME_LIMIT_REACHED)
      continue
    }
    const candidate = candidateMap.get(id)
    if (!candidate) {
      skipped++
      skipReasonSet.add('Item no longer in scan results')
      continue
    }
    try {
      validateStoragePath(candidate.path)
    } catch {
      skipped++
      skipReasonSet.add('Invalid storage path')
      continue
    }

    // Live re-verification before deleting.
    if (await isPathReferencedNow(candidate.path)) {
      skipped++
      skipReasonSet.add('Path became referenced since scan')
      continue
    }

    let info: StorageObjectInfo | null
    try {
      info = await storage.getObjectInfo(candidate.path)
    } catch {
      failed++
      continue
    }
    if (!info) {
      deletedIds.add(id)
      skipped++
      skipReasonSet.add('Already removed from storage')
      continue
    }
    if (info.isSymlink) {
      skipped++
      skipReasonSet.add('Symlinks are never deleted')
      continue
    }
    if (info.modifiedAt.getTime() > Date.now() - ORPHAN_GRACE_MS) {
      skipped++
      skipReasonSet.add('Modified within safety grace window')
      continue
    }

    try {
      await storage.deleteFile(candidate.path)
      if (storage.pruneEmptyDirectories) {
        await storage.pruneEmptyDirectories(candidate.path).catch(() => {})
      }
      deleted++
      reclaimedBytes += candidate.size
      deletedIds.add(id)
    } catch (error) {
      if (isMissingObject(error)) {
        deletedIds.add(id)
        skipped++
        skipReasonSet.add('Already removed from storage')
      } else {
        failed++
      }
    }
  }

  if (deletedIds.size > 0) {
    await updateStoredScan((current) => {
      if (current.scanId !== scan.scanId) return null
      const remaining = current.orphans.filter(
        (item) => !deletedIds.has(item.id)
      )
      const removedBytes = current.orphans
        .filter((item) => deletedIds.has(item.id))
        .reduce((sum, item) => sum + item.size, 0)
      const prefixMap = new Map<string, { count: number; bytes: number }>()
      for (const item of remaining) {
        const entry = prefixMap.get(item.prefix) ?? { count: 0, bytes: 0 }
        entry.count++
        entry.bytes += item.size
        prefixMap.set(item.prefix, entry)
      }
      return {
        ...current,
        orphans: remaining,
        orphansTotalCount: Math.max(
          0,
          current.orphansTotalCount - deletedIds.size
        ),
        orphansTotalBytes: Math.max(
          0,
          current.orphansTotalBytes - removedBytes
        ),
        orphanPrefixes: [...prefixMap.entries()]
          .map(([prefix, stats]) => ({ prefix, ...stats }))
          .sort((a, b) => b.bytes - a.bytes),
      }
    })
    invalidateMaintenanceDirCache()
  }

  return {
    ok: failed === 0,
    affected: deleted,
    skipped,
    failed,
    reclaimedBytes,
    skipReasons: [...skipReasonSet],
    summary:
      deleted > 0
        ? `Deleted ${deleted} orphaned ${deleted === 1 ? 'object' : 'objects'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}.`
        : skipped > 0
          ? `No objects deleted (${skipped} skipped).`
          : 'No orphaned objects could be deleted.',
    details: {
      scanId: scan.scanId,
      provider: storage.kind,
      requested: uniqueIds.length,
      deleted,
      skipped,
      failed,
      reclaimedBytes,
    },
  }
}

async function runCleanTempUploads(): Promise<ActionOutcome> {
  const now = Date.now()
  const cutoffMs = now - ORPHAN_GRACE_MS
  const deadline = now + BATCH_DEADLINE_MS
  const storage = await getStorageProvider()
  const activeTarget = captureStorageTarget(storage)

  // 1. End expired chunk upload sessions. Whatever is left afterwards,
  // resumable or not removable, keeps its multipart upload in steps 2 and 4.
  const expired = await sweepExpiredSessions(deadline)
  const { knownUrlIds, activeUploadIds, unreadableSessions } =
    await collectProtectedReferences(activeTarget)

  let cleaned = expired.removed.length
  let skipped = 0
  let failed = expired.failed + unreadableSessions
  let reclaimedBytes = 0
  const cleanedArtifactIds = new Set(
    expired.removed.map((id) => `session:${id}`)
  )
  const skipReasonSet = new Set<string>()
  if (unreadableSessions > 0) {
    skipReasonSet.add(
      'Skipped orphan multipart sweep because one or more upload session files could not be read'
    )
  }
  if (Date.now() >= deadline) skipReasonSet.add(TIME_LIMIT_REACHED)

  // 2. Clean orphaned local multipart directories (> 24h & unreferenced).
  if (storage.kind === 'local' && unreadableSessions === 0) {
    let dirs: string[] = []
    try {
      dirs = await readdir(LOCAL_MULTIPART_DIR)
    } catch {
      dirs = []
    }
    for (const name of dirs) {
      if (Date.now() >= deadline) {
        skipped++
        skipReasonSet.add(TIME_LIMIT_REACHED)
        break
      }
      if (!/^local-[A-Za-z0-9-]+$/.test(name)) continue
      if (activeUploadIds.has(name)) continue
      try {
        const fullDir = safeJoin(LOCAL_MULTIPART_DIR, name)
        const info = await lstat(fullDir)
        if (!info.isDirectory() || info.isSymbolicLink()) continue
        let newest = info.mtimeMs
        let dirBytes = 0
        const partNames = await readdir(fullDir)
        const partInfos = await Promise.all(
          partNames.map((part) => lstat(join(fullDir, part)).catch(() => null))
        )
        for (const partInfo of partInfos) {
          if (!partInfo || partInfo.isSymbolicLink()) continue
          dirBytes += partInfo.size
          if (partInfo.mtimeMs > newest) newest = partInfo.mtimeMs
        }
        if (newest > cutoffMs) {
          skipped++
          continue
        }
        await rm(fullDir, { recursive: true, force: true })
        cleaned++
        reclaimedBytes += dirBytes
        cleanedArtifactIds.add(`local-mp:${name}`)
      } catch {
        failed++
      }
    }
  }

  // 3. Clean stale Flare `.tmp` files recorded in a current, matching, non-unmounted scan.
  const scan = await readStoredScan()
  const scanMatchesActive =
    scan !== null &&
    Date.now() <= new Date(scan.expiresAt).getTime() &&
    !scan.truncated &&
    !scan.suspectedUnmount &&
    sameStorageTarget(scan.target, activeTarget)

  if (scan && scanMatchesActive) {
    const tmpItems = scan.tempArtifacts.filter(
      (item) => item.kind === 'temp_file'
    )
    for (const item of tmpItems) {
      if (Date.now() >= deadline) {
        skipped++
        skipReasonSet.add(TIME_LIMIT_REACHED)
        break
      }
      const path = item.label
      if (!TEMP_ASSEMBLY_PATTERN.test(path)) {
        skipped++
        continue
      }
      try {
        validateStoragePath(path)
        if (await isPathReferencedNow(path)) {
          skipped++
          continue
        }
        const info = await storage.getObjectInfo(path)
        if (!info || info.isSymlink || info.modifiedAt.getTime() > cutoffMs) {
          skipped++
          continue
        }
        await storage.deleteFile(path)
        cleaned++
        reclaimedBytes += info.size
        cleanedArtifactIds.add(item.id)
      } catch {
        failed++
      }
    }
  }

  // 4. Abort stale Flare-owned S3 incomplete multipart uploads (> 24h & not in active sessions).
  if (
    storage.kind === 's3' &&
    unreadableSessions === 0 &&
    storage.listIncompleteMultipartUploads &&
    Date.now() < deadline
  ) {
    const mp = await storage.listIncompleteMultipartUploads({
      maxUploads: 500,
      deadlineMs: Math.min(10_000, Math.max(1000, deadline - Date.now())),
      knownUrlIds,
      olderThan: new Date(cutoffMs),
      excludeUploadIds: activeUploadIds,
    })
    if (mp.supported) {
      if (mp.truncated) {
        skipReasonSet.add(
          'More incomplete S3 multipart uploads remain; run cleanup again to continue'
        )
      }
      for (const upload of mp.uploads) {
        if (Date.now() >= deadline) {
          skipped++
          skipReasonSet.add(TIME_LIMIT_REACHED)
          break
        }
        if (activeUploadIds.has(upload.uploadId)) continue
        if (upload.initiatedAt.getTime() > cutoffMs) {
          skipped++
          continue
        }
        try {
          await storage.abortMultipartUpload(upload.path, upload.uploadId)
          cleaned++
          cleanedArtifactIds.add(`s3-mp:${upload.uploadId}`)
        } catch {
          failed++
        }
      }
    }
  }

  // 5. Remove abandoned export temporary spool directories.
  await removeAbandonedSpools().catch(() => {})

  if (
    scan &&
    cleanedArtifactIds.size > 0 &&
    sameStorageTarget(scan.target, activeTarget)
  ) {
    await updateStoredScan((current) => {
      if (current.scanId !== scan.scanId) return null
      const remaining = current.tempArtifacts.filter(
        (item) => !cleanedArtifactIds.has(item.id)
      )
      const removedFromSnapshot =
        current.tempArtifacts.length - remaining.length
      const removedSize = current.tempArtifacts
        .filter((item) => cleanedArtifactIds.has(item.id))
        .reduce((sum, item) => sum + item.size, 0)
      return {
        ...current,
        tempArtifacts: remaining,
        tempArtifactsTotalCount: Math.max(
          remaining.length,
          current.tempArtifactsTotalCount - removedFromSnapshot
        ),
        tempArtifactsTotalBytes: Math.max(
          0,
          current.tempArtifactsTotalBytes - removedSize
        ),
      }
    })
  }
  invalidateMaintenanceDirCache()

  return {
    ok: failed === 0,
    affected: cleaned,
    skipped,
    failed,
    reclaimedBytes,
    skipReasons: [...skipReasonSet],
    summary:
      cleaned > 0
        ? `Cleaned ${cleaned} abandoned upload ${cleaned === 1 ? 'artifact' : 'artifacts'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}.`
        : failed > 0
          ? `Upload cleanup failed for ${failed} ${failed === 1 ? 'artifact' : 'artifacts'}.`
          : 'No expired upload artifacts needed cleanup.',
    details: { cleaned, skipped, failed, reclaimedBytes },
  }
}

async function runRemoveMissingFiles(
  input: Extract<MaintenanceActionInput, { action: 'remove_missing_files' }>
): Promise<ActionOutcome> {
  const activeStorage = await getStorageProvider()
  const activeTarget = captureStorageTarget(activeStorage)
  const scan = await requireCurrentScan(input.scanId, activeTarget)
  const uniqueIds = [...new Set(input.fileIds)]
  const allowedMap = new Map(
    scan.missingFiles.map((file) => [file.fileId, file])
  )

  let removed = 0
  let skipped = 0
  let failed = 0
  const removedIds = new Set<string>()
  const skipReasonSet = new Set<string>()
  const deadline = Date.now() + BATCH_DEADLINE_MS

  for (const fileId of uniqueIds) {
    if (Date.now() >= deadline) {
      skipped++
      skipReasonSet.add(TIME_LIMIT_REACHED)
      continue
    }
    const scannedFile = allowedMap.get(fileId)
    if (!scannedFile) {
      skipped++
      skipReasonSet.add('Record not in scan results')
      continue
    }
    const file = await prisma.file.findUnique({
      where: { id: fileId },
      select: { id: true, userId: true, path: true, storageTarget: true },
    })
    if (!file) {
      removedIds.add(fileId)
      skipped++
      skipReasonSet.add('Record already removed')
      continue
    }

    // Never guess unknown provenance: require explicit matching recorded target.
    const recordedTarget = parseStorageTarget(file.storageTarget)
    if (!recordedTarget || !sameStorageTarget(recordedTarget, activeTarget)) {
      skipped++
      skipReasonSet.add(
        'File has unknown or different storage target provenance'
      )
      continue
    }
    if (file.path !== scannedFile.path || file.userId !== scannedFile.ownerId) {
      skipped++
      skipReasonSet.add('File record changed since scan')
      continue
    }

    try {
      if ((await activeStorage.getObjectInfo(file.path)) !== null) {
        skipped++
        skipReasonSet.add('Object is now present in storage')
        continue
      }
    } catch (error) {
      if (!isMissingObject(error)) {
        failed++
        continue
      }
    }

    try {
      const didDelete = await prisma.$transaction(async (tx) => {
        await lockUserRow(tx, file.userId)
        const stillThere = await tx.file.findUnique({
          where: { id: file.id },
          select: {
            id: true,
            userId: true,
            path: true,
            storageTarget: true,
          },
        })
        if (!stillThere) return false
        const currentTarget = parseStorageTarget(stillThere.storageTarget)
        if (
          stillThere.userId !== file.userId ||
          stillThere.path !== file.path ||
          !currentTarget ||
          !sameStorageTarget(currentTarget, activeTarget)
        ) {
          return false
        }
        await tx.event.deleteMany({
          where: {
            type: { in: ['file.schedule-expiration', 'file.expired'] },
            payload: { path: ['fileId'], equals: file.id },
            status: { in: ['SCHEDULED', 'PENDING'] },
          },
        })
        await tx.file.delete({ where: { id: file.id } })
        const agg = await tx.file.aggregate({
          where: { userId: file.userId },
          _sum: { size: true },
        })
        await tx.user.update({
          where: { id: file.userId },
          data: { storageUsed: agg._sum.size ?? 0 },
        })
        return true
      })
      if (didDelete) {
        removed++
        removedIds.add(fileId)
        await recordAudit({
          category: 'files',
          action: 'maintenance.missing_file_removed',
          targetType: 'file',
          targetId: file.id,
          targetName: scannedFile.name,
          details: {
            scanId: scan.scanId,
            ownerId: file.userId,
          },
        })
      } else {
        skipped++
        skipReasonSet.add('File record changed during removal')
      }
    } catch {
      failed++
    }
  }

  if (removedIds.size > 0) {
    await updateStoredScan((current) => {
      if (current.scanId !== scan.scanId) return null
      const remaining = current.missingFiles.filter(
        (file) => !removedIds.has(file.fileId)
      )
      return {
        ...current,
        missingFiles: remaining,
        missingTotalCount: Math.max(
          0,
          current.missingTotalCount - removedIds.size
        ),
      }
    })
  }

  return {
    ok: failed === 0,
    affected: removed,
    skipped,
    failed,
    skipReasons: [...skipReasonSet],
    summary: `Removed ${removed} missing-file ${removed === 1 ? 'record' : 'records'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}.`,
    details: { scanId: scan.scanId, removed, skipped, failed },
  }
}

async function runRecalculateQuotas(): Promise<ActionOutcome> {
  const drifted = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id
    FROM "User" u
    LEFT JOIN (
      SELECT "userId", SUM(size) AS actual_mb
      FROM "File"
      GROUP BY "userId"
    ) f ON f."userId" = u.id
    WHERE ABS(u."storageUsed" - COALESCE(f.actual_mb, 0)) > 0.01
       OR u."storageUsed" < 0
    LIMIT 1000
  `

  let updated = 0
  let totalDeltaMb = 0
  for (const { id: userId } of drifted) {
    const delta = await prisma.$transaction(async (tx) => {
      await lockUserRow(tx, userId)
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, storageUsed: true },
      })
      if (!user) return 0
      const agg = await tx.file.aggregate({
        where: { userId },
        _sum: { size: true },
      })
      const actual = agg._sum.size ?? 0
      const diff = Math.abs(user.storageUsed - actual)
      if (diff <= 0.0001 && user.storageUsed >= 0) return 0
      await tx.user.update({
        where: { id: userId },
        data: { storageUsed: actual },
      })
      return diff
    })
    if (delta > 0) {
      updated++
      totalDeltaMb += delta
    }
  }

  return {
    ok: true,
    affected: updated,
    summary:
      updated > 0
        ? `Recalculated storage usage for ${updated} ${updated === 1 ? 'account' : 'accounts'}.`
        : 'All account storage totals are already accurate.',
    details: { updated, totalDeltaMb: Math.round(totalDeltaMb * 100) / 100 },
  }
}

async function runRetryQueue(
  queue: Extract<MaintenanceActionInput, { action: 'retry_queue' }>['queue']
): Promise<ActionOutcome> {
  const now = new Date()
  let affected = 0
  let skipped = 0

  if (queue === 'storage-deletion') {
    const config = await getConfig()
    const storageSettings = config.settings.general.storage
    const staleWriteBefore = new Date(now.getTime() - STALE_WRITE_PENDING_MS)
    // Only retry jobs that actually failed previously (`attempts > 0 && lastError != null`)
    // and whose storage target is currently reachable; never advance intentional
    // never-attempted delays (such as DataExport's 24h late-write cleanup).
    const candidates = await prisma.storageDeletion.findMany({
      where: {
        writePending: false,
        status: 'pending',
        attempts: { gt: 0 },
        lastError: { not: null },
      },
      select: {
        id: true,
        provider: true,
        target: true,
        status: true,
        writePending: true,
        createdAt: true,
      },
      take: 1000,
    })
    const eligibleIds: string[] = []
    for (const row of candidates) {
      const disposition = classifyStorageDeletionRow(
        row,
        storageSettings,
        staleWriteBefore
      )
      if (disposition.kind === 'reachable') eligibleIds.push(row.id)
      else skipped++
    }
    if (eligibleIds.length > 0) {
      const result = await prisma.storageDeletion.updateMany({
        where: {
          id: { in: eligibleIds },
          status: 'pending',
          writePending: false,
          attempts: { gt: 0 },
        },
        data: {
          availableAt: now,
          leaseId: null,
          leaseUntil: null,
        },
      })
      affected = result.count
    }
  } else if (queue === 'file-expiry') {
    // Preserve `scheduledAt` so `stillScheduled()` in `lib/files/expiry.ts`
    // continues matching the file's recorded expiration timestamp.
    const result = await prisma.event.updateMany({
      where: {
        type: { in: ['file.schedule-expiration', 'file.expired'] },
        status: 'FAILED',
      },
      data: {
        status: 'PENDING',
        retryCount: 0,
        failedAt: null,
        error: null,
      },
    })
    affected = result.count
  } else if (queue === 'mail') {
    const failed = await prisma.mailOutbox.findMany({
      where: {
        status: 'failed',
        purpose: { not: 'test' },
        payload: { not: '' },
      },
      select: { id: true },
      take: 500,
    })
    for (const { id } of failed) {
      if (await retryMail(id)) affected++
      else skipped++
    }
  } else if (queue === 'webhooks') {
    const failed = await prisma.webhookDelivery.findMany({
      where: {
        status: 'failed',
        createdAt: { gte: new Date(now.getTime() - WEBHOOK_RETRY_WINDOW_MS) },
        webhook: { enabled: true },
      },
      select: {
        id: true,
        lastError: true,
        webhook: { select: { userId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })
    for (const { id, lastError, webhook } of failed) {
      if (lastError && PERMANENT_WEBHOOK_ERROR_PATTERN.test(lastError)) {
        skipped++
        continue
      }
      try {
        await prisma.$transaction((tx) => retryDelivery(tx, webhook.userId, id))
        affected++
      } catch (error) {
        if (!(error instanceof IntegrationError)) throw error
        skipped++
      }
    }
  }

  return {
    ok: true,
    affected,
    skipped,
    summary:
      affected > 0
        ? `Requeued ${affected} ${affected === 1 ? 'job' : 'jobs'}.`
        : 'No eligible failed jobs to retry.',
    details: { queue, affected, skipped },
  }
}

async function runDismissStorageDeletions(
  ids: string[]
): Promise<ActionOutcome> {
  const now = new Date()
  const staleBefore = new Date(now.getTime() - STALE_WRITE_PENDING_MS)
  const storageSettings = (await getConfig()).settings.general.storage
  const rows = await prisma.storageDeletion.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      path: true,
      provider: true,
      target: true,
      status: true,
      writePending: true,
      leaseUntil: true,
      createdAt: true,
    },
  })

  const dismissIds: string[] = []
  let skipped = 0

  for (const row of rows) {
    // Never dismiss a job currently held under an active lease.
    if (
      row.status === 'processing' &&
      row.leaseUntil &&
      row.leaseUntil.getTime() > now.getTime()
    ) {
      skipped++
      continue
    }
    const disposition = classifyStorageDeletionRow(
      row,
      storageSettings,
      staleBefore
    )
    if (disposition.kind !== 'blocked') {
      skipped++
      continue
    }
    // Stale `writePending` avatar intents stay inspection-only in the live UI:
    // releasing them safely requires stopping writers first per the operator handbook.
    if (disposition.reason === 'stale_write_pending') {
      skipped++
      continue
    }
    dismissIds.push(row.id)
  }

  const dismissed =
    dismissIds.length > 0
      ? (
          await prisma.storageDeletion.deleteMany({
            where: {
              id: { in: dismissIds },
              writePending: false,
              OR: [
                { status: { not: 'processing' } },
                { leaseUntil: { lte: now } },
              ],
            },
          })
        ).count
      : 0

  return {
    ok: true,
    affected: dismissed,
    skipped,
    summary:
      dismissed > 0
        ? `Dismissed ${dismissed} blocked storage deletion ${dismissed === 1 ? 'record' : 'records'}.`
        : 'No eligible blocked records were dismissed.',
    details: { requested: ids.length, dismissed, skipped },
  }
}

async function runClearVideoFrames(
  mode: 'failed_only' | 'all'
): Promise<ActionOutcome> {
  let affected = 0
  if (mode === 'failed_only') {
    const [failedDel, staleDel] = await Promise.all([
      prisma.videoFrame.deleteMany({ where: { image: null } }),
      prisma.$executeRaw`
        DELETE FROM "VideoFrame" vf
        USING "File" f
        WHERE vf."fileId" = f.id AND vf.path <> f.path
      `,
    ])
    affected = failedDel.count + staleDel
  } else {
    const result = await prisma.videoFrame.deleteMany({})
    affected = result.count
  }
  clearVideoPosterMemoryCache(mode)

  return {
    ok: true,
    affected,
    summary:
      mode === 'failed_only'
        ? `Cleared ${affected} failed video thumbnail ${affected === 1 ? 'marker' : 'markers'}. Previews will retry on demand.`
        : `Cleared ${affected} cached video ${affected === 1 ? 'thumbnail' : 'thumbnails'}. They will regenerate on demand.`,
    details: { mode, cleared: affected },
  }
}

async function runDeleteUnusedModels(): Promise<ActionOutcome> {
  const { ocr, visualSearch } = (await getConfig()).settings.general
  const candidates = [
    { id: OCR_MODEL.id, enabled: ocr.enabled, dir: ocrModelDirectory() },
    {
      id: VISUAL_MODEL.id,
      enabled: visualSearch.enabled,
      dir: visualModelDirectory(),
    },
  ]

  let removed = 0
  let skipped = 0
  for (const model of candidates) {
    if (model.enabled || model.dir.provided) {
      skipped++
      continue
    }
    const targetPath = safeJoin(
      join(process.cwd(), 'uploads', '.models'),
      model.id
    )
    try {
      await lstat(targetPath)
    } catch {
      skipped++
      continue
    }
    try {
      await rm(targetPath, { recursive: true, force: true })
      removed++
    } catch {
      skipped++
    }
  }

  invalidateMaintenanceDirCache()

  return {
    ok: true,
    affected: removed,
    skipped,
    summary:
      removed > 0
        ? `Removed ${removed} unused local ${removed === 1 ? 'model' : 'models'}.`
        : 'No unused local models were removed.',
    details: { removed, skipped },
  }
}

function runAction(input: MaintenanceActionInput): Promise<ActionOutcome> {
  switch (input.action) {
    case 'probe_storage':
      return runStorageProbe()
    case 'delete_orphans':
      return runExclusively(() => runDeleteOrphans(input))
    case 'clean_temp_uploads':
      return runExclusively(runCleanTempUploads)
    case 'remove_missing_files':
      return runExclusively(() => runRemoveMissingFiles(input))
    case 'recalculate_quotas':
      return runRecalculateQuotas()
    case 'retry_queue':
      return runRetryQueue(input.queue)
    case 'dismiss_storage_deletions':
      return runDismissStorageDeletions(input.ids)
    case 'clear_video_frames':
      return runClearVideoFrames(input.mode)
    case 'delete_unused_models':
      return runDeleteUnusedModels()
  }
}

/** Runs one action for an administrator, which the route has checked. */
export async function runMaintenanceAction(
  input: MaintenanceActionInput
): Promise<MaintenanceActionResult> {
  const { details, ...result } = await runAction(input)
  await recordAudit({
    category: 'settings',
    action:
      input.action === 'probe_storage'
        ? 'maintenance.storage_probe'
        : `maintenance.${input.action}`,
    outcome: result.ok || result.affected > 0 ? 'success' : 'failure',
    targetType: 'setting',
    targetName: 'Maintenance',
    details,
  })
  return {
    ...result,
    action: input.action,
    snapshot: await getMaintenanceSnapshot(ADMINISTRATOR_VIEWER),
  }
}
