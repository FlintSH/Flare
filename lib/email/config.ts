import { Prisma } from '@prisma/client'
import { readFileSync } from 'node:fs'

import {
  getConfig,
  readSavedConfigRow,
  readSavedConfigValue,
  replaceSavedConfigSection,
} from '@/lib/config'
import { lockRoleChanges, lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { assertAccessibleAdministrator } from '@/lib/permissions/server'
import { publicOrigin } from '@/lib/security/public-origin'
import {
  assertEmailEncryptionKey,
  decryptSecret,
  encryptSecret,
  isEncryptedSecret,
} from '@/lib/security/secret-box'

import { emailCapabilities } from './eligibility'
import { emailOverrides } from './environment'
import { EmailHttpError } from './errors'
import { effectiveVerificationMode, isEnforcedVerificationMode } from './policy'
import {
  DEFAULT_EMAIL_CONFIG,
  EmailConfig,
  emailConfigSchema,
  redactEmailConfig,
  validateEnabledEmail,
} from './schema'

const SMTP_PURPOSE = 'smtp'

type Environment = Record<string, string | undefined>
type ObjectValue = Record<string, unknown>

function assignPath(object: ObjectValue, path: string, value: unknown) {
  const keys = path.split('.')
  let target = object
  for (const key of keys.slice(0, -1)) target = target[key] as ObjectValue
  target[keys[keys.length - 1]] = value
}

export function resolveEmailConfig(
  saved: unknown,
  env: Environment = process.env,
  options: { decryptPassword?: boolean; testDelivery?: boolean } = {}
): { config: EmailConfig; managedFields: string[] } {
  const config = emailConfigSchema.parse(saved ?? {})
  const managedFields: string[] = []
  for (const { path, name, value: fallback } of emailOverrides(config)) {
    let value = env[name]
    if (env[`${name}_FILE`]) {
      if (value !== undefined)
        throw new Error(`Set only one of ${name} and ${name}_FILE`)
      try {
        value = readFileSync(env[`${name}_FILE`]!, 'utf8').trimEnd()
      } catch {
        throw new Error(`Could not read ${name}_FILE`)
      }
    }
    if (value === undefined) continue
    let parsed: unknown = value
    if (typeof fallback === 'boolean') {
      if (!['true', 'false'].includes(value))
        throw new Error(`${name} must be true or false`)
      parsed = value === 'true'
    } else if (typeof fallback === 'number') {
      if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer`)
      parsed = Number(value)
    } else if (fallback === null && value === '') {
      parsed = null
    }
    assignPath(config, path, parsed)
    managedFields.push(path)
  }
  // Configuring a server never enables sending or account enforcement.
  const serverUrl = publicOrigin(env)
  if (!config.publicUrl && serverUrl)
    config.publicUrl = serverUrl.href.replace(/\/+$/, '')
  // An administrator can explicitly test delivery without changing automatic sending.
  if (options.testDelivery) config.enabled = true
  if (
    options.decryptPassword !== false &&
    config.enabled &&
    !managedFields.includes('smtp.password') &&
    config.smtp.password
  )
    config.smtp.password = decryptSecret(config.smtp.password, SMTP_PURPOSE)
  return { config: emailConfigSchema.parse(config), managedFields }
}

export async function getSavedEmailConfig(
  client: Pick<Prisma.TransactionClient, 'config'> = prisma
): Promise<EmailConfig> {
  // Outside a transaction, reuse the shared read of the saved row; it is
  // re-read whenever the row changes.
  const value =
    client === prisma
      ? (await readSavedConfigRow())?.value
      : await readSavedConfigValue(client)
  const settings = (value as { settings?: { email?: unknown } } | null)
    ?.settings
  // Database errors deliberately propagate instead of relaxing a saved policy.
  return emailConfigSchema.parse(settings?.email ?? {})
}

function validateEffectiveConfig(saved: EmailConfig): EmailConfig {
  const config = resolveEmailConfig(saved).config
  validateEnabledEmail(config)
  if (config.enabled) assertEmailEncryptionKey()
  return config
}

/**
 * The effective settings Flare runs with. Unusable ones, such as an
 * environment that enables email without an SMTP host, are the server's
 * fault, not a requester's: they throw a plain error, which routes log and
 * answer with a 500, instead of the 400 a submitted draft gets.
 */
function effectiveConfig(saved: EmailConfig): EmailConfig {
  try {
    return validateEffectiveConfig(saved)
  } catch (error) {
    if (error instanceof EmailHttpError)
      throw new Error(error.message, { cause: error })
    throw error
  }
}

/** Read policy under the same lock as settings writers, before taking user locks. */
export async function getEmailConfigForUpdate(
  tx: Prisma.TransactionClient
): Promise<EmailConfig> {
  await lockSettings(tx)
  const saved = await getSavedEmailConfig(tx)
  const config = effectiveConfig(saved)
  if (config.verification.appliedMode !== effectiveVerificationMode(config)) {
    const transition = transitionEmailPolicy(saved, config)
    // Persist only server-owned transition state, never environment overrides.
    saved.verification.requiredSince = transition.requiredSince
    saved.verification.graceEndsAt = transition.graceEndsAt
    saved.verification.appliedMode = transition.appliedMode
    if (await replaceSavedConfigSection(tx, 'email', saved))
      return effectiveConfig(saved)
  }
  return config
}

const EMAIL_OVERRIDE_ENV_NAMES = emailOverrides(DEFAULT_EMAIL_CONFIG).map(
  ({ name }) => name
)
const EMAIL_FILE_ENV_NAMES = [
  ...EMAIL_OVERRIDE_ENV_NAMES.map((name) => `${name}_FILE`),
  'FLARE_EMAIL_ENCRYPTION_KEY_FILE',
]
const EMAIL_SCALAR_ENV_NAMES = [
  ...EMAIL_OVERRIDE_ENV_NAMES,
  'NEXTAUTH_URL',
  'FLARE_EMAIL_ENCRYPTION_KEY',
  'NEXTAUTH_SECRET',
]

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) deepFreeze(child)
  }
  return value
}

function captureEmailEnv(
  env: Environment = process.env
): (string | undefined)[] | null {
  for (const fileVar of EMAIL_FILE_ENV_NAMES) {
    if (env[fileVar]) return null
  }
  return EMAIL_SCALAR_ENV_NAMES.map((name) => env[name])
}

function sameEmailEnv(
  a: (string | undefined)[],
  b: (string | undefined)[]
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

// Keyed by the CachedConfigRow instance from readSavedConfigRow(), so every
// committed revision gets a new WeakMap entry automatically and old rows GC.
const cachedEffectiveConfigs = new WeakMap<
  object,
  { env: (string | undefined)[]; config: EmailConfig }
>()

export async function getEmailConfig(): Promise<EmailConfig> {
  const row = await readSavedConfigRow()
  const env = row ? captureEmailEnv() : null
  if (row && env) {
    const cached = cachedEffectiveConfigs.get(row)
    if (cached && sameEmailEnv(cached.env, env)) return cached.config
  }
  const settings = (
    row?.value as { settings?: { email?: unknown } } | null | undefined
  )?.settings
  const config = effectiveConfig(emailConfigSchema.parse(settings?.email ?? {}))
  // A mutation uses getEmailConfigForUpdate directly, keeping policy stable until
  // commit. Ordinary reads take the lock only to record an environment transition.
  if (config.verification.appliedMode !== effectiveVerificationMode(config))
    return prisma.$transaction(getEmailConfigForUpdate)
  if (row && env) {
    const frozen = deepFreeze(config)
    cachedEffectiveConfigs.set(row, { env, config: frozen })
    return frozen
  }
  return config
}

export function transitionEmailPolicy(
  previous: EmailConfig,
  next: EmailConfig,
  now = new Date()
): EmailConfig['verification'] {
  const appliedMode = effectiveVerificationMode(next)
  const prior = previous.verification.appliedMode
  const verification = {
    ...next.verification,
    requiredSince: previous.verification.requiredSince,
    graceEndsAt: previous.verification.graceEndsAt,
    appliedMode,
  }
  if (
    isEnforcedVerificationMode(appliedMode) &&
    (!isEnforcedVerificationMode(prior) || !verification.requiredSince)
  )
    verification.requiredSince = now.toISOString()
  if (appliedMode === 'all_users' && prior !== 'all_users')
    verification.graceEndsAt = new Date(
      now.getTime() + next.verification.graceDays * 86400000
    ).toISOString()
  return verification
}

export async function getEmailSettingsView() {
  const { config, managedFields } = resolveEmailConfig(
    await getSavedEmailConfig()
  )
  return {
    config: redactEmailConfig(config),
    passwordConfigured: Boolean(config.smtp.password),
    managedFields,
  }
}

export async function prepareEmailConfig(
  input: unknown,
  clearPassword = false,
  client: Pick<Prisma.TransactionClient, 'config'> = prisma
) {
  const previous = await getSavedEmailConfig(client)
  const candidate = emailConfigSchema.parse(input)
  const { config: previousEffective, managedFields: managed } =
    resolveEmailConfig(previous, process.env, { decryptPassword: false })
  const managedPaths = new Set(managed)
  // Ignore stale UI values for operator-managed fields; retain their saved fallback.
  for (const { path, value } of emailOverrides(previous))
    if (managedPaths.has(path)) assignPath(candidate, path, value)
  const smtpTargetChanged =
    candidate.smtp.host.toLowerCase() !== previous.smtp.host.toLowerCase() ||
    candidate.smtp.port !== previous.smtp.port ||
    candidate.smtp.security !== previous.smtp.security ||
    candidate.smtp.username !== previous.smtp.username
  if (managedPaths.has('smtp.password')) {
    // An environment-managed SMTP password must not be redirected to a different
    // host, port, transport security mode, or username than the saved one.
    if (previousEffective.smtp.password && smtpTargetChanged)
      throw new EmailHttpError(
        'SMTP host, port, security, and username cannot be changed while the SMTP password is managed by the environment'
      )
  } else {
    if (clearPassword) candidate.smtp.password = ''
    else if (!candidate.smtp.password) {
      if (previous.smtp.password && smtpTargetChanged)
        throw new EmailHttpError(
          'Re-enter or clear the SMTP password when changing the SMTP host, port, security, or username'
        )
      candidate.smtp.password = previous.smtp.password
    } else {
      if (isEncryptedSecret(candidate.smtp.password))
        throw new EmailHttpError(
          'Enter a new SMTP password, not an encrypted value'
        )
      candidate.smtp.password = encryptSecret(
        candidate.smtp.password,
        SMTP_PURPOSE
      )
    }
  }
  candidate.verification.requiredSince = previous.verification.requiredSince
  candidate.verification.graceEndsAt = previous.verification.graceEndsAt
  candidate.verification.appliedMode = previous.verification.appliedMode
  return {
    candidate,
    previous,
    effective: resolveEmailConfig(candidate).config,
  }
}

/**
 * Builds the document `saveEmailConfig` saves from the saved one, once the
 * locks are held, so a change merged onto it cannot overwrite a save that
 * landed in between. It may also refuse, with `tx` to read what it needs
 * under the same locks.
 */
export type EmailConfigBuilder = (
  saved: EmailConfig,
  tx: Prisma.TransactionClient
) => unknown

/** A switch to verifying every account that nobody confirmed, with the settings it would bring. */
export class VerifyEveryoneUnconfirmed extends EmailHttpError {
  constructor(readonly effective: EmailConfig) {
    super(
      'Review affected existing users and confirm applying verification to them'
    )
  }
}

/** Saves a whole email settings document, or what an `EmailConfigBuilder` makes. */
export async function saveEmailConfig(
  input: unknown,
  options: { clearPassword?: boolean; applyToExisting?: boolean } = {}
) {
  // Prepare against the latest saved settings while serializing policy changes
  // with account mutations and all other JSON settings writers.
  await prisma.$transaction(async (tx) => {
    await lockRoleChanges(tx)
    const document =
      typeof input === 'function'
        ? await (input as EmailConfigBuilder)(await getSavedEmailConfig(tx), tx)
        : input
    const { candidate, previous, effective } = await prepareEmailConfig(
      document,
      options.clearPassword,
      tx
    )
    if (
      effective.enabled &&
      effective.verification.mode === 'all_users' &&
      previous.verification.appliedMode !== 'all_users'
    ) {
      if (!options.applyToExisting)
        throw new VerifyEveryoneUnconfirmed(redactEmailConfig(effective))
    }
    const transition = transitionEmailPolicy(previous, effective)
    candidate.verification.requiredSince = transition.requiredSince
    candidate.verification.graceEndsAt = transition.graceEndsAt
    candidate.verification.appliedMode = transition.appliedMode
    validateEffectiveConfig(candidate)
    const finalConfig = resolveEmailConfig(candidate).config
    if (finalConfig.enabled && finalConfig.verification.mode === 'all_users') {
      await assertAccessibleAdministrator(tx, finalConfig)
    }
    if (!(await replaceSavedConfigSection(tx, 'email', candidate)))
      throw new EmailHttpError(
        'Complete instance setup before configuring email'
      )
    if (!finalConfig.enabled) {
      await tx.mailOutbox.updateMany({
        where: { status: { in: ['pending', 'processing'] } },
        data: {
          status: 'cancelled',
          payload: '',
          lastError: 'Email sending disabled',
          leaseUntil: null,
          leaseId: null,
        },
      })
    }
  })
  return getEmailSettingsView()
}

export async function getEmailCapabilities() {
  const config = await getEmailConfig()
  return emailCapabilities(config, (await getConfig()).settings.general.oidc)
}
