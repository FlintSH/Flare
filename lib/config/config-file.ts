import { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

import {
  type ConfigFilePins,
  configSchema,
  readConfig,
  readConfigFilePins,
  replaceConfig,
  writeConfigFilePins,
} from './index'
import {
  PortableSettingsError,
  type PortableValues,
  canonicalJson,
  readPortableSettings,
  strayKey,
  withPortableValues,
} from './portable'

const logger = loggers.config

/** The environment variable naming the config file. */
export const CONFIG_FILE_ENV = 'FLARE_CONFIG_FILE'

/** A config file that stops the server from starting, and why. */
export class ConfigFileError extends Error {
  constructor(message: string) {
    super(`${CONFIG_FILE_ENV}: ${message}`)
    this.name = 'ConfigFileError'
  }
}

/**
 * The paths and values a file sets, hashed in one canonical form, so the
 * order the file writes paths or keys in makes no difference.
 */
export function configFileDigest(values: PortableValues): string {
  return createHash('sha256')
    .update(canonicalJson(Object.fromEntries(values)))
    .digest('hex')
}

async function readConfigFile(path: string) {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new ConfigFileError(
      `can't read ${path}: ${(error as NodeJS.ErrnoException).code ?? String(error)}`
    )
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new ConfigFileError(
      `${path} isn't valid JSON: ${(error as Error).message}`
    )
  }
  try {
    const { revision, values } = readPortableSettings(json, {
      requireRevision: true,
    })
    return { revision: revision!, values }
  } catch (error) {
    if (error instanceof PortableSettingsError)
      throw new ConfigFileError(`${path}: ${error.message}`)
    throw error
  }
}

export type ConfigFileOutcome =
  | { kind: 'none' }
  | { kind: 'unpinned'; paths: number }
  | { kind: 'applied'; revision: number; paths: number; changed: boolean }
  | { kind: 'current'; revision: number }
  | { kind: 'older'; revision: number; saved: number }

/**
 * Applies the config file named by `FLARE_CONFIG_FILE`, once per revision,
 * and records its paths as pinned. A higher revision than the one applied
 * replaces it; a lower one is skipped with a warning, since a newer
 * deployment already applied its own; the same revision with different
 * contents is an error, so replicas from two deployments can't take turns.
 * Without the variable, pins from an earlier file are dropped and their
 * values kept.
 */
export async function applyConfigFile(
  env: Record<string, string | undefined> = process.env,
  client: Pick<typeof prisma, '$transaction'> = prisma
): Promise<ConfigFileOutcome> {
  const path = env[CONFIG_FILE_ENV]?.trim()
  const file = path ? await readConfigFile(path) : null
  return client.$transaction(async (tx) => {
    // Every replica takes turns here and with every other settings save.
    await lockSettings(tx)
    const pins = await readConfigFilePins(tx)
    if (!file) {
      if (!pins) return { kind: 'none' }
      await writeConfigFilePins(tx, null)
      return { kind: 'unpinned', paths: pins.paths.length }
    }
    const digest = configFileDigest(file.values)
    if (pins && file.revision < pins.revision)
      return { kind: 'older', revision: file.revision, saved: pins.revision }
    if (pins && file.revision === pins.revision) {
      if (pins.digest !== digest)
        throw new ConfigFileError(
          `revision ${file.revision} was already applied with different contents. Raise the revision whenever the file changes.`
        )
      return { kind: 'current', revision: file.revision }
    }
    const current = await readConfig(tx)
    const checked = configSchema.safeParse(
      withPortableValues(current, file.values)
    )
    if (!checked.success) {
      const issue = checked.error.issues[0]
      throw new ConfigFileError(
        `${path}: settings.${issue.path.slice(1).join('.')}: ${issue.message}`
      )
    }
    const stray = strayKey(file.values, checked.data)
    if (stray)
      throw new ConfigFileError(
        `${path}: ${stray} isn't a setting a settings file can change.`
      )
    await replaceConfig(tx, checked.data, { fromConfigFile: true })
    const next: ConfigFilePins = {
      revision: file.revision,
      digest,
      paths: [...file.values.keys()],
    }
    await writeConfigFilePins(tx, next)
    return {
      kind: 'applied',
      revision: file.revision,
      paths: next.paths.length,
      changed: JSON.stringify(current) !== JSON.stringify(checked.data),
    }
  })
}

function report(outcome: ConfigFileOutcome) {
  if (outcome.kind === 'applied')
    logger.info('Applied the config file', {
      revision: outcome.revision,
      settings: outcome.paths,
    })
  else if (outcome.kind === 'older')
    logger.warn(
      `Skipped the config file: its revision ${outcome.revision} is older than revision ${outcome.saved}, which another deployment applied`
    )
  else if (outcome.kind === 'unpinned')
    logger.warn(
      `${CONFIG_FILE_ENV} is not set, so the ${outcome.paths} settings an earlier config file set can be changed in Settings again`
    )
  return outcome
}

const RETRY_MS = 2_000
const WAIT_MS = 120_000
const MAX_RETRY_MS = 60_000

/** Whether an error means the database isn't reachable yet. */
function databaseStarting(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientInitializationError ||
    (error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P1001', 'P1002', 'P1017'].includes(error.code))
  )
}

/**
 * Without a config file, releases what an earlier one held, in the
 * background. While the database is out of reach it keeps trying, so a
 * database that comes back later doesn't leave settings held until the
 * next restart.
 */
async function releaseHeldSettings(
  env: Record<string, string | undefined>,
  client: Pick<typeof prisma, '$transaction'>,
  retry: number
) {
  for (let wait = retry; ; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
    try {
      report(await applyConfigFile(env, client))
      return
    } catch (error) {
      if (!databaseStarting(error)) {
        logger.warn('Could not release settings an earlier config file set', {
          error: String(error),
        })
        return
      }
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

/**
 * Applies the config file at startup, waiting up to two minutes for the
 * database while it starts, and logs what happened. A file that can't be
 * applied throws, which stops the server.
 */
export async function applyConfigFileAtStartup(
  env: Record<string, string | undefined> = process.env,
  {
    wait = WAIT_MS,
    retry = RETRY_MS,
    client = prisma,
  }: {
    wait?: number
    retry?: number
    client?: Pick<typeof prisma, '$transaction'>
  } = {}
): Promise<ConfigFileOutcome | null> {
  // Without a file there is nothing to wait for: an instance that never used
  // one starts as before, even while the database is down. Pins an earlier
  // file left are dropped once the database answers.
  if (!env[CONFIG_FILE_ENV]?.trim()) {
    void releaseHeldSettings(env, client, retry)
    return null
  }
  const started = Date.now()
  for (;;) {
    try {
      return report(await applyConfigFile(env, client))
    } catch (error) {
      if (!databaseStarting(error) || Date.now() - started >= wait) throw error
      logger.info('Waiting for the database to apply the config file')
      await new Promise((resolve) => setTimeout(resolve, retry))
    }
  }
}
