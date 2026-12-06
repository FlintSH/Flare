import { deepEqual } from 'fast-equals'

import type { FlareConfig } from './index'

// Portable settings: the part of an instance's settings that can move to
// another instance, or be kept in a file. Paths are the settings schema's own,
// relative to `settings`. Secrets, storage targets, email, appearance, setup,
// sign-in, custom code, roles and accounts are never part of it.

/** The format's version, written into every document. */
export const PORTABLE_VERSION = 1

/** Each path a document may set. Some are a whole value, such as a size. */
export const PORTABLE_PATHS = [
  'general.registrations.enabled',
  'general.registrations.disabledMessage',
  'general.registrations.inviteLimits.activeInvites',
  'general.registrations.inviteLimits.usesPerInvite',
  'general.registrations.inviteLimits.lifetimeDays',
  'general.features.pastes',
  'general.features.shortLinks',
  'general.features.folderSharing',
  'general.features.webhooks',
  'general.frontDoor',
  'general.pages.terms',
  'general.pages.privacy',
  'general.pages.contact',
  'general.ocr.enabled',
  'general.visualSearch.enabled',
  'general.storage.maxUploadSize',
  'general.storage.everyoneUploadSize',
  'general.storage.quotas.enabled',
  'general.storage.quotas.default',
  'general.storage.uploadDefaults.visibility',
  'general.storage.uploadDefaults.expiration',
  'general.storage.uploadDefaults.expiryAction',
  'general.storage.uploadDefaults.randomizeFileUrls',
] as const
export type PortablePath = (typeof PORTABLE_PATHS)[number]

const PATHS: readonly string[] = PORTABLE_PATHS

/** Each portable setting's name as Settings shows it. */
export const PORTABLE_LABELS: Record<PortablePath, string> = {
  'general.registrations.enabled': 'Allow registrations',
  'general.registrations.disabledMessage': 'Registration disabled message',
  'general.registrations.inviteLimits.activeInvites':
    'Active invites per person',
  'general.registrations.inviteLimits.usesPerInvite': 'Uses per invite',
  'general.registrations.inviteLimits.lifetimeDays': 'Longest invite expiry',
  'general.features.pastes': 'Pastes',
  'general.features.shortLinks': 'Short links',
  'general.features.folderSharing': 'Folder sharing',
  'general.features.webhooks': 'Webhooks',
  'general.frontDoor': 'Front door',
  'general.pages.terms': 'Terms',
  'general.pages.privacy': 'Privacy',
  'general.pages.contact': 'Contact',
  'general.ocr.enabled': 'Read text in images',
  'general.visualSearch.enabled': 'Visual search',
  'general.storage.maxUploadSize': 'Maximum upload size',
  'general.storage.everyoneUploadSize': 'Everyone’s largest file',
  'general.storage.quotas.enabled': 'Everyone’s storage limit',
  'general.storage.quotas.default': 'Storage per account',
  'general.storage.uploadDefaults.visibility': 'Visibility of new uploads',
  'general.storage.uploadDefaults.expiration': 'Expiry of new uploads',
  'general.storage.uploadDefaults.expiryAction':
    'What happens when a file expires',
  'general.storage.uploadDefaults.randomizeFileUrls': 'Names in links',
}

/** A settings document: what `settings` holds at each path it names. */
export type PortableDocument = {
  version: typeof PORTABLE_VERSION
  /** Only a config file has one; it decides whether the file is applied. */
  revision?: number
  settings: Record<string, unknown>
}

/** The values a document sets, by path, in the order of `PORTABLE_PATHS`. */
export type PortableValues = Map<PortablePath, unknown>

/** A document that can't be read, with the reason in words. */
export class PortableSettingsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortableSettingsError'
  }
}

