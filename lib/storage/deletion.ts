import type { Prisma, StorageDeletion } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { recordAudit } from '@/lib/audit'
import { lockStorageDeletionClaims } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { validateStoragePath } from '@/lib/security/paths'

import { isMissingObject } from './missing'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from './target-provider'
import { parseStorageTarget } from './targets'
import type { StorageTarget } from './targets'
import type { StorageProvider } from './types'

export const STORAGE_DELETION_CONCURRENCY = 4
export const STORAGE_DELETION_LEASE_MS = 120_000
export const STORAGE_DELETION_HEARTBEAT_MS = 30_000
export const STORAGE_DELETION_RETRY_MS = 30_000
export const STORAGE_DELETION_MAX_RETRY_MS = 3_600_000
/**
 * How long one try, finding the storage and deleting from it, may take
 * before it is retried later instead. Longer than S3's own cleanup deadlines
 * (30 s to tidy a data export's unfinished uploads, then 30 s to delete).
 */
export const STORAGE_DELETION_DEADLINE_MS = 90_000

// Deletes sent that storage hasn't answered yet, by target and path. A retry
// never piles another request onto a delete still outstanding.
const pendingKey = Symbol.for('flare.storage.pending-deletions')
// Local deletes running per process. A local delete can't be cancelled, so a
// volume that stops answering keeps each one's file system thread: one at a
// time, which is plenty for deletes that take moments.
const localKey = Symbol.for('flare.storage.local-deletions')
const processState = globalThis as typeof globalThis & {
  [pendingKey]?: Set<string>
  [localKey]?: { running: number; waiting: (() => void)[] }
}
const pending = (processState[pendingKey] ??= new Set())
const local = (processState[localKey] ??= { running: 0, waiting: [] })
export const STORAGE_DELETION_LOCAL_AT_ONCE = 1
/**
 * How long a local delete waits for a slot. Healthy deletes take moments; a
 * job still waiting gives its claim back, so a hung volume's backlog can't
 * hold every claim slot while other storage has work.
 */
export const STORAGE_DELETION_SLOT_WAIT_MS = 5_000

class StillDeleting extends Error {}

/**
 * Waits for a local delete slot; the returned function gives it back. A slot
 * given back goes straight to the job that has waited longest, so a newcomer
 * can't take it first.
 */
async function localSlot(signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted()
  if (local.running < STORAGE_DELETION_LOCAL_AT_ONCE) local.running++
  else
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const giveUp = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', giveUp)
        const index = local.waiting.indexOf(next)
        if (index !== -1) local.waiting.splice(index, 1)
        reject(new StillDeleting())
      }
      // Called with the slot already this job's.
      const next = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', giveUp)
        resolve()
      }
      const timer = setTimeout(giveUp, STORAGE_DELETION_SLOT_WAIT_MS)
      local.waiting.push(next)
      signal.addEventListener('abort', giveUp, { once: true })
    })
  let given = false
  return () => {
    if (given) return
    given = true
    const next = local.waiting.shift()
    if (next) next()
    else local.running--
  }
}

/** Finds the job's storage and deletes from it, giving up at the deadline. */
async function deleteWithDeadline(
  job: StorageDeletion,
  jobSignal: AbortSignal
): Promise<void> {
  const key = JSON.stringify([job.provider, job.target, job.path])
  const stop = new AbortController()
  // The job's own deadline stops this try too.
  const onJobStop = () => stop.abort(jobSignal.reason)
  jobSignal.addEventListener('abort', onJobStop, { once: true })
  let waiting = false
  const work = (async () => {
    const storage = await deletionProvider(job)
    stop.signal.throwIfAborted()
    if (!(await renewLease(job))) throw new LeaseLost()
    // Already being deleted: no need to wait for a slot to find that out.
    if (pending.has(key)) throw new StillDeleting()
    waiting = storage.kind === 'local'
    const release = waiting ? await localSlot(stop.signal) : () => {}
    waiting = false
    // A try given up on before this point never sends its delete, and
    // neither does one whose path another try is deleting: checked and
    // reserved together, just before sending.
    if (stop.signal.aborted || pending.has(key)) {
      release()
      throw stop.signal.aborted ? stop.signal.reason : new StillDeleting()
    }
    pending.add(key)
    try {
      await storage.deleteFile(job.path, stop.signal)
    } catch (error) {
      if (!isMissingObject(error)) throw error
    } finally {
      pending.delete(key)
      release()
    }
  })()
  work.catch(() => {})
  let deadline: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          // Still waiting behind deletes storage hasn't answered.
          const held = waiting
          stop.abort(new Error('Storage deletion timed out'))
          reject(held ? new StillDeleting() : stop.signal.reason)
        }, STORAGE_DELETION_DEADLINE_MS)
      }),
    ])
  } finally {
    clearTimeout(deadline)
    jobSignal.removeEventListener('abort', onJobStop)
  }
}

