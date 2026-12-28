import { Prisma } from '@prisma/client'

import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { utc } from '@/lib/database/utc'
import { loggers } from '@/lib/logger'
import { ocrQueue } from '@/lib/ocr'
import {
  OCR_MODEL,
  OCR_MODEL_BYTES,
  ensureOcrModel,
  ocrDownloadMayStart,
  ocrModelState,
} from '@/lib/ocr/model'
import { textReadable } from '@/lib/ocr/readable'
import {
  type IntervalWorker,
  startIntervalWorker,
} from '@/lib/runtime/interval-worker'
import { showActivity, showProgress } from '@/lib/search/activity'

import { embedFrames } from './embedder'
import {
  DecoderLost,
  StorageUnavailable,
  framesFor,
  visuallyIndexable,
} from './frames'
import {
  VISUAL_MODEL,
  VISUAL_MODEL_BYTES,
  downloadMayStart,
  ensureModel,
  modelState,
} from './model'
import {
  TEXT_IMAGES,
  TEXT_NOT_CURRENT,
  VISUAL_FILES,
  WITHOUT_VECTORS,
  waitingFor,
} from './queue'
import { quantize } from './vectors'

const logger = loggers.visualSearch

const BATCH = 16
/**
 * How long a claim lasts. A worker that stops mid-batch, as in a restart,
 * leaves its files to be claimed again after this.
 */
const LEASE_MS = 15 * 60 * 1000
/**
 * Claims are renewed once less than this is left of them. One file must take
 * less between two checks: storage, stills, the model and one OCR wait are
 * about 5 minutes together.
 */
const RENEW_MS = 10 * 60 * 1000
/** How long reading one image's text may hold up indexing. */
const OCR_WAIT_MS = 2 * 60 * 1000
/** Waits for one file's reading, renewing the claims between them. */
const OCR_WAITS = 5
/** A file whose reading couldn't start yet is looked at again this soon. */
const SOON_MS = 30_000
/**
 * Failed runs before the worker stops trying a file. Each waits longer
 * (15, 30, 45 and 60 minutes), so an outage of a few hours is ridden out;
 * after that the file waits for Index existing files.
 */
const MAX_ATTEMPTS = 5
/** Failure reasons are cut to this, for Settings. */
const ERROR_LENGTH = 300

type Claimed = {
  id: string
  path: string
  mimeType: string
  userId: string
  /** The model that read its text, if any did. */
  ocrModel: string | null
  /** Its text is asked for: by indexing existing files, or an upload or
   * Extract text that waited for the model. */
  ocrQueued: boolean
  /** Whether it has vectors from the current visual search model. */
  indexed: boolean
  uploadedAt: Date
  /** Failed runs so far, when the file has failed before. */
  attempts: number | null
}

/** A lease's end, a little apart for each run so two runs never share one. */
function leaseUntil() {
  return new Date(Date.now() + LEASE_MS + Math.floor(Math.random() * 1000))
}

/**
 * Claims the next files waiting, newest upload first, so recent files are
 * searchable soonest. Row locks keep replicas from claiming the same file.
 * The claim is the lease's end written on each file: whoever holds that
 * value holds the file, until Stop or another run's claim replaces it.
 */
async function claim(
  limit: number,
  lease: Date,
  waiting: Prisma.Sql
): Promise<Claimed[]> {
  const claimed = await prisma.$queryRaw<Claimed[]>(Prisma.sql`
    UPDATE "File" SET "searchIndexPendingAt" = ${utc(lease)}
    WHERE id IN (
      SELECT f.id FROM "File" f
      WHERE f."searchIndexPendingAt" <= ${utc(new Date())} AND ${waiting}
      ORDER BY f."uploadedAt" DESC, f.id DESC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, path, "mimeType", "userId", "ocrModel", "ocrQueued",
      "uploadedAt",
      EXISTS (
        SELECT 1 FROM "FileVisualIndex" v
        WHERE v."fileId" = "File".id AND v.model = ${VISUAL_MODEL.id}
          AND v.frames > 0
      ) AS indexed,
      (SELECT s.attempts FROM "SearchIndexFailure" s WHERE s."fileId" = "File".id)
        AS attempts
  `)
  // RETURNING keeps no order of its own.
  return claimed.sort(
    (a, b) =>
      b.uploadedAt.getTime() - a.uploadedAt.getTime() ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  )
}