export function valueAt(settings: unknown, path: string): unknown {
  let value = settings
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object') return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

function setAt(
  settings: Record<string, unknown>,
  path: string,
  value: unknown
) {
  const keys = path.split('.')
  let parent = settings
  for (const key of keys.slice(0, -1)) {
    const next = parent[key]
    if (!next || typeof next !== 'object' || Array.isArray(next))
      parent[key] = {}
    parent = parent[key] as Record<string, unknown>
  }
  parent[keys[keys.length - 1]] = value
}

/** Every portable setting, as `config` has it. */
export function exportSettings(config: FlareConfig): PortableDocument {
  const settings: Record<string, unknown> = {}
  for (const path of PORTABLE_PATHS)
    setAt(settings, path, structuredClone(valueAt(config.settings, path)))
  return { version: PORTABLE_VERSION, settings }
}

/**
 * Reads a document's values. Every key must lead to a portable path: anything
 * else is refused by name, so a document never quietly does less than it says.
 * The values themselves are checked when they are applied, by the settings
 * schema.
 */
export function readPortableSettings(
  input: unknown,
  { requireRevision = false } = {}
): { revision?: number; values: PortableValues } {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new PortableSettingsError('A settings file is a JSON object.')
  const { version, revision, settings, ...rest } = input as Record<
    string,
    unknown
  >
  const extra = Object.keys(rest)
  if (extra.length)
    throw new PortableSettingsError(
      `A settings file has only version, revision and settings; it also has ${extra.join(', ')}.`
    )
  if (version !== PORTABLE_VERSION)
    throw new PortableSettingsError(
      `This Flare reads settings files of version ${PORTABLE_VERSION}; this one is ${JSON.stringify(version)}.`
    )
  if (revision !== undefined || requireRevision) {
    if (!Number.isSafeInteger(revision) || (revision as number) < 1)
      throw new PortableSettingsError(
        requireRevision
          ? 'A config file needs a revision: a whole number from 1, raised each time the file changes.'
          : 'revision must be a whole number from 1.'
      )
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings))
    throw new PortableSettingsError('settings must be a JSON object.')
  const values: PortableValues = new Map()
  const walk = (value: unknown, prefix: string) => {
    if (PATHS.includes(prefix)) {
      values.set(prefix as PortablePath, value)
      return
    }
    const portableBelow = PATHS.some((path) => path.startsWith(`${prefix}.`))
    if (
      !portableBelow ||
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value)
    )
      throw new PortableSettingsError(
        `${prefix} isn't a setting a settings file can change.`
      )
    for (const [key, entry] of Object.entries(value))
      walk(entry, `${prefix}.${key}`)
  }
  for (const [key, entry] of Object.entries(settings)) walk(entry, key)
  return {
    revision: revision as number | undefined,
    values: new Map(
      PORTABLE_PATHS.filter((path) => values.has(path)).map((path) => [
        path,
        values.get(path),
      ])
    ),
  }
}

/** `config` with each value set; check the result against the schema. */
export function withPortableValues(
  config: FlareConfig,
  values: PortableValues
): FlareConfig {
  const next = structuredClone(config)
  for (const [path, value] of values)
    setAt(
      next.settings as unknown as Record<string, unknown>,
      path,
      structuredClone(value)
    )
  return next
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * The first key inside a document's values that the settings schema dropped,
 * such as `units` in a size, as a path; null when there is none. Call it with
 * the config the schema returned, so a mistyped key is refused by name rather
 * than ignored.
 */
export function strayKey(
  values: PortableValues,
  parsed: FlareConfig
): string | null {
  const find = (value: unknown, kept: unknown, path: string): string | null => {
    if (!isRecord(value)) return null
    for (const [key, entry] of Object.entries(value)) {
      if (!isRecord(kept) || !(key in kept)) return `${path}.${key}`
      const stray = find(entry, kept[key], `${path}.${key}`)
      if (stray) return stray
    }
    return null
  }
  for (const [path, value] of values) {
    const stray = find(value, valueAt(parsed.settings, path), path)
    if (stray) return stray
  }
  return null
}

/** A value as JSON with every object's keys in order, for comparing. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (isRecord(value))
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export type PortableChange = { path: PortablePath; from: unknown; to: unknown }

/** What differs between two settings at `paths`, path by path. */
export function portableChanges(
  before: FlareConfig,
  after: FlareConfig,
  paths: Iterable<PortablePath> = PORTABLE_PATHS
): PortableChange[] {
  const changes: PortableChange[] = []
  for (const path of paths) {
    const from = valueAt(before.settings, path)
    const to = valueAt(after.settings, path)
    if (!deepEqual(from, to)) changes.push({ path, from, to })
  }
  return changes
}

/** Whether `path` is pinned itself or sits inside a pinned value. */
export function isPinnedPath(pinned: readonly string[], path: string) {
  return pinned.some(
    (entry) =>
      entry === path ||
      entry.startsWith(`${path}.`) ||
      path.startsWith(`${entry}.`)
  )
}
