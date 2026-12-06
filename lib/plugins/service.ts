import { Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import { lockPluginChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'

import {
  type ExampleKey,
  hashSource,
  listExamples,
  readExample,
} from './examples'
import { ACTIVITY, FAILURE_STREAK } from './limits'
import {
  type PluginManifest,
  type PluginPermission,
  type SettingField,
  storedManifest,
} from './manifest'
import { type PowerBlock, RUNS_FOR, powers } from './policy'
import {
  type UploadChanges,
  describeCase,
  describeChangedFields,
  describeChanges,
} from './results'
import {
  SettingsInvalid,
  missingSettings,
  readSettings,
  settingsForRun,
} from './settings'
import { pluginsOn } from './switch'
import { type TestReport, runPluginTests } from './tests'
import type { DropReason } from './uploads'

export class PluginError extends HttpError {
  constructor(message: string, status = 400, body?: Record<string, unknown>) {
    super(status, message, body ? { body } : {})
    this.name = 'PluginError'
  }
}

type Origin = { kind: 'example'; example: ExampleKey }

export interface PluginSummary {
  id: string
  key: string
  name: string
  version: string
  description: string | null
  icon: string | null
  enabled: boolean
  /** 1 for the first upload check, in run order. */
  order: number
  hooks: string[]
  /** Shown on its row only when something is wrong. */
  problem: string | null
  origin: Origin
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
  settings: Array<{ name: string; field: SettingField; value: unknown }>
  missingSettings: string[]
  installedAt: string
  installedBy: string | null
  sourceHash: string
  tests: number
}

const select = {
  id: true,
  key: true,
  name: true,
  version: true,
  manifest: true,
  granted: true,
  status: true,
  position: true,
  origin: true,
  settings: true,
  uploadFailures: true,
  sourceHash: true,
  createdAt: true,
  installedBy: { select: { name: true } },
} satisfies Prisma.PluginSelect

type Row = Prisma.PluginGetPayload<{ select: typeof select }>

const manifestOf = (row: { manifest: Prisma.JsonValue }) =>
  storedManifest(row.manifest)
const grantedOf = (row: { granted: Prisma.JsonValue }) =>
  row.granted as unknown as { permissions: PluginPermission[] }
const settingsOf = (row: { settings: Prisma.JsonValue }) =>
  (row.settings ?? {}) as Record<string, unknown>

function problem(row: Row, failedToday: number): string | null {
  if (row.uploadFailures >= FAILURE_STREAK)
    return 'Failing: uploads aren’t being checked'
  if (failedToday) return `${failedToday} failed today`
  return null
}

function summary(row: Row, order: number, failedToday: number): PluginSummary {
  const manifest = manifestOf(row)
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    version: row.version,
    description: manifest.description ?? null,
    icon: manifest.icon ?? null,
    enabled: row.status === 'ON',
    order,
    hooks: manifest.hooks,
    problem: problem(row, failedToday),
    origin: row.origin as unknown as Origin,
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

async function orderedRows() {
  return prisma.plugin.findMany({
    select,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  })
}

function detail(row: Row, order: number, failedToday: number): PluginDetail {
  const manifest = manifestOf(row)
  const saved = settingsOf(row)
  const values = settingsForRun(manifest.settings, saved)
  return {
    ...summary(row, order, failedToday),
    runsFor: RUNS_FOR,
    powers: powers(manifest.hooks, grantedOf(row).permissions),
    settings: Object.entries(manifest.settings).map(([name, field]) => ({
      name,
      field,
      value: values[name] ?? null,
    })),
    missingSettings: missingSettings(manifest.settings, saved),
    installedAt: row.createdAt.toISOString(),
    installedBy: row.installedBy?.name ?? null,
    sourceHash: row.sourceHash,
    tests: manifest.tests.length,
  }
}

/** Every installed plugin in run order, with what the Plugins page shows of each. */
export async function listPlugins() {
  const [rows, examples] = await Promise.all([orderedRows(), listExamples()])
  const failed = await failuresToday(rows.map((row) => row.id))
  const plugins = rows.map((row, index) =>
    detail(row, index + 1, failed.get(row.id) ?? 0)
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
  const failed = await failuresToday([id])
  return detail(rows[index], index + 1, failed.get(id) ?? 0)
}

/** The review of an example: what it is and can do, read without running it. */
export type PluginReview = Awaited<ReturnType<typeof reviewExample>>

export async function reviewExample(key: ExampleKey) {
  const example = await readExample(key)
  if (!example.read.ok)
    throw new PluginError('This example can’t be read.', 500)
  const { manifest } = example.read
  const installed = await prisma.plugin.findUnique({
    where: { key: manifest.id },
    select: { id: true },
  })
  return {
    example: key,
    source: example.source,
    sourceHash: example.sourceHash,
    manifest,
    runsFor: RUNS_FOR,
    powers: powers(manifest.hooks, manifest.permissions),
    tests: manifest.tests.map((test) => describeCase(test, manifest.settings)),
    installedId: installed?.id ?? null,
  }
}

function settingsError(error: unknown): never {
  if (error instanceof SettingsInvalid)
    throw new PluginError(error.message, 400, { field: error.field })
  throw error
}

function requireFilled(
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

/**
 * Installs one of the examples. `sourceHash` is the source the admin
 * reviewed; if the example changed since, nothing is installed.
 */
export async function installExample(
  actorId: string,
  input: {
    example: ExampleKey
    sourceHash: string
    enabled: boolean
    settings?: Record<string, unknown>
  }
) {
  const example = await readExample(input.example)
  if (!example.read.ok)
    throw new PluginError('This example can’t be read.', 500)
  if (example.sourceHash !== input.sourceHash)
    throw new PluginError(
      'This plugin changed since you opened it. Review it again.',
      409
    )
  const { manifest, code } = example.read
  if (input.enabled && !pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  let values: Record<string, unknown> = {}
  try {
    values = readSettings(manifest.settings, {}, input.settings ?? {})
  } catch (error) {
    settingsError(error)
  }
  if (input.enabled) requireFilled(manifest, values)
  try {
    const plugin = await prisma.$transaction(async (tx) => {
      await lockPluginChanges(tx)
      const last = await tx.plugin.aggregate({ _max: { position: true } })
      return tx.plugin.create({
        data: {
          key: manifest.id,
          name: manifest.name,
          version: manifest.version,
          source: example.source,
          code,
          sourceHash: hashSource(example.source),
          origin: { kind: 'example', example: input.example },
          manifest: manifest as unknown as Prisma.InputJsonObject,
          granted: { permissions: manifest.permissions },
          status: input.enabled ? 'ON' : 'OFF',
          position: (last._max.position ?? 0) + 1,
          settings: values as Prisma.InputJsonObject,
          installedById: actorId,
        },
        select: { id: true, name: true },
      })
    })
    setAuditTarget({ type: 'plugin', id: plugin.id, name: plugin.name })
    return getPlugin(plugin.id)
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    )
      throw new PluginError(
        `${manifest.name} is already installed. Update it from its page.`,
        409
      )
    throw error
  }
}

export async function updatePlugin(
  id: string,
  input: {
    enabled?: boolean
    settings?: Record<string, unknown>
    move?: 'up' | 'down'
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
        values = readSettings(manifest.settings, values, input.settings)
      } catch (error) {
        settingsError(error)
      }
    }
    const enabled = input.enabled ?? row.status === 'ON'
    if (input.enabled && row.status !== 'ON' && !pluginsOn())
      throw new PluginError('Plugins are turned off on this server.', 409)
    if (enabled) requireFilled(manifest, values)
    if (input.move) {
      const rows = await tx.plugin.findMany({
        select: { id: true, position: true },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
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
    if (input.settings || input.enabled !== undefined)
      await tx.plugin.update({
        where: { id },
        data: {
          ...(input.settings && {
            settings: values as Prisma.InputJsonObject,
          }),
          ...(input.enabled !== undefined && {
            status: input.enabled ? 'ON' : 'OFF',
            // Turning it back on starts a fresh streak.
            ...(input.enabled && { uploadFailures: 0 }),
          }),
        },
      })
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
  if (input.example) {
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
      saved = readSettings(manifest.settings, saved, input.settings)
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

export interface RunView {
  id: string
  trigger: string
  status: 'done' | 'failed' | 'skipped'
  /** What came of it, for its mark in Activity. */
  outcome: 'changed' | 'unchanged' | 'refused' | 'failed' | 'skipped'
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
  missing: 'onUpload is missing',
  error: 'threw an error',
}

const SKIP_WORDS: Record<string, string> = {
  busy: 'Not checked: busy',
  time: 'Not checked: time limit',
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

type StoredChanges = {
  fields?: string[]
  refused?: boolean
  dropped?: Array<{ field: string; reason: DropReason }>
}
type AuthorText = {
  values?: UploadChanges
  refusal?: string
  logs?: string[]
  error?: string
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
  await requireRow(pluginId)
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
      const mine = run.actorId === viewerId
      const status = run.status.toLowerCase() as RunView['status']
      const summary =
        run.status === 'SKIPPED'
          ? (SKIP_WORDS[run.errorCode ?? ''] ?? 'Not checked')
          : run.status === 'FAILED'
            ? `Failed: ${ERROR_WORDS[run.errorCode ?? ''] ?? 'stopped'}`
            : changes.refused
              ? 'Refused'
              : describeChangedFields(changes.fields ?? [])
      const name = run.fileId ? files.get(run.fileId) : undefined
      return {
        id: run.id,
        trigger: run.trigger,
        status,
        outcome:
          status !== 'done'
            ? status
            : changes.refused
              ? 'refused'
              : changes.fields?.length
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
        summary,
        notes: (changes.dropped ?? []).map((drop) =>
          noteWords(drop, mine ? text.values?.folder : undefined)
        ),
        errorAt: (run.errorAt as RunView['errorAt']) ?? null,
        mine,
        detail: mine
          ? {
              text: text.refusal
                ? `Refused: ${text.refusal}`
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
  await prisma.pluginRun.deleteMany({
    where: {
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
      ) AS "ranked"
      WHERE "rank" > ${ACTIVITY.runs}
    )`
}
