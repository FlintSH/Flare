import type { DataExport, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'

import { getConfig } from '@/lib/config'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { utc } from '@/lib/database/utc'
import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import { wakeIntervalWorker } from '@/lib/runtime/interval-worker'
import type { StorageProvider } from '@/lib/storage'
import { queueStorageDeletion } from '@/lib/storage/deletion'
import { parseStorageTarget } from '@/lib/storage/targets'
import { untilAborted } from '@/lib/storage/unanswered'

import {
  type ArchiveProgress,
  accountArchive,
  archiveTotals,
  findExportedAccount,
} from './export-archive'
import {
  type ExportStage,
  type ExportStatus,
  type PreparedExport,
  isActiveExport,
} from './export-shared'

const logger = loggers.users

export const EXPORT_WORKER = 'data-exports'
/** A worker that stops renewing its claim for this long is presumed gone. */
export const EXPORT_LEASE_MS = 120_000
/**
 * A run that could not renew its claim stops this long before the claim runs
 * out, so it has stopped writing before another worker can take over.
 */
const LEASE_MARGIN_MS = 15_000
/** How often a running export saves its progress and renews its claim. */
export const EXPORT_PROGRESS_MS = 1_000
/** Runs an export gets, counting ones a stopped process left unfinished. */
export const EXPORT_ATTEMPTS = 3
const RETRY_MS = 30_000
/**
 * A run whose progress has not moved for this long is failed, so a storage
 * read or write that never answers cannot hold a worker for good.
 */
export const EXPORT_STALL_MS = 10 * 60_000

export const FAILED_MESSAGE =
  'The export stopped before it finished. If it keeps failing, ask your administrator to check storage.'

function view(row: DataExport, waiting = false): PreparedExport {
  return {
    id: row.id,
    status: row.status as ExportStatus,
    waiting,
    retrying: row.status === 'queued' && row.attempts > 0,
    stage: row.status === 'running' ? (row.stage as ExportStage | null) : null,
    files: row.files,
    filesDone: row.filesDone,
    bytes: Number(row.bytes),
    bytesDone: Number(row.bytesDone),
    current: row.current ? posix.basename(row.current) : null,
    skipped: row.skipped,
    size: row.size === null ? null : Number(row.size),
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    error: row.error,
  }
}

const expired = (row: Pick<DataExport, 'expiresAt'>, now = new Date()) =>
  row.expiresAt !== null && row.expiresAt <= now

const exportExpiry = (now: Date, hours: number) =>
  new Date(now.getTime() + hours * 3_600_000)

const RELEASED_LEASE = { stage: null, current: null, leaseId: null } as const

/** What the account's export is now, as the export page should show it. */
const current = (row: DataExport | null) =>
  row && !expired(row) ? view(row) : null

/** The account's export, or null when it has none it can still use. */
export async function findPreparedExport(
  userId: string
): Promise<PreparedExport | null> {
  const row = await prisma.dataExport.findUnique({ where: { userId } })
  if (row?.status !== 'queued' || row.attempts > 0) return current(row)
  // Each process prepares one export at a time, oldest first.
  const now = new Date()
  const ahead = await prisma.dataExport.count({
    where: {
      createdAt: { lt: row.createdAt },
      OR: [
        { status: 'running' },
        // Not one paused before a retry: it waits behind this one.
        {
          status: 'queued',
          OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
        },
      ],
    },
  })
  return view(row, ahead > 0)
}

/**
 * The account's export row, locked until the transaction ends. A worker
 * claiming it waits, or skips it, so the path read here is the one written.
 */
async function lockExport(
  tx: Prisma.TransactionClient,
  where: { userId: string } | { id: string }
): Promise<DataExport | null> {
  const [row] =
    'id' in where
      ? await tx.$queryRaw<DataExport[]>`
          SELECT * FROM "DataExport" WHERE id = ${where.id} FOR UPDATE`
      : await tx.$queryRaw<DataExport[]>`
          SELECT * FROM "DataExport" WHERE "userId" = ${where.userId} FOR UPDATE`
  return row ?? null
}

/** Not before the run writing `row`'s ZIP has stopped, when one may be. */
function afterWriter(row: Pick<DataExport, 'status' | 'leaseUntil'>) {
  if (!isActiveExport(row) || !row.leaseUntil) return undefined
  return new Date(
    Math.max(row.leaseUntil.getTime(), Date.now()) + LEASE_MARGIN_MS
  )
}

async function queueZipDeletion(
  tx: Prisma.TransactionClient,
  userId: string,
  path: string | null,
  target: unknown,
  availableAt?: Date
) {
  if (path)
    await queueStorageDeletion(
      tx,
      userId,
      path,
      parseStorageTarget(target),
      availableAt
    )
}

/** Removes the export and queues its ZIP for deletion. */
async function discard(tx: Prisma.TransactionClient, row: DataExport) {
  await tx.dataExport.delete({ where: { id: row.id } })
  await queueZipDeletion(
    tx,
    row.userId,
    row.path,
    row.storageTarget,
    afterWriter(row)
  )
}

/**
 * Starts preparing the account's export. `replaces` is the export the page
 * showed, or null for none: a finished or failed export is replaced only
 * when it is that one, so a page left open elsewhere never replaces a ZIP
 * its owner hasn't seen. An export being prepared, or one the page didn't
 * know about, is returned as it is, with `started` false.
 */
export async function startExport(
  userId: string,
  replaces: string | null
): Promise<{ export: PreparedExport; started: boolean }> {
  const result = await prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const existing = await lockExport(tx, { userId })
    if (existing && current(existing)) {
      if (isActiveExport(existing) || existing.id !== replaces)
        return { row: existing, started: false }
    }
    if (existing) await discard(tx, existing)
    // The worker counts the files; this answers at once for any library.
    const row = await tx.dataExport.create({
      data: { userId, snapshotAt: new Date() },
    })
    return { row, started: true }
  })
  if (result.started) wakeIntervalWorker(EXPORT_WORKER)
  return { export: view(result.row), started: result.started }
}

