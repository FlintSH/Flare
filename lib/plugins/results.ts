/**
 * What a plugin's answer means: an upload check's result read and checked
 * against what the plugin was granted, and a test case judged against what it
 * expected. The sandbox returns whatever the plugin returned; nothing here
 * trusts it.
 */
import { folderNameSchema } from '@/lib/folders/schema'
import { tagNameSchema } from '@/lib/tags/schema'

import type { RunEnding } from './background'
import { type Expiry, type UploadChanges, describeChanges } from './changes'
import type { RequestRecord } from './fetch'
import { ACTIONS } from './limits'
import {
  type ActionTestCase,
  type FileTestCase,
  type PluginPermission,
  type PluginTestCase,
  type SettingField,
  type UploadTestCase,
  isActionCase,
  isFileCase,
} from './manifest'
import type { ActionEntry } from './menu'

export { type Expiry, type UploadChanges, describeChanges }

export interface UploadOutcome {
  changes: UploadChanges
  refuse?: string | true
}

/** The upload as a check sees it. */
export interface UploadView {
  name: string
  type: string
  size: number
  folder: string | null
  visibility: 'public' | 'private'
  hasPassword: boolean
}

/** What an action hands back: text to copy, or a message to show. */
export type ActionResult = { copy: string } | { toast: string }

/**
 * Reads what an action returned: nothing, `{ copy }` or `{ toast }`.
 * Anything else fails the run, with a message for the plugin's author.
 */
export function readActionResult(
  value: unknown
): { ok: true; result: ActionResult | null } | { ok: false; message: string } {
  if (value === null || value === undefined) return { ok: true, result: null }
  const fields =
    typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value as object)
      : []
  const result = value as Record<string, unknown>
  if (fields.length === 1 && typeof result.copy === 'string') {
    if (!result.copy.length) return { ok: false, message: 'copy is empty' }
    if (result.copy.length > ACTIONS.copyLength)
      return {
        ok: false,
        message: `copy is longer than ${ACTIONS.copyLength.toLocaleString('en-US')} characters`,
      }
    return { ok: true, result: { copy: result.copy } }
  }
  if (fields.length === 1 && typeof result.toast === 'string') {
    const toast = result.toast.trim()
    if (!toast) return { ok: false, message: 'toast is empty' }
    if (toast.length > ACTIONS.toastLength)
      return {
        ok: false,
        message: `toast is longer than ${ACTIONS.toastLength} characters`,
      }
    return { ok: true, result: { toast } }
  }
  return {
    ok: false,
    message: 'An action returns { copy: text }, { toast: text } or nothing',
  }
}

/** An action's result in words: `Copied “![a](…)”`, `Showed “Posted”`. */
export function actionResultWords(
  result: ActionResult | null,
  tense: 'did' | 'will'
) {
  if (!result) return 'Nothing'
  const text = 'copy' in result ? result.copy : result.toast
  const quoted = `“${text.length > 80 ? `${text.slice(0, 79)}…` : text}”`
  if ('copy' in result)
    return `${tense === 'did' ? 'Copied' : 'Copies'} ${quoted}`
  return `${tense === 'did' ? 'Showed' : 'Shows'} ${quoted}`
}

const MAX_TAGS = 20
const REFUSAL_MAX = 300
const HOUR = 60 * 60 * 1000
const UNITS: Record<string, number> = {
  h: HOUR,
  d: 24 * HOUR,
  w: 7 * 24 * HOUR,
}
/** The longest expiry a plugin can set, about a year. */
const MAX_EXPIRY_MS = 366 * 24 * HOUR

/** `1h`, `30d`, `2w` in milliseconds, or null. */
export function expiryDuration(after: string): number | null {
  const match = /^(\d{1,4})([hdw])$/.exec(after)
  if (!match) return null
  const ms = Number(match[1]) * UNITS[match[2]]
  return ms > 0 && ms <= MAX_EXPIRY_MS ? ms : null
}

function extension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

const NEEDS = {
  name: 'files:organize',
  tags: 'files:organize',
  folder: 'files:organize',
  expires: 'files:organize',
  visibility: 'files:share',
  refuse: 'uploads:refuse',
} as const satisfies Record<string, PluginPermission>