function message(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(
    0,
    ERROR_LENGTH
  )
}

/**
 * Records a file's vectors. Returns why there was nothing to read, when
 * there wasn't; that isn't retried, as the same bytes give the same answer.
 */
async function indexVisually(file: Claimed): Promise<string | null> {
  let frames: Buffer[] = []
  let unreadable: string | null = null
  try {
    frames = await framesFor(file)
    if (!frames.length) unreadable = 'Nothing to read in the file'
  } catch (error) {
    // Storage that's away is tried again, like a model failure.
    if (error instanceof StorageUnavailable || error instanceof DecoderLost)
      throw error
    // Unreadable bytes or no ffmpeg: recorded as nothing to read, with the
    // reason.
    unreadable = message(error)
    logger.debug('Visual search could not read a file', {
      fileId: file.id,
      error: unreadable,
    })
  }
  // Model failures are thrown: the file is tried again on a later run.
  const vectors = frames.length ? await embedFrames(frames) : []
  const data = {
    userId: file.userId,
    model: VISUAL_MODEL.id,
    vectors: new Uint8Array(quantize(vectors)),
    frames: vectors.length,
    createdAt: new Date(),
  }
  await prisma.fileVisualIndex.upsert({
    where: { fileId: file.id },
    create: { fileId: file.id, ...data },
    update: data,
  })
  return unreadable
}

/**
 * Reads an image's text through the OCR queue, which joins a reading already
 * running for the file. `keep` renews this run's claims while it waits and
 * answers whether it still holds the file. Throws when reading failed for a
 * reason that may pass, so the file is tried again.
 */
async function readText(
  file: Claimed,
  keep: () => Promise<boolean>
): Promise<'done' | 'dropped' | { later: number } | { unreadable: string }> {
  // Upload processing or Extract text may have read it since the claim, or
  // the request was dropped.
  const request = await textRequest(file.id)
  if (request !== 'asked') return request
  let outcome: Awaited<ReturnType<typeof ocrQueue.request>> = {
    status: 'pending',
  }
  for (let wait = 0; wait < OCR_WAITS && outcome.status === 'pending'; wait++) {
    if (wait > 0) {
      if (!(await keep())) return { later: LEASE_MS }
      // It may have finished while the claims were renewed, or its request
      // been dropped.
      const now = await textRequest(file.id)
      if (now !== 'asked') return now
    }
    // Later waits only join the reading the first one started, so one that
    // finished while the claims were renewed isn't started again.
    outcome = await ocrQueue.request(
      {
        filePath: file.path,
        fileId: file.id,
        onLines: (lines) => void showProgress(file.id, lines),
        byIndexer: true,
      },
      { waitMs: OCR_WAIT_MS, joinOnly: wait > 0 }
    )
  }
  // It finished between the check and joining: its result is in the file.
  if (outcome.status === 'ended') {
    const now = await textRequest(file.id)
    return now === 'asked' ? { later: SOON_MS } : now
  }
  if (outcome.status === 'pending') return { later: LEASE_MS }
  // Other reading takes every place, or this image just failed: neither is
  // this file's failure, so it waits without using up a try.
  if (outcome.status === 'busy') return { later: SOON_MS }
  if (outcome.status === 'failed-recently')
    return { later: Math.max(outcome.retryAfterMs, SOON_MS) }
  if (outcome.status !== 'done')
    throw new Error(`OCR did not start (${outcome.status})`)
  const { result } = outcome
  if (result.success) return 'done'
  // The model went away after this run checked it: the file waits for it.
  if (result.waiting) return { later: LEASE_MS }
  const error = result.error ?? 'OCR could not read the image'
  if (result.unreadable) return { unreadable: error }
  throw new Error(error)
}

