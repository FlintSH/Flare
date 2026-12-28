import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import { legacyAppearanceUpdateSchema } from '@/lib/customization/legacy-appearance'
import {
  CLASSIC_PALETTE,
  LEGACY_COLOR_MESSAGE,
  MAX_LEGACY_COLORS,
  defaultClassicColors,
  legacyColors,
  legacyTheme,
} from '@/lib/customization/legacy-palette'
import { customizationSchema } from '@/lib/customization/schema'
import { lockSettings } from '@/lib/database/locks'
import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { emailConfigSchema } from '@/lib/email/schema'
import { HttpError } from '@/lib/http/errors'
import { stripAdminScopes } from '@/lib/integrations/admin-scopes'
import { loggers } from '@/lib/logger'
import { oncePerRequest } from '@/lib/runtime/request-scope'
import { isSetupComplete } from '@/lib/setup/status'
import { storageSettingsSchema } from '@/lib/storage/settings'
import {
  EXPORT_LIFETIME_DEFAULT_HOURS,
  EXPORT_LIFETIME_MAX_HOURS,
} from '@/lib/users/export-shared'

const logger = loggers.config

export const configSchema = z.object({
  version: z.string(),
  settings: z.object({
    customization: customizationSchema.prefault({}),
    email: emailConfigSchema.prefault({}),
    general: z.object({
      setup: z.object({
        completed: z.boolean().default(false),
        completedAt: z
          .union([z.date(), z.string()])
          .nullable()
          .transform((val) =>
            val ? (val instanceof Date ? val : new Date(val)) : null
          )
          .default(null),
      }),
      registrations: z.object({
        enabled: z.boolean(),
        disabledMessage: z.string(),
        // Apply only to people who can invite but cannot create users directly.
        inviteLimits: z
          .object({
            activeInvites: z.number().int().min(1).max(100).default(5),
            usesPerInvite: z.number().int().min(1).max(100).default(1),
            lifetimeDays: z.number().int().min(1).max(365).default(30),
          })
          .prefault({}),
      }),
      storage: z.object({
        provider: z.enum(['local', 's3']).default('local'),
        s3: z.object({
          bucket: z.string().default(''),
          region: z.string().default(''),
          accessKeyId: z.string().default(''),
          secretAccessKey: z.string().default(''),
          endpoint: z
            .string()
            .optional()
            .transform((val) => {
              if (!val) return val
              let normalized = val.replace(/\/+$/, '')
              if (!/^https?:\/\//.test(normalized)) {
                normalized = `https://${normalized}`
              }
              return normalized
            }),
          forcePathStyle: z.boolean().default(false),
        }),
        quotas: z.object({
          enabled: z.boolean(),
          default: z.object({
            value: z.number(),
            unit: z.string(),
          }),
        }),
        maxUploadSize: z.object({
          value: z.number(),
          unit: z.string(),
          unlimited: z.boolean().optional(),
        }),
        /** How long a finished data export stays downloadable. */
        exportLifetimeHours: z
          .number()
          .int()
          .min(1)
          .max(EXPORT_LIFETIME_MAX_HOURS)
          .default(EXPORT_LIFETIME_DEFAULT_HOURS),
      }),
      credits: z.object({
        showFooter: z.boolean(),
      }),
      ocr: z.object({ enabled: z.boolean().default(true) }).prefault({}),
      // Search by what images and videos show, with a model that runs inside
      // Flare. Off until an administrator turns it on, which downloads the
      // model; settings saved before it existed read as off.
      visualSearch: z
        .object({ enabled: z.boolean().default(false) })
        .prefault({}),
      // The MCP server agents connect to. Off until an administrator turns it
      // on; while off, its routes answer as if they did not exist.
      // `administration` lets agents hold the scopes that act on the instance
      // itself; settings saved before it existed read as off.
      mcp: z
        .object({
          enabled: z.boolean().default(false),
          administration: z.boolean().default(false),
        })
        .prefault({}),
      oidc: z
        .object({
          enabled: z.boolean().default(false),
          issuer: z.string().default(''),
          clientId: z.string().default(''),
          clientSecret: z.string().default(''),
          buttonText: z.string().default('Sign in with SSO'),
          autoProvision: z.boolean().default(true),
          requireEmailVerified: z.boolean().default(true),
          enforceSso: z.boolean().default(false),
        })
        .prefault({}),
    }),
    appearance: z.object({
      // Both values reach inline page markup. Unsafe saved values are dropped
      // rather than rejected, so an old configuration can still be read.
      theme: z.unknown().transform(legacyTheme).prefault('dark'),
      favicon: z.string().nullable(),
      customColors: z
        .unknown()
        .transform(legacyColors)
        .transform(defaultClassicColors)
        .prefault({}),
    }),
    advanced: z.object({
      customCSS: z.string(),
      customHead: z.string(),
    }),
  }),
})