class Invalid extends Error {}

function need(
  permissions: readonly PluginPermission[],
  permission: PluginPermission,
  field: string
) {
  if (!permissions.includes(permission))
    throw new Invalid(
      `${field} needs the ${permission} permission. Add it to permissions.`
    )
}

/**
 * Reads what `onUpload` returned for `upload`. A field the plugin wasn't
 * granted fails the check with a message for its author, so a plugin that
 * only sorts can never refuse.
 */
export function readUploadResult(
  value: unknown,
  upload: UploadView,
  permissions: readonly PluginPermission[],
  /** What the value came from, for messages: a hook's answer or `file.update`. */
  source: 'onUpload' | 'file.update' = 'onUpload'
): { ok: true; outcome: UploadOutcome } | { ok: false; message: string } {
  try {
    if (value === null || value === undefined)
      return { ok: true, outcome: { changes: {} } }
    if (typeof value !== 'object' || Array.isArray(value))
      throw new Invalid(
        source === 'onUpload'
          ? 'onUpload must return an object or nothing'
          : 'file.update needs an object of changes'
      )
    const result = value as Record<string, unknown>
    const changes: UploadChanges = {}
    for (const field of Object.keys(result)) {
      if (source === 'file.update' && field === 'name')
        throw new Invalid('file.update can’t rename a file; onUpload can')
      if (source === 'file.update' && field === 'refuse')
        throw new Invalid('Only onUpload can refuse')
      if (!(field in NEEDS))
        throw new Invalid(
          source === 'onUpload'
            ? `onUpload returned an unknown field, ${field}`
            : `file.update got an unknown field, ${field}`
        )
      if (result[field] === undefined) continue
      need(permissions, NEEDS[field as keyof typeof NEEDS], field)
    }
    if (result.refuse !== undefined && result.refuse !== false) {
      if (result.refuse === true)
        return { ok: true, outcome: { changes, refuse: true } }
      if (typeof result.refuse !== 'string' || !result.refuse.trim())
        throw new Invalid('refuse must be a message or true')
      return {
        ok: true,
        outcome: {
          changes,
          refuse: result.refuse.trim().slice(0, REFUSAL_MAX),
        },
      }
    }
    if (result.name !== undefined) {
      if (typeof result.name !== 'string')
        throw new Invalid('name must be a string')
      const name = result.name.trim()
      if (!name || name.length > 255 || /[\\/\p{Cc}]/u.test(name))
        throw new Invalid('name must be a file name without slashes')
      if (extension(name) !== extension(upload.name))
        throw new Invalid(
          `name must keep the extension ${extension(upload.name) || '(none)'}`
        )
      if (name !== upload.name) changes.name = name
    }
    if (result.folder !== undefined) {
      const folder = folderNameSchema.safeParse(result.folder)
      if (!folder.success)
        throw new Invalid(`folder: ${folder.error.issues[0]?.message}`)
      changes.folder = folder.data
    }
    if (result.tags !== undefined) {
      if (!Array.isArray(result.tags))
        throw new Invalid('tags must be a list of names')
      const tags: string[] = []
      for (const item of result.tags) {
        const tag = tagNameSchema.safeParse(item)
        if (!tag.success)
          throw new Invalid(`tags: ${tag.error.issues[0]?.message}`)
        if (!tags.some((name) => name.toLowerCase() === tag.data.toLowerCase()))
          tags.push(tag.data)
      }
      if (tags.length > MAX_TAGS)
        throw new Invalid(`A check can add at most ${MAX_TAGS} tags`)
      if (tags.length) changes.tags = tags
    }
    if (result.expires !== undefined) {
      const expires = result.expires as Partial<Expiry> | null
      if (
        !expires ||
        typeof expires !== 'object' ||
        typeof expires.after !== 'string' ||
        expiryDuration(expires.after) === null
      )
        throw new Invalid(
          'expires.after must be a duration such as 1h, 30d or 2w, up to a year'
        )
      if (expires.then !== 'delete' && expires.then !== 'private')
        throw new Invalid("expires.then must be 'delete' or 'private'")
      need(
        permissions,
        expires.then === 'delete' ? 'files:delete' : 'files:share',
        `expires.then '${expires.then}'`
      )
      changes.expires = { after: expires.after, then: expires.then }
    }
    if (result.visibility !== undefined) {
      if (result.visibility !== 'private')
        throw new Invalid('Plugins can only make files more private')
      changes.visibility = 'private'
    }
    return { ok: true, outcome: { changes } }
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, message: error.message }
    throw error
  }
}

