import type { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { lockMaintenance } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import type { StorageTarget } from '@/lib/storage/targets'

import type {
  MaintenanceHistoryEntry,
  MissingFileCandidate,
  OrphanCategory,
  PrefixBreakdown,
  QuotaDriftEntry,
  ScanDelta,
  StorageProbeResult,
  TempUploadArtifact,
  UnrecognizedS3Prefix,
} from './types'

const KEY_ACTIVE_LEASE = 'maintenance:active-lease'
const KEY_LAST_SCAN = 'maintenance:last-scan'
const KEY_LAST_PROBE = 'maintenance:last-probe'
const KEY_HISTORY = 'maintenance:history'
const LEASE_TTL_MS = 120_000
const LEASE_HEARTBEAT_MS = 30_000
const MAX_HISTORY = 20

interface MaintenanceLeaseRecord {
  leaseId: string
  operation: string
  startedAt: string
  expiresAt: string
}

export interface MaintenanceLease {
  readonly leaseId: string
  /** Verifies this process still owns the active lease, throwing 409 if lost. */
  ensureOwned(): Promise<void>
}

export interface StoredOrphanCandidate {
  id: string
  path: string
  category: OrphanCategory
  size: number
  modifiedAt: string
  prefix: string
}

export interface StoredMissingFile {
  fileId: string
  name: string
  path: string
  sizeMb: number
  uploadedAt: string
  ownerId: string
  ownerLabel: string
}

export interface StoredQuotaDrift {
  userId: string
  label: string
  recordedMb: number
  actualMb: number
  deltaMb: number
}

export interface StoredStorageScan {
  scanId: string
  scannedAt: string
  expiresAt: string
  durationMs: number
  provider: 'local' | 's3'
  target: StorageTarget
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
  orphans: StoredOrphanCandidate[]
  orphanPrefixes: PrefixBreakdown[]
  missingCheckSkipped: boolean
  missingTotalCount: number
  missingFiles: StoredMissingFile[]
  tempArtifactsTotalCount: number
  tempArtifactsTotalBytes: number
  tempArtifacts: TempUploadArtifact[]
  s3MultipartSupported: boolean | null
  s3MultipartTruncated?: boolean
  quotaDriftCount: number
  quotaDriftTotalDeltaMb: number
  quotaDrifts: StoredQuotaDrift[]
  unrecognizedS3Prefixes: UnrecognizedS3Prefix[]
  delta: ScanDelta | null
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

async function upsertConfigJson(key: string, value: unknown) {
  const json = value as Prisma.InputJsonValue
  await prisma.config.upsert({
    where: { key },
    create: { key, value: json },
    update: { value: json },
  })
}

async function renewLeaseRecord(leaseId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const row = await tx.config.findUnique({ where: { key: KEY_ACTIVE_LEASE } })
    const existing = asObject(row?.value) as MaintenanceLeaseRecord | null
    if (!existing || existing.leaseId !== leaseId) return false
    const now = new Date()
    if (
      existing.expiresAt &&
      new Date(existing.expiresAt).getTime() <= now.getTime()
    ) {
      return false
    }
    const next: MaintenanceLeaseRecord = {
      ...existing,
      expiresAt: new Date(now.getTime() + LEASE_TTL_MS).toISOString(),
    }
    const json = next as unknown as Prisma.InputJsonValue
    await tx.config.upsert({
      where: { key: KEY_ACTIVE_LEASE },
      create: { key: KEY_ACTIVE_LEASE, value: json },
      update: { value: json },
    })
    return true
  })
}

/**
 * Acquires a cross-process single-flight lease for long-running maintenance work
 * without keeping a database transaction open during storage I/O. Heartbeats
 * renew the lease every 30s and `ensureOwned()` fences commits/mutations.
 */
export async function withMaintenanceLease<T>(
  operation: string,
  work: (lease: MaintenanceLease) => Promise<T>
): Promise<T> {
  const leaseId = randomUUID()
  const now = new Date()
  const acquired = await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const row = await tx.config.findUnique({ where: { key: KEY_ACTIVE_LEASE } })
    const existing = asObject(row?.value) as MaintenanceLeaseRecord | null
    if (
      existing?.expiresAt &&
      new Date(existing.expiresAt).getTime() > now.getTime()
    ) {
      return false
    }
    const next: MaintenanceLeaseRecord = {
      leaseId,
      operation,
      startedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + LEASE_TTL_MS).toISOString(),
    }
    const json = next as unknown as Prisma.InputJsonValue
    await tx.config.upsert({
      where: { key: KEY_ACTIVE_LEASE },
      create: { key: KEY_ACTIVE_LEASE, value: json },
      update: { value: json },
    })
    return true
  })

  if (!acquired) {
    throw new HttpError(
      409,
      'Another maintenance operation is already running. Wait a moment and try again.'
    )
  }

  let lost = false
  let heartbeatBusy = false
  const heartbeat = setInterval(() => {
    if (heartbeatBusy || lost) return
    heartbeatBusy = true
    void renewLeaseRecord(leaseId)
      .then((ok) => {
        if (!ok) lost = true
      })
      .catch(() => {})
      .finally(() => {
        heartbeatBusy = false
      })
  }, LEASE_HEARTBEAT_MS)
  heartbeat.unref()

  const lease: MaintenanceLease = {
    leaseId,
    async ensureOwned() {
      if (lost || !(await renewLeaseRecord(leaseId))) {
        lost = true
        throw new HttpError(
          409,
          'Maintenance lease expired while another operation took over. Run a fresh check.'
        )
      }
    },
  }

  try {
    return await work(lease)
  } finally {
    clearInterval(heartbeat)
    await prisma
      .$transaction(async (tx) => {
        await lockMaintenance(tx)
        const row = await tx.config.findUnique({
          where: { key: KEY_ACTIVE_LEASE },
        })
        const current = asObject(row?.value) as MaintenanceLeaseRecord | null
        if (current?.leaseId === leaseId) {
          await tx.config.deleteMany({ where: { key: KEY_ACTIVE_LEASE } })
        }
      })
      .catch(() => {})
  }
}

