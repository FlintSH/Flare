import { Prisma } from '@prisma/client'
import { createHmac, randomBytes } from 'node:crypto'
import { hostname } from 'node:os'

import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

/** One row per process: several can share a database. */
const WORKER = `${hostname()}:${process.pid}`

export type IndexingStage = 'looking' | 'finding' | 'reading'

/** How often a working process confirms its row is still current. */
const HEARTBEAT_MS = 10_000
/**
 * A row not confirmed for this long is from a process that stopped
 * mid-file, by a crash, a restart or an update, and is left out.
 */
const STALE_MS = 30_000

let heartbeat: ReturnType<typeof setInterval> | null = null

function quietly(error: unknown) {
  loggers.visualSearch.debug('Could not record indexing activity', {
    error: error instanceof Error ? error.message : String(error),
  })
}

/**
 * Records how many lines reading found in a file, when this process's row
 * is still about that file. Late news from a file the worker has moved on
 * from, or a row Pause cleared, is dropped.
 */
export async function showProgress(fileId: string, lines: number) {
  try {
    await prisma.searchIndexActivity.updateMany({
      where: { worker: WORKER, fileId },
      data: { stage: 'reading', lines },
    })
  } catch (error) {
    quietly(error)
  }
}

/**
 * Records what this process's search indexing worker is doing, for the live
 * view in Settings, or clears it with null. While a file is being worked on,
 * the row is confirmed every 10 seconds, so a process that stops leaves no
 * file on screen for long. Best effort: indexing never waits on or fails
 * over it.
 */
