import { createHash } from 'node:crypto'
import { z } from 'zod'

import { decryptSecret, encryptSecret } from '@/lib/security/secret-box'

import type { SettingField } from './manifest'

export type SettingValues = Record<string, unknown>

/** What the secret box binds a saved secret setting to. */
const SECRET_PURPOSE = 'plugins.secret.v1'
const SECRET_MAX_LENGTH = 2048

/** A secret setting as saved: its value, encrypted. */
type SavedSecret = { secret: string }

function isSavedSecret(value: unknown): value is SavedSecret {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SavedSecret).secret === 'string'
  )
}

/** A setting's value as entered, or its default. */
function valueOf(field: SettingField, saved: unknown) {
  return saved === undefined && 'default' in field ? field.default : saved
}

/**
 * What a run gets: every field, saved values over defaults. A saved secret
 * becomes a marker the sandbox turns into a handle; its value stays here
 * (`secretValues`).
 */
export function settingsForRun(
  fields: Record<string, SettingField>,
  saved: SettingValues
): SettingValues {
  const output: SettingValues = {}
  for (const [name, field] of Object.entries(fields)) {
    if (field.type === 'secret') {
      if (isSavedSecret(saved[name]))
        output[name] = { secret: true, label: name }
      continue
    }
    const value = valueOf(field, saved[name])
    if (value !== undefined) output[name] = value
  }
  return output
}

/**
 * What the settings form shows: saved values over defaults, and `true` for a
 * secret that has a value, never the value.
 */
export function settingsForView(
  fields: Record<string, SettingField>,
  saved: SettingValues
): SettingValues {
  const output: SettingValues = {}
  for (const [name, field] of Object.entries(fields)) {
    if (field.type === 'secret') {
      if (isSavedSecret(saved[name])) output[name] = true
      continue
    }
    const value = valueOf(field, saved[name])
    if (value !== undefined) output[name] = value
  }
  return output
}

/** The saved secrets' values, for the requests a run sends. */
export function secretValues(
  fields: Record<string, SettingField>,
  saved: SettingValues
): Record<string, string> {
  const output: Record<string, string> = {}
  for (const [name, field] of Object.entries(fields)) {
    const value = saved[name]
    if (field.type === 'secret' && isSavedSecret(value))
      output[name] = decryptSecret(value.secret, SECRET_PURPOSE)
  }
  return output
}

/**
 * A secret setting is a URL `fetch` sends to, such as a webhook. It must be
 * HTTPS, carry no user name or password, and be on a host the plugin may
 * send to, so a mistyped one is caught when it's saved.
 */
function readSecretUrl(
  field: SettingField,
  value: unknown,
  network: readonly string[]
): string {
  const invalid = (reason: string) =>
    new SettingsInvalidReason(`${field.label}: ${reason}`)
  if (typeof value !== 'string' || !value.trim()) throw invalid('enter a URL')
  const text = value.trim()
  if (text.length > SECRET_MAX_LENGTH) throw invalid('this URL is too long')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw invalid('enter a full URL, starting with https://')
  }
  if (url.protocol !== 'https:')
    throw invalid('enter a full URL, starting with https://')
  if (url.username || url.password)
    throw invalid('use a URL without a user name or password')
  if (url.port) throw invalid('use a URL without a port')
  if (!network.includes(url.hostname))
    throw invalid(
      `this plugin can only send to ${network.join(', ')}, not ${url.hostname}`
    )
  return url.href
}

class SettingsInvalidReason extends Error {}

function fieldSchema(field: SettingField) {
  switch (field.type) {
    case 'text':
      return z.string().max(2000)
    case 'folder':
      return z.string().trim().max(80)
    case 'number': {
      let schema = z.number()
      if (field.min !== undefined) schema = schema.min(field.min)
      if (field.max !== undefined) schema = schema.max(field.max)
      return schema
    }
    case 'boolean':
      return z.boolean()
    case 'select':
      return z.enum(field.options as [string, ...string[]])
    case 'list':
      return z.array(z.string().trim().min(1).max(200)).max(100)
    case 'secret':
      throw new Error('Secrets are read by readSecretUrl')
  }
}

