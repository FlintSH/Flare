import type { Prisma } from '@prisma/client'

import { lockMaintenance } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import type { StorageTarget } from '@/lib/storage/targets'

import type {
  MissingFileCandidate,
  OrphanCandidate,
  StorageProbeResult,
  StorageScanReport,
} from './types'

const KEY_LAST_SCAN = 'maintenance:last-scan'
const KEY_LAST_PROBE = 'maintenance:last-probe'

export type StoredOrphanCandidate = OrphanCandidate & { path: string }

export type StoredMissingFile = MissingFileCandidate & {
  name: string
  path: string
  ownerId: string
  ownerLabel: string
}

/** A scan as saved: the report, before anything is hidden from its viewer. */
export type StoredStorageScan = Omit<
  StorageScanReport,
  'orphans' | 'missingFiles' | 'unrecognizedS3PrefixCount'
> & {
  target: StorageTarget
  orphans: StoredOrphanCandidate[]
  missingFiles: StoredMissingFile[]
}

let running = false

/** Lets one scan or storage cleanup run at a time in this process. */
export async function runExclusively<T>(work: () => Promise<T>): Promise<T> {
  if (running)
    throw new HttpError(
      409,
      'Another maintenance operation is already running. Wait a moment and try again.'
    )
  running = true
  try {
    return await work()
  } finally {
    running = false
  }
}

type ConfigClient = Pick<Prisma.TransactionClient, 'config'>

async function readConfigJson<T>(client: ConfigClient, key: string) {
  const row = await client.config.findUnique({ where: { key } })
  return (row?.value ?? null) as T | null
}

async function saveConfigJson(
  client: ConfigClient,
  key: string,
  value: unknown
) {
  const json = value as Prisma.InputJsonValue
  await client.config.upsert({
    where: { key },
    create: { key, value: json },
    update: { value: json },
  })
}

export function readStoredScan(client: ConfigClient = prisma) {
  return readConfigJson<StoredStorageScan>(client, KEY_LAST_SCAN)
}

export async function saveStoredScan(scan: StoredStorageScan): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    await saveConfigJson(tx, KEY_LAST_SCAN, scan)
  })
}

/**
 * Changes the saved scan under `lockMaintenance`. `mutate` answers null when
 * a newer scan took its place.
 */
export async function updateStoredScan(
  mutate: (current: StoredStorageScan) => StoredStorageScan | null
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const current = await readStoredScan(tx)
    const next = current && mutate(current)
    if (next) await saveConfigJson(tx, KEY_LAST_SCAN, next)
  })
}

export function readLastProbe() {
  return readConfigJson<StorageProbeResult>(prisma, KEY_LAST_PROBE)
}

export async function saveLastProbe(probe: StorageProbeResult): Promise<void> {
  await saveConfigJson(prisma, KEY_LAST_PROBE, probe)
}
