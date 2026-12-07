import { Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import { lockPluginChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'

import { ownPickedFile } from './actions'
import {
  type Grant,
  WAITING,
  fileInfo,
  heldForPeople,
  holdRuns,
  releaseHeld,
} from './background'
import {
  type Example,
  type ExampleKey,
  hashSource,
  listExamples,
  readExample,
} from './examples'
import type { RequestRecord } from './fetch'
import { instanceInfo } from './instance'
import { ACTIVITY, FAILURE_STREAK } from './limits'
import {
  type PluginManifest,
  type PluginProblem,
  type SettingField,
  readPlugin,
  storedManifest,
} from './manifest'
import { actionFits } from './menu'
import { type OriginView, type StoredOrigin, originView } from './origin'
import { RUN_ORDER } from './people'
import { type PowerBlock, powers, runsFor } from './policy'
import {
  type ActionResult,
  type UploadChanges,
  actionResultWords,
  describeChangedFields,
  describeChanges,
} from './results'
import {
  SettingsInvalid,
  carrySettings,
  missingSettings,
  readSettings,
  settingsForView,
} from './settings'
import { pluginsOn } from './switch'
import {
  type TestReport,
  type TrialRun,
  type TrialSample,
  runPluginTests,
  runTrial,
} from './tests'
import type { DropReason } from './uploads'

export class PluginError extends HttpError {
  constructor(message: string, status = 400, body?: Record<string, unknown>) {
    super(status, message, body ? { body } : {})
    this.name = 'PluginError'
  }
}

export interface PluginSummary {
  id: string
  key: string
  name: string
  version: string
  description: string | null
  icon: string | null
  enabled: boolean
  /** `opt-in`: it runs only for people who turn it on in their profile. */
  audience: 'everyone' | 'opt-in'
  /**
   * For a plugin people turn on themselves: how many have it on, and how
   * many of them it's paused or failing for.
   */
  people: { on: number; troubled: number }
  /** 1 for the first upload check, in run order. */
  order: number
  hooks: string[]
  /** Its actions' titles, as file menus show them. */
  actions: string[]
  /** Shown on its row only when something is wrong. */
  problem: string | null
  origin: OriginView
  /** The version of a newer copy that comes with Flare, for an example installed as it shipped. */
  update: string | null
}

export interface ExampleSummary {
  key: ExampleKey
  name: string
  description: string | null
  icon: string | null
  installedId: string | null
}

export interface PluginDetail extends PluginSummary {
  runsFor: string
  powers: PowerBlock[]
  /** A secret's value is `true` when one is saved; it is never sent back. */
  settings: Array<{ name: string; field: SettingField; value: unknown }>
  missingSettings: string[]
  installedAt: string
  installedBy: string | null
  sourceHash: string
  tests: number
  /** Hosts its background hook may send to. */
  network: string[]
  /** When its background hook paused itself, or null. */
  pausedAt: string | null
  /** When its actions paused themselves, or null. */
  actionsPausedAt: string | null
  /** Background runs held until someone sends or skips them. */
  held: number
}

const select = {
  id: true,
  key: true,
  name: true,
  version: true,
  manifest: true,
  granted: true,
  status: true,
  audience: true,
  position: true,
  origin: true,
  settings: true,
  uploadFailures: true,
  pausedAt: true,
  actionsPausedAt: true,
  sourceHash: true,
  createdAt: true,
  installedBy: { select: { name: true } },
} satisfies Prisma.PluginSelect

type Row = Prisma.PluginGetPayload<{ select: typeof select }>

export const manifestOf = (row: { manifest: Prisma.JsonValue }) =>
  storedManifest(row.manifest)
export const grantedOf = (row: { granted: Prisma.JsonValue }) => {
  const grant = row.granted as unknown as Grant
  return { permissions: grant.permissions, network: grant.network ?? [] }
}
export const settingsOf = (row: { settings: Prisma.JsonValue }) =>
  (row.settings ?? {}) as Record<string, unknown>

function problem(
  row: Row,
  failedToday: number,
  people: PluginSummary['people']
): string | null {
  // Unchecked uploads come first: a pause stops only that plugin's own part.
  if (row.uploadFailures >= FAILURE_STREAK)
    return 'Failing: uploads aren’t being checked'
  if (row.pausedAt || row.actionsPausedAt) return 'Paused'
  // For people who turn it on, its health is each person's own.
  if (row.audience === 'OPT_IN' && people.troubled)
    return `Paused or failing for ${people.troubled} ${people.troubled === 1 ? 'person' : 'people'}`
  if (failedToday) return `${failedToday} failed today`
  return null
}

/** Flare's own copy of each example, to tell when an installed one is out of date. */
type Shipped = Map<ExampleKey, Example>

function shippedUpdate(row: Row, shipped: Shipped): string | null {
  const origin = row.origin as unknown as StoredOrigin
  if (origin.kind !== 'example') return null
  const example = shipped.get(origin.example)
  if (!example?.read.ok || example.sourceHash === row.sourceHash) return null
  return example.read.manifest.version
}

function summary(
  row: Row,
  order: number,
  failedToday: number,
  people: PluginSummary['people'],
  shipped: Shipped
): PluginSummary {
  const manifest = manifestOf(row)
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    version: row.version,
    description: manifest.description ?? null,
    icon: manifest.icon ?? null,
    enabled: row.status === 'ON',
    audience: row.audience === 'OPT_IN' ? 'opt-in' : 'everyone',
    people,
    order,
    hooks: manifest.hooks,
    actions: manifest.actions.map((action) => action.title),
    problem: problem(row, failedToday, people),
    origin: originView(row.origin as unknown as StoredOrigin),
    update: shippedUpdate(row, shipped),
  }
}

async function failuresToday(ids: string[]) {
  if (!ids.length) return new Map<string, number>()
  const counts = await prisma.pluginRun.groupBy({
    by: ['pluginId'],
    where: {
      pluginId: { in: ids },
      status: 'FAILED',
      createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    },
    _count: { _all: true },
  })
  return new Map(counts.map((count) => [count.pluginId, count._count._all]))
}

/**
 * Each plugin's place among the upload checks, from 1, in the order they
 * run; a plugin without one takes the place after the checks before it.
 */
function places(rows: Row[]) {
  let checks = 0
  return rows.map((row) =>
    // react-doctor-disable-next-line react-doctor/js-set-map-lookups -- a manifest declares at most four hooks
    manifestOf(row).hooks.includes('onUpload') ? ++checks : checks + 1
  )
}

async function orderedRows() {
  return prisma.plugin.findMany({
    select,
    orderBy: RUN_ORDER,
  })
}

function detail(
  row: Row,
  order: number,
  failedToday: number,
  held: number,
  people: PluginSummary['people'],
  shipped: Shipped
): PluginDetail {
  const manifest = manifestOf(row)
  const saved = settingsOf(row)
  const values = settingsForView(manifest.settings, saved)
  const grant = grantedOf(row)
  return {
    ...summary(row, order, failedToday, people, shipped),
    runsFor: runsFor(
      manifest.hooks,
      manifest.actions,
      row.audience === 'OPT_IN' ? 'opt-in' : 'everyone'
    ),
    powers: powers(
      manifest.hooks,
      grant.permissions,
      grant.network,
      manifest.actions
    ),
    settings: Object.entries(manifest.settings).map(([name, field]) => ({
      name,
      field,
      value: values[name] ?? null,
    })),
    // Each person who turns it on fills in their own.
    missingSettings:
      row.audience === 'OPT_IN'
        ? []
        : missingSettings(manifest.settings, saved),
    installedAt: row.createdAt.toISOString(),
    installedBy: row.installedBy?.name ?? null,
    sourceHash: row.sourceHash,
    tests: manifest.tests.length,
    network: grant.network,
    pausedAt: row.pausedAt?.toISOString() ?? null,
    actionsPausedAt: row.actionsPausedAt?.toISOString() ?? null,
    held,
  }
}

/** For plugins people turn on themselves: how many have, and for how many it's in trouble. */
async function peopleCounts(ids: string[]) {
  if (!ids.length) return new Map<string, PluginSummary['people']>()
  const on = { pluginId: { in: ids }, on: true }
  const [all, troubled] = await Promise.all([
    prisma.pluginUser.groupBy({
      by: ['pluginId'],
      where: on,
      _count: { _all: true },
    }),
    prisma.pluginUser.groupBy({
      by: ['pluginId'],
      where: {
        ...on,
        OR: [
          { pausedAt: { not: null } },
          { actionsPausedAt: { not: null } },
          { uploadFailures: { gte: FAILURE_STREAK } },
        ],
      },
      _count: { _all: true },
    }),
  ])
  const counts = new Map<string, PluginSummary['people']>()
  for (const row of all)
    counts.set(row.pluginId, { on: row._count._all, troubled: 0 })
  for (const row of troubled) {
    const count = counts.get(row.pluginId)
    if (count) count.troubled = row._count._all
  }
  return counts
}

const NOBODY: PluginSummary['people'] = { on: 0, troubled: 0 }

/**
 * Each plugin's held runs, for an administrator to send or skip: not those
 * held because an opt-in plugin paused for their owner, which are theirs to
 * resume (see heldForPeople).
 */
async function heldRuns(ids: string[]) {
  if (!ids.length) return new Map<string, number>()
  const [counts, paused] = await Promise.all([
    prisma.pluginRun.groupBy({
      by: ['pluginId', 'actorId'],
      where: { pluginId: { in: ids }, status: 'HELD' },
      _count: { _all: true },
    }),
    heldForPeople(prisma, ids),
  ])
  const held = new Map<string, number>()
  for (const count of counts)
    if (!paused.has(`${count.pluginId} ${count.actorId}`))
      held.set(
        count.pluginId,
        (held.get(count.pluginId) ?? 0) + count._count._all
      )
  return held
}

/** Every installed plugin in run order, with what the Plugins page shows of each. */
export async function listPlugins() {
  const [rows, examples] = await Promise.all([orderedRows(), listExamples()])
  const ids = rows.map((row) => row.id)
  const [failed, held, people] = await Promise.all([
    failuresToday(ids),
    heldRuns(ids),
    peopleCounts(ids),
  ])
  const shipped: Shipped = new Map(
    examples.map((example) => [example.key, example])
  )
  const place = places(rows)
  const plugins = rows.map((row, index) =>
    detail(
      row,
      place[index],
      failed.get(row.id) ?? 0,
      held.get(row.id) ?? 0,
      people.get(row.id) ?? NOBODY,
      shipped
    )
  )
  return {
    plugins,
    examples: examples.flatMap((example): ExampleSummary[] => {
      if (!example.read.ok) return []
      const { manifest } = example.read
      return [
        {
          key: example.key,
          name: manifest.name,
          description: manifest.description ?? null,
          icon: manifest.icon ?? null,
          installedId: rows.find((row) => row.key === manifest.id)?.id ?? null,
        },
      ]
    }),
    /** `FLARE_PLUGINS=off`: nothing runs, and nothing can be turned on. */
    off: !pluginsOn(),
  }
}
export type PluginList = Awaited<ReturnType<typeof listPlugins>>

async function requireRow(id: string) {
  const row = await prisma.plugin.findUnique({ where: { id }, select })
  if (!row) throw new PluginError('Plugin not found.', 404)
  return row
}

export async function getPlugin(id: string): Promise<PluginDetail> {
  const rows = await orderedRows()
  const index = rows.findIndex((row) => row.id === id)
  if (index < 0) throw new PluginError('Plugin not found.', 404)
  const [failed, held, people, examples] = await Promise.all([
    failuresToday([id]),
    heldRuns([id]),
    peopleCounts([id]),
    listExamples(),
  ])
  return detail(
    rows[index],
    places(rows)[index],
    failed.get(id) ?? 0,
    held.get(id) ?? 0,
    people.get(id) ?? NOBODY,
    new Map(examples.map((example) => [example.key, example]))
  )
}

export function settingsError(error: unknown): never {
  if (error instanceof SettingsInvalid)
    throw new PluginError(error.message, 400, { field: error.field })
  throw error
}

export function requireFilled(
  manifest: PluginManifest,
  values: Record<string, unknown>
) {
  const missing = missingSettings(manifest.settings, values)
  if (missing.length)
    throw new PluginError(
      `Fill in ${missing.map((name) => manifest.settings[name].label).join(', ')} before turning it on.`,
      400,
      { field: missing[0] }
    )
}

export async function updatePlugin(
  id: string,
  input: {
    enabled?: boolean
    /**
     * Who it runs for. Changing it starts each part's health afresh, and
     * runs waiting when it becomes `opt-in` are skipped.
     */
    audience?: 'everyone' | 'opt-in'
    settings?: Record<string, unknown>
    move?: 'up' | 'down'
    /** Lets a paused background hook run again. Its held runs stay held. */
    resume?: true
    /** Puts paused actions back in file menus. */
    resumeActions?: true
    /** Sends or skips the background runs held while it was off or paused. */
    held?: 'send' | 'skip'
  }
) {
  await prisma.$transaction(async (tx) => {
    await lockPluginChanges(tx)
    // Read under the lock, so two edits at once can't each save over the
    // other's settings.
    const row = await tx.plugin.findUnique({ where: { id }, select })
    if (!row) throw new PluginError('Plugin not found.', 404)
    setAuditTarget({ type: 'plugin', id: row.id, name: row.name })
    const manifest = manifestOf(row)
    let values = settingsOf(row)
    if (input.settings) {
      try {
        values = readSettings(
          manifest.settings,
          values,
          input.settings,
          grantedOf(row).network
        )
      } catch (error) {
        settingsError(error)
      }
    }
    const enabled = input.enabled ?? row.status === 'ON'
    if (input.enabled && row.status !== 'ON' && !pluginsOn())
      throw new PluginError('Plugins are turned off on this server.', 409)
    const audience = input.audience
      ? input.audience === 'opt-in'
        ? 'OPT_IN'
        : 'EVERYONE'
      : row.audience
    const switched = audience !== row.audience
    // People who turn it on fill in their own settings.
    if (enabled && audience === 'EVERYONE') requireFilled(manifest, values)
    if (input.move) {
      // Within its group: those for everyone always run first.
      const rows = await tx.plugin.findMany({
        where: { audience: row.audience },
        select: { id: true, position: true },
        orderBy: RUN_ORDER,
      })
      const index = rows.findIndex((item) => item.id === id)
      const other = rows[input.move === 'up' ? index - 1 : index + 1]
      if (other) {
        // Positions are renumbered in order, so equal ones can't stall a move.
        const order = rows.map((item) => item.id)
        order.splice(index, 1)
        order.splice(input.move === 'up' ? index - 1 : index + 1, 0, id)
        const positions = new Map(rows.map((item) => [item.id, item.position]))
        for (const [position, pluginId] of order.entries())
          if (positions.get(pluginId) !== position + 1)
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a few rows, renumbered inside the lock
            await tx.plugin.update({
              where: { id: pluginId },
              data: { position: position + 1 },
            })
      }
    }
    if (
      ((input.resume && row.pausedAt) ||
        (input.resumeActions && row.actionsPausedAt)) &&
      !pluginsOn()
    )
      throw new PluginError('Plugins are turned off on this server.', 409)
    const resume = input.resume && row.pausedAt !== null
    const resumeActions = input.resumeActions && row.actionsPausedAt !== null
    // Sent while it can't run, they would only be held again.
    if (input.held === 'send' && (!enabled || (row.pausedAt && !resume)))
      throw new PluginError(
        'Turn this plugin on, and resume it if it’s paused, before sending its held runs.',
        409
      )
    if (
      input.settings ||
      input.enabled !== undefined ||
      switched ||
      resume ||
      resumeActions
    )
      await tx.plugin.update({
        where: { id },
        data: {
          ...(switched && {
            audience,
            // Its health was everyone's, or each person's: either way it
            // starts afresh, unpaused.
            uploadFailures: 0,
            backgroundFailures: 0,
            actionFailures: 0,
            pausedAt: null,
            actionsPausedAt: null,
          }),
          ...(input.settings && {
            settings: values as Prisma.InputJsonObject,
          }),
          ...(input.enabled !== undefined && {
            status: input.enabled ? 'ON' : 'OFF',
            // Turning it back on starts a fresh streak for each part.
            ...(input.enabled && {
              uploadFailures: 0,
              backgroundFailures: 0,
              actionFailures: 0,
            }),
          }),
          ...(resume && { pausedAt: null, backgroundFailures: 0 }),
          ...(resumeActions && { actionsPausedAt: null, actionFailures: 0 }),
        },
      })
    // Each person's health starts afresh with the plugin's.
    if (switched)
      await tx.pluginUser.updateMany({
        where: { pluginId: id },
        data: {
          uploadFailures: 0,
          backgroundFailures: 0,
          actionFailures: 0,
          pausedAt: null,
          actionsPausedAt: null,
        },
      })
    // Queued for everyone's files, they would now run only for some.
    if (switched && audience === 'OPT_IN')
      await tx.pluginRun.updateMany({
        where: { pluginId: id, status: { in: ['PENDING', 'HELD'] } },
        data: {
          status: 'SKIPPED',
          errorCode: 'audience',
          finishedAt: new Date(),
        },
      })
    // Its waiting runs wait for someone to send or skip them.
    if (input.enabled === false) await holdRuns(tx, id)
    if (input.held) await releaseHeld(tx, id, input.held)
  })
  return getPlugin(id)
}

export async function removePlugin(id: string) {
  const row = await requireRow(id)
  setAuditTarget({ type: 'plugin', id: row.id, name: row.name })
  await prisma.$transaction(async (tx) => {
    await lockPluginChanges(tx)
    await tx.plugin.delete({ where: { id } })
  })
}

/** Runs the example's or installed plugin's tests in the dry-run host. */
export async function testPlugin(
  userId: string,
  input: {
    example?: ExampleKey
    /** A source being reviewed; with `pluginId`, as that plugin's next version. */
    source?: string
    pluginId?: string
    settings?: Record<string, unknown>
  }
): Promise<TestReport & { sourceHash: string }> {
  if (!pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  let code: string
  let manifest: PluginManifest
  let saved: Record<string, unknown> = {}
  let sourceHash: string
  if (input.source !== undefined) {
    const read = readPlugin(input.source)
    if (!read.ok) throw new PluginError('Fix the plugin’s problems first.', 422)
    ;({ code, manifest } = read)
    sourceHash = hashSource(input.source)
    if (input.pluginId) {
      const row = await prisma.plugin.findUnique({
        where: { id: input.pluginId },
        select: { settings: true },
      })
      if (!row) throw new PluginError('Plugin not found.', 404)
      // The settings it keeps when the update is applied.
      saved = carrySettings(manifest.settings, settingsOf(row), {
        network: manifest.network,
      })
    }
  } else if (input.example) {
    const example = await readExample(input.example)
    if (!example.read.ok)
      throw new PluginError('This example can’t be read.', 500)
    ;({ code, manifest } = example.read)
    sourceHash = example.sourceHash
  } else if (input.pluginId) {
    const row = await prisma.plugin.findUnique({
      where: { id: input.pluginId },
      select: { code: true, manifest: true, settings: true, sourceHash: true },
    })
    if (!row) throw new PluginError('Plugin not found.', 404)
    code = row.code
    manifest = manifestOf(row)
    saved = settingsOf(row)
    sourceHash = row.sourceHash
  } else throw new PluginError('Choose a plugin to test.')
  if (input.settings) {
    try {
      saved = readSettings(
        manifest.settings,
        saved,
        input.settings,
        manifest.network
      )
    } catch (error) {
      settingsError(error)
    }
  }
  const report = await runPluginTests({
    code,
    manifest,
    settings: saved,
    userId,
  })
  return { ...report, sourceHash }
}

/**
 * Try it in the editor: the source as it stands, unsaved, on a sample
 * upload or one of the person's own files, then its tests. Secrets are
 * stand-ins, and nothing is sent, stored or changed.
 */
export async function trySource(
  userId: string,
  input: {
    source: string
    trigger: 'upload' | 'fileReady' | 'action'
    action?: string
    sample?: { name: string; type: string; size?: number }
    fileId?: string
    settings?: Record<string, unknown>
  },
  /** Where an action's links point: the address the request reached Flare at. */
  origin = instanceInfo().url
): Promise<
  | { ok: true; run: TrialRun; tests: TestReport }
  | { ok: false; problems: PluginProblem[] }
> {
  if (!pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  const read = readPlugin(input.source)
  if (!read.ok) return { ok: false, problems: read.problems }
  const { manifest, code } = read
  const entered = Object.fromEntries(
    Object.entries(input.settings ?? {}).filter(
      ([name]) => manifest.settings[name]?.type !== 'secret'
    )
  )
  let settings: Record<string, unknown> = {}
  try {
    settings = readSettings(manifest.settings, {}, entered, manifest.network)
  } catch (error) {
    settingsError(error)
  }
  let sample: TrialSample
  if (input.trigger === 'action') {
    const action = manifest.actions.find((entry) => entry.key === input.action)
    if (!action) throw new PluginError('Choose one of the plugin’s actions.')
    const own = input.fileId
      ? await ownPickedFile(input.fileId, userId, origin)
      : null
    if (!own) throw new PluginError('Choose one of your own files.', 404)
    if (!actionFits(action.for, own.view))
      throw new PluginError(`${action.title} doesn’t work on this file.`)
    sample = { trigger: 'action', action: action.key, picked: own.picked }
  } else if (input.trigger === 'upload') {
    if (!input.sample) throw new PluginError('Give a name and type to try.')
    sample = {
      trigger: 'upload',
      view: {
        name: input.sample.name,
        type: input.sample.type,
        size: input.sample.size ?? 1024,
        folder: null,
        visibility: 'public',
        hasPassword: false,
      },
    }
  } else {
    const found = input.fileId ? await fileInfo(input.fileId) : null
    // Only your own files: the run shows what the plugin would send of it.
    if (!found || found.file.userId !== userId)
      throw new PluginError('Choose one of your own files.', 404)
    sample = {
      trigger: 'fileReady',
      view: found.view,
      links: { url: found.info.url, rawUrl: found.info.rawUrl },
    }
  }
  const { run, tests } = await runTrial({
    code,
    manifest,
    settings,
    userId,
    sample,
  })
  return { ok: true, run, tests }
}

export interface RunView {
  id: string
  trigger: string
  status: 'done' | 'failed' | 'skipped' | 'waiting' | 'running' | 'held'
  /** What came of it, for its mark in Activity. */
  outcome:
    'changed' | 'unchanged' | 'refused' | 'failed' | 'skipped' | 'waiting'
  at: string
  durationMs: number | null
  file: { id: string | null; name: string } | null
  owner: { id: string; name: string } | null
  /** Flare's words for what happened, the same for everyone. */
  summary: string
  /** Why a change didn't apply. */
  notes: string[]
  /** Where the plugin threw, a fact Flare records. */
  errorAt: { line: number; column: number | null } | null
  /**
   * A background run's or an action's requests: method, host and the status that came
   * back. Never a path, query or body.
   */
  requests: Array<{ method: string; host: string; status: number | null }>
  /** What the plugin chose and wrote: only for the person it ran for. */
  mine: boolean
  detail: { text: string | null; logs: string[]; error: string | null } | null
}

const ERROR_WORDS: Record<string, string> = {
  cpu: 'ran too long',
  wall: 'time limit',
  memory: 'out of memory',
  stack: 'too many nested calls',
  stalled: 'waited for something that never finished',
  crashed: 'the plugin host stopped',
  result: 'returned something Flare can’t use',
  error: 'threw an error',
  fail: 'the plugin ended it',
  refused: 'Flare refused one of its calls',
  secret: 'a secret setting can’t be read',
}

const SKIP_WORDS: Record<string, string> = {
  busy: 'Not checked: busy',
  time: 'Not checked: time limit',
  queue: 'Not run: too many waiting',
  gone: 'Not run: the file was deleted',
  'held-skipped': 'Not run: skipped while held',
  'held-expired': 'Not run: held for over 7 days',
  updated: 'Not run: the plugin was updated',
  audience: 'Not run: it now runs only for people who turn it on',
  'person-off': 'Not run: turned off for this file’s owner',
}

/** What went wrong, in Flare's words. */
function failureWords(
  code: string | null,
  trigger: string,
  requests: RequestRecord[]
) {
  if (code === 'missing')
    return trigger === 'action'
      ? 'its run function is missing'
      : `${trigger === 'fileReady' ? 'onFileReady' : 'onUpload'} is missing`
  if (code === 'http') {
    const answered = requests.findLast(
      (request) => request.status !== null && request.status >= 400
    )
    if (answered) return `${answered.host} answered ${answered.status}`
  }
  const failed = requests.findLast((request) => request.error)
  if (failed && (code === 'error' || code === 'wall'))
    return failed.error === 'timeout'
      ? `${failed.host} didn’t answer in time`
      : failed.error === 'address'
        ? `${failed.host} isn’t a public address`
        : `couldn’t reach ${failed.host}`
  const status = requests.findLast(
    (request) => request.status !== null && request.status >= 400
  )
  if (status && code === 'error')
    return `${status.host} answered ${status.status}`
  return ERROR_WORDS[code ?? ''] ?? 'stopped'
}

/** "in 5 min", "in 2 h". */
function waitWords(until: Date) {
  const minutes = Math.max(
    1,
    Math.round((until.getTime() - Date.now()) / 60_000)
  )
  return minutes < 60 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`
}

const HANDED_WORDS = {
  copy: 'copied text',
  toast: 'showed a message',
  none: 'nothing to show',
}

/** An action's run: "Copy as Markdown: copied text", in Flare's words. */
function actionSummary(
  run: { status: string; errorCode: string | null; trigger: string },
  changes: StoredChanges,
  title: string,
  requests: RequestRecord[]
) {
  // Flare stopped it before a request left: not the plugin's failure.
  if (run.errorCode === 'changed')
    return `${title} stopped: the file or plugin changed after it was confirmed`
  if (run.status === 'FAILED')
    return `${title} failed: ${failureWords(run.errorCode, run.trigger, requests)}`
  const hosts = [...new Set(requests.map((request) => request.host))]
  if (!hosts.length)
    return `${title}: ${HANDED_WORDS[changes.handed ?? 'none']}`
  return changes.handed
    ? `${title}: sent to ${hosts.join(', ')} and ${HANDED_WORDS[changes.handed]}`
    : `${title}: sent to ${hosts.join(', ')}`
}

/** A line for any run: what came of it, the same for everyone. */
function runSummary(
  run: {
    status: string
    errorCode: string | null
    trigger: string
    attempts: number
    availableAt: Date | null
  },
  changes: StoredChanges,
  requests: RequestRecord[]
) {
  switch (run.status) {
    case 'PENDING':
      return run.attempts && run.availableAt
        ? `Retrying ${waitWords(run.availableAt)}: ${failureWords(run.errorCode, run.trigger, requests)}`
        : 'Waiting'
    case 'RUNNING':
      return 'Running'
    case 'HELD':
      return 'Held'
    case 'SKIPPED':
      return SKIP_WORDS[run.errorCode ?? ''] ?? 'Not checked'
    case 'FAILED':
      return `Failed: ${failureWords(run.errorCode, run.trigger, requests)}`
  }
  if (changes.refused) return 'Refused'
  if (!changes.fields?.length && requests.length)
    return `Sent to ${[...new Set(requests.map((request) => request.host))].join(', ')}`
  return describeChangedFields(changes.fields ?? [])
}

const NOT_DONE: Record<string, string> = {
  name: 'Not renamed',
  folder: 'Not moved',
  tags: 'Not tagged',
  expires: 'Expiry not set',
  visibility: 'Not made private',
}

function noteWords(
  drop: { field: string; reason: DropReason },
  folder: string | undefined
) {
  const not = NOT_DONE[drop.field] ?? 'Not applied'
  switch (drop.reason) {
    case 'shared':
      return folder
        ? `Not moved: ${folder} is shared`
        : 'Not moved: folder is shared'
    case 'archive':
      return 'Not moved: files from an archive keep its folders'
    case 'expires':
      return 'Not changed: it already expires'
    case 'fixed':
      return `${not}: this upload’s settings are fixed`
    case 'role':
      return `${not}: the uploader’s role doesn’t allow it`
  }
}

const STATUS_VIEW: Record<string, RunView['status']> = {
  DONE: 'done',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  PENDING: 'waiting',
  RUNNING: 'running',
  HELD: 'held',
}

type StoredChanges = {
  fields?: string[]
  refused?: boolean
  dropped?: Array<{ field: string; reason: DropReason }>
  /** An action's name, and what kind of thing it handed back. */
  action?: string
  handed?: 'copy' | 'toast' | null
}
type AuthorText = {
  values?: UploadChanges
  refusal?: string
  logs?: string[]
  error?: string
  /** What an action handed back. */
  result?: ActionResult
}

/**
 * A plugin's recent runs, newest first. What the plugin chose and wrote is
 * shown only to the person each run acted for; everyone else gets Flare's
 * own words ("Moved and tagged", "Refused") and the file's current name.
 */
export async function pluginRuns(
  pluginId: string,
  viewerId: string,
  options: { before?: string; take?: number; failed?: boolean } = {}
): Promise<{ runs: RunView[]; next: string | null }> {
  const row = await requireRow(pluginId)
  const titles = new Map(
    manifestOf(row).actions.map((action) => [action.key, action.title])
  )
  const take = Math.min(Math.max(options.take ?? 50, 1), 100)
  // `before` is the last run of the previous page. Runs can share a
  // timestamp, so the page continues from the run itself, not its time.
  const rows = await prisma.pluginRun.findMany({
    where: { pluginId, ...(options.failed && { status: 'FAILED' as const }) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    ...(options.before && { cursor: { id: options.before }, skip: 1 }),
    take: take + 1,
    include: { actor: { select: { id: true, name: true } } },
  })
  const page = rows.slice(0, take)
  const fileIds = page.flatMap((run) => (run.fileId ? [run.fileId] : []))
  const files = new Map(
    (
      await prisma.file.findMany({
        where: { id: { in: fileIds } },
        select: { id: true, name: true },
      })
    ).map((file) => [file.id, file.name])
  )
  return {
    runs: page.map((run): RunView => {
      const changes = (run.changes ?? {}) as StoredChanges
      const text = (run.authorText ?? {}) as AuthorText
      const requests = (run.requests ?? []) as unknown as RequestRecord[]
      const mine = run.actorId === viewerId
      const status = STATUS_VIEW[run.status]
      const name = run.fileId ? files.get(run.fileId) : undefined
      const action =
        run.trigger === 'action'
          ? (titles.get(changes.action ?? '') ?? changes.action ?? 'An action')
          : null
      return {
        id: run.id,
        trigger: run.trigger,
        status,
        outcome:
          status === 'waiting' || status === 'running' || status === 'held'
            ? 'waiting'
            : status !== 'done'
              ? status
              : changes.refused
                ? 'refused'
                : changes.fields?.length || requests.length || changes.handed
                  ? 'changed'
                  : 'unchanged',
        at: run.createdAt.toISOString(),
        durationMs: run.durationMs,
        file:
          name !== undefined || run.fileName
            ? {
                id: name !== undefined ? run.fileId : null,
                name: name ?? run.fileName!,
              }
            : null,
        owner: run.actor
          ? { id: run.actor.id, name: run.actor.name ?? 'Someone' }
          : null,
        summary: action
          ? actionSummary(run, changes, action, requests)
          : runSummary(run, changes, requests),
        notes: (changes.dropped ?? []).map((drop) =>
          noteWords(drop, mine ? text.values?.folder : undefined)
        ),
        errorAt: (run.errorAt as RunView['errorAt']) ?? null,
        requests: requests.map(({ method, host, status }) => ({
          method,
          host,
          status,
        })),
        mine,
        detail: mine
          ? {
              text: text.refusal
                ? `Refused: ${text.refusal}`
                : text.result
                  ? actionResultWords(text.result, 'did')
                  : text.values
                    ? describeChanges(text.values)
                    : null,
              logs: text.logs ?? [],
              error: text.error ?? null,
            }
          : null,
      }
    }),
    next: rows.length > take ? page.at(-1)!.id : null,
  }
}

/** Keeps each plugin's last runs: within 14 days, and at most 500. */
export async function pruneRuns() {
  // Waiting, running and held runs follow the queue's own limits.
  await prisma.pluginRun.deleteMany({
    where: {
      status: { notIn: WAITING },
      createdAt: {
        lt: new Date(Date.now() - ACTIVITY.days * 24 * 60 * 60 * 1000),
      },
    },
  })
  await prisma.$executeRaw`
    DELETE FROM "PluginRun" WHERE "id" IN (
      SELECT "id" FROM (
        SELECT "id", row_number() OVER (
          PARTITION BY "pluginId" ORDER BY "createdAt" DESC, "id" DESC
        ) AS "rank"
        FROM "PluginRun"
        WHERE "status" NOT IN ('PENDING', 'RUNNING', 'HELD')
      ) AS "ranked"
      WHERE "rank" > ${ACTIVITY.runs}
    )`
}
