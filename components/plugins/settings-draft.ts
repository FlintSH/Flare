/**
 * A plugin's settings while someone edits them, and the values a form
 * sends. Shared by the review screen and the Plugins page.
 */
import type { SettingField } from '@/lib/plugins/manifest'

export interface SettingRow {
  name: string
  field: SettingField
  /** For a secret, `true` when one is saved: its value never reaches the page. */
  value: unknown
}

/** What a settings form holds while someone edits it: text for text boxes, a boolean for switches. */
export type SettingsDraft = Record<string, string | boolean>

export function draftFor(rows: SettingRow[]): SettingsDraft {
  return Object.fromEntries(
    rows.map(({ name, field, value }) => [
      name,
      field.type === 'boolean'
        ? value === true
        : field.type === 'secret'
          ? ''
          : Array.isArray(value)
            ? value.join(', ')
            : value === null || value === undefined
              ? ''
              : String(value),
    ])
  )
}

/**
 * The values to send for a draft. An emptied text, folder or number goes
 * back to its default; an emptied list stays empty. A secret is sent only
 * when someone typed a new one, so a saved one stays as it is.
 */
export function valuesFor(rows: SettingRow[], draft: SettingsDraft) {
  const values: Record<string, unknown> = {}
  for (const { name, field } of rows) {
    const entered = draft[name]
    if (typeof entered === 'boolean') {
      values[name] = entered
      continue
    }
    const text = entered.trim()
    if (field.type === 'secret') {
      if (text) values[name] = text
      continue
    }
    if (field.type === 'list')
      values[name] = text
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
    else if (!text) values[name] = null
    else if (field.type === 'number') values[name] = Number(text)
    else values[name] = text
  }
  return values
}