export type FlareConfig = z.infer<typeof configSchema>

/** A new instance's settings: the schema's defaults plus the values it can't default. */
export const DEFAULT_CONFIG: FlareConfig = configSchema.parse({
  version: '1.0.0',
  settings: {
    general: {
      setup: {},
      registrations: { enabled: true, disabledMessage: '' },
      storage: {
        s3: { endpoint: '' },
        quotas: { enabled: false, default: { value: 10, unit: 'GB' } },
        maxUploadSize: { value: 100, unit: 'MB' },
      },
      credits: { showFooter: true },
    },
    appearance: { favicon: null, customColors: CLASSIC_PALETTE },
    advanced: { customCSS: '', customHead: '' },
  },
})

const CONFIG_KEY = 'flare_config'

type ConfigClient = Pick<Prisma.TransactionClient, 'config'>

/**
 * The settings document exactly as stored, or null before anything is saved.
 * Read it in a transaction to see what that transaction will write over.
 */
export async function readSavedConfigValue(
  client: ConfigClient
): Promise<unknown> {
  const row = await client.config.findUnique({ where: { key: CONFIG_KEY } })
  return row ? row.value : null
}

/** The saved settings, or the defaults before anything is saved. Invalid saved settings throw. */
export async function readConfig(client: ConfigClient): Promise<FlareConfig> {
  const value = await readSavedConfigValue(client)
  return value === null ? DEFAULT_CONFIG : configSchema.parse(value)
}

/** Whether a stored settings document, read as it is, has administration through MCP on. */
function administrationSaved(value: unknown): boolean {
  const general = (value as { settings?: { general?: { mcp?: unknown } } })
    ?.settings?.general
  return (
    (general?.mcp as { administration?: unknown } | undefined)
      ?.administration === true
  )
}

/**
 * Save `config` as the whole settings document, replacing whatever is saved.
 * Every write of the settings comes through here, so this is where turning
 * administration through MCP off, or on, takes the administration scopes
 * from every credential, in the same transaction.
 */
export async function replaceConfig(
  tx: Prisma.TransactionClient,
  config: FlareConfig
): Promise<FlareConfig> {
  await lockSettings(tx)
  const next = configSchema.parse(config)
  const wasOn = administrationSaved(await readSavedConfigValue(tx))
  await tx.config.upsert({
    where: { key: CONFIG_KEY },
    create: { key: CONFIG_KEY, value: next },
    update: { value: next },
  })
  // Off takes every administration scope away. On does too: nothing can
  // rightly hold one while it was off, so whatever slipped in is not revived.
  const isOn = next.settings.general.mcp.administration
  if (wasOn !== isOn)
    await stripAdminScopes(
      tx,
      isOn ? 'administration-on' : 'administration-off'
    )
  clearRequestConfigRow()
  return next
}

/**
 * Change the saved settings: takes the settings lock, reads them in `tx`,
 * applies `change` and saves the validated result.
 */
export async function changeConfig(
  tx: Prisma.TransactionClient,
  change: (current: FlareConfig) => FlareConfig
): Promise<FlareConfig> {
  await lockSettings(tx)
  return replaceConfig(tx, change(await readConfig(tx)))
}

