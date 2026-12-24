import { execFile } from 'node:child_process'
import { lstat, readdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { auditRetentionSetting } from '@/lib/audit/retention'
import { LOGIN_HISTORY_DAYS } from '@/lib/auth/security/policy'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { loadSharp } from '@/lib/files/thumbnail'
import { ffmpegCommand } from '@/lib/files/video-poster'
import { CORS_ENV, corsWarnings } from '@/lib/http/cors'
import { UNUSED_CLIENT_HOURS } from '@/lib/oauth/constants'
import { OCR_MODEL, ocrModelDirectory, ocrModelState } from '@/lib/ocr/model'
import { getBuildInfo } from '@/lib/releases'
import { getIntervalWorkerStatuses } from '@/lib/runtime/interval-worker'
import {
  VISUAL_MODEL,
  modelDirectory as visualModelDirectory,
  modelState as visualModelState,
} from '@/lib/search/visual/model'
import { countWaiting } from '@/lib/search/visual/queue'
import { publicOrigin } from '@/lib/security/public-origin'
import { sessionSecretWarnings } from '@/lib/startup/secrets'
import { getStorageProvider, isStorageSettingsError } from '@/lib/storage'
import { captureStorageTarget, sameStorageTarget } from '@/lib/storage/targets'
import { mbToBytes } from '@/lib/utils/size'

import {
  CHUNK_TEMP_DIR,
  LOCAL_MULTIPART_DIR,
  classifyStorageDeletionRow,
} from './references'
import {
  type StoredStorageScan,
  formatDriftsForViewer,
  formatMissingForViewer,
  readLastProbe,
  readMaintenanceHistory,
  readStoredScan,
} from './store'
import {
  type AttentionItem,
  type BlockedStorageDeletionItem,
  type DiskBreakdown,
  type HygieneSummary,
  type MaintenanceHistoryEntry,
  type MaintenanceSnapshot,
  type QueueStatus,
  type RuntimeInfo,
  STALE_WRITE_PENDING_MS,
  type StorageScanReport,
  type SystemCheck,
  type TableSizeStat,
  type TempUploadArtifact,
  type UnusedModelInfo,
} from './types'

const execFileAsync = promisify(execFile)
const HEAP_WARNING_BYTES = 1024 * 1024 * 1024
const DIR_SIZE_CACHE_MS = 30_000

export interface MaintenanceViewer {
  canRun: boolean
  accounts: boolean
  files: boolean
}

const ffmpegCacheKey = Symbol.for('flare.maintenance.ffmpeg-check')
const dirCacheKey = Symbol.for('flare.maintenance.dir-sizes')
type FfmpegProbe = {
  available: boolean
  version: string | null
  checkedAt: number
}
const processState = globalThis as typeof globalThis & {
  [ffmpegCacheKey]?: FfmpegProbe
  [dirCacheKey]?: Map<string, { bytes: number; checkedAt: number }>
}

async function probeFfmpeg(): Promise<FfmpegProbe> {
  const cached = processState[ffmpegCacheKey]
  if (cached && Date.now() - cached.checkedAt < 60_000) return cached
  try {
    const { stdout } = await execFileAsync(ffmpegCommand(), ['-version'], {
      timeout: 3_000,
    })
    const firstLine = stdout.split(/\r?\n/, 1)[0] ?? ''
    const match = /ffmpeg version\s+([^\s]+)/i.exec(firstLine)
    const result: FfmpegProbe = {
      available: true,
      version: match?.[1] ?? (firstLine.slice(0, 48) || 'installed'),
      checkedAt: Date.now(),
    }
    processState[ffmpegCacheKey] = result
    return result
  } catch {
    const result: FfmpegProbe = {
      available: false,
      version: null,
      checkedAt: Date.now(),
    }
    processState[ffmpegCacheKey] = result
    return result
  }
}

async function measureDirectoryBytes(
  dir: string,
  maxEntries = 10_000
): Promise<number> {
  const cache = (processState[dirCacheKey] ??= new Map())
  const cached = cache.get(dir)
  if (cached && Date.now() - cached.checkedAt < DIR_SIZE_CACHE_MS) {
    return cached.bytes
  }
  let bytes = 0
  let seen = 0
  const stack = [dir]
  while (stack.length > 0 && seen < maxEntries) {
    const current = stack.pop()!
    let entries: string[]
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded directory size sum
      entries = await readdir(current)
    } catch {
      continue
    }
    for (const name of entries) {
      if (seen >= maxEntries) break
      seen++
      const full = join(current, name)
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded file stat walk
        const info = await lstat(full)
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) stack.push(full)
        else if (info.isFile()) bytes += info.size
      } catch {
        /* Skip concurrently removed files. */
      }
    }
  }
  cache.set(dir, { bytes, checkedAt: Date.now() })
  return bytes
}

export function invalidateMaintenanceDirCache() {
  processState[dirCacheKey]?.clear()
}

export function formatStorageTargetSummary(
  provider: 'local' | 's3',
  s3?: { bucket?: string; region?: string; endpoint?: string }
): string {
  if (provider === 'local') return 'Local filesystem (uploads/)'
  const bucket = s3?.bucket?.trim() || 'unconfigured bucket'
  const region = s3?.region?.trim()
  return region ? `S3 · ${bucket} (${region})` : `S3 · ${bucket}`
}

