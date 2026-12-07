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

import { auditContext } from '@/lib/audit/context'
import { lockPluginQueue } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { fileUrls } from '@/lib/files/urls'
import { loggers } from '@/lib/logger'
import { mbToBytes } from '@/lib/utils/size'

import { runEnding } from './endings'
import { scrubSecrets } from './fetch'
import { PluginsBusy, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { BACKGROUND, FAILURE_STREAK } from './limits'
import { LiveCalls } from './live-calls'
import { type PluginPermission, storedManifest } from './manifest'
import { countFailure, countSuccess, notifyFailing } from './notices'
import { pluginsFor } from './people'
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
 * Queues a run for each plugin with `onFileReady` that is on for the file's
 * owner, inside the transaction that publishes the file: those for everyone,
 * and those the owner turned on. A paused hook's runs are held, and so are
 * the owner's for a plugin paused for them. Past
 * the queue's limits a run is recorded as skipped instead, so a large
 * archive can't flood the database or crowd out everyone else.
 */
export async function enqueuePluginRuns(
  tx: Tx,
  file: { id: string; name: string; userId: string }
): Promise<void> {
  if (!pluginsOn()) return
  const rows = await tx.plugin.findMany({
    where: {
      status: 'ON',
      manifest: { path: ['hooks'], array_contains: ['onFileReady'] },
      ...pluginsFor(file.userId),
    },
    select: {
      id: true,
      sourceHash: true,
      version: true,
      pausedAt: true,
      audience: true,
      people: { where: { userId: file.userId }, select: { pausedAt: true } },
    },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })
  const plugins = rows.map(({ audience, people, ...row }) => ({
    ...row,
    pausedAt:
      audience === 'OPT_IN' ? (people[0]?.pausedAt ?? null) : row.pausedAt,
  }))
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

/**
 * SQL: whether plugin `p` may run run `r` now: one for everyone that isn't
 * paused, or one the run's owner turned on and that isn't paused for them.
 */
const RUNS_FOR_ACTOR = Prisma.sql`(
  (p.audience = 'EVERYONE' AND p."pausedAt" IS NULL)
  OR (p.audience = 'OPT_IN' AND EXISTS (
    SELECT 1 FROM "PluginUser" u
    WHERE u."pluginId" = p.id AND u."userId" = r."actorId"
      AND u."on" AND u."pausedAt" IS NULL)))`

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
    { pluginId: string; sourceHash: string; actorId: string | null }[]
  >`
    UPDATE "PluginRun" SET status = 'FAILED', "errorCode" = 'crashed',
      "leaseId" = NULL, "leaseUntil" = NULL, "finishedAt" = ${now}
    WHERE status = 'RUNNING' AND "leaseUntil" <= ${now}
      AND attempts >= ${BACKGROUND.attempts}
    RETURNING "pluginId", "sourceHash", "actorId"
  `
  for (const { pluginId, sourceHash, actorId } of expired)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- rare, and each counts toward its plugin's streak in turn
    await recordHealth(pluginId, actorId, false, sourceHash)
  const leaseId = randomUUID()
  const leaseUntil = new Date(now.getTime() + BACKGROUND.leaseMs)
  return prisma.$queryRaw<ClaimedRun[]>`
    WITH candidates AS (
      SELECT r.id FROM "PluginRun" r JOIN "Plugin" p ON p.id = r."pluginId"
      WHERE p.status = 'ON' AND ${RUNS_FOR_ACTOR}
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
      audience: true,
      people: claimed.actorId
        ? {
            where: { userId: claimed.actorId },
            select: { on: true, settings: true },
          }
        : false,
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
  const mine = plugin.people?.[0]
  // Switched to people who turn it on, or turned off by its owner, since
  // it was claimed.
  if (plugin.audience === 'OPT_IN' && !mine?.on) {
    await finish({
      status: 'SKIPPED',
      errorCode: mine ? 'person-off' : 'audience',
      finishedAt: new Date(),
    })
    return
  }
  const manifest = storedManifest(plugin.manifest)
  const grant = plugin.granted as unknown as Grant
  // A plugin the owner turned on runs with their settings.
  const saved = ((plugin.audience === 'OPT_IN'
    ? mine?.settings
    : plugin.settings) ?? {}) as Record<string, unknown>
  let secrets: Record<string, string>
  try {
    secrets = secretValues(manifest.settings, saved)
  } catch {
    await finish({
      status: 'FAILED',
      errorCode: 'secret',
      finishedAt: new Date(),
    })
    await recordHealth(plugin.id, claimed.actorId, false, claimed.sourceHash)
    return
  }
  const calls = new LiveCalls({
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
  if (written.count)
    await recordHealth(plugin.id, claimed.actorId, done, claimed.sourceHash)
}

/**
 * A finished run's effect on its plugin's health, while the version it ran
 * (`sourceHash`) is still installed: a run from before an update never
 * counts toward the new version. The tenth failure in a row pauses the
 * hook, holds its waiting runs and tells administrators. For a plugin people
 * turn on themselves, it's the health of the run's owner (`actorId`): the
 * hook pauses for them alone, which their profile shows.
 */
async function recordHealth(
  pluginId: string,
  actorId: string | null,
  done: boolean,
  sourceHash: string
) {
  const row = await prisma.plugin.findUnique({
    where: { id: pluginId },
    select: { audience: true },
  })
  const person = row?.audience === 'OPT_IN' ? actorId : null
  if (row?.audience === 'OPT_IN' && !person) return
  if (done) return countSuccess([pluginId], 'background', sourceHash, person)
  if (!(await countFailure({ pluginId, person }, 'background', sourceHash)))
    return
  if (person) return pauseFor(pluginId, person, sourceHash)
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
 * Pauses a plugin's background hook for one person after their tenth failed
 * run in a row, while that streak still stands, and holds their waiting runs.
 */
async function pauseFor(pluginId: string, userId: string, sourceHash: string) {
  await auditContext.run(
    { actorId: null, actorName: 'System' },
    // Awaited inside: a Prisma query starts when awaited, in that context.
    async () =>
      await prisma.$transaction(async (tx) => {
        const paused = await tx.pluginUser.updateMany({
          where: {
            pluginId,
            userId,
            pausedAt: null,
            backgroundFailures: { gte: FAILURE_STREAK },
            plugin: { sourceHash },
          },
          data: { pausedAt: new Date() },
        })
        if (paused.count) await holdRuns(tx, pluginId, userId)
      })
  )
}

/**
 * Holds a plugin's waiting runs, or one person's (`actorId`), including any
 * whose process stopped with tries left. One that stopped on its last try is
 * left for `claimRuns` to fail: held, it could never be claimed again.
 */
export async function holdRuns(tx: Tx, pluginId: string, actorId?: string) {
  await tx.pluginRun.updateMany({
    where: {
      pluginId,
      ...(actorId && { actorId }),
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

/**
 * The people an opt-in plugin is paused for, as `pluginId userId`: their
 * held runs wait for them to resume it, not for an administrator.
 */
export async function heldForPeople(
  db: Pick<Tx, 'pluginUser'>,
  pluginIds: string[]
) {
  const rows = await db.pluginUser.findMany({
    where: {
      pluginId: { in: pluginIds },
      pausedAt: { not: null },
      plugin: { audience: 'OPT_IN' },
    },
    select: { pluginId: true, userId: true },
  })
  return new Set(rows.map((row) => `${row.pluginId} ${row.userId}`))
}

/**
 * Sends a plugin's held runs, or one person's (`actorId`), or skips them.
 * Without `actorId`, the runs of people an opt-in plugin is paused for stay
 * held for them.
 */
export async function releaseHeld(
  tx: Tx,
  pluginId: string,
  choice: 'send' | 'skip',
  actorId?: string
) {
  const now = new Date()
  const theirs = actorId
    ? []
    : [...(await heldForPeople(tx, [pluginId]))].map((key) => key.split(' ')[1])
  await tx.pluginRun.updateMany({
    where: {
      pluginId,
      status: 'HELD',
      ...(actorId && { actorId }),
      ...(theirs.length && {
        OR: [{ actorId: null }, { actorId: { notIn: theirs } }],
      }),
    },
    data:
      choice === 'send'
        ? { status: 'PENDING', availableAt: now }
        : { status: 'SKIPPED', errorCode: 'held-skipped', finishedAt: now },
  })
}

/**
 * Housekeeping between claims: runs left from an earlier version of their
 * plugin, or for an owner who doesn't have an opt-in plugin on, are
 * skipped, runs queued for a plugin that was turned off or paused
 * meanwhile, for everyone or for the run's owner, are held, and held runs
 * older than 7 days are dropped.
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
  // Waiting for someone who doesn't have it on, such as a run that was
  // retrying when they turned it off: it would never run for them.
  await prisma.$executeRaw`
    UPDATE "PluginRun" r SET status = 'SKIPPED',
      "errorCode" = CASE WHEN EXISTS (
        SELECT 1 FROM "PluginUser" u
        WHERE u."pluginId" = p.id AND u."userId" = r."actorId")
        THEN 'person-off' ELSE 'audience' END,
      "leaseId" = NULL, "leaseUntil" = NULL, "finishedAt" = ${now}
    FROM "Plugin" p
    WHERE p.id = r."pluginId" AND p.audience = 'OPT_IN'
      AND NOT EXISTS (
        SELECT 1 FROM "PluginUser" u
        WHERE u."pluginId" = p.id AND u."userId" = r."actorId" AND u."on")
      AND (r.status IN ('PENDING', 'HELD')
        OR (r.status = 'RUNNING' AND r."leaseUntil" <= ${now}))
  `
  await prisma.$executeRaw`
    UPDATE "PluginRun" r SET status = 'HELD', "leaseId" = NULL, "leaseUntil" = NULL
    FROM "Plugin" p
    WHERE p.id = r."pluginId" AND (p.status = 'OFF' OR NOT ${RUNS_FOR_ACTOR})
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