/** The upload the next check sees, after this one's changes. */
export function applyToView(
  view: UploadView,
  changes: UploadChanges
): UploadView {
  return {
    ...view,
    ...(changes.name && { name: changes.name }),
    ...(changes.folder && { folder: changes.folder }),
    ...(changes.visibility && { visibility: changes.visibility }),
  }
}

/** Several checks' changes together: later names and folders win, tags add up. */
export function combineChanges(
  left: UploadChanges,
  right: UploadChanges
): UploadChanges {
  const tags = [...(left.tags ?? [])]
  for (const tag of right.tags ?? [])
    if (!tags.some((name) => name.toLowerCase() === tag.toLowerCase()))
      tags.push(tag)
  return {
    ...left,
    ...right,
    ...(tags.length && { tags }),
  }
}

/** Which fields changed, for everyone; never the values a plugin chose. */
export function changedFields(changes: UploadChanges) {
  return (Object.keys(changes) as Array<keyof UploadChanges>).filter(
    (field) => changes[field] !== undefined
  )
}

/** A sentence naming only what kind of change it was, for everyone else. */
export function describeChangedFields(fields: readonly string[]): string {
  const words: Record<string, string> = {
    name: 'renamed',
    folder: 'moved',
    tags: 'tagged',
    expires: 'set to expire',
    visibility: 'made private',
  }
  const parts = fields.map((field) => words[field]).filter(Boolean)
  if (!parts.length) return 'No change'
  const sentence =
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return sentence[0].toUpperCase() + sentence.slice(1)
}

/** A test case in words, before it runs: what it uses and what it expects. */
export interface CaseView {
  name: string
  /** The sample upload or file, and anything the case sets. */
  input: string
  expected: string
}

/** A request in words: `POST to discord.com`. */
function requestWords(request: { method?: string; host: string }) {
  return `${request.method ?? 'GET'} to ${request.host}`
}

const OUTCOME_WORDS = { done: 'done', retry: 'retried', failed: 'failed' }

function expectedForFile(expect: FileTestCase['expect']) {
  if (expect === null) return 'Nothing sent, no change'
  const parts = [
    ...(expect.requests ?? []).map(requestWords),
    ...(expect.changes ? [describeChanges(expect.changes)] : []),
    OUTCOME_WORDS[expect.outcome ?? 'done'],
  ]
  const sentence = parts.join(', ')
  return sentence[0].toUpperCase() + sentence.slice(1)
}

/** `POST to discord.com, then shows “Posted”`: what an action sent, then how it ended. */
function afterRequests(sent: string[], end: string) {
  if (!sent.length) return end
  return `${sent.join(', ')}, then ${end === 'Nothing' ? 'done' : end[0].toLowerCase() + end.slice(1)}`
}

function expectedForAction(expect: ActionTestCase['expect']) {
  if (expect === null) return 'Nothing'
  return afterRequests(
    (expect.requests ?? []).map(requestWords),
    expect.outcome === 'failed'
      ? 'Failed'
      : expect.result
        ? actionResultWords(expect.result, 'will')
        : 'Done'
  )
}

function expectedForUpload(expect: UploadTestCase['expect']) {
  if (expect === null) return 'No change'
  if (expect.refuse !== undefined)
    return expect.refuse === true ? 'Refused' : `Refused: ${expect.refuse}`
  return describeChanges(expect.changes ?? {})
}

/** The sample a case runs on: an upload, or a file. */
export function caseSample(test: PluginTestCase) {
  return 'upload' in test ? test.upload : test.file
}

