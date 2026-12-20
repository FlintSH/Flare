/** Shared, browser-safe maintenance contracts and constants. */

export const ORPHAN_GRACE_HOURS = 24
export const ORPHAN_GRACE_MS = ORPHAN_GRACE_HOURS * 60 * 60 * 1000
export const SCAN_TTL_MS = 60 * 60 * 1000
export const STALE_WRITE_PENDING_MS = 60 * 60 * 1000
export const MAX_ORPHAN_DELETE_BATCH = 500
export const MAX_MISSING_REMOVE_BATCH = 500

export type CheckSeverity = 'ok' | 'warning' | 'error' | 'info'

export interface AttentionItem {
  id: string
  severity: 'error' | 'warning'
  title: string
  detail: string
  /** Target section anchor or interactive action hint in the UI. */
  target:
    'storage-scan' | 'queues' | 'systems' | 'hygiene' | 'search-index' | 'email'
  actionLabel: string
  /** Optional quick action kind if directly executable. */
  quickAction?:
    | 'review-orphans'
    | 'review-missing'
    | 'clean-temp'
    | 'recalculate-quotas'
    | 'retry-video-frames'
    | 'probe-storage'
}

export interface SystemCheck {
  id: string
  label: string
  status: CheckSeverity
  summary: string
  detail?: string
  latencyMs?: number
  href?: string
}

export interface TableSizeStat {
  name: string
  totalBytes: number
  rowEstimate: number
}

export interface DiskBreakdown {
  trackedFilesBytes: number
  dataExportsBytes: number
  modelsBytes: number
  tempUploadsBytes: number
  orphansBytes: number | null
  localDiskTotalBytes: number | null
  localDiskFreeBytes: number | null
}

export interface StorageProbeResult {
  ok: boolean
  checkedAt: string
  writeMs: number | null
  readMs: number | null
  deleteMs: number | null
  totalMs: number
  error: string | null
}

export interface BlockedStorageDeletionItem {
  id: string
  reason: 'unknown_target' | 'target_changed' | 'stale_write_pending'
  provider: string
  attempts: number
  createdAt: string
  lastError: string | null
  /** Only populated when viewer can inspect file paths. */
  path: string | null
}

export interface QueueStatus {
  id:
    | 'storage-deletion'
    | 'file-expiry'
    | 'mail'
    | 'webhooks'
    | 'data-exports'
    | 'search-index'
  label: string
  workerKey: string
  pending: number
  processing: number
  failed: number
  blocked: number
  oldestPendingAt: string | null
  workerRegistered: boolean
  workerRunning: boolean
  lastRunAt: string | null
  lastSucceededAt: string | null
  lastFailedAt: string | null
  /** Optional breakdown for storage deletions or links for search indexing. */
  href?: string
  note?: string
}

export interface UnusedModelInfo {
  id: string
  name: string
  purpose: string
  bytes: number
}

export interface HygieneSummary {
  videoFrames: {
    cachedCount: number
    cachedBytes: number
    failedCount: number
    stalePathCount: number
  }
  visualIndex: {
    rowCount: number
    totalBytes: number
    outdatedModelCount: number
  }
  expiredRecords: {
    total: number
    browserSessions: number
    authChallenges: number
    authRateLimits: number
    emailTokens: number
    emailRateLimits: number
    agentTransfers: number
    oauthCodes: number
    unusedOAuthClients: number
    expiredAgentTokens: number
    expiredExports: number
  }
  quotaDrift: {
    driftedUsers: number
    totalDeltaMb: number
  }
  unusedModels: UnusedModelInfo[]
}

export interface RuntimeInfo {
  flareVersion: string
  commit: string | null
  nodeVersion: string
  uptimeSeconds: number
  rssBytes: number
  heapUsedBytes: number
  heapTotalBytes: number
  heapWarningBytes: number
  publicOrigin: string | null
  auditRetentionDays: number | null
  auditRetentionError: string | null
}

export type OrphanCategory = 'upload' | 'avatar' | 'export' | 'favicon' | 'temp'

