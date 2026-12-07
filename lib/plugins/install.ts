/**
 * Every way a plugin arrives (an example, a link, a file, the editor), and
 * every update, ends at one review: what the plugin can do in Flare's
 * words, its settings, its author's tests, where it came from, and its
 * source or what changed. Opening a review runs nothing.
 *
 * Installing carries the SHA-256 of the source the admin saw, and an update
 * also the hash of the version it replaces, so what is applied is what was
 * reviewed. An update cancels the runs still waiting from the version it
 * replaces, and when it lets a background hook send to a new host, it
 * clears what the hook kept and asks about saved secrets first.
 */
import { Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import { lockPluginChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'

import { type SourceDiff, diffSources } from './diff'
import {
  type DraftView,
  draftOrigin,
  draftTarget,
  draftView,
  loadDraft,
} from './drafts'
import { type ExampleKey, hashSource, readExample } from './examples'
import {
  type PluginHook,
  type PluginManifest,
  type PluginProblem,
  readPlugin,
} from './manifest'
import {
  type OriginView,
  type StoredOrigin,
  agentWords,
  originView,
} from './origin'
import type { Replaces } from './paths'
import {
  PERMISSION_WORDS,
  type PowerBlock,
  hostList,
  powers,
  runsFor,
} from './policy'
import { type CaseView, describeCase } from './results'
import {
  PluginError,
  getPlugin,
  grantedOf,
  manifestOf,
  requireFilled,
  settingsError,
  settingsOf,
} from './service'
import {
  carrySettings,
  missingSettings,
  readSettings,
  savedSecrets,
  settingsHash,
} from './settings'
import { LinkProblem, checkLink, fetchSource } from './sources'
import { pluginsOn } from './switch'

/** Where a source comes from, as a request names it. */
export type SourceInput =
  | { example: ExampleKey }
  | { link: string }
  | {
      source: string
      from: 'file' | 'editor'
      name?: string
      /** Edit code on a draft: the draft it started from. */
      replaces?: Replaces
    }
  /** A draft waiting for review. */
  | { draft: string }

/** A power block on the review, with what an update adds marked. */
export type ReviewBlock = PowerBlock & {
  /** The whole block is new: the plugin didn't run there before. */
  fresh?: boolean
  /** Lines the installed version didn't have. */
  freshLines?: string[]
}

export interface UpdateReview {
  pluginId: string
  installedHash: string
  /** The saved settings it was reviewed against; applying needs them unchanged. */
  settingsHash: string
  installedVersion: string
  /** The source is exactly what's installed. */
  same: boolean
  /** What it asks for that the installed version didn't: "make files private". */
  asks: string[]
  /** Where it no longer runs: "No longer checks uploads before they’re saved". */
  stops: string[]
  /**
   * Settings the update asks about, by name: ones the installed version
   * didn't have, ones it now requires that have no value, and `reset`.
   */
  askSettings: string[]
  /** Saved values this version doesn't accept, which start from the default. */
  resetSettings: string[]
  /** What its background hook kept is cleared: it may send to a new host. */
  storeCleared: boolean
  /**
   * Saved secrets it could also send to its new hosts: keep them, or enter
   * new ones (`names`) with the update.
   */
  secrets: { names: string[]; labels: string[]; hosts: string[] } | null
  /** Runs from the installed version still waiting or held, which updating cancels. */
  waiting: number
  /** Null when the two are too different to compare line by line. */
  diff: SourceDiff | null
  /** Applying it stops updates from its link, or from Flare. */
  detaches: boolean
  /**
   * For a plugin people turn on themselves: how many have it on, how many
   * of them lose saved secrets because it may send to new websites, and how
   * many it's turned off for because a setting it now requires is empty.
   */
  people: { on: number; secretsCleared: number; turnedOff: number } | null
}

export interface PluginReview {
  from: OriginView
  source: string
  sourceHash: string
  manifest: PluginManifest
  runsFor: string
  powers: ReviewBlock[]
  tests: CaseView[]
  /** A plugin already installed with this one's id. */
  installedId: string | null
  update?: UpdateReview
  /** Reviewing a draft: who saved it, and Flare's run of its tests. */
  draft?: DraftView
}

export type Inspected =
  { ok: true; review: PluginReview } | { ok: false; problems: PluginProblem[] }

const CHANGED = 'This plugin changed since you opened it. Review it again.'

/** The source a request names, and where it came from. */
async function sourceOf(
  input: SourceInput
): Promise<{ source: string; origin: StoredOrigin }> {
  if ('example' in input) {
    const example = await readExample(input.example)
    return {
      source: example.source,
      origin: { kind: 'example', example: input.example },
    }
  }
  if ('link' in input) return fromLink(input.link)
  if ('draft' in input) {
    const row = await loadDraft(input.draft)
    return { source: row.source, origin: draftOrigin(row) }
  }
  return {
    source: input.source,
    origin:
      input.from === 'file'
        ? {
            kind: 'file',
            ...(input.name && { name: input.name.slice(0, 200) }),
          }
        : { kind: 'editor' },
  }
}

async function fromLink(text: string) {
  try {
    const url = checkLink(text)
    const fetched = await fetchSource(url)
    return {
      source: fetched.source,
      origin: {
        kind: 'link',
        url: url.href,
        host: fetched.host,
        ...(fetched.via && { via: fetched.via }),
      } satisfies StoredOrigin,
    }
  } catch (error) {
    if (error instanceof LinkProblem)
      throw new PluginError(error.message, 400, { field: 'link' })
    throw error
  }
}

function readable(source: string) {
  const read = readPlugin(source)
  if (!read.ok)
    throw new PluginError(
      'This plugin has problems. Open it in the editor to see them.',
      422,
      { problems: read.problems }
    )
  return read
}

const installedRow = (id: string) =>
  prisma.plugin.findUnique({
    where: { id },
    select: {
      id: true,
      key: true,
      name: true,
      version: true,
      source: true,
      sourceHash: true,
      origin: true,
      manifest: true,
      granted: true,
      settings: true,
      status: true,
      audience: true,
    },
  })
type InstalledRow = NonNullable<Awaited<ReturnType<typeof installedRow>>>

/** The parts of a plugin a review compares. */
function abilities(manifest: PluginManifest, network: readonly string[]) {
  return {
    hooks: manifest.hooks,
    permissions: manifest.permissions,
    network,
    actions: manifest.actions,
  }
}
type Abilities = ReturnType<typeof abilities>

const STARTS: Record<PluginHook, string> = {
  onUpload: 'check each upload before it’s saved',
  onFileReady: 'run after each new file is ready',
}
const STOPS: Record<PluginHook, string> = {
  onUpload: 'No longer checks uploads before they’re saved',
  onFileReady: 'No longer runs after new files are ready',
}

const lowerFirst = (text: string) => text[0].toLowerCase() + text.slice(1)

/** What `next` may do that `before` couldn't, as phrases after "also wants to". */
export function newAbilities(before: Abilities, next: Abilities): string[] {
  const asks: string[] = []
  const hooks = new Set(before.hooks)
  const permissions = new Set(before.permissions)
  const network = new Set(before.network)
  for (const hook of next.hooks) if (!hooks.has(hook)) asks.push(STARTS[hook])
  const actions = new Set(before.actions.map((action) => action.key))
  for (const action of next.actions)
    if (!actions.has(action.key))
      asks.push(`add ${action.title} to the file menu`)
  for (const permission of next.permissions)
    if (!permissions.has(permission))
      asks.push(lowerFirst(PERMISSION_WORDS[permission]))
  const hosts = next.network.filter((host) => !network.has(host))
  if (hosts.length) asks.push(`send to ${hostList(hosts)}`)
  return asks
}

/** The power blocks, with what's new since `before` marked. */
function markFresh(next: Abilities, before?: Abilities): ReviewBlock[] {
  const blocks = powers(
    next.hooks,
    next.permissions,
    next.network,
    next.actions
  )
  if (!before) return blocks
  const old = powers(
    before.hooks,
    before.permissions,
    before.network,
    before.actions
  )
  return blocks.map((block) => {
    const was = old.find((item) => item.trigger === block.trigger)
    if (!was) return { ...block, fresh: true }
    const lines = new Set(was.lines)
    const freshLines = block.lines.filter((line) => !lines.has(line))
    return freshLines.length ? { ...block, freshLines } : block
  })
}

async function waitingRuns(pluginId: string, sourceHash: string) {
  return prisma.pluginRun.count({
    where: { pluginId, sourceHash, status: { in: ['PENDING', 'HELD'] } },
  })
}

/** What an update does to the people who turned an opt-in plugin on. */
async function peopleAfter(
  pluginId: string,
  manifest: PluginManifest,
  newHosts: boolean
) {
  const people = await prisma.pluginUser.findMany({
    where: { pluginId, on: true },
    select: { settings: true },
  })
  let secretsCleared = 0
  let turnedOff = 0
  for (const person of people) {
    const saved = (person.settings ?? {}) as Record<string, unknown>
    const kept = carrySettings(manifest.settings, saved, {
      network: manifest.network,
    })
    if (newHosts && savedSecrets(manifest.settings, kept).length)
      secretsCleared++
    const carried = carrySettings(manifest.settings, saved, {
      network: manifest.network,
      clearSecrets: newHosts,
    })
    if (missingSettings(manifest.settings, carried).length) turnedOff++
  }
  return { on: people.length, secretsCleared, turnedOff }
}

async function buildReview(
  source: string,
  origin: StoredOrigin,
  manifest: PluginManifest,
  row?: InstalledRow
): Promise<PluginReview> {
  const sourceHash = hashSource(source)
  const next = abilities(manifest, manifest.network)
  const sameKey = await prisma.plugin.findUnique({
    where: { key: manifest.id },
    select: { id: true },
  })
  const review: PluginReview = {
    from: originView(origin),
    source,
    sourceHash,
    manifest,
    runsFor: runsFor(
      manifest.hooks,
      manifest.actions,
      row?.audience === 'OPT_IN' ? 'opt-in' : 'everyone'
    ),
    powers: markFresh(next),
    tests: manifest.tests.map((test) =>
      describeCase(test, manifest.settings, manifest.actions)
    ),
    installedId: sameKey && sameKey.id !== row?.id ? sameKey.id : null,
  }
  if (!row) return review
  const installed = manifestOf(row)
  const before = abilities(installed, grantedOf(row).network)
  const network = new Set(before.network)
  const hooks = new Set(next.hooks)
  const added = next.network.filter((host) => !network.has(host))
  const saved = settingsOf(row)
  const carried = carrySettings(manifest.settings, saved, {
    network: manifest.network,
  })
  const secrets = savedSecrets(manifest.settings, carried)
  const reset = Object.keys(saved).filter(
    (name) => manifest.settings[name] && !(name in carried)
  )
  // Asked about: new, reset, or now required with no value.
  const asked = new Set([
    ...reset,
    ...missingSettings(manifest.settings, carried),
  ])
  const stored = row.origin as unknown as StoredOrigin
  review.powers = markFresh(next, before)
  review.update = {
    pluginId: row.id,
    installedHash: row.sourceHash,
    settingsHash: settingsHash(row.settings),
    installedVersion: row.version,
    same: row.sourceHash === sourceHash,
    asks: newAbilities(before, next),
    stops: [
      ...before.hooks
        .filter((hook) => !hooks.has(hook))
        .map((hook) => STOPS[hook]),
      ...before.actions
        .filter(
          (action) => !next.actions.some((entry) => entry.key === action.key)
        )
        .map((action) => `No longer adds ${action.title} to the file menu`),
    ],
    askSettings: Object.keys(manifest.settings).filter(
      (name) => !(name in installed.settings) || asked.has(name)
    ),
    resetSettings: reset,
    storeCleared: added.length > 0 && installed.hooks.includes('onFileReady'),
    secrets:
      added.length && secrets.length
        ? {
            names: secrets,
            labels: secrets.map((name) => manifest.settings[name].label),
            hosts: added,
          }
        : null,
    waiting: await waitingRuns(row.id, row.sourceHash),
    people:
      row.audience === 'OPT_IN'
        ? await peopleAfter(row.id, manifest, added.length > 0)
        : null,
    diff: diffSources(row.source, source),
    detaches:
      (origin.kind === 'editor' ||
        origin.kind === 'agent' ||
        origin.kind === 'suggested') &&
      (stored.kind === 'link' || stored.kind === 'example'),
  }
  return review
}

/**
 * Reads a plugin from a request without running it: the review for
 * installing it, or for applying it to `pluginId`. A source Flare can't
 * read answers its problems instead.
 */
export async function inspectSource(
  input: SourceInput & { pluginId?: string }
): Promise<Inspected> {
  if ('draft' in input) return reviewDraft(input.draft)
  const row = input.pluginId ? await installedRow(input.pluginId) : undefined
  if (input.pluginId && !row) throw new PluginError('Plugin not found.', 404)
  const { source, origin } = await sourceOf(input)
  const read = readPlugin(source)
  if (!read.ok) return { ok: false, problems: read.problems }
  return {
    ok: true,
    review: await buildReview(source, origin, read.manifest, row ?? undefined),
  }
}

/**
 * A draft's review: as a new version of the plugin it changes, or of one
 * installed since with the same id; otherwise as a new plugin.
 */
export async function reviewDraft(id: string): Promise<Inspected> {
  const draft = await loadDraft(id)
  const target = await draftTarget(draft)
  const row = target ? await installedRow(target) : null
  const read = readPlugin(draft.source)
  if (!read.ok) return { ok: false, problems: read.problems }
  const review = await buildReview(
    draft.source,
    draftOrigin(draft),
    read.manifest,
    row ?? undefined
  )
  review.draft = await draftView(draft, row)
  return { ok: true, review }
}

/** The review of an example, for its install page. */
export async function reviewExample(key: ExampleKey): Promise<PluginReview> {
  const example = await readExample(key)
  const read = readable(example.source)
  return buildReview(
    example.source,
    { kind: 'example', example: key },
    read.manifest
  )
}

/** Where a plugin's newer version comes from: its link, or Flare's example. */
async function latestOf(row: InstalledRow) {
  const origin = row.origin as unknown as StoredOrigin
  if (origin.kind === 'example') {
    const example = await readExample(origin.example)
    return { source: example.source, origin }
  }
  if (origin.kind === 'link') {
    const fetched = await fromLink(origin.url)
    return { source: fetched.source, origin: fetched.origin }
  }
  throw new PluginError(
    'Only plugins from a link, or that come with Flare, can check for updates.',
    409
  )
}

/** Check for update: the plugin's link fetched again, or Flare's own copy. */
export async function reviewLatest(pluginId: string): Promise<Inspected> {
  const row = await installedRow(pluginId)
  if (!row) throw new PluginError('Plugin not found.', 404)
  const { source, origin } = await latestOf(row)
  const read = readPlugin(source)
  if (!read.ok) return { ok: false, problems: read.problems }
  return {
    ok: true,
    review: await buildReview(source, origin, read.manifest, row),
  }
}

function settingsFor(
  manifest: PluginManifest,
  saved: Record<string, unknown>,
  entered: Record<string, unknown> | undefined
) {
  try {
    return readSettings(
      manifest.settings,
      saved,
      entered ?? {},
      manifest.network
    )
  } catch (error) {
    settingsError(error)
  }
}

function alreadyInstalled(error: unknown, name: string): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  )
    throw new PluginError(
      `${name} is already installed. Update it from its page.`,
      409
    )
  throw error
}

