/**
 * Upload checks: every installed plugin with `onUpload` sees an upload after
 * its bytes are stored and its type is checked, and before the transaction
 * that publishes it opens, so no database lock is held while plugin code runs.
 * What the checks return is applied inside that transaction, after a fresh
 * permission check (`resolveUploadChanges`).
 *
 * Checks fail open: one that throws, runs out of time or can't get a slot is
 * logged and the upload goes ahead without its result.
 */
import type { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { withPluginAudit } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import { type FileExpiry, fileExpiry } from '@/lib/files/expiry'
import { insertFolder } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { nameKey } from '@/lib/library/names'
import { loggers } from '@/lib/logger'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import type { UserAccess } from '@/lib/permissions/server'
import type { ResolvedUploadOptions } from '@/lib/uploads/schema'

import { parseAnswer } from './endings'
import { PluginsBusy, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { UPLOAD_CHECKS } from './limits'
import {
  type PluginManifest,
  type PluginPermission,
  storedManifest,
} from './manifest'
import { countFailure, countSuccess, notifyFailing } from './notices'
import { RUN_ORDER, pluginsFor } from './people'
import {
  type UploadChanges,
  type UploadView,
  applyToView,
  changedFields,
  combineChanges,
  expiryDuration,
  readUploadResult,
} from './results'
import { settingsForRun } from './settings'
import { pluginsOn } from './switch'

type Field = keyof UploadChanges

/** One check that answered, kept so its part can be left out if its plugin is removed meanwhile. */
type Step = {
  runId: string
  pluginId: string
  changes: UploadChanges
  refusal?: string
}

export interface UploadVerdict {
  changes: UploadChanges
  /** The runs that set each field, so a change dropped later is noted on them. */
  setBy: Partial<Record<Field, string[]>>
  runIds: string[]
  /** Each run's plugin, for the audit entries of what it changed. */
  plugins: Record<string, { id: string; name: string }>
  refusal?: string
}

const EMPTY: UploadVerdict = { changes: {}, setBy: {}, runIds: [], plugins: {} }

/** Why a check's change wasn't applied. */
export type DropReason = 'fixed' | 'archive' | 'role' | 'shared' | 'expires'

export const REFUSED_FALLBACK = 'A plugin refused this upload.'

/**
 * A plugin refused the upload. Answered 422 with the plugin's message, which
 * the uploader sees; the browser doesn't offer to retry it, and it doesn't
 * pause the files queued after it, as a 403 would.
 */
export class UploadRefused extends HttpError {
  constructor(message: string) {
    super(422, message, { body: { code: 'refused_by_plugin' } })
    this.name = 'UploadRefused'
  }
}

/**
 * An archive's time for its members' checks. Each member's checks take what
 * they use from it, so staging a member's bytes never counts against it.
 */
export interface CheckBudget {
  leftMs: number
}

/** The least time worth starting a check with; less is "Not checked: time limit". */
const MIN_CHECK_MS = 250

export interface UploadCheckInput {
  userId: string
  name: string
  type: string
  size: number
  options: Pick<ResolvedUploadOptions, 'visibility' | 'folderId' | 'password'>
  hasPassword: boolean
  /** An archive's members share its budget; other uploads have the per-file one. */
  budget?: CheckBudget
}

type CheckPlugin = {
  id: string
  name: string
  version: string
  sourceHash: string
  manifest: PluginManifest
  granted: { permissions: PluginPermission[] }
  settings: Record<string, unknown>
  /** The uploader, for a plugin they turned on themselves; its health is theirs. */
  person: string | null
}

/** Compiled code by source hash: the code of a version never changes. */
const codeCache = new Map<string, string>()

async function codeFor(plugin: { id: string; sourceHash: string }) {
  const cached = codeCache.get(plugin.sourceHash)
  if (cached) return cached
  const row = await prisma.plugin.findUnique({
    where: { id: plugin.id },
    select: { code: true, sourceHash: true },
  })
  if (!row || row.sourceHash !== plugin.sourceHash) return null
  if (codeCache.size > 50) codeCache.clear()
  codeCache.set(row.sourceHash, row.code)
  return row.code
}

/**
 * The checks an upload goes through: every plugin that runs for everyone,
 * then the ones the uploader turned on for themselves, with their settings,
 * each group in the administrators' order.
 */
async function uploadChecks(userId: string): Promise<CheckPlugin[]> {
  const rows = await prisma.plugin.findMany({
    where: { status: 'ON', ...pluginsFor(userId) },
    orderBy: RUN_ORDER,
    select: {
      id: true,
      name: true,
      version: true,
      sourceHash: true,
      manifest: true,
      granted: true,
      settings: true,
      audience: true,
      people: { where: { userId }, select: { settings: true } },
    },
  })
  return rows
    .map(({ audience, people, ...row }) => {
      const theirs = audience === 'OPT_IN'
      return {
        ...row,
        manifest: storedManifest(row.manifest),
        granted: row.granted as unknown as CheckPlugin['granted'],
        settings: ((theirs ? people[0]?.settings : row.settings) ??
          {}) as Record<string, unknown>,
        person: theirs ? userId : null,
      }
    })
    .filter((row) => row.manifest.hooks?.includes('onUpload'))
}

type RunRow = Prisma.PluginRunCreateManyInput

/**
 * Runs every upload check on one upload, in their order, each seeing the
 * previous one's result. The first refusal stops the rest.
 */
export async function checkUpload(
  input: UploadCheckInput
): Promise<UploadVerdict> {
  if (!pluginsOn()) return EMPTY
  let plugins: CheckPlugin[]
  try {
    plugins = await uploadChecks(input.userId)
  } catch (error) {
    loggers.plugins.warn(
      'Could not read upload checks; the upload goes ahead',
      {
        error: error instanceof Error ? error.message : String(error),
      }
    )
    return EMPTY
  }
  if (!plugins.length) return EMPTY
  const started = performance.now()
  try {
    return await runChecks(
      input,
      plugins,
      started + Math.min(UPLOAD_CHECKS.fileMs, input.budget?.leftMs ?? Infinity)
    )
  } finally {
    if (input.budget) input.budget.leftMs -= performance.now() - started
  }
}

async function runChecks(
  input: UploadCheckInput,
  plugins: CheckPlugin[],
  deadline: number
): Promise<UploadVerdict> {
  const folder = input.options.folderId
    ? ((
        await prisma.vaultFolder.findFirst({
          where: { id: input.options.folderId, userId: input.userId },
          select: { name: true },
        })
      )?.name ?? null)
    : null
  let view: UploadView = {
    name: input.name,
    type: input.type,
    size: input.size,
    folder,
    visibility: input.options.visibility === 'PRIVATE' ? 'private' : 'public',
    hasPassword: input.hasPassword,
  }
  const verdict: UploadVerdict = {
    changes: {},
    setBy: {},
    runIds: [],
    plugins: {},
  }
  const rows: RunRow[] = []
  const steps: Step[] = []
  const failed = new Set<string>()
  const succeeded = new Set<string>()
  for (const plugin of plugins) {
    const runId = randomUUID()
    verdict.plugins[runId] = { id: plugin.id, name: plugin.name }
    const started = Date.now()
    const base = {
      id: runId,
      pluginId: plugin.id,
      sourceHash: plugin.sourceHash,
      version: plugin.version,
      trigger: 'upload',
      fileName: view.name,
      actorId: input.userId,
      createdAt: new Date(started),
    }
    const skip = (reason: 'busy' | 'time') =>
      rows.push({
        ...base,
        status: 'SKIPPED',
        errorCode: reason,
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      })
    if (performance.now() >= deadline) {
      skip('time')
      continue
    }
    let release: () => void
    try {
      release = await takeSlot('upload', deadline)
    } catch (error) {
      if (!(error instanceof PluginsBusy)) throw error
      skip(performance.now() >= deadline ? 'time' : 'busy')
      continue
    }
    // A slot that came free at the last moment leaves no time to check in.
    if (deadline - performance.now() < MIN_CHECK_MS) {
      release()
      skip('time')
      continue
    }
    let outcome: RunOutcome
    try {
      // Removed or changed since the list was read: it no longer runs.
      const code = await codeFor(plugin)
      if (!code) continue
      outcome = await runInHost('upload', {
        code,
        kind: 'hook',
        name: 'onUpload',
        input: view,
        context: {
          settings: settingsForRun(plugin.manifest.settings, plugin.settings),
          run: { id: runId, trigger: 'upload' },
          instance: instanceInfo(),
        },
        cpuMs: UPLOAD_CHECKS.cpuMs,
        wallMs: Math.max(1, Math.round(deadline - performance.now())),
      })
    } catch (error) {
      // Flare's own failure, not the plugin's: the upload goes ahead.
      loggers.plugins.warn('An upload check could not run', {
        error: error instanceof Error ? error.message : String(error),
      })
      outcome = {
        status: 'error',
        error: { name: 'Error', message: 'Could not run', code: 'crashed' },
        logs: [],
        logsCut: false,
        cpuMs: 0,
      }
    } finally {
      release()
    }
    const finished = {
      finishedAt: new Date(),
      durationMs: Date.now() - started,
    }
    const logs = outcome.logs.length ? { logs: outcome.logs } : {}
    if (outcome.status !== 'ok') {
      const error =
        outcome.status === 'missing'
          ? { name: 'Error', message: 'onUpload is not a function' }
          : outcome.error
      failed.add(plugin.id)
      rows.push({
        ...base,
        ...finished,
        status: 'FAILED',
        errorCode:
          outcome.status === 'missing'
            ? 'missing'
            : ((error as { code?: string }).code ??
              (error.name === 'Fail' ? 'fail' : 'error')),
        ...('line' in error &&
          error.line !== undefined && {
            errorAt: { line: error.line, column: error.column ?? null },
          }),
        authorText: { ...logs, error: `${error.name}: ${error.message}` },
      })
      continue
    }
    const read = readUploadResult(
      parseAnswer(outcome.value),
      view,
      plugin.granted.permissions
    )
    if (!read.ok) {
      failed.add(plugin.id)
      rows.push({
        ...base,
        ...finished,
        status: 'FAILED',
        errorCode: 'result',
        authorText: { ...logs, error: read.message },
      })
      continue
    }
    succeeded.add(plugin.id)
    if (read.outcome.refuse !== undefined) {
      const message =
        read.outcome.refuse === true ? REFUSED_FALLBACK : read.outcome.refuse
      rows.push({
        ...base,
        ...finished,
        status: 'DONE',
        changes: { fields: [], refused: true },
        authorText: { ...logs, refusal: message },
      })
      // A plugin turned off or removed during its check has no say, so the
      // checks after it still run.
      const on = await pluginsStillOn([plugin.id], input.userId)
      if (on && !on.get(plugin.id)) continue
      verdict.refusal = message
      verdict.runIds.push(runId)
      steps.push({
        runId,
        pluginId: plugin.id,
        changes: {},
        refusal: message,
      })
      break
    }
    const fields = changedFields(read.outcome.changes)
    rows.push({
      ...base,
      ...finished,
      status: 'DONE',
      changes: { fields },
      ...((fields.length || outcome.logs.length) && {
        authorText: {
          ...logs,
          ...(fields.length && { values: read.outcome.changes }),
        } as Prisma.InputJsonObject,
      }),
    })
    for (const field of fields) (verdict.setBy[field] ??= []).push(runId)
    verdict.changes = combineChanges(verdict.changes, read.outcome.changes)
    verdict.runIds.push(runId)
    steps.push({ runId, pluginId: plugin.id, changes: read.outcome.changes })
    view = applyToView(view, read.outcome.changes)
  }
  const on = await pluginsStillOn(
    rows.map((row) => row.pluginId),
    input.userId
  )
  await recordRuns(
    on ? rows.filter((row) => on.has(row.pluginId)) : rows,
    failed,
    succeeded,
    plugins
  )
  return on ? withoutGone(verdict, steps, on) : verdict
}

/**
 * The plugins that still exist, each with whether it still runs for the
 * uploader. A plugin removed or turned off while an upload was being
 * checked, by an administrator or by the uploader for themselves, has no say
 * in it. Null when that can't be read; the checks' answers then stand.
 */
async function pluginsStillOn(ids: string[], userId: string) {
  if (!ids.length) return null
  try {
    const rows = await prisma.plugin.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: {
        id: true,
        status: true,
        audience: true,
        people: { where: { userId }, select: { on: true } },
      },
    })
    return new Map(
      rows.map((row) => [
        row.id,
        row.status === 'ON' &&
          (row.audience === 'EVERYONE' || Boolean(row.people[0]?.on)),
      ])
    )
  } catch {
    return null
  }
}

