/**
 * Drafts: a new plugin, or a new version of an installed one, waiting for an
 * administrator. An agent's `save_plugin_draft` and the editor's Save draft
 * both end here. Saving never installs anything: Flare runs the draft's tests
 * in the dry-run host and keeps the results with the source they ran
 * against, so a review shows Flare's results, never ones an agent reported.
 */
import { Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import { lockPluginDrafts } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'

import { hashSource } from './examples'
import { PluginsBusy } from './host'
import { DRAFTS } from './limits'
import { type PluginProblem, readPlugin } from './manifest'
import { type StoredOrigin, agentWords } from './origin'
import { type Replaces, draftPage, editDraftPage } from './paths'
import { PluginError, listPlugins, testPlugin } from './service'
import { pluginsOn } from './switch'
import type { TestReport } from './tests'

/** Flare's run of a draft's tests when it was saved. */
type TestRun = TestReport & { sourceHash: string; at: string }

export interface DraftSummary {
  id: string
  key: string
  name: string
  version: string
  description: string | null
  icon: string | null
  /** The installed plugin it would change; null for a new plugin. */
  plugin: { id: string; name: string; version: string } | null
  /** "Alex Morgan’s agent (Claude Code)", or "Alex Morgan" for Save draft. */
  by: string
  savedAt: string
  /** How Flare's run of its tests went; null when Flare couldn't run them. */
  tests: { passed: number; failed: number; notRun: number } | null
}

/** What the review shows of the draft it reviews. */
export interface DraftView {
  id: string
  by: string
  savedAt: string
  /** Flare's run of its tests, while it ran against this source. */
  tests: TestReport | null
  /** The version it was written for, when another is installed now. */
  writtenFor: string | null
}

const select = {
  id: true,
  key: true,
  name: true,
  version: true,
  source: true,
  sourceHash: true,
  baseHash: true,
  baseVersion: true,
  testRun: true,
  via: true,
  updatedAt: true,
  pluginId: true,
  plugin: {
    select: { id: true, name: true, version: true, sourceHash: true },
  },
  author: { select: { name: true } },
} satisfies Prisma.PluginDraftSelect
type DraftRow = Prisma.PluginDraftGetPayload<{ select: typeof select }>

const authorName = (row: DraftRow) => row.author.name ?? 'Someone'

/** Who saved it, in words: an account's agent, or the account itself. */
function byWords(row: DraftRow) {
  return row.via ? agentWords(authorName(row), row.via) : authorName(row)
}

/** Where it came from, as the installed plugin will say. */
export function draftOrigin(row: DraftRow): StoredOrigin {
  return row.via
    ? { kind: 'agent', by: authorName(row), via: row.via }
    : { kind: 'editor' }
}

/** The stored test run, only while it ran against the draft's own source. */
function testRunOf(row: DraftRow): TestRun | null {
  const run = row.testRun as unknown as TestRun | null
  return run && run.sourceHash === row.sourceHash ? run : null
}

function summary(row: DraftRow): DraftSummary {
  const read = readPlugin(row.source)
  const manifest = read.ok ? read.manifest : null
  const run = testRunOf(row)
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    version: row.version,
    description: manifest?.description ?? null,
    icon: manifest?.icon ?? null,
    plugin: row.plugin
      ? {
          id: row.plugin.id,
          name: row.plugin.name,
          version: row.plugin.version,
        }
      : null,
    by: byWords(row),
    savedAt: row.updatedAt.toISOString(),
    tests: run
      ? { passed: run.passed, failed: run.failed, notRun: run.notRun }
      : null,
  }
}

/** Drafts waiting for review, newest first. */
export async function listDrafts(): Promise<DraftSummary[]> {
  const rows = await prisma.pluginDraft.findMany({
    select,
    orderBy: { updatedAt: 'desc' },
  })
  return rows.map(summary)
}

/** What the Plugins page shows: the installed plugins, the examples, and drafts waiting. */
export async function pluginsView() {
  const [list, drafts] = await Promise.all([listPlugins(), listDrafts()])
  return { ...list, drafts }
}
export type PluginsView = Awaited<ReturnType<typeof pluginsView>>

export async function loadDraft(id: string): Promise<DraftRow> {
  const row = await prisma.pluginDraft.findUnique({ where: { id }, select })
  if (!row) throw new PluginError('This draft was installed or discarded.', 404)
  return row
}

/**
 * The installed plugin a draft changes: the one it was saved for, or, for
 * a new plugin, one installed since with the same id. Null for a new plugin.
 */
export async function draftTarget(row: DraftRow) {
  if (row.pluginId) return row.pluginId
  const same = await prisma.plugin.findUnique({
    where: { key: row.key },
    select: { id: true },
  })
  return same?.id ?? null
}

export async function draftView(
  row: DraftRow,
  installed: { sourceHash: string } | null
): Promise<DraftView> {
  return {
    id: row.id,
    by: byWords(row),
    savedAt: row.updatedAt.toISOString(),
    tests: testRunOf(row),
    writtenFor:
      installed && row.baseHash && row.baseHash !== installed.sourceHash
        ? row.baseVersion
        : null,
  }
}