/**
 * Each person's own settings for a plugin they turned on, carried to a new
 * version as the plugin's are: values it still accepts stay, and secrets
 * only while their website is one it names. When it may send to new
 * websites, their secrets go, since only the administrator was asked. A
 * person missing a setting the new version requires has it turned off for
 * them until they fill it in. New code starts a fresh streak for each.
 */
async function carryPeople(
  tx: Prisma.TransactionClient,
  pluginId: string,
  manifest: PluginManifest,
  newHosts: boolean
) {
  const people = await tx.pluginUser.findMany({
    where: { pluginId },
    select: { userId: true, on: true, settings: true },
  })
  for (const person of people) {
    const settings = carrySettings(
      manifest.settings,
      (person.settings ?? {}) as Record<string, unknown>,
      { network: manifest.network, clearSecrets: newHosts }
    )
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one row each, inside the update's transaction
    await tx.pluginUser.update({
      where: { pluginId_userId: { pluginId, userId: person.userId } },
      data: {
        settings: settings as Prisma.InputJsonObject,
        on: person.on && !missingSettings(manifest.settings, settings).length,
        uploadFailures: 0,
        backgroundFailures: 0,
        actionFailures: 0,
      },
    })
  }
}

/**
 * Installing or applying a draft takes it off the list, and so does
 * installing code that Edit code started from one, unless it was saved
 * again since.
 */