const redactedTempLabels: Record<TempUploadArtifact['kind'], string> = {
  expired_chunk_session: 'Expired chunk upload session',
  orphaned_multipart_dir: 'Abandoned local upload parts',
  temp_file: 'Temporary upload file',
  s3_multipart_upload: 'Incomplete S3 upload',
}

const blockedGenericErrors: Record<
  BlockedStorageDeletionItem['reason'],
  string
> = {
  unknown_target: 'Storage provenance is unknown.',
  target_changed: 'Configured S3 target no longer matches this job.',
  stale_write_pending: 'Avatar write intent remained pending past 1 hour.',
}

export function formatScanForViewer(
  scan: StoredStorageScan | null,
  viewer: MaintenanceViewer
): StorageScanReport | null {
  if (!scan) return null
  return {
    scanId: scan.scanId,
    scannedAt: scan.scannedAt,
    expiresAt: scan.expiresAt,
    durationMs: scan.durationMs,
    provider: scan.provider,
    targetSummary: scan.targetSummary,
    graceHours: scan.graceHours,
    truncated: scan.truncated,
    objectsScanned: scan.objectsScanned,
    referencedObjects: scan.referencedObjects,
    referencedBytes: scan.referencedBytes,
    skippedRecentCount: scan.skippedRecentCount,
    skippedSymlinks: scan.skippedSymlinks,
    otherTargetFileCount: scan.otherTargetFileCount,
    unknownTargetFileCount: scan.unknownTargetFileCount ?? 0,
    suspectedUnmount: scan.suspectedUnmount,
    suspectedRestore: scan.suspectedRestore,
    restoreReasons: scan.restoreReasons,
    orphansTotalCount: scan.orphansTotalCount,
    orphansTotalBytes: scan.orphansTotalBytes,
    orphansCapped: scan.orphansCapped,
    orphans: scan.orphans.map((item) => ({
      id: item.id,
      category: item.category,
      size: item.size,
      modifiedAt: item.modifiedAt,
      prefix: viewer.files ? item.prefix : item.category,
      path: viewer.files ? item.path : null,
    })),
    orphanPrefixes: viewer.files ? scan.orphanPrefixes : [],
    missingCheckSkipped: scan.missingCheckSkipped,
    missingTotalCount: scan.missingTotalCount,
    missingFiles: formatMissingForViewer(scan.missingFiles, viewer),
    tempArtifactsTotalCount: scan.tempArtifactsTotalCount,
    tempArtifactsTotalBytes: scan.tempArtifactsTotalBytes,
    tempArtifacts: scan.tempArtifacts.map((artifact, index) => ({
      id: viewer.files ? artifact.id : `redacted-${index}`,
      kind: artifact.kind,
      size: artifact.size,
      modifiedAt: artifact.modifiedAt,
      label: viewer.files ? artifact.label : redactedTempLabels[artifact.kind],
    })),
    s3MultipartSupported: scan.s3MultipartSupported,
    s3MultipartTruncated: Boolean(scan.s3MultipartTruncated),
    quotaDriftCount: scan.quotaDriftCount,
    quotaDriftTotalDeltaMb: scan.quotaDriftTotalDeltaMb,
    quotaDrifts: formatDriftsForViewer(scan.quotaDrifts, viewer),
    unrecognizedS3PrefixCount: scan.unrecognizedS3Prefixes.length,
    unrecognizedS3Prefixes: viewer.files ? scan.unrecognizedS3Prefixes : [],
    delta: scan.delta,
  }
}

export function formatHistoryForViewer(
  rawHistory: MaintenanceHistoryEntry[],
  viewer: MaintenanceViewer
): MaintenanceHistoryEntry[] {
  return rawHistory.map((entry) => ({
    ...entry,
    actorName: viewer.accounts ? entry.actorName : 'Administrator',
    summary:
      !viewer.canRun &&
      entry.action === 'probe_storage' &&
      entry.outcome === 'failure'
        ? 'Storage probe failed.'
        : entry.summary,
  }))
}

