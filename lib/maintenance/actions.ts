import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rm, unlink } from 'node:fs/promises'
import { join } from 'node:path'

import { recordAudit } from '@/lib/audit'
import { LOGIN_HISTORY_DAYS } from '@/lib/auth/security/policy'
import { cleanupExpiredAuthLimits } from '@/lib/auth/security/worker'
import { getConfig } from '@/lib/config'
import { lockUserRow, lockWebhookQueue } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { emailLinkAvailable, isEmailLinkPurpose } from '@/lib/email/links'
import { clearVideoPosterMemoryCache } from '@/lib/files/video-poster'
import { HttpError } from '@/lib/http/errors'
import { deleteExpiredTransfers } from '@/lib/mcp/transfer'
import { cleanUpSignIn } from '@/lib/oauth/cleanup'
import { OCR_MODEL, ocrModelDirectory } from '@/lib/ocr/model'
import { wakeIntervalWorker } from '@/lib/runtime/interval-worker'
import {
  VISUAL_MODEL,
  modelDirectory as visualModelDirectory,
} from '@/lib/search/visual/model'
import { safeJoin, validateStoragePath } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import {
  captureStorageTarget,
  parseStorageTarget,
  sameStorageTarget,
} from '@/lib/storage/targets'
import {
  CHUNK_SESSION_TTL_MS,
  type UploadMetadata,
  withUploadLock,
} from '@/lib/uploads/chunks'
import { cleanupUncommittedUpload } from '@/lib/uploads/finalize'
import { removeAbandonedSpools } from '@/lib/users/export-archive'
import { expireExports } from '@/lib/users/export-jobs'

import {
  type MaintenanceViewer,
  getMaintenanceSnapshot,
  invalidateMaintenanceDirCache,
} from './health'
import {
  LOCAL_MULTIPART_DIR,
  TEMP_ASSEMBLY_PATTERN,
  classifyStorageDeletionRow,
  extractUserStoragePrefix,
  isPathReferencedNow,
  readChunkSessionInventory,
} from './references'
import type { MaintenanceActionInput } from './schema'
import {
  appendMaintenanceHistory,
  readStoredScan,
  saveLastProbe,
  updateStoredScan,
  withMaintenanceLease,
} from './store'
import {
  type MaintenanceActionResult,
  ORPHAN_GRACE_MS,
  STALE_WRITE_PENDING_MS,
  type StorageProbeResult,
} from './types'

const BATCH_DEADLINE_MS = 25_000
const WEBHOOK_RETRY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
const WEBHOOK_RETRY_COOLDOWN_MS = 60_000
const WEBHOOK_MAX_PENDING = 1000
const WEBHOOK_MAX_PENDING_PER_USER = 5000
/** Matches `deliverWebhook` in `lib/integrations/webhooks.ts`: all 3xx and 4xx except 408 and 429 are permanent. */
const PERMANENT_WEBHOOK_ERROR_PATTERN =
  /\bHTTP\s+(?:3\d\d|4(?!08\b|29\b)\d\d)\b/i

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

async function runStorageProbe(actorName: string): Promise<StorageProbeResult> {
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

  const result: StorageProbeResult = {
    ok: errorMessage === null,
    checkedAt: new Date().toISOString(),
    writeMs,
    readMs,
    deleteMs,
    totalMs: Date.now() - startedAt,
    error: errorMessage,
  }
  await saveLastProbe(result)
  await recordAudit({
    category: 'settings',
    action: 'maintenance.storage_probe',
    outcome: result.ok ? 'success' : 'failure',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: {
      ok: result.ok,
      writeMs: result.writeMs,
      readMs: result.readMs,
      deleteMs: result.deleteMs,
      totalMs: result.totalMs,
    },
  })
  await appendMaintenanceHistory({
    action: 'probe_storage',
    actorName,
    outcome: result.ok ? 'success' : 'failure',
    summary: result.ok
      ? `Storage write/read/delete probe succeeded in ${result.totalMs} ms.`
      : `Storage probe failed: ${result.error}`,
  })
  return result
}

