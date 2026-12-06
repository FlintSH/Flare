import type { Prisma } from '@prisma/client'

import { HttpError } from '@/lib/http/errors'

import {
  ConfigValidationError,
  configSchema,
  readConfig,
  readConfigFilePins,
  replaceConfig,
} from './index'
import {
  type PortableChange,
  PortableSettingsError,
  isPinnedPath,
  portableChanges,
  readPortableSettings,
  strayKey,
  withPortableValues,
} from './portable'

/** One setting an import changes, and whether the config file holds it. */
export type SettingsImportChange = PortableChange & { pinned: boolean }

export type SettingsImportResult = {
  changes: SettingsImportChange[]
  /** Whether the changes were saved; a preview never saves. */
  applied: boolean
}

/**
 * Compares a settings file with the saved settings and, when `apply` is set,
 * saves what it changes. The values go through the settings schema and
 * `replaceConfig` like any other save, so a setting the config file pinned
 * is refused there. Settings the file leaves out stay as they are.
 */
export async function importSettings(
  tx: Prisma.TransactionClient,
  document: unknown,
  { apply }: { apply: boolean }
): Promise<SettingsImportResult> {
  let values
  try {
    ;({ values } = readPortableSettings(document))
  } catch (error) {
    if (error instanceof PortableSettingsError)
      throw new HttpError(400, error.message)
    throw error
  }
  if (!values.size) throw new HttpError(400, 'This settings file sets nothing.')
  const current = await readConfig(tx)
  const checked = configSchema.safeParse(withPortableValues(current, values))
  if (!checked.success) {
    const issue = checked.error.issues[0]
    const path = issue?.path.slice(1).join('.')
    throw new ConfigValidationError(
      path && issue ? `${path}: ${issue.message}` : undefined,
      checked.error
    )
  }
  const stray = strayKey(values, checked.data)
  if (stray)
    throw new HttpError(
      400,
      `${stray} isn't a setting a settings file can change.`
    )
  const pinned = (await readConfigFilePins(tx))?.paths ?? []
  const changes = portableChanges(current, checked.data, values.keys()).map(
    (change) => ({ ...change, pinned: isPinnedPath(pinned, change.path) })
  )
  if (!apply || !changes.length) return { changes, applied: false }
  await replaceConfig(tx, checked.data)
  return { changes, applied: true }
}