/**
 * Cancels export `id` if it is being prepared, or deletes its ZIP. Returns
 * the account's export afterwards: null, or a newer one `id` doesn't name,
 * which is left alone.
 */
export async function discardExport(
  userId: string,
  id: string | null
): Promise<PreparedExport | null> {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const row = await lockExport(tx, { userId })
    if (!row) return null
    if (row.id !== id) return current(row)
    await discard(tx, row)
    return null
  })
}

/** The account's finished export `id`, for its download, or a 404. */
export async function readyExport(userId: string, id: string | null) {
  const row = await prisma.dataExport.findUnique({ where: { userId } })
  if (
    !row ||
    row.id !== id ||
    row.status !== 'ready' ||
    !row.path ||
    !row.expiresAt ||
    expired(row)
  )
    throw new HttpError(404, 'This export is no longer available.')
  return { ...row, path: row.path, expiresAt: row.expiresAt }
}

type Claimed = DataExport & {
  previousPath: string | null
  previousTarget: unknown
}

/**
 * Claims the oldest export waiting for a worker, or one whose worker stopped
 * renewing its claim, for a run writing to `storage`. Every app process may
 * run the worker. The run's ZIP path is recorded with the claim, so a cancel
 * that follows always finds it. A ZIP an abandoned run left is queued for
 * deletion once that run has given up.
 */
export async function claimExport(
  /** null when storage can't be used: the claim is then only to fail a try. */
  storage: Pick<StorageProvider, 'target'> | null
): Promise<DataExport | null> {
  return prisma.$transaction(async (tx) => {
    const now = new Date()
    const leaseId = randomUUID()
    const [row] = await tx.$queryRaw<Claimed[]>`
      WITH next AS (
        SELECT id, path, "storageTarget" FROM "DataExport"
        WHERE (status = 'queued' AND ("leaseUntil" IS NULL OR "leaseUntil" <= ${utc(now)}))
          OR (status = 'running' AND "leaseUntil" <= ${utc(now)})
        ORDER BY "createdAt", id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "DataExport" AS job SET
        status = 'running', stage = NULL,
        attempts = LEAST(job.attempts + 1, ${EXPORT_ATTEMPTS}),
        "filesDone" = 0, "bytesDone" = 0, current = NULL, skipped = 0,
        -- Beside uploads, under a name no account URL can take. Each run
        -- writes its own, so a run that lost its claim can never write into
        -- the ZIP of the run that took over. A recovery claim after the final
        -- attempt ran out leaves path null so runExport marks it failed without
        -- allocating a phantom ZIP or queueing deletions for a file never written.
        path = CASE WHEN ${storage !== null} AND job.attempts < ${EXPORT_ATTEMPTS}
          THEN 'uploads/.exports/' || job.id || '-' || ${leaseId} || '.zip' END,
        "storageTarget" = CASE WHEN ${storage !== null} AND job.attempts < ${EXPORT_ATTEMPTS}
          THEN ${storage ? JSON.stringify(storage.target) : null}::jsonb END,
        "leaseId" = ${leaseId},
        "leaseUntil" = ${utc(new Date(now.getTime() + EXPORT_LEASE_MS))},
        "startedAt" = COALESCE(job."startedAt", ${utc(now)}), "updatedAt" = ${utc(now)}
      FROM next WHERE job.id = next.id
      RETURNING job.*, next.path AS "previousPath",
        next."storageTarget" AS "previousTarget"
    `
    if (!row) return null
    const { previousPath, previousTarget, ...claimed } = row
    // The run that wrote it stopped renewing a full margin before its claim
    // ran out, and the claim has run out.
    await queueZipDeletion(
      tx,
      claimed.userId,
      previousPath,
      previousTarget,
      new Date(now.getTime() + LEASE_MARGIN_MS)
    )
    return claimed
  })
}