export function describeCase(
  test: PluginTestCase,
  fields: Record<string, SettingField>,
  actions: readonly ActionEntry[] = []
): CaseView {
  const sample = caseSample(test)
  const words = (value: unknown) =>
    Array.isArray(value) ? value.join(', ') : String(value)
  const where = [
    sample.folder && `in ${sample.folder}`,
    sample.visibility === 'private' && 'private',
    sample.hasPassword && 'with a password',
    ...Object.entries(test.settings ?? {}).map(([name, value]) =>
      // A secret's stand-in is still a URL someone may have pasted.
      fields[name]?.type === 'secret'
        ? `with ${fields[name].label} set`
        : fields[name]?.type === 'boolean' && typeof value === 'boolean'
          ? `with ${fields[name].label} ${value ? 'on' : 'off'}`
          : `with ${fields[name]?.label ?? name} set to ${words(value)}`
    ),
    ...(isFileCase(test)
      ? Object.entries(test.respond ?? {}).map(
          ([host, status]) => `${host} answers ${status}`
        )
      : []),
  ].filter(Boolean)
  const picked = isActionCase(test)
    ? `${actions.find((action) => action.key === test.action)?.title ?? test.action} on `
    : ''
  return {
    name: test.name ?? sample.name,
    input: picked + [sample.name, ...where].join(', '),
    expected: isActionCase(test)
      ? expectedForAction(test.expect)
      : isFileCase(test)
        ? expectedForFile(test.expect)
        : expectedForUpload(test.expect),
  }
}

/** What a dry run of one test case produced. */
export type CaseRun =
  | { status: 'ok'; outcome: UploadOutcome; logs: string[] }
  | { status: 'error'; message: string; line?: number; logs: string[] }
  | {
      /** An `onFileReady` case: how the run would end, and what it did. */
      status: 'background'
      ending: RunEnding
      /** Why it failed or would be retried. */
      message?: string
      line?: number
      requests: RequestRecord[]
      changes: UploadChanges
      logs: string[]
    }
  | {
      /** An action's case: how it ended, what it sent and handed back. */
      status: 'action'
      ending: 'done' | 'failed'
      result: ActionResult | null
      message?: string
      line?: number
      requests: RequestRecord[]
      logs: string[]
    }

export interface CaseResult {
  name: string
  pass: boolean
  /** Why it failed, for the author. */
  detail?: string
  /** What the plugin did, in words. */
  got: string
  logs: string[]
}

function sameTags(left: string[] = [], right: string[] = []) {
  const a = left.map((tag) => tag.toLowerCase()).sort()
  const b = right.map((tag) => tag.toLowerCase()).sort()
  return a.length === b.length && a.every((tag, index) => tag === b[index])
}

function sameChanges(expected: UploadChanges, got: UploadChanges) {
  return (
    expected.name === got.name &&
    expected.folder === got.folder &&
    expected.visibility === got.visibility &&
    sameTags(expected.tags, got.tags) &&
    expected.expires?.after === got.expires?.after &&
    expected.expires?.then === got.expires?.then
  )
}

function sameRequests(
  expected: Array<{ method: string; host: string }>,
  got: RequestRecord[]
) {
  return (
    expected.length === got.length &&
    expected.every(
      (request, index) =>
        request.method === got[index].method && request.host === got[index].host
    )
  )
}

function gotWords(run: CaseRun) {
  if (run.status === 'action') {
    const end =
      run.ending === 'failed'
        ? `Failed: ${run.message ?? 'it failed'}${run.line ? ` (line ${run.line})` : ''}`
        : actionResultWords(run.result, 'did')
    return afterRequests(
      run.requests.map(
        (request) => `${requestWords(request)} (${request.status})`
      ),
      end
    )
  }
  if (run.status === 'error')
    return `Failed: ${run.message ?? 'it failed'}${run.line ? ` (line ${run.line})` : ''}`
  if (run.status === 'background') {
    const parts = [
      ...run.requests.map(
        (request) => `${requestWords(request)} (${request.status})`
      ),
      ...(changedFields(run.changes).length
        ? [describeChanges(run.changes)]
        : []),
    ]
    const at = run.line ? ` (line ${run.line})` : ''
    const end =
      run.ending.status === 'done'
        ? parts.length
          ? 'done'
          : 'Nothing sent, no change'
        : `${OUTCOME_WORDS[run.ending.status]}${run.message ? `: ${run.message}${at}` : ''}`
    const sentence = [...parts, end].join(', ')
    return sentence[0].toUpperCase() + sentence.slice(1)
  }
  if (run.outcome.refuse !== undefined)
    return run.outcome.refuse === true
      ? 'Refused'
      : `Refused: ${run.outcome.refuse}`
  return describeChanges(run.outcome.changes)
}

