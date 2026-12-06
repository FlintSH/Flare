/**
 * What a plugin's answer means: an upload check's result read and checked
 * against what the plugin was granted, and a test case judged against what it
 * expected. The sandbox returns whatever the plugin returned; nothing here
 * trusts it.
 */
import { folderNameSchema } from '@/lib/folders/schema'
import { tagNameSchema } from '@/lib/tags/schema'

import type { PluginPermission, PluginTestCase, SettingField } from './manifest'

export type Expiry = { after: string; then: 'delete' | 'private' }

export interface UploadChanges {
  name?: string
  tags?: string[]
  folder?: string
  expires?: Expiry
  visibility?: 'private'
}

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
  permissions: readonly PluginPermission[]
): { ok: true; outcome: UploadOutcome } | { ok: false; message: string } {
  try {
    if (value === null || value === undefined)
      return { ok: true, outcome: { changes: {} } }
    if (typeof value !== 'object' || Array.isArray(value))
      throw new Invalid('onUpload must return an object or nothing')
    const result = value as Record<string, unknown>
    const changes: UploadChanges = {}
    for (const field of Object.keys(result)) {
      if (!(field in NEEDS))
        throw new Invalid(`onUpload returned an unknown field, ${field}`)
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

/** A sentence for the values, shown only to the person the run acted for. */
export function describeChanges(changes: UploadChanges): string {
  const parts: string[] = []
  if (changes.name) parts.push(`renamed to ${changes.name}`)
  if (changes.folder) parts.push(`moved to ${changes.folder}`)
  if (changes.tags?.length) parts.push(`tagged ${changes.tags.join(', ')}`)
  if (changes.expires)
    parts.push(
      `set to ${changes.expires.then === 'delete' ? 'be deleted' : 'become private'} after ${changes.expires.after}`
    )
  if (changes.visibility) parts.push('made private')
  const sentence = parts.join(', ')
  return sentence ? sentence[0].toUpperCase() + sentence.slice(1) : 'No change'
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

/** A test case in words, before it runs: what it uploads and what it expects. */
export interface CaseView {
  name: string
  upload: string
  expected: string
}

export function describeCase(
  test: PluginTestCase,
  fields: Record<string, SettingField>
): CaseView {
  const { upload, expect } = test
  const words = (value: unknown) =>
    Array.isArray(value) ? value.join(', ') : String(value)
  const where = [
    upload.folder && `in ${upload.folder}`,
    upload.visibility === 'private' && 'private',
    upload.hasPassword && 'with a password',
    ...Object.entries(test.settings ?? {}).map(
      ([name, value]) =>
        `with ${fields[name]?.label ?? name} set to ${words(value)}`
    ),
  ].filter(Boolean)
  return {
    name: test.name ?? upload.name,
    upload: [upload.name, ...where].join(', '),
    expected:
      expect === null
        ? 'No change'
        : expect.refuse !== undefined
          ? expect.refuse === true
            ? 'Refused'
            : `Refused: ${expect.refuse}`
          : describeChanges(expect.changes ?? {}),
  }
}

/** What a dry run of one test case produced. */
export type CaseRun =
  | { status: 'ok'; outcome: UploadOutcome; logs: string[] }
  | { status: 'error'; message: string; line?: number; logs: string[] }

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

function gotWords(run: CaseRun) {
  if (run.status === 'error')
    return `Failed: ${run.message}${run.line ? ` (line ${run.line})` : ''}`
  if (run.outcome.refuse !== undefined)
    return run.outcome.refuse === true
      ? 'Refused'
      : `Refused: ${run.outcome.refuse}`
  return describeChanges(run.outcome.changes)
}

/** Whether a test case did what it said it would. */
export function judgeCase(test: PluginTestCase, run: CaseRun): CaseResult {
  const name = test.name ?? test.upload.name
  const got = gotWords(run)
  const result = (pass: boolean, detail?: string): CaseResult => ({
    name,
    pass,
    got,
    logs: run.logs,
    ...(detail && !pass && { detail }),
  })
  if (run.status === 'error') return result(false, got)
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