/**
 * Whether the file's text still needs reading: done by the current model,
 * or no longer asked for, as after Pause.
 */
async function textRequest(id: string) {
  const file = await prisma.file.findUnique({
    where: { id },
    select: { ocrModel: true, ocrQueued: true },
  })
  if (file?.ocrModel === OCR_MODEL.id) return 'done'
  return file?.ocrQueued ? 'asked' : 'dropped'
}

/**
 * Renews this run's claim on the files it hasn't finished, so a slow batch
 * never outlasts its lease, and answers which of them it still holds: Stop,
 * or another run's claim after an expired lease, takes a file away.
 */
async function renew(ids: string[], held: Date, lease: Date) {
  if (!ids.length) return new Set<string>()
  const kept = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    UPDATE "File" SET "searchIndexPendingAt" = ${utc(lease)}
    WHERE id IN (${Prisma.join(ids)}) AND "searchIndexPendingAt" = ${utc(held)}
    RETURNING id
  `)
  return new Set(kept.map(({ id }) => id))
}

/** Whether this run still holds the file. */
async function holds(id: string, held: Date) {
  const file = await prisma.file.findFirst({
    where: { id, searchIndexPendingAt: held },
    select: { id: true },
  })
  return file !== null
}

type Outcome =
  | { ok: true }
  /** Visual search waits for its model; the file waits too, without failing. */
  | {
      ok: 'later'
      afterMs?: number
      /** A part that failed meanwhile, shown as one to be tried again. */
      error?: string
    }
  | { ok: false; error: string; retry: boolean }

/**
 * Takes the file off the queue, or puts it back for a later try, and keeps
 * its failure record in step: gone when it worked, counted when it didn't.
 * One transaction, and only while this run still holds the file.
 */
async function release(
  file: Claimed,
  held: Date,
  outcome: Outcome,
  text: {
    /** This run read its text, or found it can't be read. */
    done: boolean
    failed: boolean
    /** Its text wasn't read this run, so a request still standing waits. */
    askable: boolean
  },
  startedAt: Date
) {
  const attempts = (file.attempts ?? 0) + 1
  const retry = outcome.ok === false && outcome.retry && attempts < MAX_ATTEMPTS
  const next =
    outcome.ok === 'later'
      ? new Date(Date.now() + (outcome.afterMs ?? LEASE_MS))
      : retry
        ? new Date(Date.now() + LEASE_MS * attempts)
        : null
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.file.updateMany({
      where: { id: file.id, searchIndexPendingAt: held },
      data: {
        searchIndexPendingAt: next,
        // A file waiting for a model isn't finished with; one whose other
        // part failed meanwhile shows under Just finished as to be tried
        // again.
        ...((outcome.ok !== 'later' || outcome.error) && {
          searchIndexedAt: new Date(),
        }),
        // Done asking for its text once this run read it or gave up on it.
        ...((text.done || (text.failed && outcome.ok === false && !retry)) && {
          ocrQueued: false,
        }),
      },
    })
    // Everything that is on worked, so nothing tries a failed part again.
    // Also when Pause took the file off the queue meanwhile, unless a newer
    // run has recorded a failure since.
    if (outcome.ok === true)
      await tx.searchIndexFailure.deleteMany({
        where: {
          fileId: file.id,
          ...(!count && { updatedAt: { lt: startedAt } }),
        },
      })
    if (!count) return
    // Its text is asked for and wasn't read, as when Index existing files
    // asked while this run held it: it waits for the next run.
    if (text.askable && !next)
      await tx.file.updateMany({
        where: { id: file.id, ocrQueued: true, searchIndexPendingAt: null },
        data: { searchIndexPendingAt: new Date() },
      })
    if (outcome.ok === true || !outcome.error) return
    // A part that failed while another waits is listed, but doesn't use up a
    // try.
    const later = outcome.ok === 'later'
    const record = {
      userId: file.userId,
      attempts: later ? (file.attempts ?? 0) : attempts,
      error: outcome.error,
      gaveUpAt: later || retry ? null : new Date(),
    }
    await tx.searchIndexFailure.upsert({
      where: { fileId: file.id },
      create: { fileId: file.id, ...record },
      update: record,
    })
  })
}

/**
 * Whether a model is ready, starting its download when it's missing and
 * hasn't just failed.
 */
async function modelReady(
  state: () => Promise<{ status: string }>,
  mayStart: () => boolean,
  ensure: () => Promise<void>
) {
  const model = await state()
  if (model.status !== 'ready' && model.status !== 'downloading' && mayStart())
    void ensure().catch(() => {})
  return model.status === 'ready'
}

/**
 * What a run may do, from the settings and whether each model is ready.
 * Starts a missing model's download. Neither kind waits for the other's.
 */
async function runnable() {
  const { general } = (await getConfig()).settings
  const visual = general.visualSearch.enabled
  const ocr = general.ocr.enabled
  return {
    waiting: waitingFor(general),
    visual,
    visualReady:
      visual && (await modelReady(modelState, downloadMayStart, ensureModel)),
    ocr,
    ocrReady:
      ocr &&
      (await modelReady(ocrModelState, ocrDownloadMayStart, ensureOcrModel)),
  }
}

/** One run: claims a batch and indexes it. Returns how many were claimed. */
export async function indexPendingFiles(): Promise<number> {
  const can = await runnable()
  // Without a model there's nothing to do yet; queued files keep waiting.
  if (!can.visualReady && !can.ocrReady) return 0
  const held = leaseUntil()
  const files = await claim(BATCH, held, can.waiting)
  try {
    await indexClaimed(files, held, can)
  } finally {
    if (files.length) await showActivity(null)
  }
  return files.length
}

async function indexClaimed(
  files: Claimed[],
  claimed: Date,
  can: Awaited<ReturnType<typeof runnable>>
) {
  let held = claimed
  for (const [index, file] of files.entries()) {
    // Renewing writes every remaining file's row and its index entries again.
    if (held.getTime() - Date.now() < RENEW_MS) {
      const lease = leaseUntil()
      const owned = await renew(
        files.slice(index).map(({ id }) => id),
        held,
        lease
      )
      held = lease
      if (!owned.has(file.id)) continue
    } else if (!(await holds(file.id, held))) continue
    const visual =
      can.visual && visuallyIndexable(file.mimeType) && !file.indexed
    // Text is read only when asked for: by Index existing files, or for an
    // upload or Extract text whose reading waited for the model. Not for
    // every file that happens to be queued, such as one queued for visual
    // search before the upgrade.
    const text =
      can.ocr &&
      textReadable(file.mimeType) &&
      file.ocrModel !== OCR_MODEL.id &&
      file.ocrQueued
    const startedAt = new Date()
    // Each kind runs whatever happens to the other, and the file stays
    // queued while either has work left.
    let failed: { error: string; retry: boolean } | null = null
    let laterMs: number | null = null
    let textDone = false
    let textFailed = false
    let dropped = false
    const fail = (error: unknown) => {
      const failure = { error: message(error), retry: true }
      logger.warn('Search indexing failed for a file', {
        fileId: file.id,
        attempt: (file.attempts ?? 0) + 1,
        error: failure.error,
        ...(error instanceof Error &&
          error.cause !== undefined && { cause: message(error.cause) }),
      })
      return failure
    }
    if (visual && !can.visualReady) laterMs = LEASE_MS
    else if (visual)
      try {
        await showActivity({ fileId: file.id, stage: 'looking', startedAt })
        const unreadable = await indexVisually(file)
        if (unreadable) failed = { error: unreadable, retry: false }
      } catch (error) {
        failed = fail(error)
      }
    // An image that can't be decoded for one won't be for the other.
    if (text && failed && !failed.retry) textDone = true
    else if (text && !can.ocrReady) laterMs = LEASE_MS
    else if (text)
      try {
        await showActivity({ fileId: file.id, stage: 'finding', startedAt })
        const reading = await readText(file, async () => {
          const lease = leaseUntil()
          const kept = await renew(
            files.slice(index).map(({ id }) => id),
            held,
            lease
          )
          held = lease
          return kept.has(file.id)
        })
        if (reading === 'dropped') dropped = true
        else if (reading === 'done') textDone = true
        else if ('later' in reading) {
          laterMs = Math.min(laterMs ?? reading.later, reading.later)
        } else {
          textDone = true
          failed ??= { error: reading.unreadable, retry: false }
          // Bytes the text reader can't decode, visual search can't either:
          // waiting for its model gains nothing.
          laterMs = null
        }
      } catch (error) {
        // Another process may have read it meanwhile, as after Pause: its
        // text stands, and this failure isn't the file's.
        const request = await textRequest(file.id).catch(() => 'asked')
        if (request === 'done') textDone = true
        else {
          textFailed = true
          failed = fail(error)
        }
      }
    // Pause dropped the request before anything was done for the file.
    if (dropped && !visual) continue
    // Work still waiting keeps the file queued, whatever else happened: the
    // failed part is tried again with it, without using up a try.
    const outcome: Outcome =
      laterMs !== null
        ? {
            ok: 'later',
            afterMs: laterMs,
            ...(failed?.retry && { error: failed.error }),
          }
        : failed
          ? { ok: false, ...failed }
          : { ok: true }
    try {
      await release(
        file,
        held,
        outcome,
        {
          done: textDone,
          failed: textFailed,
          askable:
            !textDone &&
            textReadable(file.mimeType) &&
            file.ocrModel !== OCR_MODEL.id,
        },
        startedAt
      )
    } catch {
      // The claim runs out and the file is taken again.
    }
  }
}

/**
 * Polls for waiting files, continuing a backlog without pausing between
 * batches.
 */
export function startSearchIndexWorker(): IntervalWorker {
  return startIntervalWorker({
    key: 'search-index',
    everyMs: 15_000,
    firstRunAfterMs: 5_000,
    logger,
    failure: 'Search indexing unavailable; retrying on the next poll.',
    run: async (worker) => {
      if ((await indexPendingFiles()) === BATCH) worker.runAgainIn(50)
    },
  })
}

/**
 * Queues every existing file that the enabled kinds of search haven't read
 * yet. Files already waiting keep their place. Returns how many were added.
 */
export async function queueExistingFiles(): Promise<number> {
  const { general } = (await getConfig()).settings
  const parts: Prisma.Sql[] = []
  if (general.visualSearch.enabled)
    parts.push(Prisma.sql`(${VISUAL_FILES} AND ${WITHOUT_VECTORS})`)
  const text = general.ocr.enabled
  if (text) parts.push(TEXT_NOT_CURRENT)
  if (!parts.length) return 0
  return prisma.$transaction(
    async (tx) => {
      const now = utc(new Date())
      // Files the worker gave up on get a full round of tries again; their
      // reason stays until one works. One transaction, so no run claims a file
      // before its tries are reset.
      const queued = await tx.$executeRaw(Prisma.sql`
        UPDATE "File" f SET "searchIndexPendingAt" = ${now}
        WHERE f."searchIndexPendingAt" IS NULL
          AND (${Prisma.join(parts, ' OR ')})
      `)
      if (text) {
        // Asks for text to be read again, also for files already waiting. A file
        // a run held during the step above is queued here, so the request and
        // the queueing land together.
        await tx.$executeRaw(Prisma.sql`
          UPDATE "File" f SET "ocrQueued" = true,
            "searchIndexPendingAt" = COALESCE(f."searchIndexPendingAt", ${now})
          WHERE ${TEXT_NOT_CURRENT} AND NOT f."ocrQueued"
        `)
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SearchIndexFailure" s SET attempts = 0, "gaveUpAt" = NULL
        FROM "File" f
        WHERE f.id = s."fileId" AND s."gaveUpAt" IS NOT NULL
          AND ${waitingFor(general)}
      `)
      return queued
    },
    { maxWait: 10_000, timeout: 60_000 }
  )
}