/** Runs its tests in the dry-run host; null when the host is busy. */
async function testOnSave(
  authorId: string,
  source: string,
  pluginId: string | undefined
): Promise<TestRun | null> {
  try {
    const report = await testPlugin(authorId, { source, pluginId })
    return { ...report, at: new Date().toISOString() }
  } catch (error) {
    // The account's own dry run, or the host's queue, is full: save without.
    if (error instanceof PluginsBusy) return null
    throw error
  }
}

const tooManyDrafts = () =>
  new PluginError(
    `You have ${DRAFTS.perAuthor} drafts waiting. Install or discard some first.`,
    429
  )

const SAVED_AGAIN =
  'This draft was saved again since you opened it. Open it again to see the new version.'

export type SavedDraft =
  { ok: true; draft: DraftSummary } | { ok: false; problems: PluginProblem[] }

/**
 * Saves a draft for review. Saving the same plugin again replaces the
 * author's earlier draft of it. `pluginId` makes it a new version of that
 * plugin; without one, a plugin installed with the same id is the one it
 * changes. `via` names the agent's connection; null for the editor.
 */
export async function saveDraft(
  authorId: string,
  input: {
    source: string
    pluginId?: string
    via?: string | null
    /** Edit code on a draft: the draft this replaces, unless it was saved again. */
    replaces?: Replaces
  }
): Promise<SavedDraft> {
  if (!pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  const read = readPlugin(input.source)
  if (!read.ok) return { ok: false, problems: read.problems }
  const { manifest } = read
  const target = await prisma.plugin.findUnique({
    where: input.pluginId ? { id: input.pluginId } : { key: manifest.id },
    select: { id: true, sourceHash: true, version: true },
  })
  if (input.pluginId && !target) throw new PluginError('Plugin not found.', 404)
  const sourceHash = hashSource(input.source)
  if (target?.sourceHash === sourceHash)
    throw new PluginError(
      'This is the installed version already. Change something first.',
      409
    )
  const others = { authorId, NOT: { key: manifest.id } }
  // A first look before the tests run; the save counts again under its lock.
  if ((await prisma.pluginDraft.count({ where: others })) >= DRAFTS.perAuthor)
    throw tooManyDrafts()
  const testRun = await testOnSave(authorId, input.source, target?.id)
  const data = {
    pluginId: target?.id ?? null,
    name: manifest.name,
    version: manifest.version,
    source: input.source,
    sourceHash,
    baseHash: target?.sourceHash ?? null,
    baseVersion: target?.version ?? null,
    testRun: testRun
      ? (testRun as unknown as Prisma.InputJsonObject)
      : Prisma.DbNull,
    via: input.via?.slice(0, 120) || null,
  }
  const row = await prisma.$transaction(async (tx) => {
    await lockPluginDrafts(tx, authorId)
    if ((await tx.pluginDraft.count({ where: others })) >= DRAFTS.perAuthor)
      throw tooManyDrafts()
    // Edit code on your own draft: refuse to overwrite a newer save of it.
    const replaces = input.replaces
    if (replaces) {
      const mine = await tx.pluginDraft.findUnique({
        where: { authorId_key: { authorId, key: manifest.id } },
        select: { id: true, sourceHash: true },
      })
      if (mine?.id === replaces.id && mine.sourceHash !== replaces.sourceHash)
        throw new PluginError(SAVED_AGAIN, 409)
    }
    const saved = await tx.pluginDraft.upsert({
      where: { authorId_key: { authorId, key: manifest.id } },
      create: { ...data, key: manifest.id, authorId },
      update: data,
      select,
    })
    if (input.replaces && input.replaces.id !== saved.id)
      await tx.pluginDraft.deleteMany({ where: input.replaces })
    return saved
  })
  setAuditTarget({ type: 'plugin_draft', id: row.id, name: row.name })
  return { ok: true, draft: summary(row) }
}

/**
 * Where Edit code on a draft opens: its source, for the editor of the
 * plugin it changes (`pluginId`) or of a new one (null). Otherwise the page
 * to go to instead: the right editor, or the review that says it's gone.
 */
export async function draftToEdit(
  id: string,
  pluginId: string | null
): Promise<
  { ok: true; draft: Replaces & { source: string } } | { ok: false; to: string }
> {
  const row = await prisma.pluginDraft.findUnique({ where: { id }, select })
  if (!row) return { ok: false, to: draftPage(id) }
  const target = await draftTarget(row)
  if (target !== pluginId) return { ok: false, to: editDraftPage(id, target) }
  return {
    ok: true,
    draft: { id: row.id, source: row.source, sourceHash: row.sourceHash },
  }
}

export async function discardDraft(id: string) {
  const row = await prisma.pluginDraft.findUnique({
    where: { id },
    select: { id: true, name: true },
  })
  if (!row) throw new PluginError('This draft was installed or discarded.', 404)
  setAuditTarget({ type: 'plugin_draft', id: row.id, name: row.name })
  // Gone already when someone installed or discarded it meanwhile.
  await prisma.pluginDraft.deleteMany({ where: { id } })
}
