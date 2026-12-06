import { z } from 'zod'

import type { SettingField } from './manifest'

export type SettingValues = Record<string, unknown>

/** A setting's value as entered, or its default. */
function valueOf(field: SettingField, saved: unknown) {
  return saved === undefined ? field.default : saved
}

/** What a run gets: every field, saved values over defaults. */
export function settingsForRun(
  fields: Record<string, SettingField>,
  saved: SettingValues
): SettingValues {
  const output: SettingValues = {}
  for (const [name, field] of Object.entries(fields)) {
    const value = valueOf(field, saved[name])
    if (value !== undefined) output[name] = value
  }
  return output
}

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
 * a field left out keeps its saved value. Returns the values to save.
 */
export function readSettings(
  fields: Record<string, SettingField>,
  saved: SettingValues,
  entered: SettingValues
): SettingValues {
  const output: SettingValues = {}
  for (const [name, value] of Object.entries(entered)) {
    const field = fields[name]
    if (!field) throw new SettingsInvalid(`Unknown setting ${name}.`, name)
    if (value === null) continue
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