/** Takes every file off the queue. Files being indexed right now finish. */
export async function clearQueue(): Promise<number> {
  return prisma.file
    .updateMany({
      where: { searchIndexPendingAt: { not: null } },
      data: { searchIndexPendingAt: null, ocrQueued: false },
    })
    .then(({ count }) => count)
}

/** Queues one new upload, when visual search is on. */
export async function queueUpload(file: { id: string; mimeType: string }) {
  if (!visuallyIndexable(file.mimeType)) return
  const config = await getConfig()
  if (!config.settings.general.visualSearch.enabled) return
  await prisma.file.updateMany({
    where: { id: file.id, searchIndexPendingAt: null },
    data: { searchIndexPendingAt: new Date() },
  })
}

export interface SearchIndexStatus {
  visualSearch: {
    enabled: boolean
    model: Awaited<ReturnType<typeof modelState>>
    modelName: string
    modelBytes: number
    /** Image and video files. */
    files: number
    /** Those with vectors from the current model. */
    indexed: number
    /** Those the model had nothing to read in. */
    unreadable: number
  }
  ocr: {
    enabled: boolean
    model: Awaited<ReturnType<typeof ocrModelState>>
    modelName: string
    modelBytes: number
    /** Image files, apart from SVG. */
    files: number
    /** Those whose text the current model has read. */
    read: number
    /**
     * Those with text an older model read, Tesseract before PP-OCRv6. It
     * stays searchable until they are read again.
     */
    older: number
  }
  /** Files waiting, or being indexed now. */
  queued: number
  /** Files the worker stopped trying, or found nothing to read in. */
  failed: number
  /**
   * Accounts with files waiting or failed, most waiting first. Empty unless
   * the viewer may see accounts.
   */
  accounts: SearchIndexAccount[]
  /** All such accounts, of which `accounts` lists the first. */
  accountCount: number
  /**
   * The latest failures, newest first. Empty unless the viewer may see
   * other accounts' files.
   */
  failures: SearchIndexFailureView[]
  /** Failed runs before the worker stops trying a file. */
  maxAttempts: number
}

