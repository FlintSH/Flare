import type { Prisma } from '@prisma/client'
import { randomBytes, randomUUID } from 'node:crypto'
import { lstat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'

import { type AuditInput, recordAudit } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { retryMail } from '@/lib/email/outbox'
import { readBoundedStream } from '@/lib/files/stream-guard'
import { clearVideoPosterMemoryCache } from '@/lib/files/video-poster'
import { HttpError } from '@/lib/http/errors'
import { IntegrationError, retryDelivery } from '@/lib/integrations/service'
import { safeJoin, validateStoragePath } from '@/lib/security/paths'
import { type StorageProvider, getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import { type StorageTarget, sameStorageTarget } from '@/lib/storage/targets'
import type { StorageObjectInfo } from '@/lib/storage/types'
import { sweepExpiredSessions } from '@/lib/uploads/chunks'
import { removeAbandonedSpools } from '@/lib/users/export-archive'

import {
  ADMINISTRATOR_VIEWER,
  getMaintenanceSnapshot,
  invalidateMaintenanceDirCache,
  plural,
} from './health'
import {
  DRIFTED_USERS_FROM,
  EXPIRY_EVENT_TYPES,
  LOCAL_MULTIPART_DIR,
  LOCAL_MULTIPART_DIR_PATTERN,
  TEMP_ASSEMBLY_PATTERN,
  classifyStorageDeletionRow,
  collectProtectedReferences,
  inspectLocalMultipartDir,
  isPathReferencedNow,
  managedLocalModels,
  matchesStorageTarget,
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

const FILE_SELECT = {
  id: true,
  userId: true,
  path: true,
  storageTarget: true,
} as const

function createBatch(
  deadline = Date.now() + BATCH_DEADLINE_MS,
  initial = { affected: 0, failed: 0 }
) {
  let { affected, failed } = initial
  let skipped = 0
  let reclaimedBytes = 0
  const skipReasons = new Set<string>()
  const done = (bytes = 0) => {
    affected++
    reclaimedBytes += bytes
  }
  const skip = (reason?: string) => {
    skipped++
    if (reason) skipReasons.add(reason)
  }
  const fail = () => {
    failed++
  }
  return {
    done,
    skip,
    fail,
    noteSkip: (reason: string) => skipReasons.add(reason),
    pastDeadline: () => {
      if (Date.now() < deadline) return false
      skip(TIME_LIMIT_REACHED)
      return true
    },
    result: () => ({
      ok: failed === 0,
      affected,
      skipped,
      failed,
      reclaimedBytes,
      skipReasons: [...skipReasons],
    }),
  }
}

const batchTail = ({ skipped, failed }: { skipped: number; failed: number }) =>
  `${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}`

async function runTimedBatch<T>(
  items: readonly T[],
  step: (
    item: T,
    ctl: Pick<ReturnType<typeof createBatch>, 'done' | 'skip' | 'fail'>
  ) => Promise<void>
) {
  const batch = createBatch()
  for (const item of items) {
    if (batch.pastDeadline()) continue
    await step(item, batch)
  }
  return batch.result()
}

async function sumUserFiles(tx: Prisma.TransactionClient, userId: string) {
  const agg = await tx.file.aggregate({
    where: { userId },
    _sum: { size: true },
  })
  return agg._sum.size ?? 0
}

async function runStorageProbe(): Promise<ActionOutcome> {
  const startedAt = Date.now()
  const probePath = `uploads/.flare-health/probe-${randomUUID()}.txt`
  const payload = randomBytes(1024)
  let storage: StorageProvider | undefined
  let writeMs: number | null = null
  let readMs: number | null = null
  let deleteMs: number | null = null
  let errorMessage: string | null = null

  try {
    storage = await getStorageProvider()
    const writeStart = Date.now()
    await storage.uploadFile(payload, probePath, 'application/octet-stream')
    writeMs = Date.now() - writeStart

    const readStart = Date.now()
    const stream = await storage.getFileStream(probePath)
    const received = await readBoundedStream(stream, { maxBytes: 16_384 })
    if (!received) throw new Error('Health probe returned unexpected size')
    readMs = Date.now() - readStart
    if (!received.equals(payload))
      throw new Error('Read-back bytes did not match probe payload.')

    const deleteStart = Date.now()
    await storage.deleteFile(probePath)
    deleteMs = Date.now() - deleteStart
  } catch (error) {
    errorMessage =
      error instanceof Error ? error.message : 'Storage probe failed.'
    if (writeMs !== null && deleteMs === null)
      await storage?.deleteFile(probePath).catch(() => {})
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

function scanInvalidReason(
  scan: StoredStorageScan,
  activeTarget: StorageTarget
): string | null {
  if (Date.now() > new Date(scan.expiresAt).getTime())
    return 'This scan expired. Run a fresh storage scan first.'
  if (scan.truncated) return 'Cleanup is blocked after an incomplete scan.'
  if (scan.suspectedUnmount)
    return 'Cleanup is blocked while storage may be unmounted or pointed at the wrong bucket.'
  if (!sameStorageTarget(scan.target, activeTarget))
    return 'Storage configuration changed since this scan. Run a new scan first.'
  return null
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
  const reason = scanInvalidReason(scan, activeTarget)
  if (reason) throw new HttpError(409, reason)
  return scan
}

async function runDeleteOrphans(
  input: Extract<MaintenanceActionInput, { action: 'delete_orphans' }>
): Promise<ActionOutcome> {
  const storage = await getStorageProvider()
  const scan = await requireCurrentScan(input.scanId, storage.target)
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
  const batch = await runTimedBatch(
    uniqueIds,
    async (id, { done, skip, fail }) => {
      const candidate = candidateMap.get(id)
      if (!candidate) return skip('Item no longer in scan results')
      try {
        validateStoragePath(candidate.path)
      } catch {
        return skip('Invalid storage path')
      }
      // Live re-verification before deleting.
      if (await isPathReferencedNow(candidate.path))
        return skip('Path became referenced since scan')

      let info: StorageObjectInfo | null
      try {
        info = await storage.getObjectInfo(candidate.path)
      } catch {
        return fail()
      }
      if (!info) {
        deletedIds.add(id)
        return skip('Already removed from storage')
      }
      if (info.isSymlink) return skip('Symlinks are never deleted')
      if (info.modifiedAt.getTime() > Date.now() - ORPHAN_GRACE_MS)
        return skip('Modified within safety grace window')

      try {
        await storage.deleteFile(candidate.path)
        await storage.pruneEmptyDirectories?.(candidate.path)?.catch(() => {})
        deletedIds.add(id)
        done(candidate.size)
      } catch (error) {
        if (isMissingObject(error)) {
          deletedIds.add(id)
          skip('Already removed from storage')
        } else {
          fail()
        }
      }
    }
  )

  if (deletedIds.size > 0) {
    await updateStoredScan(scan.scanId, (current) => {
      const remaining = current.orphans.filter(
        (item) => !deletedIds.has(item.id)
      )
      // The scan lists only the largest orphans but counts all of them.
      const prefixes = new Map(
        current.orphanPrefixes.map((entry) => [entry.prefix, { ...entry }])
      )
      let removedBytes = 0
      for (const item of current.orphans) {
        if (!deletedIds.has(item.id)) continue
        removedBytes += item.size
        const entry = prefixes.get(item.prefix)
        if (!entry) continue
        entry.count--
        entry.bytes -= item.size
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
        orphanPrefixes: [...prefixes.values()]
          .filter((entry) => entry.count > 0)
          .sort((a, b) => b.bytes - a.bytes),
      }
    })
    invalidateMaintenanceDirCache()
  }

  return {
    ...batch,
    summary:
      batch.affected > 0
        ? `Deleted ${plural(batch.affected, 'orphaned object')}${batchTail(batch)}.`
        : batch.skipped > 0
          ? `No objects deleted (${batch.skipped} skipped).`
          : 'No orphaned objects could be deleted.',
    details: {
      scanId: scan.scanId,
      provider: storage.kind,
      requested: uniqueIds.length,
      deleted: batch.affected,
      skipped: batch.skipped,
      failed: batch.failed,
      reclaimedBytes: batch.reclaimedBytes,
    },
  }
}

async function runCleanTempUploads(): Promise<ActionOutcome> {
  const now = Date.now()
  const cutoffMs = now - ORPHAN_GRACE_MS
  const deadline = now + BATCH_DEADLINE_MS
  const storage = await getStorageProvider()
  const activeTarget = storage.target

  // 1. End expired chunk upload sessions. Whatever is left afterwards,
  // resumable or not removable, keeps its multipart upload in steps 2 and 4.
  const expired = await sweepExpiredSessions(deadline)
  const { knownUrlIds, activeUploadIds, unreadableSessions } =
    await collectProtectedReferences(activeTarget)

  const batch = createBatch(deadline, {
    affected: expired.removed.length,
    failed: expired.failed + unreadableSessions,
  })
  const cleanedArtifactIds = new Set(
    expired.removed.map((id) => `session:${id}`)
  )
  if (unreadableSessions > 0) {
    batch.noteSkip(
      'Skipped orphan multipart sweep because one or more upload session files could not be read'
    )
  }
  if (Date.now() >= deadline) batch.noteSkip(TIME_LIMIT_REACHED)

  // 2. Clean orphaned local multipart directories (> 24h & unreferenced).
  if (storage.kind === 'local' && unreadableSessions === 0) {
    const dirs = await readdir(LOCAL_MULTIPART_DIR).catch(() => [])
    for (const name of dirs) {
      if (batch.pastDeadline()) break
      if (!LOCAL_MULTIPART_DIR_PATTERN.test(name) || activeUploadIds.has(name))
        continue
      try {
        const dir = await inspectLocalMultipartDir(name)
        if (!dir) continue
        if (dir.newestMtimeMs > cutoffMs) {
          batch.skip()
          continue
        }
        await rm(dir.fullDir, { recursive: true, force: true })
        batch.done(dir.size)
        cleanedArtifactIds.add(`local-mp:${name}`)
      } catch {
        batch.fail()
      }
    }
  }

  // 3. Clean stale Flare `.tmp` files recorded in a current, matching, non-unmounted scan.
  const scan = await readStoredScan()
  if (scan && !scanInvalidReason(scan, activeTarget)) {
    for (const item of scan.tempArtifacts) {
      if (item.kind !== 'temp_file') continue
      if (batch.pastDeadline()) break
      const path = item.label
      if (!TEMP_ASSEMBLY_PATTERN.test(path)) {
        batch.skip()
        continue
      }
      try {
        validateStoragePath(path)
        if (await isPathReferencedNow(path)) {
          batch.skip()
          continue
        }
        const info = await storage.getObjectInfo(path)
        if (!info || info.isSymlink || info.modifiedAt.getTime() > cutoffMs) {
          batch.skip()
          continue
        }
        await storage.deleteFile(path)
        batch.done(info.size)
        cleanedArtifactIds.add(item.id)
      } catch {
        batch.fail()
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
        batch.noteSkip(
          'Not all incomplete S3 multipart uploads were listed; run cleanup again to continue'
        )
      }
      for (const upload of mp.uploads) {
        if (batch.pastDeadline()) break
        if (activeUploadIds.has(upload.uploadId)) continue
        if (upload.initiatedAt.getTime() > cutoffMs) {
          batch.skip()
          continue
        }
        try {
          await storage.abortMultipartUpload(upload.path, upload.uploadId)
          batch.done()
          cleanedArtifactIds.add(`s3-mp:${upload.uploadId}`)
        } catch {
          batch.fail()
        }
      }
    }
  }

  // 5. Remove abandoned export temporary spool directories.
  await removeAbandonedSpools()

  if (
    scan &&
    cleanedArtifactIds.size > 0 &&
    sameStorageTarget(scan.target, activeTarget)
  ) {
    await updateStoredScan(scan.scanId, (current) => {
      const remaining: typeof current.tempArtifacts = []
      let removedSize = 0
      for (const item of current.tempArtifacts) {
        if (cleanedArtifactIds.has(item.id)) removedSize += item.size
        else remaining.push(item)
      }
      return {
        ...current,
        tempArtifacts: remaining,
        tempArtifactsTotalCount: Math.max(
          remaining.length,
          current.tempArtifactsTotalCount -
            (current.tempArtifacts.length - remaining.length)
        ),
        tempArtifactsTotalBytes: Math.max(
          0,
          current.tempArtifactsTotalBytes - removedSize
        ),
      }
    })
  }
  invalidateMaintenanceDirCache()

  const result = batch.result()
  return {
    ...result,
    summary:
      result.affected > 0
        ? `Cleaned ${plural(result.affected, 'abandoned upload artifact')}${batchTail(result)}.`
        : result.failed > 0
          ? `Upload cleanup failed for ${plural(result.failed, 'artifact')}.`
          : 'No expired upload artifacts needed cleanup.',
    details: {
      cleaned: result.affected,
      skipped: result.skipped,
      failed: result.failed,
      reclaimedBytes: result.reclaimedBytes,
    },
  }
}

async function runRemoveMissingFiles(
  input: Extract<MaintenanceActionInput, { action: 'remove_missing_files' }>
): Promise<ActionOutcome> {
  const activeStorage = await getStorageProvider()
  const activeTarget = activeStorage.target
  const scan = await requireCurrentScan(input.scanId, activeTarget)
  const uniqueIds = [...new Set(input.fileIds)]
  const allowedMap = new Map(
    scan.missingFiles.map((file) => [file.fileId, file])
  )

  const removedIds = new Set<string>()
  const batch = await runTimedBatch(
    uniqueIds,
    async (fileId, { done, skip, fail }) => {
      const scannedFile = allowedMap.get(fileId)
      if (!scannedFile) return skip('Record not in scan results')
      const file = await prisma.file.findUnique({
        where: { id: fileId },
        select: FILE_SELECT,
      })
      if (!file) {
        removedIds.add(fileId)
        return skip('Record already removed')
      }
      // Never guess unknown provenance: require explicit matching recorded target.
      if (!matchesStorageTarget(file.storageTarget, activeTarget))
        return skip('File has unknown or different storage target provenance')
      if (file.path !== scannedFile.path || file.userId !== scannedFile.ownerId)
        return skip('File record changed since scan')

      try {
        if ((await activeStorage.getObjectInfo(file.path)) !== null)
          return skip('Object is now present in storage')
      } catch (error) {
        if (!isMissingObject(error)) return fail()
      }

      try {
        const didDelete = await prisma.$transaction(async (tx) => {
          await lockUserRow(tx, file.userId)
          const stillThere = await tx.file.findUnique({
            where: { id: file.id },
            select: FILE_SELECT,
          })
          if (
            !stillThere ||
            stillThere.userId !== file.userId ||
            stillThere.path !== file.path ||
            !matchesStorageTarget(stillThere.storageTarget, activeTarget)
          )
            return false
          await tx.event.deleteMany({
            where: {
              type: { in: [...EXPIRY_EVENT_TYPES] },
              payload: { path: ['fileId'], equals: file.id },
              status: { in: ['SCHEDULED', 'PENDING'] },
            },
          })
          await tx.file.delete({ where: { id: file.id } })
          await tx.user.update({
            where: { id: file.userId },
            data: { storageUsed: await sumUserFiles(tx, file.userId) },
          })
          return true
        })
        if (didDelete) {
          done()
          removedIds.add(fileId)
          await recordAudit({
            category: 'files',
            action: 'maintenance.missing_file_removed',
            targetType: 'file',
            targetId: file.id,
            targetName: scannedFile.name,
            details: { scanId: scan.scanId, ownerId: file.userId },
          })
        } else {
          skip('File record changed during removal')
        }
      } catch {
        fail()
      }
    }
  )

  if (removedIds.size > 0) {
    await updateStoredScan(scan.scanId, (current) => ({
      ...current,
      missingFiles: current.missingFiles.filter(
        (file) => !removedIds.has(file.fileId)
      ),
      missingTotalCount: Math.max(
        0,
        current.missingTotalCount - removedIds.size
      ),
    }))
  }

  return {
    ...batch,
    summary: `Removed ${plural(batch.affected, 'missing-file record')}${batchTail(batch)}.`,
    details: {
      scanId: scan.scanId,
      removed: batch.affected,
      skipped: batch.skipped,
      failed: batch.failed,
    },
  }
}

async function runRecalculateQuotas(): Promise<ActionOutcome> {
  const drifted = await prisma.$queryRaw<{ id: string }[]>`
    SELECT u.id ${DRIFTED_USERS_FROM} LIMIT 1000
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
      const actual = await sumUserFiles(tx, userId)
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
        ? `Recalculated storage usage for ${plural(updated, 'account')}.`
        : 'All account storage totals are already accurate.',
    details: { updated, totalDeltaMb: Math.round(totalDeltaMb * 100) / 100 },
  }
}

async function selectStorageDeletionIds(
  where: Prisma.StorageDeletionWhereInput,
  now: Date,
  keep: (
    disposition: ReturnType<typeof classifyStorageDeletionRow>,
    row: { status: string; leaseUntil: Date | null }
  ) => boolean,
  take?: number
) {
  const storageSettings = (await getConfig()).settings.general.storage
  const staleBefore = new Date(now.getTime() - STALE_WRITE_PENDING_MS)
  const rows = await prisma.storageDeletion.findMany({
    where,
    select: {
      id: true,
      provider: true,
      target: true,
      status: true,
      writePending: true,
      leaseUntil: true,
      createdAt: true,
    },
    ...(take !== undefined && { take }),
  })
  const ids: string[] = []
  let skipped = 0
  for (const row of rows) {
    if (
      keep(classifyStorageDeletionRow(row, storageSettings, staleBefore), row)
    )
      ids.push(row.id)
    else skipped++
  }
  return { ids, skipped }
}

async function runRetryQueue(
  queue: Extract<MaintenanceActionInput, { action: 'retry_queue' }>['queue']
): Promise<ActionOutcome> {
  const now = new Date()
  let affected = 0
  let skipped = 0

  if (queue === 'storage-deletion') {
    // Only retry jobs that failed previously (`attempts > 0 && lastError != null`)
    // and whose storage target is reachable; never advance intentional delays.
    const selected = await selectStorageDeletionIds(
      {
        writePending: false,
        status: 'pending',
        attempts: { gt: 0 },
        lastError: { not: null },
      },
      now,
      (disposition) => disposition.kind === 'reachable',
      1000
    )
    skipped = selected.skipped
    if (selected.ids.length > 0) {
      const result = await prisma.storageDeletion.updateMany({
        where: {
          id: { in: selected.ids },
          status: 'pending',
          writePending: false,
          attempts: { gt: 0 },
        },
        data: { availableAt: now, leaseId: null, leaseUntil: null },
      })
      affected = result.count
    }
  } else if (queue === 'file-expiry') {
    // Preserve `scheduledAt` so `stillScheduled()` keeps matching the file's expiration timestamp.
    const result = await prisma.event.updateMany({
      where: { type: { in: [...EXPIRY_EVENT_TYPES] }, status: 'FAILED' },
      data: { status: 'PENDING', retryCount: 0, failedAt: null, error: null },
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
        ? `Requeued ${plural(affected, 'job')}.`
        : 'No eligible failed jobs to retry.',
    details: { queue, affected, skipped },
  }
}

async function runDismissStorageDeletions(
  ids: string[]
): Promise<ActionOutcome> {
  const now = new Date()
  // Never dismiss a job under an active lease, reachable, or stale `writePending` avatar intent.
  const { ids: dismissIds, skipped } = await selectStorageDeletionIds(
    { id: { in: ids } },
    now,
    (disposition, row) =>
      !(
        row.status === 'processing' &&
        row.leaseUntil &&
        row.leaseUntil.getTime() > now.getTime()
      ) &&
      disposition.kind === 'blocked' &&
      disposition.reason !== 'stale_write_pending'
  )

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
        ? `Dismissed ${plural(dismissed, 'blocked storage deletion record')}.`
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
    affected = (await prisma.videoFrame.deleteMany({})).count
  }
  clearVideoPosterMemoryCache(mode)

  return {
    ok: true,
    affected,
    summary:
      mode === 'failed_only'
        ? `Cleared ${plural(affected, 'failed video thumbnail marker')}. Previews will retry on demand.`
        : `Cleared ${plural(affected, 'cached video thumbnail')}. They will regenerate on demand.`,
    details: { mode, cleared: affected },
  }
}

async function runDeleteUnusedModels(): Promise<ActionOutcome> {
  const candidates = managedLocalModels((await getConfig()).settings.general)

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
        ? `Removed ${plural(removed, 'unused local model')}.`
        : 'No unused local models were removed.',
    details: { removed, skipped },
  }
}

const exclusive =
  <T>(fn: (input: T) => Promise<ActionOutcome>) =>
  (input: T) =>
    runExclusively(() => fn(input))

const actionHandlers: {
  [K in MaintenanceActionInput['action']]: (
    input: Extract<MaintenanceActionInput, { action: K }>
  ) => Promise<ActionOutcome>
} = {
  probe_storage: runStorageProbe,
  delete_orphans: exclusive(runDeleteOrphans),
  clean_temp_uploads: () => runExclusively(runCleanTempUploads),
  remove_missing_files: exclusive(runRemoveMissingFiles),
  recalculate_quotas: runRecalculateQuotas,
  retry_queue: ({ queue }) => runRetryQueue(queue),
  dismiss_storage_deletions: ({ ids }) => runDismissStorageDeletions(ids),
  clear_video_frames: ({ mode }) => runClearVideoFrames(mode),
  delete_unused_models: runDeleteUnusedModels,
}

/** Runs one action for an administrator, which the route has checked. */
export async function runMaintenanceAction(
  input: MaintenanceActionInput
): Promise<MaintenanceActionResult> {
  const { details, ...result } = await (
    actionHandlers[input.action] as (
      arg: MaintenanceActionInput
    ) => Promise<ActionOutcome>
  )(input)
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