/** The caller establishes ownership and commits this with the record mutation. */
export async function queueStorageDeletion(
  tx: Prisma.TransactionClient,
  ownerId: string,
  path: string,
  target: StorageTarget | null,
  /** Not before this time, as for an object a worker may still be writing. */
  availableAt?: Date
): Promise<void> {
  await tx.storageDeletion.create({
    data: {
      ownerId,
      path: validateStoragePath(path),
      provider: target?.provider ?? 'unknown',
      target: target ?? {},
      ...(availableAt && { availableAt }),
    },
  })
}

/**
 * Queues the bytes of every file an account owns, and of its data export, in
 * the transaction that deletes the account; the caller holds the account's
 * row lock.
 */
export async function queueAccountFileDeletions(
  tx: Prisma.TransactionClient,
  userId: string
) {
  // Copy directly in PostgreSQL: materializing a large library in JavaScript
  // and issuing hundreds of createMany calls makes account deletion time out.
  // Historical rows have no trustworthy target; retain their paths for recovery.
  await tx.$executeRaw`
    INSERT INTO "StorageDeletion"
      (id, "ownerId", path, provider, target, "updatedAt")
    SELECT gen_random_uuid()::text, "userId", path,
      CASE WHEN "storageTarget"->>'provider' IN ('local', 's3')
        THEN "storageTarget"->>'provider' ELSE 'unknown' END,
      COALESCE("storageTarget", '{}'::jsonb), NOW()
    FROM "File" WHERE "userId" = ${userId}
  `
  // A data export's ZIP, once a worker has claimed it. Locking the export
  // first waits out a claim in progress, so the path read is the one being
  // written. One still being written waits until the worker's lease runs
  // out, and a little more: by then the worker has seen the export is gone
  // and stopped.
  await tx.$queryRaw`
    SELECT id FROM "DataExport" WHERE "userId" = ${userId} FOR UPDATE
  `
  await tx.$executeRaw`
    INSERT INTO "StorageDeletion"
      (id, "ownerId", path, provider, target, "availableAt", "updatedAt")
    SELECT gen_random_uuid()::text, "userId", path,
      CASE WHEN "storageTarget"->>'provider' IN ('local', 's3')
        THEN "storageTarget"->>'provider' ELSE 'unknown' END,
      COALESCE("storageTarget", '{}'::jsonb),
      GREATEST(NOW(), COALESCE("leaseUntil", NOW())) + INTERVAL '15 seconds'
        + delay,
      NOW()
    FROM "DataExport"
    -- One still being written is deleted again a day later, in case a write
    -- storage completed late lands after the first deletion.
    CROSS JOIN LATERAL (
      SELECT INTERVAL '0' AS delay
      UNION ALL
      SELECT INTERVAL '24 hours' WHERE "leaseUntil" IS NOT NULL
    ) AS again
    WHERE "userId" = ${userId} AND path IS NOT NULL
  `
}

/** Global slots and atomic leases allow every app process to run the worker. */
export async function claimStorageDeletions(): Promise<StorageDeletion[]> {
  return prisma.$transaction(async (tx) => {
    await lockStorageDeletionClaims(tx)
    const now = new Date()
    const active = await tx.storageDeletion.count({
      where: { status: 'processing', leaseUntil: { gt: now } },
    })
    const slots = Math.max(0, STORAGE_DELETION_CONCURRENCY - active)
    if (!slots) return []
    const leaseId = randomUUID()
    const leaseUntil = new Date(now.getTime() + STORAGE_DELETION_LEASE_MS)
    return tx.$queryRaw<StorageDeletion[]>`
      WITH candidates AS (
        SELECT id FROM "StorageDeletion"
        WHERE "writePending" = false AND (
          (status = 'pending' AND "availableAt" <= ${now})
          OR (status = 'processing' AND "leaseUntil" <= ${now})
        )
        ORDER BY "availableAt", "createdAt", id
        LIMIT ${slots}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "StorageDeletion" AS job
      SET status = 'processing', attempts = attempts + 1,
        "leaseId" = ${leaseId}, "leaseUntil" = ${leaseUntil}, "updatedAt" = ${now}
      FROM candidates WHERE job.id = candidates.id
      RETURNING job.*
    `
  })
}

class StorageTargetUnknown extends Error {}
class LeaseLost extends Error {}

async function deletionProvider(
  job: StorageDeletion
): Promise<StorageProvider> {
  if (job.provider === 'unknown') throw new StorageTargetUnknown()
  // The job's recorded target, never whatever storage is active now: after a
  // storage change, an identical key in another bucket must not be deleted.
  const target = parseStorageTarget(job.target)
  if (!target || target.provider !== job.provider)
    throw new StorageTargetUnknown()
  return getStorageProviderForTarget(target)
}