export interface SearchIndexAccount {
  id: string
  name: string | null
  email: string | null
  waiting: number
  failed: number
}

export interface SearchIndexFailureView {
  fileId: string
  fileName: string
  /** Null unless the viewer may see accounts. */
  account: { id: string; name: string | null; email: string | null } | null
  error: string
  attempts: number
  /** When it last failed. */
  at: string
  /** Whether the worker will try it again on its own. */
  retrying: boolean
  /** Not given up on, but off the queue by Pause or a switch that is off. */
  paused: boolean
}

/** Accounts and failures listed in Settings, at most. */
const LISTED = 10

/**
 * What the viewer may see beyond counts: accounts' names and emails, and
 * other accounts' file names. Settings readers see the counts either way.
 */
export interface SearchIndexViewer {
  accounts: boolean
  files: boolean
}

/**
 * What Settings shows about indexing. A few counts over the files table.
 */
export async function searchIndexStatus(
  viewer: SearchIndexViewer = { accounts: false, files: false }
): Promise<SearchIndexStatus> {
  const config = await getConfig()
  // Starts a missing model's download now, rather than at the worker's next
  // poll.
  const { waiting } = await runnable()
  const [counts] = await prisma.$queryRaw<
    {
      visual: bigint
      indexed: bigint
      unreadable: bigint
      images: bigint
      read: bigint
      older: bigint
      queued: bigint
    }[]
  >(Prisma.sql`
    SELECT * FROM (
      SELECT
        count(*) FILTER (WHERE ${VISUAL_FILES}) AS visual,
        count(*) FILTER (WHERE ${TEXT_IMAGES}) AS images,
        count(*) FILTER (
          WHERE ${TEXT_IMAGES} AND f."ocrModel" = ${OCR_MODEL.id}
        ) AS read,
        count(*) FILTER (
          WHERE ${TEXT_NOT_CURRENT} AND f."ocrConfidence" IS NOT NULL
        ) AS older,
        count(*) FILTER (WHERE ${waiting}) AS queued
      FROM "File" f
    ) files, (
      SELECT
        count(*) FILTER (WHERE frames > 0) AS indexed,
        count(*) FILTER (WHERE frames = 0) AS unreadable
      FROM "FileVisualIndex" WHERE model = ${VISUAL_MODEL.id}
    ) vectors
  `)
  // The files waiting, then the files given up on, each found by its own index.
  // Asked for with an OR across the two tables, PostgreSQL reads every file.
  const unfinished = Prisma.sql`(
    SELECT f."userId", true AS waits FROM "File" f WHERE ${waiting}
    UNION ALL
    SELECT f."userId", false
    FROM "SearchIndexFailure" s JOIN "File" f ON f.id = s."fileId"
    WHERE s."gaveUpAt" IS NOT NULL
  ) unfinished`
  const [accounts, [accountCount], failures, failed] = await Promise.all([
    !viewer.accounts
      ? []
      : prisma.$queryRaw<
          {
            id: string
            name: string | null
            email: string | null
            waiting: bigint
            failed: bigint
          }[]
        >(Prisma.sql`
      SELECT u.id, u.name, u.email, w.waiting, w.failed FROM (
        SELECT "userId",
          count(*) FILTER (WHERE waits) AS waiting,
          count(*) FILTER (WHERE NOT waits) AS failed
        FROM ${unfinished}
        GROUP BY "userId"
      ) w JOIN "User" u ON u.id = w."userId"
      ORDER BY w.waiting DESC, w.failed DESC, u.id
      LIMIT ${LISTED}
    `),
    prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(DISTINCT "userId") AS count FROM ${unfinished}
    `),
    !viewer.files
      ? []
      : prisma.searchIndexFailure.findMany({
          orderBy: { updatedAt: 'desc' },
          take: LISTED,
          select: {
            fileId: true,
            error: true,
            attempts: true,
            gaveUpAt: true,
            updatedAt: true,
            file: {
              select: {
                name: true,
                user: { select: { id: true, name: true, email: true } },
              },
            },
          },
        }),
    prisma.searchIndexFailure.count({ where: { gaveUpAt: { not: null } } }),
  ])
  const listed = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT f.id FROM "File" f
    WHERE f.id = ANY(${failures.map(({ fileId }) => fileId)}) AND ${waiting}
  `)
  const queued = new Set(listed.map(({ id }) => id))
  return {
    visualSearch: {
      enabled: config.settings.general.visualSearch.enabled,
      model: await modelState(),
      modelName: VISUAL_MODEL.name,
      modelBytes: VISUAL_MODEL_BYTES,
      files: Number(counts.visual),
      indexed: Number(counts.indexed),
      unreadable: Number(counts.unreadable),
    },
    ocr: {
      enabled: config.settings.general.ocr.enabled,
      model: await ocrModelState(),
      modelName: OCR_MODEL.name,
      modelBytes: OCR_MODEL_BYTES,
      files: Number(counts.images),
      read: Number(counts.read),
      older: Number(counts.older),
    },
    queued: Number(counts.queued),
    failed,
    accounts: accounts.map((account) => ({
      ...account,
      waiting: Number(account.waiting),
      failed: Number(account.failed),
    })),
    accountCount: Number(accountCount.count),
    maxAttempts: MAX_ATTEMPTS,
    failures: failures.map((failure) => ({
      fileId: failure.fileId,
      fileName: failure.file.name,
      account: viewer.accounts ? failure.file.user : null,
      error: failure.error,
      attempts: failure.attempts,
      at: failure.updatedAt.toISOString(),
      retrying: !failure.gaveUpAt && queued.has(failure.fileId),
      paused: !failure.gaveUpAt && !queued.has(failure.fileId),
    })),
  }
}