const held = (row: DataExport) => ({
  id: row.id,
  status: 'running',
  leaseId: row.leaseId,
})

function progressData(progress: ArchiveProgress) {
  return {
    stage: progress.stage,
    filesDone: progress.filesDone,
    bytesDone: BigInt(progress.bytesDone),
    current: progress.current,
    skipped: progress.skipped,
  }
}

/**
 * Ends a run that failed: queued again after a pause, or failed for good.
 * Its part-written ZIP is queued for deletion; a retry writes a new one.
 */
async function failRun(row: DataExport) {
  const final = row.attempts >= EXPORT_ATTEMPTS
  const now = new Date()
  const lifetimeHours = final
    ? (await getConfig()).settings.general.storage.exportLifetimeHours
    : 0
  await prisma.$transaction(async (tx) => {
    const current = await lockExport(tx, { id: row.id })
    if (!current || current.leaseId !== row.leaseId) return
    await queueZipDeletion(
      tx,
      current.userId,
      current.path,
      current.storageTarget
    )
    await tx.dataExport.update({
      where: { id: row.id },
      data: {
        ...RELEASED_LEASE,
        path: null,
        ...(final
          ? {
              status: 'failed',
              error: FAILED_MESSAGE,
              leaseUntil: null,
              finishedAt: now,
              expiresAt: exportExpiry(now, lifetimeHours),
            }
          : {
              status: 'queued',
              filesDone: 0,
              bytesDone: 0,
              skipped: 0,
              leaseUntil: new Date(now.getTime() + RETRY_MS),
            }),
      },
    })
  })
}

/**
 * Counts a try against the next export due when storage can't be used, so
 * its owner sees it fail after the usual tries instead of waiting for good.
 */
export async function failNextExport(): Promise<void> {
  const claimed = await claimExport(null)
  if (claimed) await failRun(claimed)
}

/** Why a run stopped without failing: nothing should be recorded for it. */
class RunStopped extends Error {}

/**
 * Builds a claimed export's ZIP into `storage`, the storage it was claimed
 * for. From the claim on, it renews the claim every second, saving progress
 * once there is some. The run stops when a renewal finds the export gone,
 * because its owner cancelled it, or when it has not renewed its claim for
 * nearly the length of one, because another worker may then take it over.
 */
