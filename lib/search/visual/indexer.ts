import { Prisma } from '@prisma/client'

import { getConfig, readConfig } from '@/lib/config'
import { lockFileRows, lockSettings } from '@/lib/database/locks'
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
import { StorageUnavailable, framesFor, visuallyIndexable } from './frames'
import {
  VISUAL_MODEL,
  VISUAL_MODEL_BYTES,
  downloadMayStart,
  ensureModel,
  modelState,
} from './model'
import { quantize } from './vectors'

const logger = loggers.visualSearch

/** Files one worker run claims. */
const BATCH = 16
/**
 * How long a claim lasts. A worker that stops mid-batch, as in a restart,
 * leaves its files to be claimed again after this.
 */
const LEASE_MS = 15 * 60 * 1000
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
async function claim(limit: number, lease: Date): Promise<Claimed[]> {
  const claimed = await prisma.$queryRaw<Claimed[]>(Prisma.sql`
    UPDATE "File" SET "searchIndexPendingAt" = ${utc(lease)}
    WHERE id IN (
      SELECT id FROM "File"
      WHERE "searchIndexPendingAt" <= ${utc(new Date())}
      ORDER BY "uploadedAt" DESC, id DESC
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
    if (error instanceof StorageUnavailable) throw error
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
 * Reads an image's text through the OCR queue, which joins recognition
 * already running for the file, as after an upload. While reading is still
 * queued or running, the worker keeps waiting and keeps its claims, so no
 * other process starts the same reading; `keep` renews them and answers
 * whether this run still holds the file. Answers 'later' when it no longer
 * does, or after `OCR_WAITS` waits, and when every place in the queue is
 * taken or the image failed moments ago. Throws when reading failed for a
 * reason that may pass, such as storage being away, so the file is tried
 * again; answers why when the image can't be read at all. Text an older model read stays either way.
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
 * or no longer asked for, as after Pause or turning OCR off.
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
    /** Reading its text failed in this run. */
    failed: boolean
    /** Its text wasn't read this run, so a request still standing waits. */
    askable: boolean
    /** Its picture wasn't looked at, though visual search could look. */
    pictureLeft: boolean
    /**
     * Nothing was done for it this run, as when a switch went off or its
     * request was dropped: it leaves the queue without counting as indexed,
     * and its failure, if any, stays.
     */
    idle: boolean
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
  await prisma.$transaction(
    async (tx) => {
      // The settings lock comes before the file's row, as when switched-off
      // work is dropped, so the two never wait on each other. Held only for
      // this short transaction, and only for an image whose picture is left.
      const askVisual = text.pictureLeft && !next
      if (askVisual) await lockSettings(tx)
      const { count } = await tx.file.updateMany({
        where: { id: file.id, searchIndexPendingAt: held },
        data: {
          searchIndexPendingAt: next,
          // A file waiting for a model isn't finished with, and a lapse that
          // did nothing isn't indexed; one whose other part failed meanwhile
          // shows under Just finished as to be tried again.
          ...((outcome.ok !== 'later' || outcome.error) &&
            !text.idle && {
              searchIndexedAt: new Date(),
            }),
          // Done asking for its text once this run read it or gave up on
          // it. Dropping a request is left to whatever dropped it, so one
          // made since stands.
          ...((text.done ||
            (text.failed && outcome.ok === false && !retry)) && {
            ocrQueued: false,
          }),
        },
      })
      if (!count) {
        // Pause took it off the queue while this run read it: what this run
        // found stands, without queueing it again. Only while it is still
        // off the queue, and only over records older than this run: after
        // Index existing files, another run's word is newer.
        if (outcome.ok === 'later' || text.idle) return
        const { count: off } = await tx.file.updateMany({
          where: {
            id: file.id,
            searchIndexPendingAt: null,
            // Nor finished by a newer run, which leaves no record to compare.
            OR: [
              { searchIndexedAt: null },
              { searchIndexedAt: { lt: startedAt } },
            ],
          },
          data: { searchIndexedAt: new Date() },
        })
        if (!off) return
        if (outcome.ok === true)
          await tx.searchIndexFailure.deleteMany({
            where: { fileId: file.id, updatedAt: { lt: startedAt } },
          })
        else if (outcome.ok === false) {
          const existing = await tx.searchIndexFailure.findUnique({
            where: { fileId: file.id },
            select: { updatedAt: true },
          })
          if (!existing || existing.updatedAt < startedAt) {
            const record = {
              userId: file.userId,
              attempts,
              error: outcome.error,
              gaveUpAt: retry ? null : new Date(),
            }
            await tx.searchIndexFailure.upsert({
              where: { fileId: file.id },
              create: { fileId: file.id, ...record },
              update: record,
            })
          }
        }
        return
      }
      // Its text is asked for and wasn't read, as when Index existing files
      // asked while this run held it: it waits for the next run.
      if (text.askable && !next)
        await tx.file.updateMany({
          where: { id: file.id, ocrQueued: true, searchIndexPendingAt: null },
          data: { searchIndexPendingAt: new Date() },
        })
      // The same for its picture, when visual search is on now. Read under
      // the settings lock, so Index existing files after turning it on comes
      // after this release, or this release sees it on.
      if (askVisual) {
        if ((await readConfig(tx)).settings.general.visualSearch.enabled)
          await tx.file.updateMany({
            where: { id: file.id, searchIndexPendingAt: null },
            data: { searchIndexPendingAt: new Date() },
          })
      }
      if (outcome.ok === 'later') {
        // Not counted as a try, which the waiting part would use up, but
        // listed, so a failure behind a missing model isn't hidden. An earlier
        // failure stays until the whole file is done: the record doesn't say
        // which part failed.
        if (outcome.error) {
          const record = {
            userId: file.userId,
            attempts: file.attempts ?? 0,
            error: outcome.error,
            gaveUpAt: null,
          }
          await tx.searchIndexFailure.upsert({
            where: { fileId: file.id },
            create: { fileId: file.id, ...record },
            update: record,
          })
        }
        return
      }
      if (outcome.ok) {
        // Everything that is on worked, so nothing tries the failed part
        // again: with OCR off, a failure reading text goes too.
        if (file.attempts !== null && !text.idle)
          await tx.searchIndexFailure.deleteMany({ where: { fileId: file.id } })
        return
      }
      const record = {
        userId: file.userId,
        attempts,
        error: outcome.error,
        gaveUpAt: retry ? null : new Date(),
      }
      await tx.searchIndexFailure.upsert({
        where: { fileId: file.id },
        create: { fileId: file.id, ...record },
        update: record,
      })
    },
    // It may wait on the settings lock while switched-off work is dropped.
    { maxWait: 10_000, timeout: 60_000 }
  )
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
  const config = await getConfig()
  const visual = config.settings.general.visualSearch.enabled
  const ocr = config.settings.general.ocr.enabled
  return {
    visual,
    visualReady:
      visual && (await modelReady(modelState, downloadMayStart, ensureModel)),
    ocr,
    ocrReady:
      ocr &&
      (await modelReady(ocrModelState, ocrDownloadMayStart, ensureOcrModel)),
  }
}

export { textReadable }

/** One run: claims a batch and indexes it. Returns how many were claimed. */
export async function indexPendingFiles(): Promise<number> {
  const can = await runnable()
  if (!can.ocr || !can.visual) {
    // A switch turned on since it was read: the next poll, within 15
    // seconds, starts with it, rather than this one claiming files for work
    // it would skip.
    const on = await dropSwitchedOff()
    if ((on.ocr && !can.ocr) || (on.visual && !can.visual)) return 0
  }
  // Without a model there's nothing to do yet; queued files keep waiting.
  if (!can.visualReady && !can.ocrReady) return 0
  const held = leaseUntil()
  const files = await claim(BATCH, held)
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
  ran: Awaited<ReturnType<typeof runnable>>
) {
  let held = claimed
  let can = ran
  for (const [index, file] of files.entries()) {
    // A switch changed since the run began, here or in another process.
    // Turned off: its waiting work is dropped now, and this run does no more
    // of it. Turned on: the rest of the batch goes back to the queue for a
    // run that does that work. Read for each file, which takes far longer.
    const { ocr, visualSearch } = (await getConfig()).settings.general
    if (ocr.enabled !== can.ocr || visualSearch.enabled !== can.visual) {
      const on = await dropSwitchedOff()
      if ((on.ocr && !can.ocr) || (on.visual && !can.visual)) {
        await handBack(
          files.slice(index).map(({ id }) => id),
          held
        )
        return
      }
      can = {
        ocr: can.ocr && on.ocr,
        ocrReady: can.ocrReady && on.ocr,
        visual: can.visual && on.visual,
        visualReady: can.visualReady && on.visual,
      }
    }
    const lease = leaseUntil()
    const owned = await renew(
      files.slice(index).map(({ id }) => id),
      held,
      lease
    )
    held = lease
    if (!owned.has(file.id)) continue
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
    // Bytes the text reader found unreadable aren't tried again.
    const pictureLeft =
      !visual &&
      !(failed && !failed.retry) &&
      visuallyIndexable(file.mimeType) &&
      !file.indexed
    try {
      await release(
        file,
        held,
        outcome,
        {
          done: textDone,
          failed: textFailed,
          idle: !visual && (!text || dropped),
          // Its text wasn't read: a request standing when it's let go, made
          // since or never dropped, is the next run's.
          askable:
            !textDone &&
            textReadable(file.mimeType) &&
            file.ocrModel !== OCR_MODEL.id,
          pictureLeft,
        },
        startedAt
      )
    } catch {
      // The claim runs out and the file is taken again.
    }
  }
}

/** Puts files this run still holds back in the queue, to be claimed now. */
async function handBack(ids: string[], held: Date) {
  await prisma.file.updateMany({
    where: { id: { in: ids }, searchIndexPendingAt: held },
    data: { searchIndexPendingAt: new Date() },
  })
}

/**
 * Drops the waiting work of a switch that is off, on its own timer, so a
 * batch that takes long, such as one waiting on a slow image, doesn't hold
 * it up.
 */
export async function dropWorkOfSwitchesOff() {
  await dropSwitchedOff()
}

/**
 * Polls for waiting files, continuing a backlog without pausing between
 * batches, and drops the waiting work of a switch that is off.
 */
export function startSearchIndexWorker(): IntervalWorker {
  const switches = startIntervalWorker({
    key: 'search-index-switches',
    everyMs: 15_000,
    firstRunAfterMs: 5_000,
    logger,
    failure: 'Could not drop indexing work for a switch that is off.',
    run: dropWorkOfSwitchesOff,
  })
  const indexing = startIntervalWorker({
    key: 'search-index',
    everyMs: 15_000,
    firstRunAfterMs: 5_000,
    logger,
    failure: 'Search indexing unavailable; retrying on the next poll.',
    run: async (worker) => {
      if ((await indexPendingFiles()) === BATCH) worker.runAgainIn(50)
    },
  })
  return {
    wake: indexing.wake,
    stop() {
      switches.stop()
      indexing.stop()
    },
  }
}

/** Image and video files visual search reads: not SVG. */
const VISUAL_FILES = Prisma.sql`(
  (f."mimeType" LIKE 'image/%' AND f."mimeType" <> 'image/svg+xml')
  OR f."mimeType" LIKE 'video/%'
)`

/** Images OCR reads: not SVG. */
const TEXT_IMAGES = Prisma.sql`(
  f."mimeType" LIKE 'image/%' AND f."mimeType" <> 'image/svg+xml'
)`

/**
 * Images whose text the current model hasn't read: never read, couldn't be,
 * or read by an older model.
 */
const TEXT_NOT_CURRENT = Prisma.sql`(
  ${TEXT_IMAGES} AND f."ocrModel" IS DISTINCT FROM ${OCR_MODEL.id}
)`

// Files with nothing read last time are tried again: ffmpeg may have been
// missing, or storage away.
const WITHOUT_VECTORS = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "FileVisualIndex" v
  WHERE v."fileId" = f.id AND v.model = ${VISUAL_MODEL.id} AND v.frames > 0
)`

/**
 * Queues every existing file that the enabled kinds of search haven't read
 * yet. Files already waiting keep their place. Returns how many were added.
 * `check` is a caller's last refusal, run under the settings lock.
 */
export async function queueExistingFiles(
  check?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<number> {
  return prisma.$transaction(
    async (tx) => {
      // Take the settings lock before touching File rows, matching
      // `dropSwitchedOff` and `release`, so disabling a feature never races
      // with queueing work for it.
      await lockSettings(tx)
      await check?.(tx)
      const config = await readConfig(tx)
      const parts: Prisma.Sql[] = []
      if (config.settings.general.visualSearch.enabled)
        parts.push(Prisma.sql`(${VISUAL_FILES} AND ${WITHOUT_VECTORS})`)
      const text = config.settings.general.ocr.enabled
      if (text) parts.push(TEXT_NOT_CURRENT)
      if (!parts.length) return 0
      const now = utc(new Date())
      // One statement queues the files and asks for their text to be read
      // again, also for files already waiting. It takes the rows in the order
      // of their IDs and changes each once: a second change of a row makes
      // PostgreSQL look at its account again, whose row a deletion holds while
      // it waits for the file.
      const reread = text ? TEXT_NOT_CURRENT : Prisma.sql`false`
      const [{ queued }] = await tx.$queryRaw<{ queued: number }[]>(Prisma.sql`
        WITH due AS (
          SELECT f.id, f."searchIndexPendingAt" IS NULL AS fresh, ${reread} AS reread
          FROM "File" f
          WHERE (f."searchIndexPendingAt" IS NULL AND (${Prisma.join(parts, ' OR ')}))
            OR (${reread} AND NOT f."ocrQueued")
          ORDER BY f.id FOR NO KEY UPDATE
        ), done AS (
          UPDATE "File" f SET
            "searchIndexPendingAt" = COALESCE(f."searchIndexPendingAt", ${now}),
            "ocrQueued" = f."ocrQueued" OR due.reread
          FROM due WHERE f.id = due.id
          RETURNING due.fresh
        )
        SELECT count(*) FILTER (WHERE fresh)::int AS queued FROM done
      `)
      // Files the worker gave up on get a full round of tries again; their
      // reason stays until one works. One transaction, so no run claims a file
      // before its tries are reset.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SearchIndexFailure" s SET attempts = 0, "gaveUpAt" = NULL
        FROM "File" f
        WHERE f.id = s."fileId" AND s."gaveUpAt" IS NOT NULL
          AND f."searchIndexPendingAt" IS NOT NULL
      `)
      return queued
    },
    { maxWait: 10_000, timeout: 60_000 }
  )
}

/**
 * Drops the waiting work of a switch that is off: every request to read text
 * when OCR is off, and files left with nothing to do, which leave the queue
 * as with Pause. Files with a picture to look at while visual search is on
 * keep their place. Under the settings lock, and from the settings read
 * under it, so a switch turned back on meanwhile, and work queued after it,
 * is left alone. Returns which switches are on.
 */
async function dropSwitchedOff() {
  // Most instances keep a switch off: look before taking the lock, which
  // is then taken only when there's something to drop.
  const { ocr, visualSearch } = (await getConfig()).settings.general
  const seen = { ocr: ocr.enabled, visual: visualSearch.enabled }
  if (seen.ocr && seen.visual) return seen
  const [{ any }] = await prisma.$queryRaw<{ any: boolean }[]>(
    Prisma.sql`SELECT EXISTS (SELECT 1 FROM "File" f WHERE ${dropped(seen).where}) AS any`
  )
  if (!any) return seen
  return prisma.$transaction(
    async (tx) => {
      await lockSettings(tx)
      const { ocr, visualSearch } = (await readConfig(tx)).settings.general
      const on = { ocr: ocr.enabled, visual: visualSearch.enabled }
      if (on.ocr && on.visual) return on
      const { asked, picture, where } = dropped(on)
      await lockFileRows(tx, where)
      await tx.$executeRaw(Prisma.sql`
        UPDATE "File" f SET "ocrQueued" = ${asked},
          "searchIndexPendingAt" = CASE WHEN ${asked} OR ${picture}
            THEN f."searchIndexPendingAt" END
        WHERE ${where}
      `)
      return on
    },
    // A large queue takes a while to drop.
    { maxWait: 10_000, timeout: 60_000 }
  )
}

/** What dropping a switched-off kind's work keeps, and the rows it changes. */
function dropped(on: { ocr: boolean; visual: boolean }) {
  const asked = on.ocr ? Prisma.sql`f."ocrQueued"` : Prisma.sql`false`
  const picture = on.visual
    ? Prisma.sql`(${VISUAL_FILES} AND ${WITHOUT_VECTORS})`
    : Prisma.sql`false`
  const where = Prisma.sql`((f."ocrQueued" AND NOT ${asked})
    OR (f."searchIndexPendingAt" IS NOT NULL AND NOT (${asked} OR ${picture})))`
  return { asked, picture, where }
}

/** Takes every file off the queue. Files being indexed right now finish. */
export async function clearQueue(
  check?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<number> {
  return prisma.$transaction(
    async (tx) => {
      await check?.(tx)
      await lockFileRows(tx, Prisma.sql`f."searchIndexPendingAt" IS NOT NULL`)
      const { count } = await tx.file.updateMany({
        where: { searchIndexPendingAt: { not: null } },
        data: { searchIndexPendingAt: null, ocrQueued: false },
      })
      return count
    },
    // A large queue takes a while to clear.
    { maxWait: 10_000, timeout: 60_000 }
  )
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
  /** Not given up on, but taken off the queue by Pause. */
  paused: boolean
}

/** Accounts and failures listed in Settings, at most. */
const LISTED = 10

/**
 * What Settings shows about indexing. A few counts over the files table.
 * With visual search on and no model yet, starts its download rather than
 * leave it to the worker's next poll.
 */
/**
 * What the viewer may see beyond counts: accounts' names and emails, and
 * other accounts' file names. Settings readers see the counts either way.
 */
export interface SearchIndexViewer {
  accounts: boolean
  files: boolean
}

export async function searchIndexStatus(
  viewer: SearchIndexViewer = { accounts: false, files: false }
): Promise<SearchIndexStatus> {
  const config = await getConfig()
  // Starts a missing model's download now, rather than at the worker's next
  // poll.
  await runnable()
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
    SELECT
      count(*) FILTER (WHERE ${VISUAL_FILES}) AS visual,
      count(v."fileId") FILTER (WHERE v.frames > 0) AS indexed,
      count(v."fileId") FILTER (WHERE v.frames = 0) AS unreadable,
      count(*) FILTER (WHERE ${TEXT_IMAGES}) AS images,
      count(*) FILTER (
        WHERE ${TEXT_IMAGES} AND f."ocrModel" = ${OCR_MODEL.id}
      ) AS read,
      count(*) FILTER (
        WHERE ${TEXT_NOT_CURRENT} AND f."ocrConfidence" IS NOT NULL
      ) AS older,
      count(*) FILTER (WHERE f."searchIndexPendingAt" IS NOT NULL) AS queued
    FROM "File" f
    LEFT JOIN "FileVisualIndex" v
      ON v."fileId" = f.id AND v.model = ${VISUAL_MODEL.id}
  `)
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
        SELECT f."userId",
          count(*) FILTER (WHERE f."searchIndexPendingAt" IS NOT NULL) AS waiting,
          count(s."fileId") FILTER (WHERE s."gaveUpAt" IS NOT NULL) AS failed
        FROM "File" f
        LEFT JOIN "SearchIndexFailure" s ON s."fileId" = f.id
        WHERE f."searchIndexPendingAt" IS NOT NULL OR s."gaveUpAt" IS NOT NULL
        GROUP BY f."userId"
      ) w JOIN "User" u ON u.id = w."userId"
      ORDER BY w.waiting DESC, w.failed DESC, u.id
      LIMIT ${LISTED}
    `),
    prisma.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(DISTINCT f."userId") AS count
      FROM "File" f
      LEFT JOIN "SearchIndexFailure" s ON s."fileId" = f.id
      WHERE f."searchIndexPendingAt" IS NOT NULL OR s."gaveUpAt" IS NOT NULL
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
                searchIndexPendingAt: true,
                user: { select: { id: true, name: true, email: true } },
              },
            },
          },
        }),
    prisma.searchIndexFailure.count({ where: { gaveUpAt: { not: null } } }),
  ])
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
      retrying:
        failure.gaveUpAt === null && failure.file.searchIndexPendingAt !== null,
      paused:
        failure.gaveUpAt === null && failure.file.searchIndexPendingAt === null,
    })),
  }
}
