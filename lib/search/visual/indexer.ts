import { Prisma } from '@prisma/client'

import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'
import { ocrQueue } from '@/lib/ocr'
import { startIntervalWorker } from '@/lib/runtime/interval-worker'

import { embedFrames } from './embedder'
import { framesFor, visuallyIndexable } from './frames'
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

type Claimed = {
  id: string
  path: string
  mimeType: string
  userId: string
  ocrConfidence: number | null
  uploadedAt: Date
}

/**
 * Claims the next files waiting, newest upload first, so recent files are
 * searchable soonest. Row locks keep replicas from claiming the same file.
 */
async function claim(limit: number): Promise<Claimed[]> {
  const claimed = await prisma.$queryRaw<Claimed[]>(Prisma.sql`
    UPDATE "File" SET "searchIndexPendingAt" = ${new Date(Date.now() + LEASE_MS)}
    WHERE id IN (
      SELECT id FROM "File"
      WHERE "searchIndexPendingAt" <= ${new Date()}
      ORDER BY "uploadedAt" DESC, id DESC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, path, "mimeType", "userId", "ocrConfidence", "uploadedAt"
  `)
  // RETURNING keeps no order of its own.
  return claimed.sort(
    (a, b) =>
      b.uploadedAt.getTime() - a.uploadedAt.getTime() || (a.id < b.id ? 1 : -1)
  )
}

async function indexVisually(file: Claimed) {
  let frames: Buffer[] = []
  try {
    frames = await framesFor(file)
  } catch (error) {
    // Unreadable or missing bytes, or no ffmpeg: recorded as nothing to read.
    logger.debug('Visual search could not read a file', {
      fileId: file.id,
      error: error instanceof Error ? error.message : String(error),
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
}

/**
 * Reads an image's text through the OCR queue, which joins recognition
 * already running for the file, as after an upload. Throws when the queue
 * turns the request away, so the file waits for another run. Recognition
 * that ran and failed isn't retried here: the image may never be readable,
 * and indexing existing files queues it again.
 */
async function readText(file: Claimed) {
  const outcome = await ocrQueue.request(
    { filePath: file.path, fileId: file.id },
    { waitMs: OCR_WAIT_MS }
  )
  // Pending work finishes in the background and records its own result.
  if (outcome.status === 'done' || outcome.status === 'pending') {
    if (outcome.status === 'done' && !outcome.result.success)
      logger.debug('OCR could not read an image', {
        fileId: file.id,
        error: outcome.result.error,
      })
    return
  }
  throw new Error(`OCR did not start (${outcome.status})`)
}

/** Whether the file is still waiting: Stop clears what a run has claimed. */
async function stillQueued(id: string) {
  return (
    (await prisma.file.count({
      where: { id, searchIndexPendingAt: { not: null } },
    })) > 0
  )
}

async function release(id: string, retry: boolean) {
  await prisma.file.updateMany({
    where: { id },
    data: {
      searchIndexPendingAt: retry ? new Date(Date.now() + LEASE_MS) : null,
    },
  })
}

/** What a run may do, from the settings and whether the model is ready. */
async function runnable() {
  const config = await getConfig()
  const visual = config.settings.general.visualSearch.enabled
  const ocr = config.settings.general.ocr.enabled
  if (!visual) return { visual: false, ocr }
  const model = await modelState()
  if (model.status === 'ready') return { visual: true, ocr }
  if (model.status !== 'downloading' && downloadMayStart())
    void ensureModel().catch(() => {})
  // Waits for the model rather than leaving files without vectors.
  return null
}

/** One run: claims a batch and indexes it. Returns how many were claimed. */
export async function indexPendingFiles(): Promise<number> {
  const can = await runnable()
  if (!can || (!can.visual && !can.ocr)) return 0
  const files = await claim(BATCH)
  for (const file of files) {
    if (!(await stillQueued(file.id))) continue
    let retry = false
    try {
      if (can.visual && visuallyIndexable(file.mimeType))
        await indexVisually(file)
      if (
        can.ocr &&
        file.mimeType.startsWith('image/') &&
        file.ocrConfidence === null
      )
        await readText(file)
    } catch (error) {
      retry = true
      logger.warn('Search indexing failed for a file; it will be retried', {
        fileId: file.id,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    try {
      await release(file.id, retry)
    } catch {
      // The claim runs out and the file is taken again.
    }
  }
  return files.length
}

/** Polls for waiting files; continues a backlog without pausing between batches. */
export function startSearchIndexWorker() {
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

/** Image and video files visual search reads: not SVG. */
const VISUAL_FILES = Prisma.sql`(
  (f."mimeType" LIKE 'image/%' AND f."mimeType" <> 'image/svg+xml')
  OR f."mimeType" LIKE 'video/%'
)`

/** Images whose text hasn't been read, or couldn't be. */
const UNREAD_IMAGES = Prisma.sql`(
  f."mimeType" LIKE 'image/%' AND f."ocrConfidence" IS NULL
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
 */
export async function queueExistingFiles(): Promise<number> {
  const config = await getConfig()
  const parts: Prisma.Sql[] = []
  if (config.settings.general.visualSearch.enabled)
    parts.push(Prisma.sql`(${VISUAL_FILES} AND ${WITHOUT_VECTORS})`)
  if (config.settings.general.ocr.enabled) parts.push(UNREAD_IMAGES)
  if (!parts.length) return 0
  return prisma.$executeRaw(Prisma.sql`
    UPDATE "File" f SET "searchIndexPendingAt" = ${new Date()}
    WHERE f."searchIndexPendingAt" IS NULL
      AND (${Prisma.join(parts, ' OR ')})
  `)
}

/** Takes every file off the queue. Files being indexed right now finish. */
export async function clearQueue(): Promise<number> {
  return prisma.file
    .updateMany({
      where: { searchIndexPendingAt: { not: null } },
      data: { searchIndexPendingAt: null },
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
    /** Image files. */
    files: number
    /** Those whose text has been read. */
    read: number
  }
  /** Files waiting, or being indexed now. */
  queued: number
}

/**
 * What Settings shows about indexing. A few counts over the files table.
 * With visual search on and no model yet, starts its download rather than
 * leave it to the worker's next poll.
 */
export async function searchIndexStatus(): Promise<SearchIndexStatus> {
  const config = await getConfig()
  if (config.settings.general.visualSearch.enabled) await runnable()
  const [counts] = await prisma.$queryRaw<
    {
      visual: bigint
      indexed: bigint
      unreadable: bigint
      images: bigint
      read: bigint
      queued: bigint
    }[]
  >(Prisma.sql`
    SELECT
      count(*) FILTER (WHERE ${VISUAL_FILES}) AS visual,
      count(v."fileId") FILTER (WHERE v.frames > 0) AS indexed,
      count(v."fileId") FILTER (WHERE v.frames = 0) AS unreadable,
      count(*) FILTER (WHERE f."mimeType" LIKE 'image/%') AS images,
      count(*) FILTER (
        WHERE f."mimeType" LIKE 'image/%' AND f."ocrConfidence" IS NOT NULL
      ) AS read,
      count(*) FILTER (WHERE f."searchIndexPendingAt" IS NOT NULL) AS queued
    FROM "File" f
    LEFT JOIN "FileVisualIndex" v
      ON v."fileId" = f.id AND v.model = ${VISUAL_MODEL.id}
  `)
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
      files: Number(counts.images),
      read: Number(counts.read),
    },
    queued: Number(counts.queued),
  }
}