async function takeDraftOff(
  tx: Prisma.TransactionClient,
  input: { sourceHash: string; draft?: string; replaces?: Replaces }
) {
  const where = input.draft
    ? { id: input.draft, sourceHash: input.sourceHash }
    : input.replaces
  if (where) await tx.pluginDraft.deleteMany({ where })
}

/** Installs a plugin the admin reviewed. */
export async function installPlugin(
  actorId: string,
  input: SourceInput & {
    sourceHash: string
    enabled: boolean
    settings?: Record<string, unknown>
    audience?: 'everyone' | 'opt-in'
  }
) {
  const { source, origin } = await sourceOf(input)
  if (hashSource(source) !== input.sourceHash)
    throw new PluginError(CHANGED, 409)
  const { manifest, code } = readable(source)
  if (input.enabled && !pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  const values = settingsFor(manifest, {}, input.settings)
  const audience = input.audience === 'opt-in' ? 'OPT_IN' : 'EVERYONE'
  // People who turn it on fill in their own settings.
  if (input.enabled && audience === 'EVERYONE') requireFilled(manifest, values)
  try {
    const plugin = await prisma.$transaction(async (tx) => {
      await lockPluginChanges(tx)
      const last = await tx.plugin.aggregate({ _max: { position: true } })
      await takeDraftOff(tx, input)
      return tx.plugin.create({
        data: {
          key: manifest.id,
          name: manifest.name,
          version: manifest.version,
          source,
          code,
          sourceHash: input.sourceHash,
          origin: origin as unknown as Prisma.InputJsonObject,
          manifest: manifest as unknown as Prisma.InputJsonObject,
          granted: {
            permissions: manifest.permissions,
            network: manifest.network,
          },
          status: input.enabled ? 'ON' : 'OFF',
          audience,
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
    alreadyInstalled(error, manifest.name)
  }
}

/**
 * Where an updated plugin comes from now. An agent's draft names that
 * agent; an edit here says what it was based on.
 */
function originAfter(
  before: StoredOrigin,
  next: StoredOrigin,
  version: string
): StoredOrigin {
  if (next.kind !== 'editor') return next
  switch (before.kind) {
    case 'example':
      return { kind: 'edited', version, from: 'Flare' }
    case 'link':
      return { kind: 'edited', version, from: before.host }
    case 'file':
      return { kind: 'edited', version, from: 'a file' }
    case 'agent':
      return {
        kind: 'edited',
        version,
        from: agentWords(before.by, before.via),
      }
    case 'suggested':
      return { kind: 'edited', version, from: `${before.by}’s suggestion` }
    default:
      return before
  }
}

/** A draft's source, as a new version of `pluginId`. */
async function draftFor(pluginId: string, id: string) {
  const draft = await loadDraft(id)
  if ((await draftTarget(draft)) !== pluginId)
    throw new PluginError('This draft is for another plugin.', 409)
  return { source: draft.source, origin: draftOrigin(draft) }
}

/** Where a new version comes from. */
function nextSource(
  row: InstalledRow,
  input: { source: string } | { latest: true } | { draft: string }
) {
  if ('latest' in input) return latestOf(row)
  if ('draft' in input) return draftFor(row.id, input.draft)
  return sourceOf({ source: input.source, from: 'editor' })
}

/**
 * Applies a new version the admin reviewed: from the editor, a draft, or
 * the plugin's own latest. Settings it still has are kept, and Activity
 * stays.
 */
export async function applyUpdate(
  pluginId: string,
  input: (
    | { source: string; from: 'editor'; replaces?: Replaces }
    | { latest: true }
    | { draft: string }
  ) & {
    sourceHash: string
    installedHash: string
    settingsHash: string
    settings?: Record<string, unknown>
    /** For saved secrets, when the new version may send to new hosts. */
    secrets?: 'keep' | 'clear'
  }
) {
  const first = await installedRow(pluginId)
  if (!first) throw new PluginError('Plugin not found.', 404)
  const { source, origin } = await nextSource(first, input)
  if (hashSource(source) !== input.sourceHash)
    throw new PluginError(CHANGED, 409)
  const { manifest, code } = readable(source)
  try {
    await prisma.$transaction(async (tx) => {
      await lockPluginChanges(tx)
      // Read again under the lock: the source and the settings the admin
      // reviewed must still be what's installed, so a secret someone saved
      // meanwhile is never replaced by an answer given before it.
      const row = await tx.plugin.findUnique({
        where: { id: pluginId },
        select: {
          name: true,
          version: true,
          sourceHash: true,
          origin: true,
          granted: true,
          settings: true,
          status: true,
          audience: true,
        },
      })
      if (!row) throw new PluginError('Plugin not found.', 404)
      if (
        row.sourceHash !== input.installedHash ||
        settingsHash(row.settings) !== input.settingsHash
      )
        throw new PluginError(CHANGED, 409)
      setAuditTarget({ type: 'plugin', id: pluginId, name: manifest.name })
      const before = new Set(grantedOf(row).network)
      const added = manifest.network.filter((host) => !before.has(host))
      const saved = settingsOf(row)
      // A secret is kept only while its host is one the new version names.
      const kept = { network: manifest.network }
      if (
        added.length &&
        savedSecrets(
          manifest.settings,
          carrySettings(manifest.settings, saved, kept)
        ).length &&
        !input.secrets
      )
        throw new PluginError(
          'Choose whether to keep your saved secrets for the new websites.',
          400,
          { field: 'secrets' }
        )
      const values = settingsFor(
        manifest,
        carrySettings(manifest.settings, saved, {
          ...kept,
          clearSecrets: input.secrets === 'clear',
        }),
        input.settings
      )
      // People who turn it on fill in their own: see carryPeople.
      if (row.status === 'ON' && row.audience === 'EVERYONE')
        requireFilled(manifest, values)
      // Runs queued for an earlier source never run the new code: waiting
      // and held ones, and any whose process stopped. A run in progress
      // checks for itself (see executeRun), and sweepQueue clears any
      // queued by an upload that raced this update.
      const now = new Date()
      await tx.pluginRun.updateMany({
        where: {
          pluginId,
          sourceHash: { not: input.sourceHash },
          OR: [
            { status: { in: ['PENDING', 'HELD'] } },
            { status: 'RUNNING', leaseUntil: { lte: now } },
          ],
        },
        data: {
          status: 'SKIPPED',
          errorCode: 'updated',
          leaseId: null,
          leaseUntil: null,
          finishedAt: now,
        },
      })
      const updated = await tx.plugin.update({
        where: { id: pluginId },
        data: {
          key: manifest.id,
          name: manifest.name,
          version: manifest.version,
          source,
          code,
          sourceHash: input.sourceHash,
          origin: originAfter(
            row.origin as unknown as StoredOrigin,
            origin,
            row.version
          ) as unknown as Prisma.InputJsonObject,
          manifest: manifest as unknown as Prisma.InputJsonObject,
          granted: {
            permissions: manifest.permissions,
            network: manifest.network,
          },
          settings: values as Prisma.InputJsonObject,
          // A new host gets nothing the earlier version kept.
          ...(added.length && { storeGen: { increment: 1 } }),
          // New code starts a fresh streak; a pause still needs Resume.
          uploadFailures: 0,
          backgroundFailures: 0,
          actionFailures: 0,
        },
        select: { storeGen: true },
      })
      await carryPeople(tx, pluginId, manifest, added.length > 0)
      await takeDraftOff(tx, input)
      // A new host gets nothing the earlier version kept: its data goes.
      if (added.length)
        await tx.pluginStore.deleteMany({
          where: { pluginId, gen: { lt: updated.storeGen } },
        })
    })
  } catch (error) {
    alreadyInstalled(error, manifest.name)
  }
  return getPlugin(pluginId)
}
