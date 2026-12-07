/**
 * Background hooks (`onFileReady`). Publishing a file queues a run for each
 * plugin with the hook that is on, in the same transaction, as webhooks do.
 * Each Flare process claims runs with a lease (`SKIP LOCKED`), runs them in
 * the background host and retries what might pass later. Delivery is at
 * least once: a run's id stays the same across attempts, for plugins to
 * send as an idempotency key.
 *
 * A run belongs to the source it was queued under. Turning a plugin off, or
 * its hook pausing itself after failing 10 times in a row, holds its runs
 * until an administrator sends or skips them.
 */
import { type PluginRunStatus, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { lockPluginQueue } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { fileUrls } from '@/lib/files/urls'
import { loggers } from '@/lib/logger'
import { mbToBytes } from '@/lib/utils/size'

import { RunCalls } from './calls'
import { scrubSecrets } from './fetch'
import { PluginsBusy, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { BACKGROUND, FAILURE_STREAK } from './limits'
import { type PluginPermission, storedManifest } from './manifest'
import { countFailure, countSuccess, notifyFailing } from './notices'
import type { UploadView } from './results'
import { secretValues, settingsForRun } from './settings'
import { pluginsOn } from './switch'

type Tx = Prisma.TransactionClient

/** Runs that count against the queue's limits. */
export const WAITING: PluginRunStatus[] = ['PENDING', 'RUNNING', 'HELD']

/** What a plugin was granted at install. */
export interface Grant {
  permissions: PluginPermission[]
  /** Hosts `fetch` may send to; none for plugins installed before 1b. */
  network?: string[]
}

/**
 * Queues a run for each plugin with `onFileReady` that is on, inside the
 * transaction that publishes the file. A paused hook's runs are held. Past
 * the queue's limits a run is recorded as skipped instead, so a large
 * archive can't flood the database or crowd out everyone else.
 */
export async function enqueuePluginRuns(
  tx: Tx,
  file: { id: string; name: string; userId: string }
): Promise<void> {
  if (!pluginsOn()) return
  const plugins = await tx.plugin.findMany({
    where: {
      status: 'ON',
      manifest: { path: ['hooks'], array_contains: ['onFileReady'] },
    },
    select: { id: true, sourceHash: true, version: true, pausedAt: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })
  if (!plugins.length) return
  // Exact for each person; the plugin and overall limits may overshoot by
  // what other people publish at the same moment.
  await lockPluginQueue(tx, file.userId)
  const waiting = { status: { in: WAITING } }
  // react-doctor-disable-next-line react-doctor/async-parallel -- one transaction, one query at a time
  const person = await tx.pluginRun.count({
    where: { actorId: file.userId, ...waiting },
  })
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- one transaction, one query at a time
  const total = await tx.pluginRun.count({ where: waiting })
  const perPlugin = await tx.pluginRun.groupBy({
    by: ['pluginId'],
    where: { pluginId: { in: plugins.map((plugin) => plugin.id) }, ...waiting },
    _count: { _all: true },
  })
  const counts = new Map(
    perPlugin.map((row) => [row.pluginId, row._count._all])
  )
  const { pending } = BACKGROUND
  let added = 0
  const now = new Date()
  await tx.pluginRun.createMany({
    data: plugins.map((plugin): Prisma.PluginRunCreateManyInput => {
      const room =
        person + added < pending.person &&
        total + added < pending.total &&
        (counts.get(plugin.id) ?? 0) < pending.plugin
      if (room) added++
      return {
        pluginId: plugin.id,
        sourceHash: plugin.sourceHash,
        version: plugin.version,
        trigger: 'fileReady',
        fileId: file.id,
        fileName: file.name,
        actorId: file.userId,
        ...(room
          ? { status: plugin.pausedAt ? 'HELD' : 'PENDING', availableAt: now }
          : { status: 'SKIPPED', errorCode: 'queue', finishedAt: now }),
      }
    }),
  })
}

/** A run this process holds the lease on. */
export interface ClaimedRun {
  id: string
  pluginId: string
  fileId: string | null
  actorId: string | null
  attempts: number
  leaseId: string
  /** The plugin version it was queued for. */
  sourceHash: string
}

/**
 * Leases up to `limit` runs that are due, oldest first, for this process.
 * A run whose lease ran out (its process stopped) is taken over; one that
 * already used its last attempt has failed.
 */
export async function claimRuns(limit: number): Promise<ClaimedRun[]> {
  if (limit <= 0) return []
  const now = new Date()
  const expired = await prisma.$queryRaw<
    { pluginId: string; sourceHash: string }[]
  >`
    UPDATE "PluginRun" SET status = 'FAILED', "errorCode" = 'crashed',
      "leaseId" = NULL, "leaseUntil" = NULL, "finishedAt" = ${now}
    WHERE status = 'RUNNING' AND "leaseUntil" <= ${now}
      AND attempts >= ${BACKGROUND.attempts}
    RETURNING "pluginId", "sourceHash"
  `
  for (const { pluginId, sourceHash } of expired)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- rare, and each counts toward its plugin's streak in turn
    await recordHealth(pluginId, false, sourceHash)
  const leaseId = randomUUID()
  const leaseUntil = new Date(now.getTime() + BACKGROUND.leaseMs)
  return prisma.$queryRaw<ClaimedRun[]>`
    WITH candidates AS (
      SELECT r.id FROM "PluginRun" r JOIN "Plugin" p ON p.id = r."pluginId"
      WHERE p.status = 'ON' AND p."pausedAt" IS NULL
        AND r."sourceHash" = p."sourceHash"
        AND r.attempts < ${BACKGROUND.attempts}
        AND ((r.status = 'PENDING' AND r."availableAt" <= ${now})
          OR (r.status = 'RUNNING' AND r."leaseUntil" <= ${now}))
      ORDER BY r."availableAt", r."createdAt"
      LIMIT ${limit} FOR UPDATE OF r SKIP LOCKED
    )
    UPDATE "PluginRun" r SET status = 'RUNNING', attempts = r.attempts + 1,
      "leaseId" = ${leaseId}, "leaseUntil" = ${leaseUntil}
    FROM candidates WHERE r.id = candidates.id
    RETURNING r.id, r."pluginId", r."fileId", r."actorId", r.attempts,
      r."leaseId", r."sourceHash"
  `
}

/** How a run ended, from what the sandbox answered and what its calls did. */
export type RunEnding =
  | { status: 'done' }
  | { status: 'failed'; code: string }
  | { status: 'retry'; code: string; afterMs?: number }

/**
 * Returning ends a run as done. `Fail`, a 4xx answer other than 408 or 429
 * that the plugin didn't catch, a call Flare refused, or a missing hook ends
 * it as failed at once, since trying again can't help. Anything else (time
 * limits, network errors, 408, 429, 5xx, a thrown error) is tried again.
 */
export function runEnding(
  outcome: RunOutcome,
  calls: { refused: boolean; retryAfterMs?: number }
): RunEnding {
  if (outcome.status === 'ok') return { status: 'done' }
  if (outcome.status === 'missing') return { status: 'failed', code: 'missing' }
  const { error } = outcome
  if (error.name === 'Fail') return { status: 'failed', code: 'fail' }
  if (
    error.name === 'FetchError' &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  )
    return { status: 'failed', code: 'http' }
  if (calls.refused) return { status: 'failed', code: 'refused' }
  return {
    status: 'retry',
    code: error.code ?? 'error',
    ...(calls.retryAfterMs !== undefined && { afterMs: calls.retryAfterMs }),
  }
}

/** When attempt `attempts` failed, the wait before the next. */
export function retryDelayMs(attempts: number, retryAfterMs?: number) {
  const delays = BACKGROUND.retryDelaysMs
  const backoff = delays[Math.min(Math.max(attempts - 1, 0), delays.length - 1)]
  return Math.max(backoff, retryAfterMs ?? 0)
}

/** The file as a background hook sees it. Links only when anyone with the link can open it. */
export async function fileInfo(fileId: string) {
  const file = await prisma.file.findUnique({
    where: { id: fileId },
    select: {
      id: true,
      name: true,
      urlPath: true,
      mimeType: true,
      size: true,
      visibility: true,
      password: true,
      userId: true,
      folder: { select: { name: true } },
      user: { select: { name: true, urlId: true, vanityId: true } },
    },
  })
  if (!file) return null
  const origin = instanceInfo().url
  const open = file.visibility === 'PUBLIC' && !file.password && origin
  const urls = open ? fileUrls(file, { origin, owner: file.user }) : null
  const view: UploadView = {
    name: file.name,
    type: file.mimeType,
    size: Math.round(mbToBytes(file.size)),
    folder: file.folder?.name ?? null,
    visibility: file.visibility === 'PRIVATE' ? 'private' : 'public',
    hasPassword: Boolean(file.password),
  }
  return {
    file,
    view,
    info: { ...view, url: urls?.page ?? null, rawUrl: urls?.content ?? null },
  }
}

type Finish = Omit<Prisma.PluginRunUpdateManyMutationInput, 'status'> & {
  status: PluginRunStatus
}

/**
 * Runs one claimed run and records how it ended. Recording the ending is
 * bound to the lease, so a run another process took over is left to it.
 * Store writes and file changes made meanwhile aren't: delivery is at least
 * once.
 */
export async function executeRun(claimed: ClaimedRun): Promise<void> {
  const ownership = {
    id: claimed.id,
    status: 'RUNNING' as const,
    leaseId: claimed.leaseId,
  }
  const finish = (data: Finish) =>
    prisma.pluginRun.updateMany({
      where: ownership,
      data: { leaseId: null, leaseUntil: null, ...data },
    })
  const started = performance.now()
  const plugin = await prisma.plugin.findUnique({
    where: { id: claimed.pluginId },
    select: {
      id: true,
      name: true,
      code: true,
      manifest: true,
      granted: true,
      settings: true,
      storeGen: true,
      sourceHash: true,
    },
  })
  if (!plugin) return
  // Updated since it was queued: the new code never runs the old job.
  if (plugin.sourceHash !== claimed.sourceHash) {
    await finish({
      status: 'SKIPPED',
      errorCode: 'updated',
      finishedAt: new Date(),
    })
    return
  }
  const found = claimed.fileId ? await fileInfo(claimed.fileId) : null
  if (!found || found.file.userId !== claimed.actorId) {
    await finish({
      status: 'SKIPPED',
      errorCode: 'gone',
      finishedAt: new Date(),
    })
    return
  }
  const manifest = storedManifest(plugin.manifest)
  const grant = plugin.granted as unknown as Grant
  const saved = (plugin.settings ?? {}) as Record<string, unknown>
  let secrets: Record<string, string>
  try {
    secrets = secretValues(manifest.settings, saved)
  } catch {
    await finish({
      status: 'FAILED',
      errorCode: 'secret',
      finishedAt: new Date(),
    })
    await recordHealth(plugin.id, false, claimed.sourceHash)
    return
  }
  const calls = new RunCalls({
    plugin: {
      id: plugin.id,
      name: plugin.name,
      permissions: grant.permissions,
      network: grant.network ?? [],
    },
    storeGen: plugin.storeGen,
    actor: { id: found.file.userId, name: found.file.user.name },
    fileId: found.file.id,
    view: found.view,
    secrets,
  })
  let release: () => void
  try {
    release = await takeSlot('background', performance.now() + 1_000)
  } catch (error) {
    if (!(error instanceof PluginsBusy)) throw error
    // An action took the slot first: the run waits for the next poll,
    // without spending one of its tries.
    await finish({
      status: 'PENDING',
      attempts: { decrement: 1 },
      availableAt: new Date(),
    })
    return
  }
  let outcome: RunOutcome
  try {
    outcome = await runInHost('background', {
      code: plugin.code,
      kind: 'hook',
      name: 'onFileReady',
      input: found.info,
      context: {
        settings: settingsForRun(manifest.settings, saved),
        run: { id: claimed.id, trigger: 'fileReady' },
        instance: instanceInfo(),
      },
      cpuMs: BACKGROUND.cpuMs,
      wallMs: BACKGROUND.wallMs,
      onCall: calls.answer,
    })
    await calls.settle()
  } finally {
    release()
  }
  const ending = runEnding(outcome, calls)
  const scrub = (text: string) => scrubSecrets(text, secrets)
  // An answer the plugin didn't handle is Flare's own words, already in the
  // run's summary and its requests.
  const answered =
    outcome.status === 'error' &&
    outcome.error.name === 'FetchError' &&
    outcome.error.status !== undefined
  const error =
    outcome.status === 'error'
      ? answered
        ? undefined
        : scrub(outcome.error.message)
      : outcome.status === 'missing'
        ? 'onFileReady is not a function'
        : undefined
  const fields = [...calls.fields]
  const record = {
    durationMs: Math.round(performance.now() - started),
    requests: calls.requests as unknown as Prisma.InputJsonArray,
    changes: {
      fields,
      ...(calls.dropped.length && { dropped: calls.dropped }),
    } as Prisma.InputJsonObject,
    errorAt:
      outcome.status === 'error' && outcome.error.line
        ? { line: outcome.error.line, column: outcome.error.column ?? null }
        : Prisma.DbNull,
    authorText: {
      logs: outcome.logs.map(scrub),
      ...(error && { error }),
      ...(fields.length && { values: calls.applied }),
    } as unknown as Prisma.InputJsonObject,
  }
  // Deleted during the run, as before it: skipped, not the plugin's failure.
  if (calls.gone && ending.status !== 'done') {
    await finish({
      ...record,
      status: 'SKIPPED',
      errorCode: 'gone',
      finishedAt: new Date(),
    })
    return
  }
  // Updated while it ran: it isn't tried again with the old code, and how
  // it ended doesn't count toward the new version's health.
  const current = await prisma.plugin.findUnique({
    where: { id: plugin.id },
    select: { sourceHash: true },
  })
  const updated = current?.sourceHash !== claimed.sourceHash
  const last = claimed.attempts >= BACKGROUND.attempts
  if (ending.status === 'retry' && updated) {
    await finish({
      ...record,
      status: 'SKIPPED',
      errorCode: 'updated',
      finishedAt: new Date(),
    })
    return
  }
  if (ending.status === 'retry' && !last) {
    await finish({
      ...record,
      status: 'PENDING',
      errorCode: ending.code,
      availableAt: new Date(
        Date.now() + retryDelayMs(claimed.attempts, ending.afterMs)
      ),
    })
    return
  }
  const done = ending.status === 'done'
  const written = await finish({
    ...record,
    status: done ? 'DONE' : 'FAILED',
    errorCode: done ? null : ending.code,
    finishedAt: new Date(),
  })
  if (written.count) await recordHealth(plugin.id, done, claimed.sourceHash)
}

/**
 * A finished run's effect on its plugin's health, while the version it ran
 * (`sourceHash`) is still installed: a run from before an update never
 * counts toward the new version. The tenth failure in a row pauses the
 * hook, holds its waiting runs and tells administrators.
 */
async function recordHealth(
  pluginId: string,
  done: boolean,
  sourceHash: string
) {
  if (done) return countSuccess([pluginId], 'background', sourceHash)
  if (!(await countFailure(pluginId, 'background', sourceHash))) return
  const plugin = await prisma.$transaction(async (tx) => {
    // Only while the streak still stands: a success since the tenth failure ends it.
    const paused = await tx.plugin.updateMany({
      where: {
        id: pluginId,
        pausedAt: null,
        sourceHash,
        backgroundFailures: { gte: FAILURE_STREAK },
      },
      data: { pausedAt: new Date() },
    })
    if (!paused.count) return null
    await holdRuns(tx, pluginId)
    return tx.plugin.findUnique({
      where: { id: pluginId },
      select: { id: true, name: true },
    })
  })
  if (!plugin) return
  loggers.plugins.warn('A plugin’s background hook paused itself', {
    plugin: plugin.id,
  })
  await notifyFailing(plugin, 'background')
}

/**
 * Holds a plugin's waiting runs, including any whose process stopped with
 * tries left. One that stopped on its last try is left for `claimRuns` to
 * fail: held, it could never be claimed again.
 */
export async function holdRuns(tx: Tx, pluginId: string) {
  await tx.pluginRun.updateMany({
    where: {
      pluginId,
      OR: [
        { status: 'PENDING' },
        {
          status: 'RUNNING',
          leaseUntil: { lte: new Date() },
          attempts: { lt: BACKGROUND.attempts },
        },
      ],
    },
    data: { status: 'HELD', leaseId: null, leaseUntil: null },
  })
}

/** Sends a plugin's held runs, or skips them. */
export async function releaseHeld(
  tx: Tx,
  pluginId: string,
  choice: 'send' | 'skip'
) {
  const now = new Date()
  await tx.pluginRun.updateMany({
    where: { pluginId, status: 'HELD' },
    data:
      choice === 'send'
        ? { status: 'PENDING', availableAt: now }
        : { status: 'SKIPPED', errorCode: 'held-skipped', finishedAt: now },
  })
}

/**
 * Housekeeping between claims: runs left from an earlier version of their
 * plugin are skipped, runs queued for a plugin that was turned off or
 * paused meanwhile are held, and held runs older than 7 days are dropped.
 */
export async function sweepQueue() {
  const now = new Date()
  // Left from an earlier version, such as a run an upload queued while the
  // plugin was being updated: skipped, like the ones the update cancelled.
  await prisma.$executeRaw`
    UPDATE "PluginRun" r SET status = 'SKIPPED', "errorCode" = 'updated',
      "leaseId" = NULL, "leaseUntil" = NULL, "finishedAt" = ${now}
    FROM "Plugin" p
    WHERE p.id = r."pluginId" AND r."sourceHash" <> p."sourceHash"
      AND (r.status IN ('PENDING', 'HELD')
        OR (r.status = 'RUNNING' AND r."leaseUntil" <= ${now}))
  `
  await prisma.$executeRaw`
    UPDATE "PluginRun" r SET status = 'HELD', "leaseId" = NULL, "leaseUntil" = NULL
    FROM "Plugin" p
    WHERE p.id = r."pluginId" AND (p.status = 'OFF' OR p."pausedAt" IS NOT NULL)
      AND (r.status = 'PENDING' OR (r.status = 'RUNNING' AND r."leaseUntil" <= ${now}
        AND r.attempts < ${BACKGROUND.attempts}))
  `
  await prisma.pluginRun.updateMany({
    where: {
      status: 'HELD',
      createdAt: {
        lt: new Date(now.getTime() - BACKGROUND.heldDays * 24 * 60 * 60_000),
      },
    },
    data: { status: 'SKIPPED', errorCode: 'held-expired', finishedAt: now },
  })
}