/** The verdict with only the checks whose plugin is still on. */
function withoutGone(
  verdict: UploadVerdict,
  steps: Step[],
  on: Map<string, boolean>
): UploadVerdict {
  if (steps.every((step) => on.get(step.pluginId))) return verdict
  const kept: UploadVerdict = {
    changes: {},
    setBy: {},
    runIds: [],
    plugins: verdict.plugins,
  }
  for (const step of steps) {
    if (!on.get(step.pluginId)) continue
    kept.runIds.push(step.runId)
    if (step.refusal !== undefined) {
      kept.refusal = step.refusal
      break
    }
    for (const field of changedFields(step.changes))
      (kept.setBy[field] ??= []).push(step.runId)
    kept.changes = combineChanges(kept.changes, step.changes)
  }
  return kept
}

async function recordRuns(
  rows: RunRow[],
  failed: Set<string>,
  succeeded: Set<string>,
  plugins: CheckPlugin[]
) {
  if (!rows.length) return
  try {
    await prisma.pluginRun.createMany({ data: rows })
    // A success ends a streak; each failure adds to it, and the one that
    // makes it tells administrators. A plugin the uploader turned on counts
    // toward their own streak, which their profile shows.
    const byId = new Map(plugins.map((plugin) => [plugin.id, plugin]))
    const person = (id: string) => byId.get(id)?.person ?? null
    const uploader = plugins.find((plugin) => plugin.person)?.person
    const [streaks] = await Promise.all([
      Promise.all(
        [...failed].map(async (id) =>
          (await countFailure({ pluginId: id, person: person(id) }, 'upload'))
            ? id
            : null
        )
      ),
      countSuccess(
        [...succeeded].filter((id) => !person(id)),
        'upload'
      ),
      uploader &&
        countSuccess(
          [...succeeded].filter((id) => person(id)),
          'upload',
          undefined,
          uploader
        ),
    ])
    for (const id of streaks) {
      const plugin = id && !person(id) && byId.get(id)
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- at most one per plugin, and rare
      if (plugin) await notifyFailing(plugin, 'upload')
    }
  } catch (error) {
    loggers.plugins.warn('Could not record upload checks', {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

export interface ApplyContext {
  userId: string
  access: UserAccess
  /** Options the person who made the link or command chose; kept as they are. */
  fixed: boolean
  /** Archive members keep the archive's folder layout. */
  archiveMember: boolean
  /** The upload already expires, by its own options or profile. */
  hasExpiry: boolean
}

export interface ResolvedChanges {
  name?: string
  folderId?: string
  visibility?: 'PRIVATE'
  expiry?: FileExpiry
  tagIds: string[]
  dropped: Array<{ field: Field; reason: DropReason }>
}

/**
 * What of a verdict applies, decided in the publishing transaction with the
 * uploader's current permissions. A folder or tag a check names is found or
 * created in the uploader's library here, so a publish that fails leaves
 * none behind. Writes made for a plugin are audited without the values it
 * chose.
 */
export async function resolveUploadChanges(
  tx: Prisma.TransactionClient,
  verdict: UploadVerdict,
  context: ApplyContext
): Promise<ResolvedChanges> {
  const { changes } = verdict
  const resolved: ResolvedChanges = { tagIds: [], dropped: [] }
  if (!verdict.runIds.length) return resolved
  const drop = (field: Field, reason: DropReason) =>
    resolved.dropped.push({ field, reason })
  if (changes.name) resolved.name = changes.name
  if (changes.visibility) {
    if (context.fixed) drop('visibility', 'fixed')
    else resolved.visibility = 'PRIVATE'
  }
  if (changes.expires) {
    const action = changes.expires.then === 'delete' ? 'DELETE' : 'SET_PRIVATE'
    const ms = expiryDuration(changes.expires.after)
    if (context.fixed) drop('expires', 'fixed')
    else if (context.hasExpiry) drop('expires', 'expires')
    else if (!allows(context.access, EXPIRY_EFFECTS[action]) || ms === null)
      drop('expires', 'role')
    else
      resolved.expiry =
        fileExpiry(new Date(Date.now() + ms), action) ?? undefined
  }
  /** The plugin that set a field last, which its audit entries name. */
  const by = (field: Field) =>
    verdict.plugins[verdict.setBy[field]?.at(-1) ?? verdict.runIds[0]]
  if (changes.folder) {
    if (context.fixed) drop('folder', 'fixed')
    else if (context.archiveMember) drop('folder', 'archive')
    else if (!allows(context.access, 'fileIntoFolder')) drop('folder', 'role')
    else {
      const existing = await tx.vaultFolder.findFirst({
        where: {
          userId: context.userId,
          parentId: null,
          normalizedName: nameKey(changes.folder),
        },
        select: { id: true, shareToken: true },
      })
      if (existing?.shareToken) drop('folder', 'shared')
      else
        resolved.folderId =
          existing?.id ??
          (
            await withPluginAudit(by('folder'), () =>
              insertFolder(
                tx,
                context.userId,
                { name: changes.folder!, parentId: null },
                { id: true }
              )
            )
          ).id
    }
  }
  if (changes.tags?.length) {
    if (!hasPermission(context.access, 'tags.manage')) drop('tags', 'role')
    else
      resolved.tagIds = await withPluginAudit(by('tags'), () =>
        tagIdsFor(tx, context.userId, changes.tags!)
      )
  }
  return resolved
}

/** The IDs of an account's tags by name, creating those it doesn't have. */
export async function tagIdsFor(
  tx: Prisma.TransactionClient,
  userId: string,
  names: string[]
): Promise<string[]> {
  const keys = names.map(nameKey)
  const existing = await tx.vaultTag.findMany({
    where: { userId, normalizedName: { in: keys } },
    select: { id: true, normalizedName: true },
  })
  const ids = new Map(existing.map((tag) => [tag.normalizedName, tag.id]))
  for (const name of names) {
    if (ids.has(nameKey(name))) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of tags, created in the caller's transaction
    const tag = await tx.vaultTag.create({
      data: { userId, name, normalizedName: nameKey(name) },
      select: { id: true },
    })
    ids.set(nameKey(name), tag.id)
  }
  return keys.map((key) => ids.get(key)!)
}

/** Links the published file to its checks' tags and runs, in the publishing transaction. */
export async function finishUploadChecks(
  tx: Prisma.TransactionClient,
  verdict: UploadVerdict,
  resolved: ResolvedChanges,
  file: { id: string; name: string }
) {
  if (!verdict.runIds.length) return
  if (resolved.tagIds.length)
    await withPluginAudit(
      verdict.plugins[verdict.setBy.tags?.at(-1) ?? verdict.runIds[0]],
      () =>
        tx.vaultFileTag.createMany({
          data: resolved.tagIds.map((tagId) => ({ fileId: file.id, tagId })),
          skipDuplicates: true,
        })
    )
  await tx.pluginRun.updateMany({
    where: { id: { in: verdict.runIds } },
    data: { fileId: file.id, fileName: file.name },
  })
  const notes = new Map<string, Array<{ field: Field; reason: DropReason }>>()
  for (const drop of resolved.dropped)
    for (const runId of verdict.setBy[drop.field] ?? [])
      notes.set(runId, [...(notes.get(runId) ?? []), drop])
  if (!notes.size) return
  const runs = await tx.pluginRun.findMany({
    where: { id: { in: [...notes.keys()] } },
    select: { id: true, changes: true },
  })
  for (const run of runs)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one row per check that had a change dropped, usually none
    await tx.pluginRun.update({
      where: { id: run.id },
      data: {
        changes: {
          ...((run.changes ?? {}) as Prisma.JsonObject),
          dropped: notes.get(run.id),
        } as Prisma.InputJsonValue,
      },
    })
}