export async function getMaintenanceSnapshot(
  viewer: MaintenanceViewer
): Promise<MaintenanceSnapshot> {
  const now = new Date()
  const staleWriteBefore = new Date(now.getTime() - STALE_WRITE_PENDING_MS)
  const unusedClientBefore = new Date(
    now.getTime() - UNUSED_CLIENT_HOURS * 60 * 60 * 1000
  )
  const expiredRateLimitBefore = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const expiredSessionBefore = new Date(
    now.getTime() - LOGIN_HISTORY_DAYS * 24 * 60 * 60 * 1000
  )

  const [
    config,
    emailConfig,
    lastScan,
    rawLastProbe,
    rawHistory,
    ffmpeg,
    sharpOk,
  ] = await Promise.all([
    getConfig(),
    getEmailConfig(),
    readStoredScan(),
    readLastProbe(),
    readMaintenanceHistory(),
    probeFfmpeg(),
    loadSharp().then(
      () => true,
      () => false
    ),
  ])

  const lastProbe = rawLastProbe
    ? {
        ...rawLastProbe,
        error:
          rawLastProbe.error === null
            ? null
            : viewer.canRun
              ? rawLastProbe.error
              : 'Storage probe failed.',
      }
    : null

  const history = formatHistoryForViewer(rawHistory, viewer)

  const storageSettings = config.settings.general.storage
  const storageProviderKind = storageSettings.provider
  const storageTargetSummary = formatStorageTargetSummary(
    storageProviderKind,
    storageSettings.s3
  )

  let activeTarget: ReturnType<typeof captureStorageTarget> | null = null
  let storageConfigError: string | null = null
  try {
    const provider = await getStorageProvider()
    activeTarget = captureStorageTarget(provider)
  } catch (error) {
    storageConfigError = isStorageSettingsError(error)
      ? (error as Error).message
      : 'Storage provider could not be initialized.'
  }

  // Database health + largest tables.
  let dbConnected = false
  let dbLatencyMs: number | null = null
  let dbVersion: string | null = null
  let dbSizeBytes: number | null = null
  let largestTables: TableSizeStat[] = []
  try {
    const dbStart = Date.now()
    const [metaRows, tableRows] = await Promise.all([
      prisma.$queryRaw<
        { version: string; size_bytes: bigint | number }[]
      >`SELECT current_setting('server_version') AS version, pg_database_size(current_database()) AS size_bytes`,
      prisma.$queryRaw<
        {
          name: string
          total_bytes: bigint | number
          row_estimate: bigint | number
        }[]
      >`
        SELECT c.relname AS name,
               pg_total_relation_size(c.oid) AS total_bytes,
               GREATEST(c.reltuples::bigint, 0) AS row_estimate
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY pg_total_relation_size(c.oid) DESC
        LIMIT 8
      `,
    ])
    dbLatencyMs = Date.now() - dbStart
    dbConnected = true
    if (metaRows[0]) {
      dbVersion = metaRows[0].version
      dbSizeBytes = Number(metaRows[0].size_bytes)
    }
    largestTables = tableRows.map((row) => ({
      name: row.name,
      totalBytes: Number(row.total_bytes),
      rowEstimate: Number(row.row_estimate),
    }))
  } catch {
    dbConnected = false
  }

  // Local disk stats & directory footprints.
  const uploadsDir = join(/* turbopackIgnore: true */ process.cwd(), 'uploads')
  const modelsDir = join(uploadsDir, '.models')
  const [
    localStatfs,
    modelsBytes,
    chunkTempBytes,
    multipartBytes,
    ocrState,
    visualState,
  ] = await Promise.all([
    storageProviderKind === 'local'
      ? statfs(uploadsDir).catch(() =>
          statfs(/* turbopackIgnore: true */ process.cwd()).catch(() => null)
        )
      : Promise.resolve(null),
    measureDirectoryBytes(modelsDir),
    measureDirectoryBytes(CHUNK_TEMP_DIR),
    measureDirectoryBytes(LOCAL_MULTIPART_DIR),
    ocrModelState(),
    visualModelState(),
  ])

  const localDiskTotalBytes = localStatfs
    ? Number(localStatfs.blocks) * Number(localStatfs.bsize)
    : null
  const localDiskFreeBytes = localStatfs
    ? Number(localStatfs.bavail) * Number(localStatfs.bsize)
    : null

  // Queue & hygiene aggregates in parallel.
  const [
    fileAgg,
    exportBytesAgg,
    storageDeletionBuckets,
    expiryScheduledCount,
    expiryOverdueCount,
    expiryFailedCount,
    expiryOldestOverdue,
    mailPendingCount,
    mailProcessingCount,
    mailFailedCount,
    mailOldestPending,
    webhookPendingCount,
    webhookProcessingCount,
    webhookFailedCount,
    webhookOldestPending,
    exportActiveCount,
    exportFailedCount,
    exportExpiredCount,
    searchQueuedCount,
    searchFailedCount,
    ocrTagsPendingCount,
    videoFrameStats,
    visualIndexStats,
    expiredSessions,
    expiredChallenges,
    expiredAuthLimits,
    expiredEmailTokens,
    expiredEmailLimits,
    expiredTransfers,
    expiredOAuthCodes,
    unusedOAuthClients,
    expiredAgentTokens,
    quotaDriftSummary,
  ] = await Promise.all([
    prisma.file.aggregate({ _sum: { size: true }, _count: true }),
    prisma.dataExport.aggregate({ _sum: { size: true } }),
    prisma.$queryRaw<
      {
        status: string
        provider: string
        write_pending: boolean
        target_text: string
        is_stale_write: boolean
        total_count: bigint | number
        failed_count: bigint | number
        oldest_created_at: Date | null
      }[]
    >`
      SELECT
        status,
        provider,
        "writePending" AS write_pending,
        target::text AS target_text,
        ("writePending" AND "createdAt" <= ${staleWriteBefore}) AS is_stale_write,
        COUNT(*) AS total_count,
        COUNT(*) FILTER (WHERE attempts > 0 AND "lastError" IS NOT NULL) AS failed_count,
        MIN("createdAt") AS oldest_created_at
      FROM "StorageDeletion"
      GROUP BY 1, 2, 3, 4, 5
    `,
    prisma.event.count({
      where: {
        type: { in: ['file.schedule-expiration', 'file.expired'] },
        status: 'SCHEDULED',
        scheduledAt: { gt: now },
      },
    }),
    prisma.event.count({
      where: {
        type: { in: ['file.schedule-expiration', 'file.expired'] },
        OR: [
          { status: 'PENDING' },
          { status: 'SCHEDULED', scheduledAt: { lte: now } },
        ],
      },
    }),
    prisma.event.count({
      where: {
        type: { in: ['file.schedule-expiration', 'file.expired'] },
        status: 'FAILED',
      },
    }),
    prisma.event.findFirst({
      where: {
        type: { in: ['file.schedule-expiration', 'file.expired'] },
        OR: [
          { status: 'PENDING' },
          { status: 'SCHEDULED', scheduledAt: { lte: now } },
        ],
      },
      orderBy: { scheduledAt: 'asc' },
      select: { scheduledAt: true, createdAt: true },
    }),
    prisma.mailOutbox.count({ where: { status: 'pending' } }),
    prisma.mailOutbox.count({ where: { status: 'processing' } }),
    prisma.mailOutbox.count({ where: { status: 'failed' } }),
    prisma.mailOutbox.findFirst({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.webhookDelivery.count({ where: { status: 'pending' } }),
    prisma.webhookDelivery.count({ where: { status: 'processing' } }),
    prisma.webhookDelivery.count({ where: { status: 'failed' } }),
    prisma.webhookDelivery.findFirst({
      where: { status: 'pending' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }),
    prisma.dataExport.count({
      where: { status: { in: ['queued', 'running'] } },
    }),
    prisma.dataExport.count({ where: { status: 'failed' } }),
    prisma.dataExport.count({
      where: { expiresAt: { lte: now } },
    }),
    countWaiting(config.settings.general),
    prisma.searchIndexFailure.count({ where: { gaveUpAt: { not: null } } }),
    prisma.file.count({ where: { ocrTagsPendingAt: { not: null } } }),
    prisma.$queryRaw<
      {
        cached_count: bigint | number
        cached_bytes: bigint | number
        failed_count: bigint | number
        stale_count: bigint | number
      }[]
    >`
      SELECT
        COUNT(*) FILTER (WHERE vf.image IS NOT NULL) AS cached_count,
        COALESCE(SUM(octet_length(vf.image)) FILTER (WHERE vf.image IS NOT NULL), 0) AS cached_bytes,
        COUNT(*) FILTER (WHERE vf.image IS NULL) AS failed_count,
        COUNT(*) FILTER (WHERE vf.path <> f.path) AS stale_count
      FROM "VideoFrame" vf
      JOIN "File" f ON f.id = vf."fileId"
    `,
    prisma.$queryRaw<
      {
        row_count: bigint | number
        total_bytes: bigint | number
        outdated_count: bigint | number
      }[]
    >`
      SELECT
        COUNT(*) AS row_count,
        COALESCE(SUM(octet_length(vectors)), 0) AS total_bytes,
        COUNT(*) FILTER (WHERE model <> ${VISUAL_MODEL.id}) AS outdated_count
      FROM "FileVisualIndex"
    `,
    prisma.browserSession.count({
      where: { expiresAt: { lt: expiredSessionBefore } },
    }),
    prisma.authChallenge.count({ where: { expiresAt: { lte: now } } }),
    prisma.authRateLimit.count({
      where: { resetAt: { lt: expiredRateLimitBefore } },
    }),
    prisma.emailToken.count({
      where: {
        OR: [
          { expiresAt: { lte: now } },
          { consumedAt: { lt: expiredRateLimitBefore } },
        ],
      },
    }),
    prisma.emailRateLimit.count({
      where: { resetAt: { lt: expiredRateLimitBefore } },
    }),
    prisma.agentTransfer.count({ where: { expiresAt: { lte: now } } }),
    prisma.oAuthCode.count({ where: { expiresAt: { lte: now } } }),
    prisma.oAuthClient.count({
      where: { usedAt: null, createdAt: { lte: unusedClientBefore } },
    }),
    prisma.agentToken.count({ where: { refreshExpiresAt: { lte: now } } }),
    prisma.$queryRaw<
      { drifted_users: bigint | number; total_delta_mb: number | null }[]
    >`
      SELECT
        COUNT(*) AS drifted_users,
        COALESCE(SUM(ABS(u."storageUsed" - COALESCE(f.actual_mb, 0))), 0) AS total_delta_mb
      FROM "User" u
      LEFT JOIN (
        SELECT "userId", SUM(size) AS actual_mb
        FROM "File"
        GROUP BY "userId"
      ) f ON f."userId" = u.id
      WHERE ABS(u."storageUsed" - COALESCE(f.actual_mb, 0)) > 0.01
         OR u."storageUsed" < 0
    `,
  ])

  // Classify aggregated StorageDeletion buckets in PostgreSQL (totals unbounded; UI sample capped at 50).
  let sdPending = 0
  let sdProcessing = 0
  let sdFailed = 0
  let sdBlockedTotal = 0
  let sdOldestPendingMs: number | null = null
  const blockedTargetTexts = new Set<string>()

  for (const bucket of storageDeletionBuckets) {
    let parsedTarget: unknown = null
    try {
      parsedTarget = JSON.parse(bucket.target_text)
    } catch {
      parsedTarget = null
    }
    const disposition = classifyStorageDeletionRow(
      {
        provider: bucket.provider,
        target: parsedTarget,
        status: bucket.status,
        writePending: bucket.write_pending,
        createdAt: bucket.is_stale_write ? staleWriteBefore : now,
      },
      storageSettings,
      staleWriteBefore
    )
    if (disposition.kind === 'active_write_pending') continue
    const bucketTotal = Number(bucket.total_count ?? 0)
    if (disposition.kind === 'blocked') {
      sdBlockedTotal += bucketTotal
      if (
        bucket.status !== 'blocked' &&
        !bucket.write_pending &&
        bucket.target_text
      ) {
        blockedTargetTexts.add(bucket.target_text)
      }
      continue
    }

    if (bucket.status === 'processing') {
      sdProcessing += bucketTotal
    } else {
      sdPending += bucketTotal
      sdFailed += Number(bucket.failed_count ?? 0)
      if (bucket.oldest_created_at) {
        const ms = new Date(bucket.oldest_created_at).getTime()
        if (sdOldestPendingMs === null || ms < sdOldestPendingMs) {
          sdOldestPendingMs = ms
        }
      }
    }
  }

  const sdOldestPendingAt =
    sdOldestPendingMs !== null
      ? new Date(sdOldestPendingMs).toISOString()
      : null

  const blockedStorageDeletions: BlockedStorageDeletionItem[] = []
  if (sdBlockedTotal > 0) {
    const blockedTargetList = [...blockedTargetTexts]
    const blockedSample = await prisma.$queryRaw<
      {
        id: string
        path: string
        provider: string
        target: unknown
        status: string
        attempts: number
        writePending: boolean
        lastError: string | null
        createdAt: Date
      }[]
    >`
      SELECT
        id,
        path,
        provider,
        target,
        status,
        attempts,
        "writePending",
        "lastError",
        "createdAt"
      FROM "StorageDeletion"
      WHERE status = 'blocked'
         OR ("writePending" = true AND "createdAt" <= ${staleWriteBefore})
         OR (
           "writePending" = false
           AND target::text = ANY(${blockedTargetList}::text[])
         )
      ORDER BY "createdAt" ASC
      LIMIT 50
    `
    for (const row of blockedSample) {
      const disposition = classifyStorageDeletionRow(
        row,
        storageSettings,
        staleWriteBefore
      )
      if (disposition.kind !== 'blocked') continue
      blockedStorageDeletions.push({
        id: row.id,
        reason: disposition.reason,
        provider: row.provider,
        attempts: row.attempts,
        createdAt: new Date(row.createdAt).toISOString(),
        lastError: viewer.files
          ? row.lastError
          : blockedGenericErrors[disposition.reason],
        path: viewer.files ? row.path : null,
      })
    }
  }

  // Unused local ML models (only when feature is disabled and model is in local default dir).
  const unusedModels: UnusedModelInfo[] = []
  const ocrDir = ocrModelDirectory()
  if (!config.settings.general.ocr.enabled && !ocrDir.provided) {
    const bytes = await measureDirectoryBytes(ocrDir.path)
    if (bytes > 0) {
      unusedModels.push({
        id: OCR_MODEL.id,
        name: OCR_MODEL.name,
        purpose: 'OCR text recognition',
        bytes,
      })
    }
  }
  const visualDir = visualModelDirectory()
  if (!config.settings.general.visualSearch.enabled && !visualDir.provided) {
    const bytes = await measureDirectoryBytes(visualDir.path)
    if (bytes > 0) {
      unusedModels.push({
        id: VISUAL_MODEL.id,
        name: VISUAL_MODEL.name,
        purpose: 'Visual search',
        bytes,
      })
    }
  }

  const workerMap = new Map(
    getIntervalWorkerStatuses().map((status) => [status.key, status])
  )
  const makeQueue = (
    base: Omit<
      QueueStatus,
      | 'workerRegistered'
      | 'workerRunning'
      | 'lastRunAt'
      | 'lastSucceededAt'
      | 'lastFailedAt'
    >
  ): QueueStatus => {
    const telemetry = workerMap.get(base.workerKey)
    return {
      ...base,
      workerRegistered: Boolean(telemetry),
      workerRunning: telemetry?.running ?? false,
      lastRunAt: telemetry?.lastFinishedAt ?? telemetry?.lastStartedAt ?? null,
      lastSucceededAt: telemetry?.lastSucceededAt ?? null,
      lastFailedAt: telemetry?.lastFailedAt ?? null,
    }
  }

  const queues: QueueStatus[] = [
    makeQueue({
      id: 'storage-deletion',
      label: 'Storage cleanup',
      workerKey: 'storage-deletion',
      pending: sdPending,
      processing: sdProcessing,
      failed: sdFailed,
      blocked: sdBlockedTotal,
      oldestPendingAt: sdOldestPendingAt,
    }),
    makeQueue({
      id: 'file-expiry',
      label: 'File expiration',
      workerKey: 'file-expiry',
      pending: expiryOverdueCount,
      processing: 0,
      failed: expiryFailedCount,
      blocked: 0,
      oldestPendingAt:
        expiryOldestOverdue?.scheduledAt?.toISOString() ??
        expiryOldestOverdue?.createdAt.toISOString() ??
        null,
      note:
        expiryScheduledCount > 0
          ? `${expiryScheduledCount} scheduled`
          : undefined,
    }),
    makeQueue({
      id: 'mail',
      label: 'Email outbox',
      workerKey: 'mail',
      pending: mailPendingCount,
      processing: mailProcessingCount,
      failed: mailFailedCount,
      blocked: 0,
      oldestPendingAt: mailOldestPending?.createdAt.toISOString() ?? null,
      href: '/dashboard/settings?section=email',
    }),
    makeQueue({
      id: 'webhooks',
      label: 'Webhook deliveries',
      workerKey: 'webhooks',
      pending: webhookPendingCount,
      processing: webhookProcessingCount,
      failed: webhookFailedCount,
      blocked: 0,
      oldestPendingAt: webhookOldestPending?.createdAt.toISOString() ?? null,
    }),
    makeQueue({
      id: 'data-exports',
      label: 'Account exports',
      workerKey: 'data-exports',
      pending: exportActiveCount + exportExpiredCount,
      processing: 0,
      failed: exportFailedCount,
      blocked: 0,
      oldestPendingAt: null,
      note:
        exportExpiredCount > 0
          ? `${exportExpiredCount} expired awaiting cleanup`
          : undefined,
    }),
    makeQueue({
      id: 'search-index',
      label: 'Search & OCR indexing',
      workerKey: 'search-index',
      pending: searchQueuedCount + ocrTagsPendingCount,
      processing: 0,
      failed: searchFailedCount,
      blocked: 0,
      oldestPendingAt: null,
      href: '/dashboard/settings?section=general#image-search',
      note:
        ocrTagsPendingCount > 0
          ? `${ocrTagsPendingCount} pending OCR tag retries`
          : undefined,
    }),
  ]

  // Security & environment checks.
  const secretWarnings = sessionSecretWarnings(process.env.NEXTAUTH_SECRET)
  const corsWarningList = corsWarnings(process.env[CORS_ENV])
  const origin = publicOrigin()
  const auditRetention = auditRetentionSetting(
    process.env.FLARE_AUDIT_RETENTION_DAYS
  )

  const checks: SystemCheck[] = [
    {
      id: 'database',
      label: 'PostgreSQL',
      status: dbConnected ? 'ok' : 'error',
      summary: dbConnected
        ? `Connected · ${dbLatencyMs} ms${dbVersion ? ` · v${dbVersion}` : ''}`
        : 'Connection failed',
      latencyMs: dbLatencyMs ?? undefined,
    },
    {
      id: 'storage',
      label: 'Storage backend',
      status: storageConfigError
        ? 'error'
        : lastProbe && !lastProbe.ok
          ? 'error'
          : localDiskFreeBytes !== null &&
              localDiskTotalBytes !== null &&
              localDiskTotalBytes > 0 &&
              localDiskFreeBytes / localDiskTotalBytes < 0.1
            ? 'warning'
            : 'ok',
      summary: storageConfigError
        ? storageConfigError
        : lastProbe && !lastProbe.ok
          ? `${storageTargetSummary} · Last probe failed`
          : storageTargetSummary,
      detail:
        lastProbe && !lastProbe.ok
          ? (lastProbe.error ?? 'Write/read probe failed.')
          : localDiskFreeBytes !== null &&
              localDiskTotalBytes !== null &&
              localDiskTotalBytes > 0 &&
              localDiskFreeBytes / localDiskTotalBytes < 0.1
            ? 'Less than 10% free space remains on the local storage volume.'
            : undefined,
    },
    {
      id: 'ffmpeg',
      label: 'Video thumbnails (ffmpeg)',
      status: ffmpeg.available ? 'ok' : 'warning',
      summary: ffmpeg.available
        ? `Available · ${ffmpeg.version}`
        : 'Not found on PATH',
      detail: ffmpeg.available
        ? undefined
        : 'Install ffmpeg or set FLARE_FFMPEG_PATH to generate video thumbnails and index video frames.',
    },
    {
      id: 'sharp',
      label: 'Image processing (sharp)',
      status: sharpOk ? 'ok' : 'warning',
      summary: sharpOk ? 'Available' : 'Unavailable',
      detail: sharpOk
        ? undefined
        : 'Image thumbnails and resizing fall back without sharp.',
    },
    {
      id: 'models',
      label: 'Search & OCR models',
      status:
        (config.settings.general.ocr.enabled && ocrState.status === 'failed') ||
        (config.settings.general.visualSearch.enabled &&
          visualState.status === 'failed')
          ? 'error'
          : !config.settings.general.ocr.enabled &&
              !config.settings.general.visualSearch.enabled
            ? 'info'
            : 'ok',
      summary:
        !config.settings.general.ocr.enabled &&
        !config.settings.general.visualSearch.enabled
          ? 'Disabled in General settings'
          : [
              config.settings.general.ocr.enabled &&
                `OCR: ${ocrState.status === 'missing' ? 'downloads on first use' : ocrState.status}`,
              config.settings.general.visualSearch.enabled &&
                `Visual: ${visualState.status === 'missing' ? 'downloads on first use' : visualState.status}`,
            ]
              .filter(Boolean)
              .join(' · '),
      href: '/dashboard/settings?section=general#image-search',
    },
    {
      id: 'email',
      label: 'Outgoing email (SMTP)',
      status: !emailConfig.enabled
        ? 'info'
        : mailFailedCount > 0
          ? 'warning'
          : 'ok',
      summary: !emailConfig.enabled
        ? 'Disabled'
        : mailFailedCount > 0
          ? `Enabled · ${mailFailedCount} failed in outbox`
          : 'Enabled',
      href: '/dashboard/settings?section=email',
    },
    {
      id: 'security-secret',
      label: 'Session secret',
      status: secretWarnings.length > 0 ? 'warning' : 'ok',
      summary:
        secretWarnings.length > 0
          ? 'NEXTAUTH_SECRET needs attention'
          : 'Configured',
      detail: secretWarnings[0],
    },
    {
      id: 'public-origin',
      label: 'Public origin & CORS',
      status: !origin || corsWarningList.length > 0 ? 'warning' : 'ok',
      summary: origin ? origin.origin : 'NEXTAUTH_URL not set',
      detail:
        corsWarningList[0] ??
        (!origin
          ? 'Set NEXTAUTH_URL so links, embeds, and email callbacks use the public address.'
          : undefined),
    },
    {
      id: 'audit-retention',
      label: 'Audit log retention',
      status: auditRetention.error ? 'warning' : 'info',
      summary: auditRetention.error
        ? 'Invalid FLARE_AUDIT_RETENTION_DAYS'
        : auditRetention.days === null
          ? 'Keep indefinitely'
          : `${auditRetention.days} days (env-managed)`,
      detail: auditRetention.error,
    },
  ]

  const vf = videoFrameStats[0]
  const vi = visualIndexStats[0]
  const qd = quotaDriftSummary[0]
  const driftedUsers = Number(qd?.drifted_users ?? 0)
  const totalDeltaMb = Number(qd?.total_delta_mb ?? 0)

  const expiredTotal =
    expiredSessions +
    expiredChallenges +
    expiredAuthLimits +
    expiredEmailTokens +
    expiredEmailLimits +
    expiredTransfers +
    expiredOAuthCodes +
    unusedOAuthClients +
    expiredAgentTokens +
    exportExpiredCount

  const hygiene: HygieneSummary = {
    videoFrames: {
      cachedCount: Number(vf?.cached_count ?? 0),
      cachedBytes: Number(vf?.cached_bytes ?? 0),
      failedCount: Number(vf?.failed_count ?? 0),
      stalePathCount: Number(vf?.stale_count ?? 0),
    },
    visualIndex: {
      rowCount: Number(vi?.row_count ?? 0),
      totalBytes: Number(vi?.total_bytes ?? 0),
      outdatedModelCount: Number(vi?.outdated_count ?? 0),
    },
    expiredRecords: {
      total: expiredTotal,
      browserSessions: expiredSessions,
      authChallenges: expiredChallenges,
      authRateLimits: expiredAuthLimits,
      emailTokens: expiredEmailTokens,
      emailRateLimits: expiredEmailLimits,
      agentTransfers: expiredTransfers,
      oauthCodes: expiredOAuthCodes,
      unusedOAuthClients,
      expiredAgentTokens,
      expiredExports: exportExpiredCount,
    },
    quotaDrift: {
      driftedUsers,
      totalDeltaMb: Math.round(totalDeltaMb * 100) / 100,
    },
    unusedModels,
  }

  const disk: DiskBreakdown = {
    trackedFilesBytes: Math.round(mbToBytes(fileAgg._sum.size ?? 0)),
    dataExportsBytes: Number(exportBytesAgg._sum.size ?? 0),
    modelsBytes,
    tempUploadsBytes: chunkTempBytes + multipartBytes,
    orphansBytes:
      lastScan &&
      activeTarget &&
      sameStorageTarget(lastScan.target, activeTarget)
        ? lastScan.orphansTotalBytes
        : null,
    localDiskTotalBytes,
    localDiskFreeBytes,
  }

  const memory = process.memoryUsage()
  const build = getBuildInfo()
  const runtimeVersion =
    typeof Bun !== 'undefined' ? `Bun ${Bun.version}` : process.version
  const runtime: RuntimeInfo = {
    flareVersion: build.version,
    commit: build.commitSha,
    nodeVersion: runtimeVersion,
    uptimeSeconds: Math.floor(process.uptime()),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapTotalBytes: memory.heapTotal,
    heapWarningBytes: HEAP_WARNING_BYTES,
    publicOrigin: origin?.origin ?? null,
    auditRetentionDays: auditRetention.days,
    auditRetentionError: auditRetention.error ?? null,
  }

  // Build ranked attention items (errors first, then warnings).
  const attention: AttentionItem[] = []
  if (!dbConnected) {
    attention.push({
      id: 'db-down',
      severity: 'error',
      title: 'PostgreSQL connection failed',
      detail: 'Flare cannot query the database cleanly.',
      target: 'systems',
      actionLabel: 'Inspect systems',
    })
  }
  if (storageConfigError || (lastProbe && !lastProbe.ok)) {
    attention.push({
      id: 'storage-error',
      severity: 'error',
      title: storageConfigError
        ? 'Storage configuration is invalid'
        : 'Last storage health probe failed',
      detail:
        storageConfigError ??
        lastProbe?.error ??
        'Write/read probe could not complete.',
      target: 'systems',
      actionLabel: 'Test storage',
      quickAction: 'probe-storage',
    })
  }
  if (lastScan?.suspectedUnmount) {
    attention.push({
      id: 'suspected-unmount',
      severity: 'error',
      title: 'Storage may be unmounted or pointed at the wrong bucket',
      detail:
        'The last scan found most files missing. Destructive cleanup is blocked until storage is verified.',
      target: 'storage-scan',
      actionLabel: 'Review scan',
    })
  } else if (lastScan && lastScan.missingTotalCount > 0) {
    attention.push({
      id: 'missing-files',
      severity: 'error',
      title: `${lastScan.missingTotalCount} ${lastScan.missingTotalCount === 1 ? 'file is' : 'files are'} missing from storage`,
      detail: 'Database records exist whose backing bytes were not found.',
      target: 'storage-scan',
      actionLabel: 'Review',
      quickAction:
        lastScan.missingFiles.length > 0 ? 'review-missing' : undefined,
    })
  }
  if (sdBlockedTotal > 0) {
    attention.push({
      id: 'blocked-deletions',
      severity: 'warning',
      title: `${sdBlockedTotal} blocked storage ${sdBlockedTotal === 1 ? 'deletion' : 'deletions'}`,
      detail:
        'Jobs with unknown provenance, unreachable targets, or stale write intents need review.',
      target: 'queues',
      actionLabel: 'Inspect queue',
    })
  }
  if (lastScan && lastScan.orphansTotalCount > 0) {
    attention.push({
      id: 'orphans',
      severity: 'warning',
      title: `${lastScan.orphansTotalCount} orphaned ${lastScan.orphansTotalCount === 1 ? 'object' : 'objects'} found`,
      detail:
        'Stored files with no database reference older than the safety window.',
      target: 'storage-scan',
      actionLabel: lastScan.orphans.length > 0 ? 'Review' : 'View scan',
      quickAction: lastScan.orphans.length > 0 ? 'review-orphans' : undefined,
    })
  }
  if (lastScan && lastScan.tempArtifactsTotalCount > 0) {
    attention.push({
      id: 'temp-artifacts',
      severity: 'warning',
      title: `${lastScan.tempArtifactsTotalCount} abandoned upload ${lastScan.tempArtifactsTotalCount === 1 ? 'artifact' : 'artifacts'}`,
      detail:
        'Expired chunk sessions or unfinished multipart uploads can be removed.',
      target: 'storage-scan',
      actionLabel: 'Clean up',
      quickAction: 'clean-temp',
    })
  }
  if (driftedUsers > 0) {
    attention.push({
      id: 'quota-drift',
      severity: 'warning',
      title: `${driftedUsers} ${driftedUsers === 1 ? 'account has' : 'accounts have'} drifted storage usage`,
      detail: `Recorded usage differs from actual files by ${hygiene.quotaDrift.totalDeltaMb.toFixed(2)} MB.`,
      target: 'storage-scan',
      actionLabel: 'Recalculate quotas',
      quickAction: 'recalculate-quotas',
    })
  }
  if (mailFailedCount > 0) {
    attention.push({
      id: 'mail-failed',
      severity: 'warning',
      title: `${mailFailedCount} failed ${mailFailedCount === 1 ? 'email' : 'emails'} in outbox`,
      detail: 'Check SMTP settings or retry delivery.',
      target: 'queues',
      actionLabel: 'Inspect queue',
    })
  }
  if (webhookFailedCount > 0) {
    attention.push({
      id: 'webhooks-failed',
      severity: 'warning',
      title: `${webhookFailedCount} failed webhook ${webhookFailedCount === 1 ? 'delivery' : 'deliveries'}`,
      detail: 'Deliveries exhausted retries and can be requeued.',
      target: 'queues',
      actionLabel: 'Inspect queue',
    })
  }
  if (expiryFailedCount > 0) {
    attention.push({
      id: 'expiry-failed',
      severity: 'warning',
      title: `${expiryFailedCount} failed file expiration ${expiryFailedCount === 1 ? 'job' : 'jobs'}`,
      detail: 'Scheduled expirations hit an error and can be retried.',
      target: 'queues',
      actionLabel: 'Inspect queue',
    })
  }
  if (hygiene.videoFrames.failedCount > 0 && ffmpeg.available) {
    attention.push({
      id: 'failed-video-frames',
      severity: 'warning',
      title: `${hygiene.videoFrames.failedCount} ${hygiene.videoFrames.failedCount === 1 ? 'video' : 'videos'} previously failed thumbnail generation`,
      detail:
        'ffmpeg is available now; clear failed markers to retry on demand.',
      target: 'hygiene',
      actionLabel: 'Retry failed videos',
      quickAction: 'retry-video-frames',
    })
  }
  if (secretWarnings.length > 0 || corsWarningList.length > 0) {
    attention.push({
      id: 'env-warnings',
      severity: 'warning',
      title: 'Runtime configuration warnings',
      detail:
        secretWarnings[0] ?? corsWarningList[0] ?? 'Check runtime settings.',
      target: 'systems',
      actionLabel: 'View checks',
    })
  }

  return {
    checkedAt: now.toISOString(),
    canRun: viewer.canRun,
    storageProvider: storageProviderKind,
    storageTargetSummary,
    attention,
    systems: {
      checks,
      database: {
        connected: dbConnected,
        latencyMs: dbLatencyMs,
        version: dbVersion,
        sizeBytes: dbSizeBytes,
        largestTables,
      },
      disk,
      lastProbe,
      runtime,
    },
    queues,
    blockedStorageDeletions,
    hygiene,
    lastScan: formatScanForViewer(lastScan, viewer),
    history,
  }
}