export async function readStoredScan(): Promise<StoredStorageScan | null> {
  const row = await prisma.config.findUnique({ where: { key: KEY_LAST_SCAN } })
  const value = asObject(row?.value)
  if (!value || typeof value.scanId !== 'string') return null
  const parsed = value as unknown as StoredStorageScan
  return {
    ...parsed,
    unknownTargetFileCount: parsed.unknownTargetFileCount ?? 0,
  }
}

export async function saveStoredScan(scan: StoredStorageScan): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const json = scan as unknown as Prisma.InputJsonValue
    await tx.config.upsert({
      where: { key: KEY_LAST_SCAN },
      create: { key: KEY_LAST_SCAN, value: json },
      update: { value: json },
    })
  })
}

/**
 * Atomically updates the stored scan snapshot under `lockMaintenance`,
 * optionally verifying the scan ID still matches so concurrent actions never
 * clobber a newer scan or sibling update.
 */
export async function updateStoredScan(
  mutate: (current: StoredStorageScan) => StoredStorageScan | null
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const row = await tx.config.findUnique({ where: { key: KEY_LAST_SCAN } })
    const value = asObject(row?.value)
    if (!value || typeof value.scanId !== 'string') return
    const parsed = value as unknown as StoredStorageScan
    const current: StoredStorageScan = {
      ...parsed,
      unknownTargetFileCount: parsed.unknownTargetFileCount ?? 0,
    }
    const next = mutate(current)
    if (!next) return
    const json = next as unknown as Prisma.InputJsonValue
    await tx.config.upsert({
      where: { key: KEY_LAST_SCAN },
      create: { key: KEY_LAST_SCAN, value: json },
      update: { value: json },
    })
  })
}

export async function readLastProbe(): Promise<StorageProbeResult | null> {
  const row = await prisma.config.findUnique({ where: { key: KEY_LAST_PROBE } })
  const value = asObject(row?.value)
  if (!value || typeof value.checkedAt !== 'string') return null
  return value as unknown as StorageProbeResult
}

export async function saveLastProbe(probe: StorageProbeResult): Promise<void> {
  await upsertConfigJson(KEY_LAST_PROBE, probe)
}

export async function readMaintenanceHistory(): Promise<
  MaintenanceHistoryEntry[]
> {
  const row = await prisma.config.findUnique({ where: { key: KEY_HISTORY } })
  if (!Array.isArray(row?.value)) return []
  const items: MaintenanceHistoryEntry[] = []
  for (const entry of row.value) {
    const obj = asObject(entry)
    if (
      obj &&
      typeof obj.id === 'string' &&
      typeof obj.at === 'string' &&
      typeof obj.action === 'string' &&
      typeof obj.actorName === 'string' &&
      typeof obj.summary === 'string' &&
      (obj.outcome === 'success' ||
        obj.outcome === 'partial' ||
        obj.outcome === 'failure')
    ) {
      items.push({
        id: obj.id,
        at: obj.at,
        action: obj.action,
        actorName: obj.actorName,
        summary: obj.summary,
        outcome: obj.outcome,
      })
    }
  }
  return items
}

export async function appendMaintenanceHistory(
  entry: Omit<MaintenanceHistoryEntry, 'id' | 'at'>
): Promise<void> {
  await prisma
    .$transaction(async (tx) => {
      await lockMaintenance(tx)
      const row = await tx.config.findUnique({ where: { key: KEY_HISTORY } })
      const current = Array.isArray(row?.value)
        ? (row.value as unknown as MaintenanceHistoryEntry[])
        : []
      const next: MaintenanceHistoryEntry[] = [
        {
          id: randomUUID(),
          at: new Date().toISOString(),
          ...entry,
        },
        ...current,
      ].slice(0, MAX_HISTORY)
      const json = next as unknown as Prisma.InputJsonValue
      await tx.config.upsert({
        where: { key: KEY_HISTORY },
        create: { key: KEY_HISTORY, value: json },
        update: { value: json },
      })
    })
    .catch(() => {})
}

export function formatMissingForViewer(
  files: StoredMissingFile[],
  viewer: { accounts: boolean; files: boolean }
): MissingFileCandidate[] {
  return files.map((file) => ({
    fileId: file.fileId,
    sizeMb: file.sizeMb,
    uploadedAt: file.uploadedAt,
    name: viewer.files ? file.name : null,
    path: viewer.files ? file.path : null,
    ownerLabel: viewer.accounts ? file.ownerLabel : null,
  }))
}

export function formatDriftsForViewer(
  drifts: StoredQuotaDrift[],
  viewer: { accounts: boolean }
): QuotaDriftEntry[] {
  return drifts.map((entry) => ({
    userId: entry.userId,
    label: viewer.accounts ? entry.label : null,
    recordedMb: entry.recordedMb,
    actualMb: entry.actualMb,
    deltaMb: entry.deltaMb,
  }))
}
