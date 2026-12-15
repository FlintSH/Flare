import { type FlareConfig, getConfig } from '@/lib/config'
import { loggers } from '@/lib/logger'

import { LocalStorageProvider } from './providers/local'
import { S3StorageProvider } from './providers/s3'
import { storageSettingsSchema } from './settings'
import type { StorageProvider } from './types'

const logger = loggers.storage

export type { StorageProvider, RangeOptions } from './types'
export { LocalStorageProvider, S3StorageProvider }

type SavedStorage = Pick<
  FlareConfig['settings']['general']['storage'],
  'provider' | 's3'
>

/** Saved storage settings no provider can be built from, such as S3 without a bucket. */
export class StorageSettingsError extends Error {
  constructor(reason: string) {
    super(`The saved storage settings can't be used: ${reason}`)
    this.name = 'StorageSettingsError'
  }
}

/**
 * Whether `error` is a {@link StorageSettingsError}. Checked by name: the
 * provider cache is shared across route bundles, each with its own copy of
 * the class, so `instanceof` misses an error another bundle cached.
 */
export function isStorageSettingsError(error: unknown): boolean {
  return error instanceof Error && error.name === 'StorageSettingsError'
}

/** Settings it can't use throw; no other backend stands in. */
export function createStorageProvider(storage: SavedStorage): StorageProvider {
  const settings = storageSettingsSchema.safeParse(storage)
  if (!settings.success)
    throw new StorageSettingsError(settings.error.issues[0].message)
  const { provider, s3 } = settings.data
  return provider === 's3'
    ? new S3StorageProvider({ ...s3, endpoint: s3.endpoint || undefined })
    : new LocalStorageProvider()
}

type ProviderSlot = { settings: string } & (
  { provider: StorageProvider } | { error: unknown }
)

// Route bundles each load their own copy of this module; the process keeps
// one active provider slot and one shared S3 client slot across switches.
const slotKey = Symbol.for('flare.storage.provider')
const s3SlotKey = Symbol.for('flare.storage.s3-provider')
const processState = globalThis as typeof globalThis & {
  [slotKey]?: ProviderSlot
  [s3SlotKey]?: { settings: string; provider: StorageProvider }
}

/**
 * Reuse one pooled S3 provider per exact saved S3 configuration across both
 * active storage and historical-target lookups, retiring idle sockets when the
 * configuration changes.
 */
export function savedS3Provider(storage: SavedStorage): StorageProvider {
  const settings = JSON.stringify(storage.s3)
  let slot = processState[s3SlotKey]
  if (slot?.settings !== settings) {
    const previous = slot?.provider
    const provider = createStorageProvider({ ...storage, provider: 's3' })
    slot = { settings, provider }
    processState[s3SlotKey] = slot
    const active = processState[slotKey]
    if (
      previous &&
      active &&
      'provider' in active &&
      active.provider === previous
    )
      processState[slotKey] = undefined
    previous?.retire?.()
  }
  return slot.provider
}

/**
 * The provider for the saved storage settings `storage`, shared by the whole
 * process and rebuilt on the first call after a save changes them. Settings
 * that can't be used throw on every call and are logged once.
 */
export function savedStorageProvider(storage: SavedStorage): StorageProvider {
  const settings = JSON.stringify([storage.provider, storage.s3])
  let slot = processState[slotKey]
  if (slot?.settings !== settings) {
    const previous = slot && 'provider' in slot ? slot.provider : undefined
    try {
      const provider =
        storage.provider === 's3'
          ? savedS3Provider(storage)
          : createStorageProvider(storage)
      slot = { settings, provider }
      logger.info(`Using ${storage.provider} storage`, {
        ...(storage.provider === 's3' && {
          bucket: storage.s3.bucket,
          region: storage.s3.region,
          endpoint: storage.s3.endpoint,
        }),
      })
      if (previous && previous !== provider) {
        if (processState[s3SlotKey]?.provider === previous)
          processState[s3SlotKey] = undefined
        previous.retire?.()
      }
    } catch (error) {
      logger.error('Storage is unavailable until its settings are fixed', error)
      slot = { settings, error }
    }
    processState[slotKey] = slot
  }
  if ('error' in slot) throw slot.error
  return slot.provider
}

export async function getStorageProvider(): Promise<StorageProvider> {
  return savedStorageProvider((await getConfig()).settings.general.storage)
}