export interface OrphanCandidate {
  id: string
  category: OrphanCategory
  size: number
  modifiedAt: string
  /** Visible only when viewer holds file-path visibility. */
  path: string | null
  /** Prefix bucket (e.g. `avatars/`, `.exports/`, or `<urlId>/`). */
  prefix: string
}

export interface PrefixBreakdown {
  prefix: string
  count: number
  bytes: number
}

export interface MissingFileCandidate {
  fileId: string
  sizeMb: number
  uploadedAt: string
  /** Visible only when viewer holds `content.read` / `administrator`. */
  name: string | null
  path: string | null
  /** Visible only when viewer holds `users.read` / `administrator`. */
  ownerLabel: string | null
}

export interface TempUploadArtifact {
  id: string
  kind:
    | 'expired_chunk_session'
    | 'orphaned_multipart_dir'
    | 'temp_file'
    | 's3_multipart_upload'
  size: number
  modifiedAt: string
  label: string
}

export interface QuotaDriftEntry {
  userId: string
  /** Visible only when viewer holds `users.read` / `administrator`. */
  label: string | null
  recordedMb: number
  actualMb: number
  deltaMb: number
}

export interface UnrecognizedS3Prefix {
  prefix: string
  count: number
  bytes: number
}

export interface ScanDelta {
  previousScannedAt: string
  orphanCountDelta: number
  orphanBytesDelta: number
}

export interface StorageScanReport {
  scanId: string
  scannedAt: string
  expiresAt: string
  durationMs: number
  provider: 'local' | 's3'
  targetSummary: string
  graceHours: number
  truncated: boolean
  objectsScanned: number
  referencedObjects: number
  referencedBytes: number
  skippedRecentCount: number
  skippedSymlinks: number
  otherTargetFileCount: number
  unknownTargetFileCount: number
  suspectedUnmount: boolean
  suspectedRestore: boolean
  restoreReasons: string[]
  orphansTotalCount: number
  orphansTotalBytes: number
  orphansCapped: boolean
  orphans: OrphanCandidate[]
  orphanPrefixes: PrefixBreakdown[]
  missingCheckSkipped: boolean
  missingTotalCount: number
  missingFiles: MissingFileCandidate[]
  tempArtifactsTotalCount: number
  tempArtifactsTotalBytes: number
  tempArtifacts: TempUploadArtifact[]
  s3MultipartSupported: boolean | null
  s3MultipartTruncated?: boolean
  quotaDriftCount: number
  quotaDriftTotalDeltaMb: number
  quotaDrifts: QuotaDriftEntry[]
  unrecognizedS3PrefixCount: number
  unrecognizedS3Prefixes: UnrecognizedS3Prefix[]
  delta: ScanDelta | null
}

export interface MaintenanceHistoryEntry {
  id: string
  at: string
  action: string
  actorName: string
  summary: string
  outcome: 'success' | 'partial' | 'failure'
}

export interface MaintenanceSnapshot {
  checkedAt: string
  canRun: boolean
  storageProvider: 'local' | 's3'
  storageTargetSummary: string
  attention: AttentionItem[]
  systems: {
    checks: SystemCheck[]
    database: {
      connected: boolean
      latencyMs: number | null
      version: string | null
      sizeBytes: number | null
      largestTables: TableSizeStat[]
    }
    disk: DiskBreakdown
    lastProbe: StorageProbeResult | null
    runtime: RuntimeInfo
  }
  queues: QueueStatus[]
  blockedStorageDeletions: BlockedStorageDeletionItem[]
  hygiene: HygieneSummary
  lastScan: StorageScanReport | null
  history: MaintenanceHistoryEntry[]
}

export interface MaintenanceActionResult {
  ok: boolean
  action: string
  summary: string
  affected: number
  skipped?: number
  failed?: number
  reclaimedBytes?: number
  skipReasons?: string[]
  probe?: StorageProbeResult
  snapshot: MaintenanceSnapshot
}