/** Whether an `onFileReady` case did what it said it would. */
function judgeFileCase(
  expect: FileTestCase['expect'],
  run: Extract<CaseRun, { status: 'background' }>
): string | undefined {
  if (expect === null)
    return run.ending.status === 'done' &&
      !run.requests.length &&
      !changedFields(run.changes).length
      ? undefined
      : 'Expected nothing sent and no change'
  const outcome = expect.outcome ?? 'done'
  if (run.ending.status !== outcome)
    return `Expected it to end ${OUTCOME_WORDS[outcome]}`
  if (expect.requests && !sameRequests(expect.requests, run.requests))
    return expect.requests.length
      ? `Expected: ${expect.requests.map(requestWords).join(', ')}`
      : 'Expected no requests'
  if (expect.changes && !sameChanges(expect.changes, run.changes))
    return `Expected: ${describeChanges(expect.changes)}`
  return undefined
}

function sameResult(expected: ActionResult, got: ActionResult | null) {
  if (!got) return false
  return 'copy' in expected
    ? 'copy' in got && got.copy === expected.copy
    : 'toast' in got && got.toast === expected.toast
}

/** Whether an action's case did what it said it would. */
function judgeActionCase(
  expect: ActionTestCase['expect'],
  run: Extract<CaseRun, { status: 'action' }>
): string | undefined {
  if (expect === null)
    return run.ending === 'done' && !run.result && !run.requests.length
      ? undefined
      : 'Expected nothing'
  const outcome = expect.outcome ?? 'done'
  if (run.ending !== outcome) return `Expected it to end ${outcome}`
  if (expect.requests && !sameRequests(expect.requests, run.requests))
    return expect.requests.length
      ? `Expected: ${expect.requests.map(requestWords).join(', ')}`
      : 'Expected no requests'
  if (expect.result && !sameResult(expect.result, run.result))
    return `Expected: ${actionResultWords(expect.result, 'will')}`
  return undefined
}

/** Whether a test case did what it said it would. */
export function judgeCase(test: PluginTestCase, run: CaseRun): CaseResult {
  const name = test.name ?? caseSample(test).name
  const got = gotWords(run)
  const result = (pass: boolean, detail?: string): CaseResult => ({
    name,
    pass,
    got,
    logs: run.logs,
    ...(detail && !pass && { detail }),
  })
  if (run.status === 'action') {
    if (!isActionCase(test)) return result(false, 'Expected a hook to run')
    const problem = judgeActionCase(test.expect, run)
    return result(!problem, problem)
  }
  if (run.status === 'error') return result(false, got)
  if (isActionCase(test)) return result(false, 'Expected an action to run')
  if (run.status === 'background') {
    if (!isFileCase(test)) return result(false, 'Expected an upload check')
    const problem = judgeFileCase(test.expect, run)
    return result(!problem, problem)
  }
  if (isFileCase(test)) return result(false, 'Expected a background run')
  const expect = test.expect
  if (expect === null)
    return result(
      run.outcome.refuse === undefined &&
        changedFields(run.outcome.changes).length === 0,
      'Expected no change'
    )
  if (expect.refuse !== undefined) {
    if (run.outcome.refuse === undefined)
      return result(false, 'Expected a refusal')
    if (expect.refuse === true) return result(true)
    return result(
      run.outcome.refuse === expect.refuse,
      `Expected the refusal “${expect.refuse}”`
    )
  }
  if (run.outcome.refuse !== undefined)
    return result(false, 'Expected no refusal')
  return result(
    sameChanges(expect.changes ?? {}, run.outcome.changes),
    `Expected: ${describeChanges(expect.changes ?? {})}`
  )
}
