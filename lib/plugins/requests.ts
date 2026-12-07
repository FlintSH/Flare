/**
 * The request bodies that carry a plugin's source, shared by the install,
 * inspect, update and try routes.
 */
import { z } from 'zod'

import { EXAMPLES } from './examples'

/** Room for a 1 MB source written as a JSON string, escapes and all. */
export const SOURCE_BODY_LIMIT = 2 * 1024 * 1024 + 64 * 1024

const source = z
  .string()
  .min(1)
  .max(1024 * 1024)
const settings = z.record(z.string(), z.unknown())

export const hash = z.string().regex(/^[a-f0-9]{64}$/)

const example = { example: z.enum(EXAMPLES) }
const link = { link: z.string().min(1).max(2048) }
const written = {
  source,
  from: z.enum(['file', 'editor']),
  name: z.string().max(200).optional(),
}

const installing = {
  /** The source the admin reviewed. */
  sourceHash: hash,
  enabled: z.boolean(),
  settings: settings.optional(),
}

export const installInput = z.union([
  z.strictObject({ ...example, ...installing }),
  z.strictObject({ ...link, ...installing }),
  z.strictObject({ ...written, ...installing }),
])

/** Review it as a new version of this plugin. */
const pluginId = { pluginId: z.string().min(1).max(64).optional() }

export const inspectInput = z.union([
  z.strictObject({ ...example, ...pluginId }),
  z.strictObject({ ...link, ...pluginId }),
  z.strictObject({ ...written, ...pluginId }),
  /** Check for update: the plugin's link fetched again, or Flare's copy. */
  z.strictObject({
    pluginId: z.string().min(1).max(64),
    latest: z.literal(true),
  }),
])

const applying = {
  sourceHash: hash,
  /** The installed version the admin compared it with. */
  installedHash: hash,
  /** The saved settings the review saw (`update.settingsHash`). */
  settingsHash: hash,
  settings: settings.optional(),
  secrets: z.enum(['keep', 'clear']).optional(),
}

export const updateInput = z.union([
  z.strictObject({ source, from: z.literal('editor'), ...applying }),
  z.strictObject({ latest: z.literal(true), ...applying }),
])

export const trialInput = z.strictObject({
  source,
  trigger: z.enum(['upload', 'fileReady']),
  /** An upload to try it on. */
  sample: z
    .strictObject({
      name: z.string().trim().min(1).max(255),
      type: z.string().trim().min(1).max(255),
      size: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    })
    .optional(),
  /** One of the person's own files, for a file-ready hook. */
  fileId: z.string().min(1).max(64).optional(),
  settings: settings.optional(),
})