/**
 * Replace one section as stored and leave the rest untouched, for a feature
 * that validates its own section and must not depend on the others being valid.
 * Returns false, saving nothing, before any settings are saved.
 */
export async function replaceSavedConfigSection(
  tx: Prisma.TransactionClient,
  section: 'email',
  value: unknown
): Promise<boolean> {
  await lockSettings(tx)
  const saved = (await readSavedConfigValue(tx)) as {
    settings?: Record<string, unknown>
  } | null
  if (!saved) return false
  await tx.config.update({
    where: { key: CONFIG_KEY },
    data: {
      value: {
        ...saved,
        settings: { ...saved.settings, [section]: value },
      } as Prisma.InputJsonValue,
    },
  })
  clearRequestConfigRow()
  return true
}

export type ConfigRevision = { id: string; xmin: string }
type CachedConfigRow = ConfigRevision & {
  /** The saved JSON as read, deep-frozen. Parse it; never edit it. */
  value: unknown
  /** `value` as the schema reads it, once a caller needed it. */
  parsed?: ReturnType<typeof configSchema.safeParse>
}
const cache: {
  row?: CachedConfigRow
  /** One revision query for the calls made in the same event-loop turn. */
  revision?: Promise<ConfigRevision | undefined>
  /** One value read for concurrent calls that found the same new revision. */
  loading?: ConfigRevision & { promise: Promise<CachedConfigRow | null> }
} = {}

/**
 * How long a request reuses the row it read. A queue or worker that a request
 * starts stays in that request's scope for as long as it runs, so without a
 * limit it would never see a later change.
 */
const REQUEST_CONFIG_MS = 1_000

type RequestConfigSlot = {
  promise?: Promise<CachedConfigRow | null>
  revision?: ConfigRevision | null
  since: number
}

let inlineRevision: ConfigRevision | null | undefined

function requestConfigSlot(): RequestConfigSlot {
  const now = performance.now()
  const slot = oncePerRequest<RequestConfigSlot>('config:row', () => ({
    since: now,
  }))
  if (now - slot.since > REQUEST_CONFIG_MS) {
    slot.promise = undefined
    slot.revision = undefined
    slot.since = now
  }
  return slot
}

function clearRequestConfigRow() {
  const slot = requestConfigSlot()
  slot.promise = undefined
  slot.revision = undefined
}

/**
 * The cached, already-validated `"Config"` `(id, xmin)` revision, or `null`
 * before settings have been loaded and parsed. Callers that combine a live
 * revision check with a conditional write can match against this revision to
 * guarantee invalid saved settings never trigger side effects.
 */
export function cachedConfigRevision(): ConfigRevision | null {
  return cache.row?.parsed?.success
    ? { id: cache.row.id, xmin: cache.row.xmin }
    : null
}

/**
 * Records a live `"Config"` `(id, xmin)` already observed in the current
 * request's database snapshot, so later `getConfig()` / `getEmailConfig()`
 * calls in the same request reuse the cached row without a second query.
 */
export function noteRequestConfigRevision(
  revision: ConfigRevision | null
): void {
  requestConfigSlot().revision = revision
}

/**
 * Runs `run` with a live `"Config"` `(id, xmin)` already read in the caller's
 * PostgreSQL query, consumed synchronously by the next `readSavedConfigRow()`.
 */
export function withConfigRevision<T>(
  revision: ConfigRevision | null | undefined,
  run: () => T
): T {
  if (revision === undefined) return run()
  const prev = inlineRevision
  inlineRevision = revision
  try {
    return run()
  } finally {
    inlineRevision = prev
  }
}

