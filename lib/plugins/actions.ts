/**
 * Actions: commands a plugin adds to the file menu. Someone picks one on
 * one of their own files; it runs in the background host, in the slot
 * background runs always leave free, gets that file as they can open it,
 * and hands back text to copy or a message to show. Actions are read-only:
 * no store, no file changes and, in this version, no network.
 *
 * Every run is recorded in the plugin's Activity. Ten failures in a row
 * pause the plugin's actions, and only them: they leave file menus until an
 * administrator resumes them.
 */
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { auditContext } from '@/lib/audit/context'
import { prisma } from '@/lib/database/prisma'
import { fileUrls } from '@/lib/files/urls'
import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import { mbToBytes } from '@/lib/utils/size'

import { type CallAnswer, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { ACTIONS, FAILURE_STREAK } from './limits'
import { storedManifest } from './manifest'
import { type ActionEntry, actionFits } from './menu'
import { countFailure, countSuccess, notifyFailing } from './notices'
import { type ActionResult, type UploadView, readActionResult } from './results'
import { settingsForRun } from './settings'
import { pluginsOn } from './switch'
import { parseAnswer } from './uploads'

/** The file an action gets: its details, and its links as the person who picked it can open them. */
export interface PickedFile extends UploadView {
  /** Its share page. It never carries a password. */
  url: string
  /** Its bytes, or null for a file with a password: that link would carry it. */
  rawUrl: string | null
}

export function pickedFile(
  view: UploadView,
  links: { page: string; content: string }
): PickedFile {
  return {
    ...view,
    url: links.page,
    rawUrl: view.hasPassword ? null : links.content,
  }
}

const REFUSED: Record<string, string> = {
  fetch: 'Actions can’t use fetch in this version of Flare',
  'store.get':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.set':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.delete':
    'Actions keep nothing between runs; only onFileReady has a store',
  'file.update': 'Actions can’t change files',
}

/** Answers an action's host calls: every one is refused. */
export async function refuseActionCall(name: string): Promise<CallAnswer> {
  return {
    error: { message: REFUSED[name] ?? `${name} is not available here` },
  }
}

/** How an action's run ended, from what the sandbox answered. */
export type ActionEnding =
  | { status: 'done'; result: ActionResult | null }
  | {
      status: 'failed'
      /** Flare's reason: `result`, `missing`, or the sandbox's own. */
      code: string
      message: string
      line?: number
      column?: number
    }

export function actionEnding(outcome: RunOutcome, key: string): ActionEnding {
  if (outcome.status === 'missing')
    return {
      status: 'failed',
      code: 'missing',
      message: `actions.${key}.run is not a function`,
    }
  if (outcome.status === 'error')
    return {
      status: 'failed',
      code:
        outcome.error.name === 'Fail'
          ? 'fail'
          : (outcome.error.code ?? 'error'),
      message: outcome.error.message,
      ...(outcome.error.line !== undefined && { line: outcome.error.line }),
      ...(outcome.error.column !== undefined && {
        column: outcome.error.column,
      }),
    }
  const read = readActionResult(parseAnswer(outcome.value))
  return read.ok
    ? { status: 'done', result: read.result }
    : { status: 'failed', code: 'result', message: read.message }
}

/** A plugin's action, as a file menu offers it. */
export interface MenuAction extends ActionEntry {
  pluginId: string
  plugin: string
}

/**
 * The actions file menus offer: those of every plugin that is on and whose
 * actions aren't paused, in run order. Each appears only on its owner's own
 * files that match its `for`.
 */
export async function menuActions(): Promise<MenuAction[]> {
  if (!pluginsOn()) return []
  const rows = await prisma.plugin.findMany({
    where: { status: 'ON', actionsPausedAt: null },
    select: { id: true, name: true, manifest: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })
  return rows.flatMap((row) => {
    const manifest = storedManifest(row.manifest)
    return manifest.actions.map((action) => ({
      ...action,
      // Without an icon of its own, an action shows its plugin's.
      ...(!action.icon && manifest.icon && { icon: manifest.icon }),
      pluginId: row.id,
      plugin: row.name,
    }))
  })
}

export interface ActionRequest {
  userId: string
  pluginId: string
  action: string
  fileId: string
  /** Where the file's links point: the address the request reached Flare at. */
  origin: string
}

const GONE = 'This action is no longer available.'

/**
 * One of the person's own files as an action gets it, with links that
 * point at `origin`. Someone else's, admins' included, is null.
 */
export async function ownPickedFile(
  fileId: string,
  userId: string,
  origin: string
) {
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
      user: { select: { urlId: true, vanityId: true } },
    },
  })
  if (!file || file.userId !== userId) return null
  const view: UploadView = {
    name: file.name,
    type: file.mimeType,
    size: Math.round(mbToBytes(file.size)),
    folder: file.folder?.name ?? null,
    visibility: file.visibility === 'PRIVATE' ? 'private' : 'public',
    hasPassword: Boolean(file.password),
  }
  const links = fileUrls(file, { origin, owner: file.user })
  return { id: file.id, view, links, picked: pickedFile(view, links) }
}

