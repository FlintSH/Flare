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

type Words<S extends string> = S extends `${infer W} ${infer R}`
  ? W | Words<R>
  : S

export function pick<T extends object, const S extends string>(
  source: T,
  keys: Words<S> extends keyof T ? S : never
): Pick<T, Words<S> & keyof T> {
  const out = {} as Pick<T, Words<S> & keyof T>
  for (const key of keys.split(' ') as (Words<S> & keyof T)[])
    out[key] = source[key]
  return out
}

export const readStoredScan = (client: ConfigClient = prisma) =>
  readConfigJson<StoredStorageScan>(client, KEY_LAST_SCAN)

export async function saveStoredScan(scan: StoredStorageScan): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    await saveConfigJson(tx, KEY_LAST_SCAN, scan)
  })
}

/** Changes the saved scan under `lockMaintenance` if `scanId` is still current. */
export async function updateStoredScan(
  scanId: string,
  mutate: (current: StoredStorageScan) => StoredStorageScan
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockMaintenance(tx)
    const current = await readStoredScan(tx)
    if (current?.scanId === scanId)
      await saveConfigJson(tx, KEY_LAST_SCAN, mutate(current))
  })
}

export const readLastProbe = () =>
  readConfigJson<StorageProbeResult>(prisma, KEY_LAST_PROBE)

export const saveLastProbe = (probe: StorageProbeResult) =>
  saveConfigJson(prisma, KEY_LAST_PROBE, probe)