function sameRevision(
  current: ConfigRevision | undefined,
  revision: ConfigRevision
) {
  return current?.id === revision.id && current.xmin === revision.xmin
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

async function queryRevision(): Promise<ConfigRevision | undefined> {
  const [revision] = await viaDirectPool(
    (query) =>
      query<ConfigRevision>(
        'SELECT "id", xmin::text AS "xmin" FROM "Config" WHERE "key" = $1',
        [CONFIG_KEY]
      ),
    () => prisma.$queryRaw<ConfigRevision[]>`
      SELECT "id", xmin::text AS "xmin" FROM "Config" WHERE "key" = ${CONFIG_KEY}
    `
  )
  return revision
}

/**
 * The row ID plus PostgreSQL's xmin, which every committed write changes,
 * whichever process or replica made it. Calls made in the same event-loop turn,
 * such as the components of one page, share one query that starts after all of
 * them, so its answer still includes every write committed before any of
 * those calls.
 */
function currentRevision() {
  cache.revision ??= new Promise((resolve, reject) =>
    queueMicrotask(() => {
      cache.revision = undefined
      queryRevision().then(resolve, reject)
    })
  )
  return cache.revision
}

async function readValue(): Promise<CachedConfigRow | null> {
  // Read the value with its own revision. A write that lands after the
  // revision check is then caught by the next check rather than hidden.
  const [row] = await prisma.$queryRaw<(ConfigRevision & { value: unknown })[]>`
    SELECT "id", xmin::text AS "xmin", "value" FROM "Config" WHERE "key" = ${CONFIG_KEY}
  `
  if (!row) return null
  const next = { id: row.id, xmin: row.xmin, value: deepFreeze(row.value) }
  cache.row = next
  return next
}

async function loadSavedConfigRow(
  hinted: ConfigRevision | null | undefined
): Promise<CachedConfigRow | null> {
  const revision = hinted !== undefined ? hinted : await currentRevision()
  if (!revision) {
    cache.row = undefined
    return null
  }
  if (cache.row && sameRevision(cache.row, revision)) return cache.row
  if (!cache.loading || !sameRevision(cache.loading, revision)) {
    const promise: Promise<CachedConfigRow | null> = readValue().finally(() => {
      if (cache.loading?.promise === promise) cache.loading = undefined
    })
    cache.loading = { ...revision, promise }
  }
  return cache.loading.promise
}

/**
 * The saved configuration row, reusing the previous read while its revision
 * matches, so a saved change is seen on the next call without an expiry time
 * or explicit invalidation. Memoized per HTTP request, for at most
 * `REQUEST_CONFIG_MS`, and cleared on writes. Database errors propagate.
 */
export async function readSavedConfigRow(): Promise<CachedConfigRow | null> {
  const hinted = inlineRevision
  if (hinted !== undefined) inlineRevision = undefined
  const slot = requestConfigSlot()
  if (slot.promise) return slot.promise
  const effectiveHint = hinted !== undefined ? hinted : slot.revision
  if (effectiveHint && cache.row && sameRevision(cache.row, effectiveHint)) {
    const row = cache.row
    slot.promise = Promise.resolve(row)
    return row
  }
  const pending = loadSavedConfigRow(effectiveHint)
  slot.promise = pending
  pending.catch(() => {
    if (slot.promise === pending) slot.promise = undefined
  })
  return pending
}

/**
 * Stores and returns the defaults, unless some settings are saved. An instance
 * with accounts isn't new but has lost its settings, so its registration stays
 * closed until an administrator opens it.
 */
async function saveDefaultConfig(): Promise<FlareConfig> {
  let config = DEFAULT_CONFIG
  if (await isSetupComplete()) {
    config = structuredClone(DEFAULT_CONFIG)
    config.settings.general.registrations.enabled = false
  }
  await prisma.config.createMany({
    data: { key: CONFIG_KEY, value: config },
    skipDuplicates: true,
  })
  clearRequestConfigRow()
  return config
}

/**
 * The saved settings, or the defaults before anything is saved. Database
 * errors and a saved document the schema refuses propagate: acting on the
 * defaults instead would, for example, open a closed instance's registration
 * or store uploads on local disk.
 */
export async function getConfig(): Promise<FlareConfig> {
  const row = await readSavedConfigRow()
  if (!row) return saveDefaultConfig()
  if (!row.parsed) {
    const parsed = configSchema.safeParse(row.value)
    if (parsed.success) deepFreeze(parsed.data)
    row.parsed = parsed
  }
  if (!row.parsed.success) throw row.parsed.error
  return row.parsed.data
}

/**
 * The settings, or the defaults when they can't be read. Only for the page
 * shell around every page, which renders outside every error boundary: it
 * must still render so the error page can show.
 */
export async function getConfigOrDefaults(): Promise<FlareConfig> {
  try {
    return await getConfig()
  } catch (error) {
    logger.warn('Could not read settings; page shell uses defaults', { error })
    return DEFAULT_CONFIG
  }
}

type ConfigUpdate = {
  version?: string
  settings?: {
    [K in keyof FlareConfig['settings']]?: Partial<FlareConfig['settings'][K]>
  }
}

export const SETTINGS_NOT_SAVED =
  'Could not update settings. Check the values and try again.'

/** A submitted setting was rejected; the message is safe to show to the person saving. */
export class ConfigValidationError extends HttpError {
  constructor(message = SETTINGS_NOT_SAVED, cause?: unknown) {
    super(400, message, cause === undefined ? {} : { cause })
    this.name = 'ConfigValidationError'
  }
}

export function isPlainObject(
  value: unknown
): value is Record<string, unknown> {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  )
}