export async function runExport(
  row: DataExport,
  storage: StorageProvider,
  { stallMs = EXPORT_STALL_MS }: { stallMs?: number } = {}
): Promise<void> {
  if (row.attempts > EXPORT_ATTEMPTS || !row.path) return failRun(row)
  const path = row.path
  const stop = new AbortController()
  let progress: ArchiveProgress | null = null
  /** Bytes the ZIP has sent to storage, which move while the last parts go. */
  let sent = () => 0
  let renewedAt = Date.now()
  let saving = false
  const save = async () => {
    const asked = Date.now()
    try {
      const { count } = await prisma.dataExport.updateMany({
        where: held(row),
        data: {
          ...(progress && progressData(progress)),
          leaseUntil: new Date(asked + EXPORT_LEASE_MS),
        },
      })
      if (!count) return stop.abort(new RunStopped('The export was cancelled'))
      renewedAt = asked
    } catch {
      // Tried again on the next tick; the claim has minutes left.
    }
  }
  let moved = ''
  let movedAt = Date.now()
  const ticker = setInterval(() => {
    // A stopped run renews nothing: if storage never lets go of it, its
    // claim runs out and the export is taken over.
    if (stop.signal.aborted) return clearInterval(ticker)
    const now = progress
      ? `${progress.stage}:${progress.filesDone}:${progress.bytesDone}:${sent()}`
      : 'preparing'
    if (now !== moved) {
      moved = now
      movedAt = Date.now()
    } else if (Date.now() - movedAt > stallMs)
      return stop.abort(new Error('The export stopped making progress'))
    if (Date.now() - renewedAt > EXPORT_LEASE_MS - LEASE_MARGIN_MS) {
      logger.warn('Stopping a data export that could not renew its claim', {
        exportId: row.id,
      })
      return stop.abort(new RunStopped('The export’s claim ran out'))
    }
    // A slow database gets one save at a time, not a queue of them.
    if (saving) return
    saving = true
    void save().finally(() => {
      saving = false
    })
  }, EXPORT_PROGRESS_MS)
  ticker.unref()

  const race = <T>(work: Promise<T>) => untilAborted(work, stop.signal)
  try {
    const account = await race(findExportedAccount(row.userId))
    // The account was deleted, and the export with it.
    if (!account) return
    // Counting a large library can take a while; the claim is renewed meanwhile.
    const totals = await race(archiveTotals(row.userId, row.snapshotAt))
    const counted = await race(
      prisma.dataExport.updateMany({
        where: held(row),
        data: {
          stage: 'files',
          files: totals.files,
          bytes: BigInt(totals.bytes),
        },
      })
    )
    if (!counted.count) return

    const built = await accountArchive(account, {
      storage,
      snapshotAt: row.snapshotAt,
      signal: stop.signal,
    })
    progress = built.progress
    sent = () => built.archive.pointer()
    const { size } = await storage.uploadStream(
      built.archive,
      path,
      'application/zip',
      stop.signal,
      // ZIP headers and the account's metadata add a little to the files.
      totals.bytes * 1.05 + 64 * 1024 * 1024
    )
    stop.signal.throwIfAborted()
    if (!built.complete())
      throw new Error('The ZIP ended before it was complete')
    clearInterval(ticker)

    const { exportLifetimeHours } = (await getConfig()).settings.general.storage
    const now = new Date()
    const { count } = await prisma.dataExport.updateMany({
      where: held(row),
      data: {
        ...progressData(built.progress),
        ...RELEASED_LEASE,
        status: 'ready',
        size: BigInt(size),
        error: null,
        leaseUntil: null,
        finishedAt: now,
        expiresAt: exportExpiry(now, exportLifetimeHours),
      },
    })
    // Otherwise it was cancelled or taken over as it finished, which queued
    // the ZIP's deletion.
    if (count)
      logger.info('Data export ready', {
        exportId: row.id,
        files: built.progress.filesDone,
        skipped: built.progress.skipped,
      })
  } catch (error) {
    // Whoever cancelled it or took it over queued its ZIP for deletion.
    if (stop.signal.reason instanceof RunStopped) return
    // Stops reading storage for an archive nothing will take any more.
    stop.abort()
    logger.error('Data export failed', error as Error, { exportId: row.id })
    // A save whose answer was lost left it ready, which this leaves alone.
    await failRun(row)
  } finally {
    clearInterval(ticker)
  }
}

/** Removes exports past their lifetime and queues their ZIPs for deletion. */
export async function expireExports(limit = 50): Promise<number> {
  const now = new Date()
  const due = await prisma.dataExport.findMany({
    where: { expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true, userId: true },
    take: limit,
  })
  let removed = 0
  for (const { id, userId } of due)
    removed += await prisma.$transaction(async (tx) => {
      await lockUserRow(tx, userId)
      const current = await lockExport(tx, { id })
      if (!current || !expired(current, now)) return 0
      await discard(tx, current)
      return 1
    })
  return removed
}

/** For the download route: how long a signed URL may last. */
export function signedLifetimeSeconds(expiresAt: Date, now = Date.now()) {
  const remaining = Math.floor((expiresAt.getTime() - now) / 1000)
  if (Number.isNaN(remaining)) return 1
  return Math.max(1, Math.min(21_600, remaining))
}
