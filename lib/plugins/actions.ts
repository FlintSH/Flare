/**
 * Actions: commands a plugin adds to the file menu. Someone picks one on
 * one of their own files; it runs in the background host, in the slot
 * background runs always leave free, gets that file as they can open it,
 * and hands back text to copy or a message to show. Actions keep nothing
 * and change no files. One whose plugin has `network` hosts can
 * send requests to them, after the person says yes to a question Flare
 * makes from what it may do (`confirmations.ts`).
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

import type { Grant } from './background'
import { RunCalls } from './calls'
import {
  type ActionQuestion,
  type Binding,
  accessDigest,
  askFor,
  changedWords,
  settingsDigest,
  spendConfirmation,
} from './confirmations'
import { CallRefused, scrubSecrets } from './fetch'
import { type CallAnswer, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { ACTIONS, FAILURE_STREAK } from './limits'
import { storedManifest } from './manifest'
import { type ActionEntry, actionFits } from './menu'
import { countFailure, countSuccess, notifyFailing } from './notices'
import { type ActionResult, type UploadView, readActionResult } from './results'
import { secretValues, settingsForRun } from './settings'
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
  'store.get':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.set':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.delete':
    'Actions keep nothing between runs; only onFileReady has a store',
  'file.update': 'Actions can’t change files',
}

/** Answers an action's host calls other than `fetch`: every one is refused. */
export async function refuseActionCall(name: string): Promise<CallAnswer> {
  return {
    error: { message: REFUSED[name] ?? `${name} is not available here` },
  }
}

/** An action's host calls: `fetch` through `calls`, the rest refused. */
export function actionCalls(calls: RunCalls) {
  return (name: string, args: unknown): Promise<CallAnswer> =>
    name === 'fetch' ? calls.answer(name, args) : refuseActionCall(name)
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
  /** It can send requests, so Flare asks first. */
  asks: boolean
}