async function runDeleteOrphans(
  input: Extract<MaintenanceActionInput, { action: 'delete_orphans' }>,
  actorName: string
) {
  return withMaintenanceLease('delete_orphans', async (lease) => {
    const scan = await readStoredScan()
    if (!scan || scan.scanId !== input.scanId) {
      throw new HttpError(
        409,
        'This scan is no longer current. Run a fresh storage scan before deleting.'
      )
    }
    if (Date.now() > new Date(scan.expiresAt).getTime()) {
      throw new HttpError(
        409,
        'This scan expired. Run a fresh storage scan before deleting.'
      )
    }
    if (scan.truncated) {
      throw new HttpError(
        409,
        'Bulk deletion is disabled for incomplete scans.'
      )
    }
    if (scan.suspectedUnmount) {
      throw new HttpError(
        409,
        'Deletion is blocked while storage may be unmounted or pointed at the wrong bucket.'
      )
    }

    const storage = await getStorageProvider()
    const activeTarget = captureStorageTarget(storage)
    if (!sameStorageTarget(scan.target, activeTarget)) {
      throw new HttpError(
        409,
        'Storage configuration changed since this scan. Run a new scan first.'
      )
    }

    const uniqueIds = [...new Set(input.candidateIds)]
    if (input.confirmCount !== uniqueIds.length) {
      throw new HttpError(
        400,
        'Confirmation count does not match selected items.'
      )
    }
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
    const graceMs = Math.max(ORPHAN_GRACE_MS, scan.graceHours * 60 * 60 * 1000)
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
        skipReasonSet.add(
          'Batch time limit reached; run again for remaining items'
        )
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
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential safe verification and deletion
      if (await isPathReferencedNow(candidate.path)) {
        skipped++
        skipReasonSet.add('Path became referenced since scan')
        continue
      }

      if (storage.getObjectInfo) {
        let info: Awaited<ReturnType<typeof storage.getObjectInfo>>
        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- live object metadata check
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
        if (info.modifiedAt.getTime() > Date.now() - graceMs) {
          skipped++
          skipReasonSet.add('Modified within safety grace window')
          continue
        }
      }

      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded deletion per verified orphan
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
      await lease.ensureOwned()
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

    const skipReasons = [...skipReasonSet]
    await recordAudit({
      category: 'settings',
      action: 'maintenance.delete_orphans',
      outcome: failed > 0 && deleted === 0 ? 'failure' : 'success',
      targetType: 'setting',
      targetName: 'Maintenance',
      details: {
        scanId: scan.scanId,
        provider: storage.kind,
        requested: uniqueIds.length,
        deleted,
        skipped,
        failed,
        reclaimedBytes,
      },
    })
    await appendMaintenanceHistory({
      action: 'delete_orphans',
      actorName,
      outcome: failed > 0 ? 'partial' : 'success',
      summary: `Deleted ${deleted} orphaned ${deleted === 1 ? 'object' : 'objects'} (${skipped} skipped, ${failed} failed).`,
    })

    return {
      ok: failed === 0,
      affected: deleted,
      skipped,
      failed,
      reclaimedBytes,
      skipReasons,
      summary:
        deleted > 0
          ? `Deleted ${deleted} orphaned ${deleted === 1 ? 'object' : 'objects'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}.`
          : skipped > 0
            ? `No objects deleted (${skipped} skipped).`
            : 'No orphaned objects could be deleted.',
    }
  })
}

