import { Prisma } from '@prisma/client'
import { execFile } from 'node:child_process'
import { lstat, readdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { auditRetentionSetting } from '@/lib/audit/retention'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { utc } from '@/lib/database/utc'
import { getEmailConfig } from '@/lib/email/config'
import { loadSharp } from '@/lib/files/thumbnail'
import { ffmpegCommand } from '@/lib/files/video-poster'
import { CORS_ENV, corsWarnings } from '@/lib/http/cors'
import { ocrModelState } from '@/lib/ocr/model'
import { getBuildInfo } from '@/lib/releases'
import { getIntervalWorkerStatuses } from '@/lib/runtime/interval-worker'
import {
  VISUAL_MODEL,
  modelState as visualModelState,
} from '@/lib/search/visual/model'
import { countWaiting } from '@/lib/search/visual/queue'
import { publicOrigin } from '@/lib/security/public-origin'
import { sessionSecretWarnings } from '@/lib/startup/secrets'
import { StorageSettingsError, getStorageProvider } from '@/lib/storage'
import { type StorageTarget, sameStorageTarget } from '@/lib/storage/targets'
import { mbToBytes } from '@/lib/utils/size'

import {
  CHUNK_TEMP_DIR,
  LOCAL_MULTIPART_DIR,
  classifyStorageDeletionRow,
  managedLocalModels,
} from './references'
import { type StoredStorageScan, readLastProbe, readStoredScan } from './store'
import {
  type AttentionItem,
  type BlockedStorageDeletionItem,
  type HygieneSummary,
  type MaintenanceSnapshot,
  type QueueStatus,
  type RuntimeInfo,
  STALE_WRITE_PENDING_MS,
  type StorageScanReport,
  type SystemCheck,
  type TempUploadArtifact,
} from './types'

const execFileAsync = promisify(execFile)
const DIR_SIZE_CACHE_MS = 30_000
type SqlCount = bigint | number
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

async function readStatusQueue(table: 'MailOutbox' | 'WebhookDelivery') {
  const [row] = await prisma.$queryRaw<
    {
      pending: SqlCount
      processing: SqlCount
      failed: SqlCount
      oldest: Date | null
    }[]
  >`
    SELECT
      COUNT(*) FILTER (WHERE status = 'pending') AS pending,
      COUNT(*) FILTER (WHERE status = 'processing') AS processing,
      COUNT(*) FILTER (WHERE status = 'failed') AS failed,
      MIN("createdAt") FILTER (WHERE status = 'pending') AS oldest
    FROM ${Prisma.raw(`"${table}"`)}
  `
  return {
    pending: Number(row?.pending ?? 0),
    processing: Number(row?.processing ?? 0),
    failed: Number(row?.failed ?? 0),
    oldestPendingAt: row?.oldest ? new Date(row.oldest).toISOString() : null,
  }
}

export interface MaintenanceViewer {
  canRun: boolean
  accounts: boolean
  files: boolean
}

/** What an administrator sees: everything. */
export const ADMINISTRATOR_VIEWER: MaintenanceViewer = {
  canRun: true,
  accounts: true,
  files: true,
}

type FfmpegProbe = {
  available: boolean
  version: string | null
  checkedAt: number
}
let ffmpegProbe: FfmpegProbe | undefined
const dirSizes = new Map<string, { bytes: number; checkedAt: number }>()

async function probeFfmpeg(): Promise<FfmpegProbe> {
  if (ffmpegProbe && Date.now() - ffmpegProbe.checkedAt < 60_000)
    return ffmpegProbe
  let version: string | null = null
  try {
    const { stdout } = await execFileAsync(ffmpegCommand(), ['-version'], {
      timeout: 3_000,
    })
    const firstLine = stdout.split(/\r?\n/, 1)[0] ?? ''
    const match = /ffmpeg version\s+([^\s]+)/i.exec(firstLine)
    version = match?.[1] ?? (firstLine.slice(0, 48) || 'installed')
  } catch {
    /* Not installed, or it does not start. */
  }
  ffmpegProbe = { available: version !== null, version, checkedAt: Date.now() }
  return ffmpegProbe
}

async function measureDirectoryBytes(
  dir: string,
  maxEntries = 10_000
): Promise<number> {
  const cached = dirSizes.get(dir)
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
      entries = await readdir(current)
    } catch {
      continue
    }
    for (const name of entries) {
      if (seen >= maxEntries) break
      seen++
      const full = join(current, name)
      try {
        const info = await lstat(full)
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) stack.push(full)
        else if (info.isFile()) bytes += info.size
      } catch {
        /* Skip concurrently removed files. */
      }
    }
  }
  dirSizes.set(dir, { bytes, checkedAt: Date.now() })
  return bytes
}