/** The hosts an installed plugin may send to, as an administrator approved them. */
function grantedNetwork(granted: unknown): string[] {
  return (granted as Grant | null)?.network ?? []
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
    select: { id: true, name: true, manifest: true, granted: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })
  return rows.flatMap((row) => {
    const manifest = storedManifest(row.manifest)
    const asks = grantedNetwork(row.granted).length > 0
    return manifest.actions.map((action) => ({
      ...action,
      // Without an icon of its own, an action shows its plugin's.
      ...(!action.icon && manifest.icon && { icon: manifest.icon }),
      pluginId: row.id,
      plugin: row.name,
      asks,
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
  /** The token of the question the person said yes to. */
  confirmation?: string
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
      uploadOptions: true,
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
  return {
    id: file.id,
    view,
    links,
    picked: pickedFile(view, links),
    access: accessDigest(file),
  }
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
      granted: true,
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
  return {
    plugin,
    manifest,
    action,
    file,
    network: grantedNetwork(plugin.granted),
  }
}

type Target = Awaited<ReturnType<typeof actionTarget>>

/** What the person who picked a failed action is told. */
function failureMessage(title: string, ending: ActionEnding) {
  if (ending.status !== 'failed') return `${title} didn’t work.`
  // `Fail` is the plugin telling them why, and its words are for them.
  if (ending.code === 'fail' && ending.message)
    return `${title}: ${ending.message.slice(0, ACTIONS.toastLength)}`
  // Something they said yes to changed during the run: Flare's own words.
  if (ending.code === 'changed') return ending.message
  return `${title} didn’t work.`
}

const updated = (name: string) => `${name} was updated. Try again.`

/** What a question about this action on this file would be made from now. */
function bindingFor(target: Target, userId: string): Binding {
  return {
    userId,
    pluginId: target.plugin.id,
    action: target.action.key,
    fileId: target.file.id,
    sourceHash: target.plugin.sourceHash,
    settings: settingsDigest(target.plugin.settings),
    access: target.file.access,
    visibility: target.file.view.visibility,
    hasPassword: target.file.view.hasPassword,
  }
}

function ask(target: Target, binding: Binding, changed?: string) {
  return askFor(binding, {
    title: target.action.title,
    fileName: target.file.view.name,
    network: target.network,
    ...(changed && { changed }),
  })
}

/**
 * For an action that can send requests: the yes it runs under, or the
 * question to ask first. A token that's missing, spent, expired or for
 * something else asks afresh; a file whose access changed asks again,
 * saying what changed. Throws 409 when the plugin changed since.
 */
async function yesFor(
  target: Target,
  input: ActionRequest
): Promise<{ question: ActionQuestion } | { binding: Binding }> {
  const now = bindingFor(target, input.userId)
  const given =
    input.confirmation && (await spendConfirmation(input.confirmation, now))
  if (!given) return { question: await ask(target, now) }
  if (given.sourceHash !== now.sourceHash || given.settings !== now.settings)
    throw new HttpError(409, updated(target.plugin.name))
  if (given.access !== now.access)
    return {
      question: await ask(
        target,
        now,
        changedWords(given, now, target.file.view.name)
      ),
    }
  return { binding: given }
}

/**
 * Whether what the person said yes to still holds, just before one of the
 * action's requests leaves: who can open the file, and the plugin's
 * version, settings and switch. Answers why not, in the words they see.
 */
async function stillHolds(
  binding: Binding,
  names: { file: string; plugin: string }
): Promise<string | null> {
  const [plugin, file] = await Promise.all([
    prisma.plugin.findUnique({
      where: { id: binding.pluginId },
      select: { status: true, sourceHash: true, settings: true },
    }),
    prisma.file.findUnique({
      where: { id: binding.fileId },
      select: {
        id: true,
        userId: true,
        visibility: true,
        password: true,
        uploadOptions: true,
      },
    }),
  ])
  if (
    !file ||
    file.userId !== binding.userId ||
    accessDigest(file) !== binding.access
  )
    return `${names.file} changed. Try again.`
  if (
    !pluginsOn() ||
    plugin?.status !== 'ON' ||
    plugin.sourceHash !== binding.sourceHash ||
    settingsDigest(plugin.settings) !== binding.settings
  )
    return updated(names.plugin)
  return null
}

/** What picking an action answers. */
export type ActionAnswer =
  | { result: ActionResult | null }
  /** It can send requests: ask this, then pick it again with the token. */
  | { confirm: ActionQuestion }

/** The plugin's secret settings, or null when one can't be read. */
function readSecrets(target: Target) {
  try {
    return secretValues(
      target.manifest.settings,
      (target.plugin.settings ?? {}) as Record<string, unknown>
    )
  } catch {
    return null
  }
}

/**
 * Runs one action on one of the person's own files and records the run.
 * Answers what the action handed back, or, for an action that can send
 * requests and has no valid yes, the question to ask. Throws `PluginsBusy`
 * when no slot is free, 422 naming the action when it fails, and 409 when
 * something the person said yes to changed.
 */
export async function runPluginAction(
  input: ActionRequest
): Promise<ActionAnswer> {
  const target = await actionTarget(input)
  const { plugin, manifest, action, file, network } = target
  // Asking takes no slot and records nothing.
  if (network.length && !input.confirmation)
    return { confirm: await ask(target, bindingFor(target, input.userId)) }
  const secrets = readSecrets(target)
  // Only an action that can run takes a slot, and before its yes is spent:
  // a busy answer leaves no trace, and the yes still works when they pick
  // again. The run is recorded once it has ended.
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the slot is taken only once the action is known to run
  const release = secrets ? await takeSlot('background') : null
  const runId = randomUUID()
  const startedAt = new Date()
  const started = performance.now()
  const stop = { why: null as string | null }
  let calls: RunCalls
  let outcome: RunOutcome | null = null
  try {
    let binding: Binding | null = null
    if (network.length) {
      const yes = await yesFor(target, input)
      if ('question' in yes) return { confirm: yes.question }
      binding = yes.binding
    }
    const holds = binding
    calls = new RunCalls({
      plugin: { id: plugin.id, name: plugin.name, permissions: [], network },
      storeGen: 0,
      actor: { id: input.userId, name: null },
      fileId: file.id,
      view: file.view,
      secrets: secrets ?? {},
      send: {
        limit: ACTIONS.requests,
        ...(holds && {
          beforeSend: async () => {
            // Requests in flight together each check; the first reason stays.
            const why = await stillHolds(holds, {
              file: file.view.name,
              plugin: plugin.name,
            })
            if (why) stop.why ??= why
            if (stop.why) throw new CallRefused(stop.why)
          },
        }),
      },
    })
    if (secrets)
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
          onCall: actionCalls(calls),
        })
      } finally {
        await calls.settle()
      }
  } finally {
    release?.()
  }
  const ending: ActionEnding = !outcome
    ? {
        status: 'failed',
        code: 'secret',
        message: 'A secret setting can’t be read',
      }
    : stop.why
      ? { status: 'failed', code: 'changed', message: stop.why }
      : actionEnding(outcome, action.key)
  const scrub = (text: string) => scrubSecrets(text, secrets ?? {})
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
      requests: calls.requests as unknown as Prisma.InputJsonArray,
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
        logs: (outcome?.logs ?? []).map(scrub),
        ...(ending.status === 'failed' && { error: scrub(ending.message) }),
        ...(ending.status === 'done' &&
          ending.result && { result: ending.result }),
      } as Prisma.InputJsonObject,
    },
  })
  await recordActionHealth(plugin, ending)
  if (ending.status === 'failed')
    throw new HttpError(
      ending.code === 'changed' ? 409 : 422,
      failureMessage(action.title, ending)
    )
  return { result: ending.result }
}

/**
 * Endings that say nothing about the plugin's health. `Fail` is the plugin
 * telling the person why it can't, which one person could repeat until
 * everyone loses the action; `changed` is something they said yes to
 * changing during the run.
 */
const NOT_COUNTED = new Set(['fail', 'changed'])

/**
 * A finished action's effect on its plugin's health. The tenth failure in a
 * row pauses the plugin's actions and tells administrators.
 */
async function recordActionHealth(
  plugin: { id: string; name: string; sourceHash: string },
  ending: ActionEnding
) {
  if (ending.status === 'done')
    return countSuccess([plugin.id], 'actions', plugin.sourceHash)
  if (NOT_COUNTED.has(ending.code)) return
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