/** Objects merge key by key at every depth; any other submitted value replaces the saved one. */
function mergeSettings<T>(saved: T, update: unknown): T {
  if (!isPlainObject(saved) || !isPlainObject(update)) return update as T
  const merged: Record<string, unknown> = { ...saved }
  for (const [key, value] of Object.entries(update)) {
    // Assigning this one sets a prototype, and the schema reads its values too.
    if (key === '__proto__') continue
    merged[key] = key in saved ? mergeSettings(saved[key], value) : value
  }
  return merged as T
}

/**
 * Merge a partial update into the saved settings inside `tx`. This takes the
 * settings lock, so `tx` may already hold it or the role-change lock, but
 * none of the locks `lib/database/locks.ts` lists after those. Submitted
 * classic colors merge into the saved palette.
 */
export async function applyConfigUpdate(
  tx: Prisma.TransactionClient,
  update: ConfigUpdate
): Promise<FlareConfig> {
  const appearance = update.settings?.appearance
  if (appearance) {
    const submitted = legacyAppearanceUpdateSchema.safeParse(appearance)
    if (!submitted.success)
      throw new ConfigValidationError(
        submitted.error.issues[0]?.message ?? LEGACY_COLOR_MESSAGE
      )
  }
  const saved = await changeConfig(tx, (current) => {
    const merged = mergeSettings(current, update)
    // Reject a merge past the cap, which reads would otherwise trim without telling anyone.
    if (
      appearance?.customColors &&
      Object.keys(merged.settings.appearance.customColors).length >
        MAX_LEGACY_COLORS
    )
      throw new ConfigValidationError(
        `Classic appearance supports at most ${MAX_LEGACY_COLORS} colors, including colors already saved.`
      )
    // The saved settings passed the schema when they were read, so a merge
    // that fails it carries a submitted value the schema refuses.
    const checked = configSchema.safeParse(merged)
    if (!checked.success)
      throw new ConfigValidationError(undefined, checked.error)
    // Check storage as it will be saved: an update sends only what changed,
    // and a blank key keeps the saved one. Saves that leave storage alone
    // don't check it.
    if (update.settings?.general?.storage) {
      const { storage } = checked.data.settings.general
      const usable = storageSettingsSchema.safeParse(storage)
      if (!usable.success)
        throw new ConfigValidationError(usable.error.issues[0].message)
      checked.data.settings.general.storage = {
        ...storage,
        provider: usable.data.provider,
        s3: { ...storage.s3, ...usable.data.s3 },
      }
    }
    return checked.data
  })
  logger.info('Configuration updated successfully')
  return saved
}