function leaseWhere(job: StorageDeletion) {
  return {
    id: job.id,
    status: 'processing',
    leaseId: job.leaseId,
    writePending: false,
    leaseUntil: { gt: new Date() },
  }
}

async function renewLease(job: StorageDeletion): Promise<boolean> {
  const renewed = await prisma.storageDeletion.updateMany({
    where: leaseWhere(job),
    data: { leaseUntil: new Date(Date.now() + STORAGE_DELETION_LEASE_MS) },
  })
  return renewed.count === 1
}

/** Storage I/O runs outside transactions; only the current lease may acknowledge. */
export async function processStorageDeletion(
  job: StorageDeletion
): Promise<boolean> {
  // A database wait that never ends gives up the job, not the worker. One
  // deadline covers the whole job: once it passes, nothing late starts a
  // heartbeat or a delete, so the lease runs out and any process claims it.
  const jobStop = new AbortController()
  const deadline = setTimeout(
    () => jobStop.abort(new Error('Storage cleanup job timed out')),
    STORAGE_DELETION_LEASE_MS
  )
  const gaveUp = new Promise<false>((resolve) =>
    jobStop.signal.addEventListener('abort', () => resolve(false), {
      once: true,
    })
  )
  // A job given up on may still finish in the background; every write it
  // makes is fenced by its lease, so a late audit event is all it can add.
  try {
    return await Promise.race([processWithinLease(job, jobStop.signal), gaveUp])
  } finally {
    clearTimeout(deadline)
  }
}

async function processWithinLease(
  job: StorageDeletion,
  signal: AbortSignal
): Promise<boolean> {
  if (job.writePending || !job.leaseId || !(await renewLease(job))) return false
  if (signal.aborted) return false
  let heartbeatBusy = false
  const heartbeat = setInterval(() => {
    if (heartbeatBusy) return
    heartbeatBusy = true
    void renewLease(job)
      .catch(() => false)
      .finally(() => {
        heartbeatBusy = false
      })
  }, STORAGE_DELETION_HEARTBEAT_MS)
  heartbeat.unref()
  const stopRenewing = () => clearInterval(heartbeat)
  signal.addEventListener('abort', stopRenewing, { once: true })
  try {
    validateStoragePath(job.path)
    try {
      await deleteWithDeadline(job, signal)
    } catch (error) {
      if (error instanceof LeaseLost) return false
      throw error
    }
    const completed = await prisma.storageDeletion.deleteMany({
      where: leaseWhere(job),
    })
    if (completed.count === 1)
      await recordAudit({
        action: 'storage.deleted',
        category: 'storage',
        actorName: 'System',
        targetType: 'StorageDeletion',
        targetId: job.id,
        details: {
          ownerId: job.ownerId,
          provider: job.provider,
          attempts: job.attempts,
        },
      })
    return completed.count === 1
  } catch (error) {
    await recordAudit({
      action: 'storage.delete_failed',
      category: 'storage',
      outcome: 'failure',
      actorName: 'System',
      targetType: 'StorageDeletion',
      targetId: job.id,
      details: {
        ownerId: job.ownerId,
        provider: job.provider,
        attempts: job.attempts,
        reason:
          error instanceof StorageTargetUnknown
            ? 'Unknown storage provenance'
            : error instanceof StorageTargetChangedError
              ? 'Storage target changed'
              : error instanceof StillDeleting
                ? 'Storage has not answered earlier deletes; retry scheduled'
                : 'Storage deletion failed; retry scheduled',
      },
    })
    const delay = Math.min(
      STORAGE_DELETION_MAX_RETRY_MS,
      STORAGE_DELETION_RETRY_MS *
        2 ** Math.min(16, Math.max(0, job.attempts - 1))
    )
    await prisma.storageDeletion.updateMany({
      where: leaseWhere(job),
      data: {
        // A retry can pick up restored credentials, but only an operator
        // can establish where an object with no reliable target was written.
        ...(error instanceof StorageTargetUnknown
          ? { status: 'blocked' }
          : { status: 'pending', availableAt: new Date(Date.now() + delay) }),
        leaseId: null,
        leaseUntil: null,
        lastError:
          error instanceof StorageTargetUnknown
            ? 'Storage provenance is unknown; verify the original object location before assigning a cleanup target.'
            : error instanceof StorageTargetChangedError
              ? 'Storage target changed; restore matching S3 bucket, region, endpoint and path style to resume cleanup.'
              : error instanceof StillDeleting
                ? 'Storage has not answered earlier deletes; retrying. Check that the storage volume or bucket responds.'
                : 'Storage deletion failed; retrying. Check storage credentials, connectivity and permissions.',
      },
    })
    return false
  } finally {
    clearInterval(heartbeat)
    signal.removeEventListener('abort', stopRenewing)
  }
}