async function runCleanTempUploads(actorName: string) {
  return withMaintenanceLease('clean_temp_uploads', async (lease) => {
    const now = Date.now()
    const cutoffMs = now - ORPHAN_GRACE_MS
    const deadline = now + BATCH_DEADLINE_MS
    const [storage, users, files, deletions, sessionInventory] =
      await Promise.all([
        getStorageProvider(),
        prisma.user.findMany({ select: { urlId: true } }),
        prisma.file.findMany({ select: { path: true, storageTarget: true } }),
        prisma.storageDeletion.findMany({
          select: { path: true, target: true },
        }),
        readChunkSessionInventory(),
      ])
    const activeTarget = captureStorageTarget(storage)
    const knownUrlIds = new Set(
      users.map((u) => u.urlId).filter((id): id is string => Boolean(id))
    )
    const matchesActiveTarget = (rawTarget: unknown): boolean => {
      const parsed = parseStorageTarget(rawTarget)
      return parsed !== null && sameStorageTarget(parsed, activeTarget)
    }
    for (const file of files) {
      if (!matchesActiveTarget(file.storageTarget)) continue
      const prefix = extractUserStoragePrefix(file.path)
      if (prefix) knownUrlIds.add(prefix)
    }
    for (const row of deletions) {
      if (!matchesActiveTarget(row.target)) continue
      const prefix = extractUserStoragePrefix(row.path)
      if (prefix) knownUrlIds.add(prefix)
    }
    for (const session of sessionInventory.sessions) {
      if (!matchesActiveTarget(session.storageTarget)) continue
      const prefix = extractUserStoragePrefix(session.fileKey)
      if (prefix) knownUrlIds.add(prefix)
    }

    let cleaned = 0
    let skipped = 0
    let failed = sessionInventory.unreadableCount
    let reclaimedBytes = 0
    const cleanedArtifactIds = new Set<string>()
    const skipReasonSet = new Set<string>()
    const sessionReadFailed = sessionInventory.unreadableCount > 0
    if (sessionReadFailed) {
      skipReasonSet.add(
        'Skipped orphan multipart sweep because one or more upload session files could not be read'
      )
    }

    // 1. Clean expired chunk upload sessions safely under `withUploadLock`.
    const sessions = sessionInventory.sessions
    const remainingLocalUploadIds = new Set<string>()
    const remainingS3UploadIds = new Set<string>()

    for (const session of sessions) {
      if (now - session.lastActivity <= CHUNK_SESSION_TTL_MS) {
        remainingLocalUploadIds.add(session.s3UploadId)
        remainingS3UploadIds.add(session.s3UploadId)
        continue
      }
      if (Date.now() >= deadline) {
        remainingLocalUploadIds.add(session.s3UploadId)
        remainingS3UploadIds.add(session.s3UploadId)
        skipped++
        skipReasonSet.add(
          'Batch time limit reached; run again for remaining items'
        )
        continue
      }
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- lock each expired upload session individually
        const lockedResult = await withUploadLock(session.id, async (tx) => {
          let fresh: UploadMetadata
          try {
            const raw = await readFile(session.metadataPath, 'utf8')
            const parsed = JSON.parse(raw) as Partial<UploadMetadata>
            if (
              typeof parsed.fileKey !== 'string' ||
              typeof parsed.s3UploadId !== 'string' ||
              typeof parsed.lastActivity !== 'number'
            ) {
              return { kind: 'unreadable' as const }
            }
            fresh = parsed as UploadMetadata
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
              return { kind: 'gone' as const }
            }
            return { kind: 'unreadable' as const }
          }
          if (Date.now() - fresh.lastActivity <= CHUNK_SESSION_TTL_MS) {
            return { kind: 'active' as const, uploadId: fresh.s3UploadId }
          }
          const committed = await tx.file.findFirst({
            where: { userId: fresh.userId, path: fresh.fileKey },
            select: { id: true },
          })
          await unlink(session.metadataPath).catch(() => {})
          return committed
            ? { kind: 'committed' as const }
            : { kind: 'expired' as const, meta: fresh }
        })
        if (lockedResult.kind === 'active') {
          remainingLocalUploadIds.add(lockedResult.uploadId)
          remainingS3UploadIds.add(lockedResult.uploadId)
          skipped++
          continue
        }
        if (lockedResult.kind === 'unreadable') {
          remainingLocalUploadIds.add(session.s3UploadId)
          remainingS3UploadIds.add(session.s3UploadId)
          failed++
          continue
        }
        if (lockedResult.kind !== 'expired') {
          cleanedArtifactIds.add(`session:${session.id}`)
          skipped++
          continue
        }
        const { meta } = lockedResult
        const target = parseStorageTarget(meta.storageTarget)
        if (!target) {
          remainingLocalUploadIds.add(meta.s3UploadId)
          remainingS3UploadIds.add(meta.s3UploadId)
          failed++
          continue
        }
        try {
          const targetStorage = await getStorageProviderForTarget(target)
          // Joined by a request that lost the database before it was published.
          await cleanupUncommittedUpload(targetStorage, meta.fileKey)
          await targetStorage.abortMultipartUpload(
            meta.fileKey,
            meta.s3UploadId
          )
          cleaned++
          cleanedArtifactIds.add(`session:${session.id}`)
          if (target.provider === 'local') {
            cleanedArtifactIds.add(`local-mp:${meta.s3UploadId}`)
          } else {
            cleanedArtifactIds.add(`s3-mp:${meta.s3UploadId}`)
          }
        } catch {
          remainingLocalUploadIds.add(meta.s3UploadId)
          remainingS3UploadIds.add(meta.s3UploadId)
          failed++
        }
      } catch {
        // Lock or read failed: protect the upload ID so the multipart sweep never aborts an active upload.
        remainingLocalUploadIds.add(session.s3UploadId)
        remainingS3UploadIds.add(session.s3UploadId)
        failed++
      }
    }

    // 2. Clean orphaned local multipart directories (> 24h & unreferenced).
    if (storage.kind === 'local' && !sessionReadFailed) {
      let dirs: string[] = []
      try {
        dirs = await readdir(LOCAL_MULTIPART_DIR)
      } catch {
        dirs = []
      }
      for (const name of dirs) {
        if (Date.now() >= deadline) {
          skipped++
          skipReasonSet.add(
            'Batch time limit reached; run again for remaining items'
          )
          break
        }
        if (!/^local-[A-Za-z0-9-]+$/.test(name)) continue
        if (remainingLocalUploadIds.has(name)) continue
        try {
          const fullDir = safeJoin(LOCAL_MULTIPART_DIR, name)
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential safe local cleanup
          const info = await lstat(fullDir)
          if (!info.isDirectory() || info.isSymbolicLink()) continue
          let newest = info.mtimeMs
          let dirBytes = 0
          const partNames = await readdir(fullDir)
          const partInfos = await Promise.all(
            partNames.map((part) =>
              lstat(join(fullDir, part)).catch(() => null)
            )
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
          skipReasonSet.add(
            'Batch time limit reached; run again for remaining items'
          )
          break
        }
        const path = item.label
        if (!TEMP_ASSEMBLY_PATTERN.test(path)) {
          skipped++
          continue
        }
        try {
          validateStoragePath(path)
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- verified .tmp deletion
          if (await isPathReferencedNow(path)) {
            skipped++
            continue
          }
          const info = storage.getObjectInfo
            ? await storage.getObjectInfo(path)
            : null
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
      !sessionReadFailed &&
      storage.listIncompleteMultipartUploads &&
      Date.now() < deadline
    ) {
      const mp = await storage.listIncompleteMultipartUploads({
        maxUploads: 500,
        deadlineMs: Math.min(10_000, Math.max(1000, deadline - Date.now())),
        knownUrlIds,
        olderThan: new Date(cutoffMs),
        excludeUploadIds: remainingS3UploadIds,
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
            skipReasonSet.add(
              'Batch time limit reached; run again for remaining items'
            )
            break
          }
          if (remainingS3UploadIds.has(upload.uploadId)) continue
          if (upload.initiatedAt.getTime() > cutoffMs) {
            skipped++
            continue
          }
          try {
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- abort stale Flare S3 uploads sequentially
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
      await lease.ensureOwned()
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

    await recordAudit({
      category: 'settings',
      action: 'maintenance.clean_temp_uploads',
      outcome: failed > 0 && cleaned === 0 ? 'failure' : 'success',
      targetType: 'setting',
      targetName: 'Maintenance',
      details: { cleaned, skipped, failed, reclaimedBytes },
    })
    await appendMaintenanceHistory({
      action: 'clean_temp_uploads',
      actorName,
      outcome: failed > 0 ? 'partial' : 'success',
      summary: `Cleaned ${cleaned} abandoned upload ${cleaned === 1 ? 'artifact' : 'artifacts'}${failed ? ` (${failed} failed)` : ''}.`,
    })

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
    }
  })
}

async function runRemoveMissingFiles(
  input: Extract<MaintenanceActionInput, { action: 'remove_missing_files' }>,
  actorName: string
) {
  return withMaintenanceLease('remove_missing_files', async (lease) => {
    const scan = await readStoredScan()
    if (!scan || scan.scanId !== input.scanId) {
      throw new HttpError(
        409,
        'This scan is no longer current. Run a fresh storage scan first.'
      )
    }
    if (Date.now() > new Date(scan.expiresAt).getTime()) {
      throw new HttpError(
        409,
        'This scan expired. Run a fresh storage scan first.'
      )
    }
    if (scan.truncated || scan.missingCheckSkipped || scan.suspectedUnmount) {
      throw new HttpError(
        409,
        'Removing missing file records is blocked while storage may be unmounted or the scan was incomplete.'
      )
    }
    const activeStorage = await getStorageProvider()
    const activeTarget = captureStorageTarget(activeStorage)
    if (!sameStorageTarget(scan.target, activeTarget)) {
      throw new HttpError(
        409,
        'Storage configuration changed since this scan. Run a new scan first.'
      )
    }

    const uniqueIds = [...new Set(input.fileIds)]
    if (input.confirmCount !== uniqueIds.length) {
      throw new HttpError(
        400,
        'Confirmation count does not match selected records.'
      )
    }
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
        skipReasonSet.add(
          'Batch time limit reached; run again for remaining items'
        )
        continue
      }
      const scannedFile = allowedMap.get(fileId)
      if (!scannedFile) {
        skipped++
        skipReasonSet.add('Record not in scan results')
        continue
      }
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- live verify each record before removing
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
      if (
        file.path !== scannedFile.path ||
        file.userId !== scannedFile.ownerId
      ) {
        skipped++
        skipReasonSet.add('File record changed since scan')
        continue
      }

      try {
        if (activeStorage.getObjectInfo) {
          const info = await activeStorage.getObjectInfo(file.path)
          if (info !== null) {
            skipped++
            skipReasonSet.add('Object is now present in storage')
            continue
          }
        } else {
          await activeStorage.getFileSize(file.path)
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
      await lease.ensureOwned()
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

    await recordAudit({
      category: 'settings',
      action: 'maintenance.remove_missing_files',
      outcome: failed > 0 && removed === 0 ? 'failure' : 'success',
      targetType: 'setting',
      targetName: 'Maintenance',
      details: { scanId: scan.scanId, removed, skipped, failed },
    })
    await appendMaintenanceHistory({
      action: 'remove_missing_files',
      actorName,
      outcome: failed > 0 ? 'partial' : 'success',
      summary: `Removed ${removed} missing-file ${removed === 1 ? 'record' : 'records'} (${skipped} skipped, ${failed} failed).`,
    })

    return {
      ok: failed === 0,
      affected: removed,
      skipped,
      failed,
      skipReasons: [...skipReasonSet],
      summary: `Removed ${removed} missing-file ${removed === 1 ? 'record' : 'records'}${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}.`,
    }
  })
}

async function runRecalculateQuotas(
  userIds: string[] | undefined,
  actorName: string
) {
  let targetIds = userIds
  if (!targetIds || targetIds.length === 0) {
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
    targetIds = drifted.map((row) => row.id)
  }

  let updated = 0
  let totalDeltaMb = 0
  for (const userId of targetIds) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- lock and reconcile one account at a time to avoid long locks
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

  if (updated > 0) {
    const fixedSet = new Set(targetIds)
    const recalculatedAll = !userIds?.length && targetIds.length < 1000
    await updateStoredScan((current) => {
      const remaining = current.quotaDrifts.filter(
        (entry) => !fixedSet.has(entry.userId)
      )
      return {
        ...current,
        quotaDrifts: remaining,
        quotaDriftCount: recalculatedAll
          ? remaining.length
          : Math.max(remaining.length, current.quotaDriftCount - updated),
        quotaDriftTotalDeltaMb:
          Math.round(
            remaining.reduce((sum, entry) => sum + Math.abs(entry.deltaMb), 0) *
              100
          ) / 100,
      }
    })
  }

  await recordAudit({
    category: 'settings',
    action: 'maintenance.recalculate_quotas',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { updated, totalDeltaMb: Math.round(totalDeltaMb * 100) / 100 },
  })
  await appendMaintenanceHistory({
    action: 'recalculate_quotas',
    actorName,
    outcome: 'success',
    summary:
      updated > 0
        ? `Recalculated storage usage for ${updated} ${updated === 1 ? 'account' : 'accounts'}.`
        : 'All account storage totals were already accurate.',
  })

  return {
    ok: true,
    affected: updated,
    summary:
      updated > 0
        ? `Recalculated storage usage for ${updated} ${updated === 1 ? 'account' : 'accounts'}.`
        : 'All account storage totals are already accurate.',
  }
}

async function runRetryQueue(
  queue: Extract<MaintenanceActionInput, { action: 'retry_queue' }>['queue'],
  actorName: string
) {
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
    wakeIntervalWorker('storage-deletion')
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
    wakeIntervalWorker('file-expiry')
  } else if (queue === 'mail') {
    const emailConfig = await getEmailConfig()
    if (!emailConfig.enabled) {
      throw new HttpError(
        409,
        'Outgoing email is disabled. Enable email delivery before retrying.'
      )
    }
    const candidates = await prisma.mailOutbox.findMany({
      where: {
        status: 'failed',
        purpose: { not: 'test' },
        payload: { not: '' },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: {
        id: true,
        userId: true,
        recipient: true,
        purpose: true,
        token: {
          select: {
            userId: true,
            email: true,
            purpose: true,
            consumedAt: true,
            expiresAt: true,
          },
        },
      },
      take: 500,
    })
    const eligibleIds: string[] = []
    for (const row of candidates) {
      if (isEmailLinkPurpose(row.purpose)) {
        if (
          !emailLinkAvailable(emailConfig, row.purpose) ||
          !row.token ||
          row.token.consumedAt !== null ||
          row.token.expiresAt.getTime() <= now.getTime() ||
          row.token.email !== row.recipient ||
          row.token.userId !== row.userId ||
          row.token.purpose !== row.purpose
        ) {
          skipped++
          continue
        }
      }
      eligibleIds.push(row.id)
    }
    if (eligibleIds.length > 0) {
      const result = await prisma.mailOutbox.updateMany({
        where: {
          id: { in: eligibleIds },
          status: 'failed',
          purpose: { not: 'test' },
        },
        data: {
          status: 'pending',
          attempts: 0,
          maxAttempts: emailConfig.delivery.maxAttempts,
          availableAt: now,
          leaseId: null,
          leaseUntil: null,
          lastError: null,
        },
      })
      affected = result.count
    }
    wakeIntervalWorker('mail')
  } else if (queue === 'webhooks') {
    const recentCutoff = new Date(now.getTime() - WEBHOOK_RETRY_WINDOW_MS)
    const cooldownCutoff = new Date(now.getTime() - WEBHOOK_RETRY_COOLDOWN_MS)
    const candidateRows = await prisma.webhookDelivery.findMany({
      where: {
        status: 'failed',
        createdAt: { gte: recentCutoff },
        updatedAt: { lte: cooldownCutoff },
        webhook: { enabled: true },
      },
      select: {
        webhook: { select: { userId: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    })

    const userIds = [...new Set(candidateRows.map((row) => row.webhook.userId))]

    for (const userId of userIds) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- serialize per-account webhook queue admission under lockWebhookQueue
      const userResult = await prisma.$transaction(async (tx) => {
        await lockWebhookQueue(tx, userId)
        const lockedFailed = await tx.webhookDelivery.findMany({
          where: {
            status: 'failed',
            createdAt: { gte: recentCutoff },
            updatedAt: { lte: cooldownCutoff },
            webhook: { userId, enabled: true },
          },
          select: {
            id: true,
            webhookId: true,
            lastError: true,
            updatedAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 500,
        })
        let userSkipped = 0
        const eligible: { id: string; webhookId: string }[] = []
        for (const row of lockedFailed) {
          if (
            row.lastError &&
            PERMANENT_WEBHOOK_ERROR_PATTERN.test(row.lastError)
          ) {
            userSkipped++
            continue
          }
          eligible.push({ id: row.id, webhookId: row.webhookId })
        }
        if (eligible.length === 0) {
          return { requeued: 0, userSkipped }
        }
        const unfinished = { status: { in: ['pending', 'processing'] } }
        const [userPending, perWebhookRows] = await Promise.all([
          tx.webhookDelivery.count({
            where: { ...unfinished, webhook: { userId } },
          }),
          tx.webhookDelivery.groupBy({
            by: ['webhookId'],
            where: {
              ...unfinished,
              webhookId: { in: [...new Set(eligible.map((i) => i.webhookId))] },
            },
            _count: true,
          }),
        ])
        let userAvailable = Math.max(
          0,
          WEBHOOK_MAX_PENDING_PER_USER - userPending
        )
        const hookCounts = new Map<string, number>(
          perWebhookRows.map((row) => [row.webhookId, row._count])
        )
        const admittedIds: string[] = []
        for (const item of eligible) {
          const hookUsed = hookCounts.get(item.webhookId) ?? 0
          if (userAvailable <= 0 || hookUsed >= WEBHOOK_MAX_PENDING) {
            userSkipped++
            continue
          }
          admittedIds.push(item.id)
          userAvailable--
          hookCounts.set(item.webhookId, hookUsed + 1)
        }
        const requeued =
          admittedIds.length > 0
            ? (
                await tx.webhookDelivery.updateMany({
                  where: {
                    id: { in: admittedIds },
                    status: 'failed',
                    createdAt: { gte: recentCutoff },
                    updatedAt: { lte: cooldownCutoff },
                    webhook: { userId, enabled: true },
                  },
                  data: {
                    status: 'pending',
                    attempts: 0,
                    availableAt: now,
                    leaseId: null,
                    leaseUntil: null,
                    lastError: null,
                  },
                })
              ).count
            : 0
        userSkipped += admittedIds.length - requeued
        return { requeued, userSkipped }
      })
      affected += userResult.requeued
      skipped += userResult.userSkipped
    }
    wakeIntervalWorker('webhooks')
  }

  await recordAudit({
    category: 'settings',
    action: 'maintenance.retry_queue',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { queue, affected, skipped },
  })
  await appendMaintenanceHistory({
    action: 'retry_queue',
    actorName,
    outcome: 'success',
    summary: `Requeued ${affected} failed ${queue} ${affected === 1 ? 'job' : 'jobs'}${skipped ? ` (${skipped} skipped)` : ''}.`,
  })

  return {
    ok: true,
    affected,
    skipped,
    summary:
      affected > 0
        ? `Requeued ${affected} ${affected === 1 ? 'job' : 'jobs'} and woke the worker.`
        : 'No eligible failed jobs to retry.',
  }
}

async function runDismissStorageDeletions(ids: string[], actorName: string) {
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

  await recordAudit({
    category: 'settings',
    action: 'maintenance.dismiss_storage_deletions',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { requested: ids.length, dismissed, skipped },
  })
  await appendMaintenanceHistory({
    action: 'dismiss_storage_deletions',
    actorName,
    outcome: 'success',
    summary: `Dismissed ${dismissed} blocked storage deletion ${dismissed === 1 ? 'record' : 'records'}.`,
  })

  return {
    ok: true,
    affected: dismissed,
    skipped,
    summary:
      dismissed > 0
        ? `Dismissed ${dismissed} blocked storage deletion ${dismissed === 1 ? 'record' : 'records'}.`
        : 'No eligible blocked records were dismissed.',
  }
}

async function runClearVideoFrames(
  mode: 'failed_only' | 'all',
  actorName: string
) {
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
    affected = failedDel.count + Number(staleDel)
  } else {
    const result = await prisma.videoFrame.deleteMany({})
    affected = result.count
  }
  clearVideoPosterMemoryCache(mode)

  await recordAudit({
    category: 'settings',
    action: 'maintenance.clear_video_frames',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { mode, cleared: affected },
  })
  await appendMaintenanceHistory({
    action: 'clear_video_frames',
    actorName,
    outcome: 'success',
    summary:
      mode === 'failed_only'
        ? `Cleared ${affected} failed or stale video thumbnail ${affected === 1 ? 'marker' : 'markers'}.`
        : `Cleared ${affected} cached video ${affected === 1 ? 'thumbnail' : 'thumbnails'}.`,
  })

  return {
    ok: true,
    affected,
    summary:
      mode === 'failed_only'
        ? `Cleared ${affected} failed video thumbnail ${affected === 1 ? 'marker' : 'markers'}. Previews will retry on demand.`
        : `Cleared ${affected} cached video ${affected === 1 ? 'thumbnail' : 'thumbnails'}. They will regenerate on demand.`,
  }
}

async function runPruneExpiredRecords(actorName: string) {
  const now = new Date()
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)

  const [
    authLimits,
    expiredLoginAttempts,
    expiredSessions,
    transfers,
    oauthSummary,
    exportsExpired,
    challenges,
    emailTokens,
    emailLimits,
  ] = await Promise.all([
    cleanupExpiredAuthLimits(),
    prisma.$executeRaw`
      WITH expired AS MATERIALIZED (
        SELECT "id" FROM "LoginAttempt" WHERE "createdAt" < NOW() - ${LOGIN_HISTORY_DAYS} * INTERVAL '1 day'
        ORDER BY "createdAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
      ) DELETE FROM "LoginAttempt" USING expired WHERE "LoginAttempt"."id" = expired."id"
    `,
    prisma.$executeRaw`
      WITH expired AS MATERIALIZED (
        SELECT "id" FROM "BrowserSession" WHERE "expiresAt" < NOW() - ${LOGIN_HISTORY_DAYS} * INTERVAL '1 day'
        ORDER BY "expiresAt" LIMIT 1000 FOR UPDATE SKIP LOCKED
      ) DELETE FROM "BrowserSession" USING expired WHERE "BrowserSession"."id" = expired."id"
    `,
    deleteExpiredTransfers(),
    cleanUpSignIn(),
    expireExports(),
    prisma.authChallenge.deleteMany({ where: { expiresAt: { lte: now } } }),
    prisma.emailToken.deleteMany({
      where: {
        OR: [{ expiresAt: { lte: now } }, { consumedAt: { lt: dayAgo } }],
      },
    }),
    prisma.emailRateLimit.deleteMany({ where: { resetAt: { lt: dayAgo } } }),
  ])

  const total =
    Number(authLimits) +
    Number(expiredLoginAttempts) +
    Number(expiredSessions) +
    Number(transfers) +
    oauthSummary.codes +
    oauthSummary.clients +
    oauthSummary.pairs +
    oauthSummary.connections +
    Number(exportsExpired) +
    challenges.count +
    emailTokens.count +
    emailLimits.count

  await recordAudit({
    category: 'settings',
    action: 'maintenance.prune_expired_records',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { total },
  })
  await appendMaintenanceHistory({
    action: 'prune_expired_records',
    actorName,
    outcome: 'success',
    summary: `Pruned ${total} expired security, OAuth, and export ${total === 1 ? 'record' : 'records'}.`,
  })

  return {
    ok: true,
    affected: total,
    summary:
      total > 0
        ? `Pruned ${total} expired ${total === 1 ? 'record' : 'records'}.`
        : 'No expired records needed pruning.',
  }
}

async function runDeleteUnusedModels(
  modelIds: ('pp-ocrv6-small' | 'clip-vit-b32-int8')[] | undefined,
  actorName: string
) {
  const config = await getConfig()
  const candidates = [
    {
      id: OCR_MODEL.id as 'pp-ocrv6-small',
      enabled: config.settings.general.ocr.enabled,
      dir: ocrModelDirectory(),
    },
    {
      id: VISUAL_MODEL.id as 'clip-vit-b32-int8',
      enabled: config.settings.general.visualSearch.enabled,
      dir: visualModelDirectory(),
    },
  ]

  let removed = 0
  let skipped = 0
  for (const model of candidates) {
    if (modelIds && !modelIds.includes(model.id)) continue
    if (model.enabled || model.dir.provided) {
      skipped++
      continue
    }
    const uploadsModelsRoot = join(
      /* turbopackIgnore: true */ process.cwd(),
      'uploads',
      '.models'
    )
    const targetPath = safeJoin(uploadsModelsRoot, model.id)
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- at most 2 model directories
      await lstat(targetPath)
    } catch {
      skipped++
      continue
    }
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- at most 2 model directories
      await rm(targetPath, { recursive: true, force: true })
      removed++
    } catch {
      skipped++
    }
  }

  invalidateMaintenanceDirCache()

  await recordAudit({
    category: 'settings',
    action: 'maintenance.delete_unused_models',
    targetType: 'setting',
    targetName: 'Maintenance',
    details: { removed, skipped },
  })
  await appendMaintenanceHistory({
    action: 'delete_unused_models',
    actorName,
    outcome: 'success',
    summary: `Removed ${removed} unused local ML ${removed === 1 ? 'model' : 'models'}.`,
  })

  return {
    ok: true,
    affected: removed,
    skipped,
    summary:
      removed > 0
        ? `Removed ${removed} unused local ${removed === 1 ? 'model' : 'models'}.`
        : 'No unused local models were removed.',
  }
}

export async function runMaintenanceAction(
  input: MaintenanceActionInput,
  actorName: string,
  viewer: MaintenanceViewer
): Promise<MaintenanceActionResult> {
  let result: Omit<MaintenanceActionResult, 'action' | 'snapshot'>

  switch (input.action) {
    case 'probe_storage': {
      const probe = await runStorageProbe(actorName)
      result = {
        ok: probe.ok,
        affected: probe.ok ? 1 : 0,
        probe,
        summary: probe.ok
          ? `Storage probe passed in ${probe.totalMs} ms.`
          : `Storage probe failed: ${probe.error}`,
      }
      break
    }
    case 'delete_orphans':
      result = await runDeleteOrphans(input, actorName)
      break
    case 'clean_temp_uploads':
      result = await runCleanTempUploads(actorName)
      break
    case 'remove_missing_files':
      result = await runRemoveMissingFiles(input, actorName)
      break
    case 'recalculate_quotas':
      result = await runRecalculateQuotas(input.userIds, actorName)
      break
    case 'wake_worker': {
      wakeIntervalWorker(input.worker)
      await recordAudit({
        category: 'settings',
        action: 'maintenance.wake_worker',
        targetType: 'setting',
        targetName: 'Maintenance',
        details: { worker: input.worker },
      })
      await appendMaintenanceHistory({
        action: 'wake_worker',
        actorName,
        outcome: 'success',
        summary: `Woke background worker "${input.worker}".`,
      })
      result = {
        ok: true,
        affected: 1,
        summary: `Triggered ${input.worker} worker.`,
      }
      break
    }
    case 'retry_queue':
      result = await runRetryQueue(input.queue, actorName)
      break
    case 'dismiss_storage_deletions':
      result = await runDismissStorageDeletions(input.ids, actorName)
      break
    case 'clear_video_frames':
      result = await runClearVideoFrames(input.mode, actorName)
      break
    case 'prune_expired_records':
      result = await runPruneExpiredRecords(actorName)
      break
    case 'delete_unused_models':
      result = await runDeleteUnusedModels(input.modelIds, actorName)
      break
  }

  const snapshot = await getMaintenanceSnapshot(viewer)
  return {
    ...result,
    action: input.action,
    snapshot,
  }
}