export async function showActivity(
  activity: {
    fileId: string
    stage: IndexingStage
    lines?: number
    startedAt: Date
  } | null
) {
  if (activity && !heartbeat) {
    // Only touches a row that is there, so it can't bring back a cleared one.
    heartbeat = setInterval(() => {
      prisma.searchIndexActivity
        .updateMany({
          where: { worker: WORKER },
          data: { updatedAt: new Date() },
        })
        .catch(quietly)
    }, HEARTBEAT_MS)
    heartbeat.unref?.()
  } else if (!activity && heartbeat) {
    clearInterval(heartbeat)
    heartbeat = null
  }
  try {
    if (!activity) {
      // Also rows that processes which stopped mid-file left a day ago.
      await prisma.searchIndexActivity.deleteMany({
        where: {
          OR: [
            { worker: WORKER },
            { updatedAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
          ],
        },
      })
      return
    }
    const data = { ...activity, lines: activity.lines ?? null }
    await prisma.searchIndexActivity.upsert({
      where: { worker: WORKER },
      create: { worker: WORKER, ...data },
      update: data,
    })
  } catch (error) {
    quietly(error)
  }
}

/** Finished files listed, newest first. */
const RECENT = 5
/** Throughput is counted in spans of this many seconds... */
const SPAN_SECONDS = 10
/** ...this many of them, the latest last. */
const SPANS = 24
/** The pace is measured over this much of the latest work. */
const PACE_MS = 3 * 60_000
/** The pace is given once the files it is measured over span this long. */
const MIN_PACE_MS = 10_000
/**
 * Files that left the queue done or given up on, for the pace: not one
 * waiting, nor one to be tried again, Pause or not.
 */
const LEFT_QUEUE = Prisma.sql`"searchIndexPendingAt" IS NULL AND NOT EXISTS (
  SELECT 1 FROM "SearchIndexFailure" s
  WHERE s."fileId" = "File".id AND s."gaveUpAt" IS NULL
)`
/** Finished files are listed for this long. */
const RECENT_MS = 10 * 60_000

const KEY = randomBytes(32)
/** A key for a file that lets a list keep its rows apart but names no file. */
function opaque(id: string) {
  return createHmac('sha256', KEY).update(id).digest('base64url').slice(0, 16)
}

/** What the viewer may see of other accounts' files, as `SearchIndexViewer`. */
export interface LiveViewer {
  accounts: boolean
  files: boolean
}

export interface LiveFile {
  /**
   * The file's ID for viewers who may see other accounts' files; otherwise
   * a key that stays the same while this process runs but names no file.
   */
  id: string
  /** Null unless the viewer may see other accounts' files. */
  name: string | null
  kind: 'image' | 'video' | 'other'
  /** Null unless the viewer may see accounts. */
  account: { id: string; name: string | null; email: string | null } | null
}

export interface LiveWork extends LiveFile {
  stage: IndexingStage
  /** Lines of text found, while reading them. */
  lines: number | null
  startedAt: string
}

export interface LiveResult extends LiveFile {
  at: string
  outcome: 'indexed' | 'retrying' | 'paused' | 'failed'
  /** Frames visual search took from it, when it has vectors. */
  frames: number | null
  /** Lines of text, when the current OCR model read it. Never the text. */
  lines: number | null
}

export interface SearchIndexLive {
  /** Files waiting, or being indexed now. */
  queued: number
  /** Files finished in each of the last 24 spans of 10 seconds, oldest first. */
  throughput: number[]
  /**
   * Files a minute, from the time between the first and last of the files
   * finished in the last three minutes. Null until two have finished.
   */
  perMinute: number | null
  /** What each worker is on now. */
  now: LiveWork[]
  /** The latest finished files, newest first. */
  recent: LiveResult[]
}

function kind(mimeType: string): LiveFile['kind'] {
  if (mimeType.startsWith('image/')) return 'image'
  if (mimeType.startsWith('video/')) return 'video'
  return 'other'
}

/** A time as the timestamp columns hold it, in UTC. */
function utc(time: Date) {
  return Prisma.sql`(${time}::timestamptz AT TIME ZONE 'UTC')`
}

/**
 * What search indexing is doing right now, cheap enough to ask for every
 * second: each worker's current file and stage, the files it just
 * finished, and its pace. Only names, kinds and owners: never what a file
 * shows or says.
 */
export async function searchIndexLive(
  viewer: LiveViewer,
  options: { ocrModel: string; visualModel: string }
): Promise<SearchIndexLive> {
  const now = new Date()
  const [queued, activity, recent, spans, [pace]] = await Promise.all([
    prisma.file.count({ where: { searchIndexPendingAt: { not: null } } }),
    prisma.searchIndexActivity.findMany({
      where: { updatedAt: { gt: new Date(now.getTime() - STALE_MS) } },
      orderBy: { startedAt: 'asc' },
    }),
    prisma.$queryRaw<
      {
        id: string
        name: string
        mimeType: string
        userId: string
        at: Date
        frames: number | null
        ocrModel: string | null
        lines: number | null
        gaveUpAt: Date | null
        hasFailure: boolean
        queued: boolean
      }[]
    >(Prisma.sql`
      SELECT f.id, f.name, f."mimeType", f."userId", f."searchIndexedAt" AS at,
        v.frames, f."ocrModel",
        CASE WHEN coalesce(f."ocrText", '') = '' THEN 0
          ELSE length(f."ocrText") - length(replace(f."ocrText", E'\\n', '')) + 1
        END AS lines,
        s."gaveUpAt", s."fileId" IS NOT NULL AS "hasFailure",
        f."searchIndexPendingAt" IS NOT NULL AS queued
      FROM "File" f
      LEFT JOIN "FileVisualIndex" v
        ON v."fileId" = f.id AND v.model = ${options.visualModel}
      LEFT JOIN "SearchIndexFailure" s ON s."fileId" = f.id
      WHERE f."searchIndexedAt" > ${utc(new Date(now.getTime() - RECENT_MS))}
      ORDER BY f."searchIndexedAt" DESC, f.id DESC
      LIMIT ${RECENT}
    `),
    prisma.$queryRaw<{ span: number; files: bigint }[]>(Prisma.sql`
      SELECT floor(
          extract(epoch FROM (${utc(now)} - "searchIndexedAt")) / ${SPAN_SECONDS}
        )::int AS span,
        count(*) AS files
      FROM "File"
      WHERE "searchIndexedAt" > ${utc(new Date(now.getTime() - SPANS * SPAN_SECONDS * 1000))}
        AND ${LEFT_QUEUE}
      GROUP BY 1
    `),
    prisma.$queryRaw<
      { files: bigint; first: Date | null; last: Date | null }[]
    >(
      Prisma.sql`
        SELECT count(*) AS files, min("searchIndexedAt") AS first,
          max("searchIndexedAt") AS last
        FROM "File"
        WHERE "searchIndexedAt" > ${utc(new Date(now.getTime() - PACE_MS))}
          AND ${LEFT_QUEUE}
      `
    ),
  ])

  const working = activity.length
    ? await prisma.file.findMany({
        where: { id: { in: activity.map(({ fileId }) => fileId) } },
        select: { id: true, name: true, mimeType: true, userId: true },
      })
    : []
  const accountIds = [
    ...new Set([...working, ...recent].map(({ userId }) => userId)),
  ]
  const accounts =
    viewer.accounts && accountIds.length
      ? await prisma.user.findMany({
          where: { id: { in: accountIds } },
          select: { id: true, name: true, email: true },
        })
      : []
  const describe = (file: {
    id: string
    name: string
    mimeType: string
    userId: string
  }): LiveFile => ({
    id: viewer.files ? file.id : opaque(file.id),
    name: viewer.files ? file.name : null,
    kind: kind(file.mimeType),
    account: viewer.accounts
      ? (accounts.find(({ id }) => id === file.userId) ?? null)
      : null,
  })

  const throughput = Array.from({ length: SPANS }, () => 0)
  for (const { span, files } of spans)
    if (span >= 0 && span < SPANS) throughput[SPANS - 1 - span] = Number(files)
  // Between the first and last finish lie files - 1 gaps.
  const paced = Number(pace?.files ?? 0)
  const elapsed =
    pace?.first && pace.last ? pace.last.getTime() - pace.first.getTime() : 0
  // Two files a moment apart say nothing about the pace yet.
  const perMinute =
    paced >= 2 && elapsed >= MIN_PACE_MS
      ? ((paced - 1) * 60_000) / elapsed
      : null

  return {
    queued,
    throughput,
    perMinute,
    now: activity.flatMap((row) => {
      const file = working.find(({ id }) => id === row.fileId)
      return file
        ? [
            {
              ...describe(file),
              stage: row.stage as IndexingStage,
              lines: row.lines,
              startedAt: row.startedAt.toISOString(),
            },
          ]
        : []
    }),
    recent: recent.map((file) => {
      const current = file.ocrModel === options.ocrModel
      return {
        ...describe(file),
        at: file.at.toISOString(),
        outcome: !file.hasFailure
          ? 'indexed'
          : file.gaveUpAt
            ? 'failed'
            : file.queued
              ? 'retrying'
              : 'paused',
        frames: file.frames,
        lines: current ? Number(file.lines) : null,
      }
    }),
  }
}