export class SettingsInvalid extends Error {
  constructor(
    message: string,
    readonly field: string
  ) {
    super(message)
  }
}

/**
 * Checks values entered for a plugin's settings. Unknown fields are refused;
 * a field left out keeps its saved value. Returns the values to save, with
 * secrets encrypted.
 */
export function readSettings(
  fields: Record<string, SettingField>,
  saved: SettingValues,
  entered: SettingValues,
  network: readonly string[] = []
): SettingValues {
  const output: SettingValues = {}
  for (const [name, value] of Object.entries(entered)) {
    const field = fields[name]
    if (!field) throw new SettingsInvalid(`Unknown setting ${name}.`, name)
    if (value === null) continue
    if (field.type === 'secret') {
      try {
        output[name] = {
          secret: encryptSecret(
            readSecretUrl(field, value, network),
            SECRET_PURPOSE
          ),
        } satisfies SavedSecret
      } catch (error) {
        if (error instanceof SettingsInvalidReason)
          throw new SettingsInvalid(error.message, name)
        throw error
      }
      continue
    }
    const parsed = fieldSchema(field).safeParse(value)
    if (!parsed.success)
      throw new SettingsInvalid(
        `${field.label}: ${parsed.error.issues[0]?.message ?? 'invalid value'}`,
        name
      )
    output[name] = parsed.data
  }
  for (const [name, value] of Object.entries(saved))
    if (fields[name] && !(name in entered)) output[name] = value
  return output
}

/**
 * Saved values a new version keeps: each one whose setting it still has,
 * of the same kind and still valid. A secret stays a secret, and with
 * `network` only while its host is still one the plugin may send to;
 * `clearSecrets` drops them all, for an update that may send to new hosts.
 */
export function carrySettings(
  fields: Record<string, SettingField>,
  saved: SettingValues,
  {
    clearSecrets = false,
    network,
  }: { clearSecrets?: boolean; network?: readonly string[] } = {}
): SettingValues {
  const output: SettingValues = {}
  for (const [name, value] of Object.entries(saved)) {
    const field = fields[name]
    if (!field) continue
    if (field.type === 'secret') {
      if (
        isSavedSecret(value) &&
        !clearSecrets &&
        (!network || sendsTo(value, network))
      )
        output[name] = value
      continue
    }
    if (fieldSchema(field).safeParse(value).success) output[name] = value
  }
  return output
}

/** Whether a saved secret's URL is on one of `network`'s hosts. */
function sendsTo(value: SavedSecret, network: readonly string[]) {
  try {
    const url = new URL(decryptSecret(value.secret, SECRET_PURPOSE))
    return network.includes(url.hostname)
  } catch {
    // Unreadable, such as after the key changed: it has to be entered again.
    return false
  }
}

/**
 * A fingerprint of a plugin's saved settings, secrets as stored. An update
 * applies only to the settings its review saw.
 */
export function settingsHash(saved: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(saved ?? {}))
    .digest('hex')
}

/** The secret settings that have a value saved, by name. */
export function savedSecrets(
  fields: Record<string, SettingField>,
  saved: SettingValues
): string[] {
  return Object.entries(fields)
    .filter(
      ([name, field]) => field.type === 'secret' && isSavedSecret(saved[name])
    )
    .map(([name]) => name)
}

/** Required settings without a value; the plugin can't be turned on until they have one. */
export function missingSettings(
  fields: Record<string, SettingField>,
  saved: SettingValues
): string[] {
  return Object.entries(fields)
    .filter(([name, field]) => {
      if (!field.required) return false
      const value = valueOf(field, saved[name])
      return (
        value === undefined ||
        value === '' ||
        (Array.isArray(value) && value.length === 0)
      )
    })
    .map(([name]) => name)
}
