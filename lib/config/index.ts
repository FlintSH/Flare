import type { Prisma } from '@prisma/client'
import type { InputJsonValue } from '@prisma/client/runtime/library'
import { deepEqual } from 'fast-equals'
import { z } from 'zod'

import {
  CLASSIC_PALETTE,
  LEGACY_COLOR_MESSAGE,
  MAX_LEGACY_COLORS,
  defaultClassicColors,
  legacyAppearanceUpdateSchema,
  legacyColors,
  legacyTheme,
} from '@/lib/customization/legacy-appearance'
import { customizationSchema } from '@/lib/customization/schema'
import { lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { emailConfigSchema } from '@/lib/email/schema'
import { HttpError } from '@/lib/http/errors'
import { INSTANCE_PAGE_MAX } from '@/lib/instance-pages'
import { stripAdminScopes } from '@/lib/integrations/admin-scopes'
import { cancelUnsentDeliveries } from '@/lib/integrations/webhook-cutoff'
import { loggers } from '@/lib/logger'
import { storageSettingsSchema } from '@/lib/storage/settings'

import { valueAt } from './portable'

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
        }),
        // The largest file the Everyone role allows. Null follows the
        // instance's maximum upload size; settings saved before it existed
        // read as null, so upgrading changes nothing.
        everyoneUploadSize: z
          .object({ value: z.number().positive(), unit: z.enum(['MB', 'GB']) })
          .nullable()
          .default(null),
        // What a new upload gets when the account, its upload profile and
        // the request leave a choice open. Settings saved before these
        // existed read as Flare's built-in defaults, so upgrading changes
        // nothing.
        uploadDefaults: z
          .object({
            visibility: z.enum(['PUBLIC', 'PRIVATE']).default('PUBLIC'),
            expiration: z
              .enum(['DISABLED', 'HOUR', 'DAY', 'WEEK', 'MONTH'])
              .default('DISABLED'),
            expiryAction: z.enum(['DELETE', 'SET_PRIVATE']).default('DELETE'),
            randomizeFileUrls: z.boolean().default(false),
          })
          .prefault({}),
      }),
      credits: z.object({
        showFooter: z.boolean(),
      }),
      // Parts of Flare an instance can turn off. Off stops making new ones;
      // what already exists keeps working. Settings saved before these
      // existed read as on.
      features: z
        .object({
          pastes: z.boolean().default(true),
          shortLinks: z.boolean().default(true),
          folderSharing: z.boolean().default(true),
          webhooks: z.boolean().default(true),
        })
        .prefault({}),
      // What a signed-out visitor to `/` sees: the sign-in page, as before
      // this existed, or a welcome page with the instance's brand.
      frontDoor: z.enum(['signIn', 'welcome']).default('signIn'),
      // The instance's Terms, Privacy and Contact pages, as plain text. An
      // empty one isn't served or linked.
      pages: z
        .object({
          terms: z.string().trim().max(INSTANCE_PAGE_MAX).default(''),
          privacy: z.string().trim().max(INSTANCE_PAGE_MAX).default(''),
          contact: z.string().trim().max(INSTANCE_PAGE_MAX).default(''),
        })
        .prefault({}),
      ocr: z.object({
        enabled: z.boolean().default(true),
      }),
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
      ocr: {},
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