export function invalidateMaintenanceDirCache() {
  dirSizes.clear()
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
  const { target: _target, ...rest } = scan
  return {
    ...rest,
    orphans: viewer.files
      ? scan.orphans
      : scan.orphans.map((item) => ({
          ...item,
          prefix: item.category,
          path: null,
        })),
    orphanPrefixes: viewer.files ? scan.orphanPrefixes : [],
    missingFiles: scan.missingFiles.map(({ ownerId: _ownerId, ...file }) => ({
      ...file,
      name: viewer.files ? file.name : null,
      path: viewer.files ? file.path : null,
      ownerLabel: viewer.accounts ? file.ownerLabel : null,
    })),
    tempArtifacts: viewer.files
      ? scan.tempArtifacts
      : scan.tempArtifacts.map((artifact, index) => ({
          ...artifact,
          id: `redacted-${index}`,
          label: redactedTempLabels[artifact.kind],
        })),
    unrecognizedS3PrefixCount: scan.unrecognizedS3Prefixes.length,
    unrecognizedS3Prefixes: viewer.files ? scan.unrecognizedS3Prefixes : [],
  }
}

export async function getMaintenanceSnapshot(
  viewer: MaintenanceViewer
): Promise<MaintenanceSnapshot> {
  const now = new Date()
  const staleWriteBefore = new Date(now.getTime() - STALE_WRITE_PENDING_MS)
  const [config, emailConfig, lastScan, rawLastProbe, ffmpeg, sharpOk] =
    await Promise.all([
      getConfig(),
      getEmailConfig(),
      readStoredScan(),
      readLastProbe(),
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
          rawLastProbe.error && !viewer.canRun
            ? 'Storage probe failed.'
            : rawLastProbe.error,
      }
    : null

  const storageSettings = config.settings.general.storage
  const storageProviderKind = storageSettings.provider
  const storageTargetSummary = formatStorageTargetSummary(
    storageProviderKind,
    storageSettings.s3
  )

  let activeTarget: StorageTarget | null = null
  let storageConfigError: string | null = null
  try {
    activeTarget = (await getStorageProvider()).target
  } catch (error) {
    storageConfigError =
      error instanceof StorageSettingsError
        ? error.message
        : 'Storage provider could not be initialized.'
  }

  const database: MaintenanceSnapshot['systems']['database'] = {
    latencyMs: null,
    version: null,
    sizeBytes: null,
    largestTables: [],
  }
  try {
    const dbStart = Date.now()
    const [metaRows, tableRows] = await Promise.all([
      prisma.$queryRaw<{ version: string; size_bytes: SqlCount }[]>`
        SELECT current_setting('server_version') AS version,
               pg_database_size(current_database()) AS size_bytes
      `,
      prisma.$queryRaw<{ name: string; total_bytes: SqlCount }[]>`
        SELECT c.relname AS name, pg_total_relation_size(c.oid) AS total_bytes
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY pg_total_relation_size(c.oid) DESC
        LIMIT 8
      `,
    ])
    database.latencyMs = Date.now() - dbStart
    if (metaRows[0]) {
      database.version = metaRows[0].version
      database.sizeBytes = Number(metaRows[0].size_bytes)
    }
    database.largestTables = tableRows.map((row) => ({
      name: row.name,
      totalBytes: Number(row.total_bytes),
    }))
  } catch {
    /* The rest of the page works without the version and sizes. */
  }

  const uploadsDir = join(process.cwd(), 'uploads')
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
      ? statfs(uploadsDir).catch(() => statfs(process.cwd()).catch(() => null))
      : Promise.resolve(null),
    measureDirectoryBytes(modelsDir),
    measureDirectoryBytes(CHUNK_TEMP_DIR),
    measureDirectoryBytes(LOCAL_MULTIPART_DIR),
    ocrModelState(),
    visualModelState(),
  ])

  const localDiskTotalBytes = localStatfs
    ? localStatfs.blocks * localStatfs.bsize
    : null
  const localDiskFreeBytes = localStatfs
    ? localStatfs.bavail * localStatfs.bsize
    : null

  const [
    fileAgg,
    exportRows,
    storageDeletionBuckets,
    expiryRows,
    mailQueue,
    webhookQueue,
    searchQueuedCount,
    searchFailedCount,
    ocrTagsPendingCount,
    videoFrameStats,
    visualIndexStats,
    quotaDriftSummary,
  ] = await Promise.all([
    prisma.file.aggregate({ _sum: { size: true } }),
    prisma.$queryRaw<
      {
        bytes: SqlCount
        active: SqlCount
        failed: SqlCount
        expired: SqlCount
      }[]
    >`
      SELECT
        COALESCE(SUM(size), 0) AS bytes,
        COUNT(*) FILTER (WHERE status IN ('queued', 'running')) AS active,
        COUNT(*) FILTER (WHERE status = 'failed') AS failed,
        COUNT(*) FILTER (WHERE "expiresAt" <= ${utc(now)}) AS expired
      FROM "DataExport"
    `,
    prisma.$queryRaw<
      {
        status: string
        provider: string
        write_pending: boolean
        target_text: string
        is_stale_write: boolean
        total_count: SqlCount
        failed_count: SqlCount
        oldest_created_at: Date | null
      }[]
    >`
      SELECT
        status,
        provider,
        "writePending" AS write_pending,
        target::text AS target_text,
        ("writePending" AND "createdAt" <= ${utc(staleWriteBefore)}) AS is_stale_write,
        COUNT(*) AS total_count,
        COUNT(*) FILTER (WHERE attempts > 0 AND "lastError" IS NOT NULL) AS failed_count,
        MIN("createdAt") AS oldest_created_at
      FROM "StorageDeletion"
      GROUP BY 1, 2, 3, 4, 5
    `,
    prisma.$queryRaw<
      {
        scheduled: SqlCount
        overdue: SqlCount
        failed: SqlCount
        oldest: Date | null
      }[]
    >`
      SELECT
        COUNT(*) FILTER (WHERE status = 'SCHEDULED' AND "scheduledAt" > ${utc(now)}) AS scheduled,
        COUNT(*) FILTER (WHERE status = 'PENDING' OR (status = 'SCHEDULED' AND "scheduledAt" <= ${utc(now)})) AS overdue,
        COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
        (
          SELECT COALESCE("scheduledAt", "createdAt")
          FROM "Event"
          WHERE type IN ('file.schedule-expiration', 'file.expired')
            AND (status = 'PENDING' OR (status = 'SCHEDULED' AND "scheduledAt" <= ${utc(now)}))
          ORDER BY "scheduledAt" ASC
          LIMIT 1
        ) AS oldest
      FROM "Event"
      WHERE type IN ('file.schedule-expiration', 'file.expired')
    `,
    readStatusQueue('MailOutbox'),
    readStatusQueue('WebhookDelivery'),
    countWaiting(config.settings.general),
    prisma.searchIndexFailure.count({ where: { gaveUpAt: { not: null } } }),
    prisma.file.count({ where: { ocrTagsPendingAt: { not: null } } }),
    prisma.$queryRaw<
      {
        cached_count: SqlCount
        cached_bytes: SqlCount
        failed_count: SqlCount
        stale_count: SqlCount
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
      { row_count: SqlCount; total_bytes: SqlCount; outdated_count: SqlCount }[]
    >`
      SELECT
        COUNT(*) AS row_count,
        COALESCE(SUM(octet_length(vectors)), 0) AS total_bytes,
        COUNT(*) FILTER (WHERE model <> ${VISUAL_MODEL.id}) AS outdated_count
      FROM "FileVisualIndex"
    `,
    prisma.$queryRaw<
      { drifted_users: SqlCount; total_delta_mb: number | null }[]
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

  const exportRow = exportRows[0]
  const exportActiveCount = Number(exportRow?.active ?? 0)
  const exportFailedCount = Number(exportRow?.failed ?? 0)
  const exportExpiredCount = Number(exportRow?.expired ?? 0)
  const expiryRow = expiryRows[0]
  const expiryScheduledCount = Number(expiryRow?.scheduled ?? 0)
  const expiryOverdueCount = Number(expiryRow?.overdue ?? 0)
  const expiryFailedCount = Number(expiryRow?.failed ?? 0)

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
         OR ("writePending" = true AND "createdAt" <= ${utc(staleWriteBefore)})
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
  const models = managedLocalModels(config.settings.general).map(
    (model, i) => ({
      ...model,
      state: i === 0 ? ocrState : visualState,
    })
  )
  const unusedModels = (
    await Promise.all(
      models
        .filter((model) => !model.enabled && !model.dir.provided)
        .map(async ({ id, name, purpose, dir }) => {
          const bytes = await measureDirectoryBytes(dir.path)
          return bytes > 0 ? { id, name, purpose, bytes } : null
        })
    )
  ).filter((item): item is NonNullable<typeof item> => item !== null)

  const workerMap = new Map(
    getIntervalWorkerStatuses().map((status) => [status.key, status])
  )
  const makeQueue = (
    id: QueueStatus['id'],
    label: string,
    counts: {
      pending: number
      failed: number
      processing?: number
      blocked?: number
      oldestPendingAt?: string | null
      note?: string
    }
  ): QueueStatus => {
    const telemetry = workerMap.get(id)
    return {
      id,
      label,
      workerKey: id,
      processing: 0,
      blocked: 0,
      oldestPendingAt: null,
      ...counts,
      workerRegistered: Boolean(telemetry),
      workerRunning: telemetry?.running ?? false,
      lastRunAt: telemetry?.lastFinishedAt ?? telemetry?.lastStartedAt ?? null,
      lastSucceededAt: telemetry?.lastSucceededAt ?? null,
      lastFailedAt: telemetry?.lastFailedAt ?? null,
    }
  }

  const queues: QueueStatus[] = [
    makeQueue('storage-deletion', 'Storage cleanup', {
      pending: sdPending,
      processing: sdProcessing,
      failed: sdFailed,
      blocked: sdBlockedTotal,
      oldestPendingAt: sdOldestPendingAt,
    }),
    makeQueue('file-expiry', 'File expiration', {
      pending: expiryOverdueCount,
      failed: expiryFailedCount,
      oldestPendingAt: expiryRow?.oldest
        ? new Date(expiryRow.oldest).toISOString()
        : null,
      note:
        expiryScheduledCount > 0
          ? `${expiryScheduledCount} scheduled`
          : undefined,
    }),
    makeQueue('mail', 'Email outbox', mailQueue),
    makeQueue('webhooks', 'Webhook deliveries', webhookQueue),
    makeQueue('data-exports', 'Account exports', {
      pending: exportActiveCount + exportExpiredCount,
      failed: exportFailedCount,
      note:
        exportExpiredCount > 0
          ? `${exportExpiredCount} expired awaiting cleanup`
          : undefined,
    }),
    makeQueue('search-index', 'Search & OCR indexing', {
      pending: searchQueuedCount + ocrTagsPendingCount,
      failed: searchFailedCount,
      note:
        ocrTagsPendingCount > 0
          ? `${ocrTagsPendingCount} pending OCR tag retries`
          : undefined,
    }),
  ]

  const secretWarnings = sessionSecretWarnings(process.env.NEXTAUTH_SECRET)
  const corsWarningList = corsWarnings(process.env[CORS_ENV])
  const origin = publicOrigin()
  const auditRetention = auditRetentionSetting(
    process.env.FLARE_AUDIT_RETENTION_DAYS
  )
  const probeFailed = Boolean(lastProbe && !lastProbe.ok)
  const lowLocalDisk = Boolean(
    localDiskFreeBytes !== null &&
    localDiskTotalBytes &&
    localDiskFreeBytes / localDiskTotalBytes < 0.1
  )
  const activeModels = models.filter((model) => model.enabled)

  const checks: SystemCheck[] = [
    {
      id: 'database',
      label: 'PostgreSQL',
      status: 'ok',
      summary: `Connected${database.latencyMs === null ? '' : ` · ${database.latencyMs} ms`}${database.version ? ` · v${database.version}` : ''}`,
      latencyMs: database.latencyMs ?? undefined,
    },
    {
      id: 'storage',
      label: 'Storage backend',
      status:
        storageConfigError || probeFailed
          ? 'error'
          : lowLocalDisk
            ? 'warning'
            : 'ok',
      summary:
        storageConfigError ??
        (probeFailed
          ? `${storageTargetSummary} · Last probe failed`
          : storageTargetSummary),
      detail: probeFailed
        ? (lastProbe?.error ?? 'Write/read probe failed.')
        : lowLocalDisk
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
      status: activeModels.some((model) => model.state.status === 'failed')
        ? 'error'
        : activeModels.length === 0
          ? 'info'
          : 'ok',
      summary:
        activeModels.length === 0
          ? 'Disabled in General settings'
          : activeModels
              .map(
                ({ label, state }) =>
                  `${label}: ${state.status === 'missing' ? 'downloads on first use' : state.status}`
              )
              .join(' · '),
    },
    {
      id: 'email',
      label: 'Outgoing email (SMTP)',
      status: !emailConfig.enabled
        ? 'info'
        : mailQueue.failed > 0
          ? 'warning'
          : 'ok',
      summary: !emailConfig.enabled
        ? 'Disabled'
        : mailQueue.failed > 0
          ? `Enabled · ${mailQueue.failed} failed in outbox`
          : 'Enabled',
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
    quotaDrift: {
      driftedUsers,
      totalDeltaMb: Math.round(totalDeltaMb * 100) / 100,
    },
    unusedModels,
  }

  const disk: MaintenanceSnapshot['systems']['disk'] = {
    trackedFilesBytes: Math.round(mbToBytes(fileAgg._sum.size ?? 0)),
    dataExportsBytes: Number(exportRow?.bytes ?? 0),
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
  const runtime: RuntimeInfo = {
    flareVersion: build.version,
    commit: build.commitSha,
    nodeVersion: `Bun ${Bun.version}`,
    uptimeSeconds: Math.floor(process.uptime()),
    rssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    heapTotalBytes: memory.heapTotal,
    publicOrigin: origin?.origin ?? null,
    auditRetentionDays: auditRetention.days,
  }

  // Build ranked attention items (errors first, then warnings).
  const queueWarning = (
    count: number,
    id: string,
    title: string,
    detail: string
  ): AttentionItem | false =>
    count > 0 && {
      id,
      severity: 'warning',
      title,
      detail,
      target: 'queues',
      actionLabel: 'Inspect queue',
    }

  const attention = (
    [
      (storageConfigError || probeFailed) && {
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
      },
      lastScan?.suspectedUnmount
        ? {
            id: 'suspected-unmount',
            severity: 'error',
            title: 'Storage may be unmounted or pointed at the wrong bucket',
            detail:
              'The last scan found most files missing. Destructive cleanup is blocked until storage is verified.',
            target: 'storage-scan',
            actionLabel: 'Review scan',
          }
        : Boolean(lastScan && lastScan.missingTotalCount > 0) && {
            id: 'missing-files',
            severity: 'error',
            title: `${plural(lastScan!.missingTotalCount, 'file is', 'files are')} missing from storage`,
            detail:
              'Flare found the database records but couldn’t find the files.',
            target: 'storage-scan',
            actionLabel: 'Review',
            quickAction:
              lastScan!.missingFiles.length > 0 ? 'review-missing' : undefined,
          },
      queueWarning(
        sdBlockedTotal,
        'blocked-deletions',
        `${sdBlockedTotal} blocked storage ${sdBlockedTotal === 1 ? 'deletion' : 'deletions'}`,
        'Check where these files were stored before dismissing jobs.'
      ),
      Boolean(lastScan && lastScan.orphansTotalCount > 0) && {
        id: 'orphans',
        severity: 'warning',
        title: `${lastScan!.orphansTotalCount} orphaned ${lastScan!.orphansTotalCount === 1 ? 'object' : 'objects'} found`,
        detail: 'No database record points to these older objects.',
        target: 'storage-scan',
        actionLabel: lastScan!.orphans.length > 0 ? 'Review' : 'View scan',
        quickAction:
          lastScan!.orphans.length > 0 ? 'review-orphans' : undefined,
      },
      Boolean(lastScan && lastScan.tempArtifactsTotalCount > 0) && {
        id: 'temp-artifacts',
        severity: 'warning',
        title: `${lastScan!.tempArtifactsTotalCount} abandoned upload ${lastScan!.tempArtifactsTotalCount === 1 ? 'artifact' : 'artifacts'}`,
        detail:
          'Expired chunk sessions or unfinished multipart uploads can be removed.',
        target: 'storage-scan',
        actionLabel: 'Clean up',
        quickAction: 'clean-temp',
      },
      driftedUsers > 0 && {
        id: 'quota-drift',
        severity: 'warning',
        title: `${plural(driftedUsers, 'account has', 'accounts have')} drifted storage usage`,
        detail: `Recorded usage differs from actual files by ${hygiene.quotaDrift.totalDeltaMb.toFixed(2)} MB.`,
        target: 'storage-scan',
        actionLabel: 'Recalculate quotas',
        quickAction: 'recalculate-quotas',
      },
      queueWarning(
        mailQueue.failed,
        'mail-failed',
        `${mailQueue.failed} failed ${mailQueue.failed === 1 ? 'email' : 'emails'} in outbox`,
        'Check SMTP settings or retry delivery.'
      ),
      queueWarning(
        webhookQueue.failed,
        'webhooks-failed',
        `${webhookQueue.failed} failed webhook ${webhookQueue.failed === 1 ? 'delivery' : 'deliveries'}`,
        'Deliveries exhausted retries and can be requeued.'
      ),
      queueWarning(
        expiryFailedCount,
        'expiry-failed',
        `${expiryFailedCount} failed file expiration ${expiryFailedCount === 1 ? 'job' : 'jobs'}`,
        'Scheduled expirations hit an error and can be retried.'
      ),
      hygiene.videoFrames.failedCount > 0 &&
        ffmpeg.available && {
          id: 'failed-video-frames',
          severity: 'warning',
          title: `${plural(hygiene.videoFrames.failedCount, 'video')} previously failed thumbnail generation`,
          detail:
            'ffmpeg is available now; clear failed markers to retry on demand.',
          target: 'hygiene',
          actionLabel: 'Retry failed videos',
          quickAction: 'retry-video-frames',
        },
      (secretWarnings.length > 0 || corsWarningList.length > 0) && {
        id: 'env-warnings',
        severity: 'warning',
        title: 'Runtime configuration warnings',
        detail:
          secretWarnings[0] ?? corsWarningList[0] ?? 'Check runtime settings.',
        target: 'systems',
        actionLabel: 'View checks',
      },
    ] as (AttentionItem | false)[]
  ).filter((item): item is AttentionItem => Boolean(item))

  return {
    checkedAt: now.toISOString(),
    canRun: viewer.canRun,
    storageProvider: storageProviderKind,
    storageTargetSummary,
    attention,
    systems: { checks, database, disk, lastProbe, runtime },
    queues,
    blockedStorageDeletions,
    hygiene,
    lastScan: formatScanForViewer(lastScan, viewer),
  }
}