async function actionTarget(input: ActionRequest) {
  if (!pluginsOn())
    throw new HttpError(409, 'Plugins are turned off on this server.')
  const plugin = await prisma.plugin.findUnique({
    where: { id: input.pluginId },
    select: {
      id: true,
      name: true,
      version: true,
      code: true,
      manifest: true,
      settings: true,
      status: true,
      sourceHash: true,
      actionsPausedAt: true,
    },
  })
  const manifest = plugin && storedManifest(plugin.manifest)
  const action = manifest?.actions.find((entry) => entry.key === input.action)
  if (!plugin || !manifest || !action || plugin.status !== 'ON')
    throw new HttpError(404, GONE)
  if (plugin.actionsPausedAt)
    throw new HttpError(409, `${action.title} is paused.`)
  // Only on your own files: someone else's, admins' included, is not found.
  const file = await ownPickedFile(input.fileId, input.userId, input.origin)
  if (!file) throw new HttpError(404, 'File not found')
  if (!actionFits(action.for, file.view))
    throw new HttpError(400, `${action.title} doesn’t work on this file.`)
  return { plugin, manifest, action, file }
}

/** What the person who picked a failed action is told. */
function failureMessage(title: string, ending: ActionEnding) {
  // `Fail` is the plugin telling them why, and its words are for them.
  if (ending.status === 'failed' && ending.code === 'fail' && ending.message)
    return `${title}: ${ending.message.slice(0, ACTIONS.toastLength)}`
  return `${title} didn’t work.`
}

/**
 * Runs one action on one of the person's own files and records the run.
 * Answers what the action handed back. Throws `PluginsBusy` when no slot is
 * free, and a 422 naming the action when it fails.
 */
export async function runPluginAction(
  input: ActionRequest
): Promise<{ result: ActionResult | null }> {
  const { plugin, manifest, action, file } = await actionTarget(input)
  // Only an action that can run takes a slot. A busy answer leaves no trace:
  // the run is recorded once it has ended.
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the slot is taken only once the action is known to run
  const release = await takeSlot('background')
  const runId = randomUUID()
  const startedAt = new Date()
  const started = performance.now()
  let outcome: RunOutcome
  try {
    outcome = await runInHost('background', {
      code: plugin.code,
      kind: 'action',
      name: action.key,
      input: file.picked,
      context: {
        settings: settingsForRun(
          manifest.settings,
          (plugin.settings ?? {}) as Record<string, unknown>
        ),
        run: { id: runId, trigger: 'action' },
        instance: instanceInfo(),
      },
      cpuMs: ACTIONS.cpuMs,
      wallMs: ACTIONS.wallMs,
      onCall: refuseActionCall,
    })
  } finally {
    release()
  }
  const ending = actionEnding(outcome, action.key)
  await prisma.pluginRun.create({
    data: {
      id: runId,
      pluginId: plugin.id,
      sourceHash: plugin.sourceHash,
      version: plugin.version,
      trigger: 'action',
      fileId: file.id,
      fileName: file.view.name,
      actorId: input.userId,
      attempts: 1,
      createdAt: startedAt,
      status: ending.status === 'done' ? 'DONE' : 'FAILED',
      errorCode: ending.status === 'done' ? null : ending.code,
      durationMs: Math.round(performance.now() - started),
      finishedAt: new Date(),
      requests: [],
      changes: {
        fields: [],
        action: action.key,
        ...(ending.status === 'done' && {
          handed: ending.result
            ? 'copy' in ending.result
              ? 'copy'
              : 'toast'
            : null,
        }),
      },
      errorAt:
        ending.status === 'failed' && ending.line !== undefined
          ? { line: ending.line, column: ending.column ?? null }
          : Prisma.DbNull,
      authorText: {
        logs: outcome.logs,
        ...(ending.status === 'failed' && { error: ending.message }),
        ...(ending.status === 'done' &&
          ending.result && { result: ending.result }),
      } as Prisma.InputJsonObject,
    },
  })
  await recordActionHealth(plugin, ending)
  if (ending.status === 'failed')
    throw new HttpError(422, failureMessage(action.title, ending))
  return { result: ending.result }
}

/**
 * A finished action's effect on its plugin's health. The tenth failure in a
 * row pauses the plugin's actions and tells administrators. `Fail` is left
 * out: it's the plugin telling the person why it can't, which one person
 * could repeat until everyone loses the action.
 */
async function recordActionHealth(
  plugin: { id: string; name: string; sourceHash: string },
  ending: ActionEnding
) {
  if (ending.status === 'done')
    return countSuccess([plugin.id], 'actions', plugin.sourceHash)
  if (ending.code === 'fail') return
  if (!(await countFailure(plugin.id, 'actions', plugin.sourceHash))) return
  // Flare pauses it, not the person whose pick was the tenth failure. Only
  // while the streak still stands: a success, or someone turning the
  // plugin off and on, since the tenth failure was counted ends it.
  const paused = await auditContext.run(
    { actorId: null, actorName: 'System' },
    // Awaited here: a Prisma query starts when awaited, in that context.
    async () =>
      await prisma.plugin.updateMany({
        where: {
          id: plugin.id,
          actionsPausedAt: null,
          sourceHash: plugin.sourceHash,
          actionFailures: { gte: FAILURE_STREAK },
        },
        data: { actionsPausedAt: new Date() },
      })
  )
  if (!paused.count) return
  loggers.plugins.warn('A plugin’s actions paused themselves', {
    plugin: plugin.id,
  })
  await notifyFailing(plugin, 'actions')
}