/** Whether a stored settings document, read as it is, has webhooks on; on unless saved off. */
function webhooksSaved(value: unknown): boolean {
  const general = (value as { settings?: { general?: { features?: unknown } } })
    ?.settings?.general
  return (
    (general?.features as { webhooks?: unknown } | undefined)?.webhooks !==
    false
  )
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

/** The row that records what the config file set, beside the settings. */
const PINS_KEY = 'flare_config_file'

/** What the config file last applied: its revision, contents and paths. */
export type ConfigFilePins = {
  revision: number
  /** A digest of the paths and values it set, to tell two files apart. */
  digest: string
  /** The settings paths it set, which only the file may change. */
  paths: string[]
}

const pinsSchema = z.object({
  revision: z.number().int().min(1),
  digest: z.string(),
  paths: z.array(z.string()),
})

/** What the config file pinned, or null when no file has been applied. */
export async function readConfigFilePins(
  client: ConfigClient
): Promise<ConfigFilePins | null> {
  const row = await client.config.findUnique({ where: { key: PINS_KEY } })
  return row ? pinsSchema.parse(row.value) : null
}

/** Records what the config file pinned; null forgets it. Hold the settings lock. */
export async function writeConfigFilePins(
  tx: Prisma.TransactionClient,
  pins: ConfigFilePins | null
) {
  if (!pins) {
    await tx.config.deleteMany({ where: { key: PINS_KEY } })
    return
  }
  await tx.config.upsert({
    where: { key: PINS_KEY },
    create: { key: PINS_KEY, value: pins as InputJsonValue },
    update: { value: pins as InputJsonValue },
  })
}

/** A save that would change a setting the config file holds. */
export class PinnedSettingError extends HttpError {
  constructor(readonly path: string) {
    super(
      409,
      `${path} is set by the config file (FLARE_CONFIG_FILE), so it can't be changed here. Change it in the file instead.`,
      { body: { code: 'pinned', path } }
    )
    this.name = 'PinnedSettingError'
  }
}

/**
 * Save `config` as the whole settings document, replacing whatever is saved.
 * Every write of the settings comes through here, so this is where turning
 * administration through MCP off, or on, takes the administration scopes
 * from every credential, in the same transaction. It is also where a change
 * to a setting the config file pinned is refused, whoever asks; repeating a
 * pinned value is no change. Only applying the file itself may change one.
 */
export async function replaceConfig(
  tx: Prisma.TransactionClient,
  config: FlareConfig,
  { fromConfigFile = false }: { fromConfigFile?: boolean } = {}
): Promise<FlareConfig> {
  await lockSettings(tx)
  const next = configSchema.parse(config)
  const saved = await readSavedConfigValue(tx)
  if (!fromConfigFile) {
    const pins = await readConfigFilePins(tx)
    if (pins?.paths.length) {
      const current =
        saved === null ? DEFAULT_CONFIG : configSchema.parse(saved)
      const changed = pins.paths.find(
        (path) =>
          !deepEqual(
            valueAt(current.settings, path),
            valueAt(next.settings, path)
          )
      )
      if (changed) throw new PinnedSettingError(changed)
    }
  }
  const wasOn = administrationSaved(saved)
  await tx.config.upsert({
    where: { key: CONFIG_KEY },
    create: { key: CONFIG_KEY, value: next as InputJsonValue },
    update: { value: next as InputJsonValue },
  })
  // Off takes every administration scope away. On does too: nothing can
  // rightly hold one while it was off, so whatever slipped in is not revived.
  const isOn = next.settings.general.mcp.administration
  if (wasOn !== isOn)
    await stripAdminScopes(
      tx,
      isOn ? 'administration-on' : 'administration-off'
    )
  // Turning webhooks off cancels everything not yet sent, whoever saves it.
  if (webhooksSaved(saved) && !next.settings.general.features.webhooks)
    await cancelUnsentDeliveries(tx)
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
  return true
}

type ConfigRevision = { id: string; xmin: string }
type CachedConfigRow = ConfigRevision & {
  /** The saved JSON as read, deep-frozen. Parse it; never edit it. */
  value: unknown
}
type ConfigCacheState = {
  row?: CachedConfigRow
  /** One revision query for the calls made in the same event-loop turn. */
  revision?: Promise<ConfigRevision | undefined>
  /** One value read for concurrent calls that found the same new revision. */
  loading?: ConfigRevision & { promise: Promise<CachedConfigRow | null> }
}

// One copy per process, shared by every route bundle that loads this module.
const stateKey = Symbol.for('flare.config.saved-row')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: ConfigCacheState
}
const cache = (processState[stateKey] ??= {})

function sameRevision(
  current: ConfigRevision | undefined,
  revision: ConfigRevision
) {
  return current?.id === revision.id && current.xmin === revision.xmin
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

async function queryRevision(): Promise<ConfigRevision | undefined> {
  const [revision] = await prisma.$queryRaw<ConfigRevision[]>`
    SELECT "id", xmin::text AS "xmin" FROM "Config" WHERE "key" = ${CONFIG_KEY}
  `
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
    setImmediate(() => {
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

/**
 * The saved configuration row, reusing the previous read while its revision
 * matches, so a saved change is seen on the next call without an expiry time
 * or explicit invalidation. Database errors propagate.
 */
export async function readSavedConfigRow(): Promise<CachedConfigRow | null> {
  const revision = await currentRevision()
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

// The row is shared by the whole process, but each route bundle loads its own
// copy of this module, and a development reload brings a new schema, so each
// copy keeps the parse its own schema made.
const parsedRows = new WeakMap<
  CachedConfigRow,
  { config: FlareConfig } | { error: unknown }
>()

function parseSavedConfig(row: CachedConfigRow): FlareConfig {
  let parsed = parsedRows.get(row)
  if (!parsed) {
    try {
      // Shared by every caller until the row changes, so make it read-only.
      parsed = { config: deepFreeze(configSchema.parse(row.value)) }
    } catch (error) {
      // The same saved value always fails the same way; report it without re-parsing.
      parsed = { error }
    }
    parsedRows.set(row, parsed)
  }
  if ('error' in parsed) throw parsed.error
  return parsed.config
}

/**
 * The saved settings, or the defaults before anything is saved. Database
 * errors and a saved document the schema refuses propagate: acting on the
 * defaults instead would, for example, open a closed instance's registration
 * or store uploads on local disk.
 */
export async function getConfig(): Promise<FlareConfig> {
  const row = await readSavedConfigRow()
  if (row) return parseSavedConfig(row)
  // The start script's config migration saves the defaults; this covers a
  // database it hasn't prepared.
  await prisma.config.createMany({
    data: { key: CONFIG_KEY, value: DEFAULT_CONFIG as InputJsonValue },
    skipDuplicates: true,
  })
  return DEFAULT_CONFIG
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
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
  for (const [key, value] of Object.entries(update))
    merged[key] = key in saved ? mergeSettings(saved[key], value) : value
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
    const { advanced } = checked.data.settings
    if (update.settings?.advanced?.customCSS !== undefined)
      advanced.customCSS = advanced.customCSS.replace(/\n{3,}/g, '\n\n').trim()
    return checked.data
  })
  logger.info('Configuration updated successfully')
  return saved
}

export async function updateConfig(update: ConfigUpdate): Promise<FlareConfig> {
  return prisma.$transaction((tx) => applyConfigUpdate(tx, update))
}
