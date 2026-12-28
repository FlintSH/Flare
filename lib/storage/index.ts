import { type FlareConfig, getConfig } from '@/lib/config'
import { loggers } from '@/lib/logger'

import { LocalStorageProvider } from './providers/local'
import { storageSettingsSchema } from './settings'
import type { StorageProvider } from './types'

const logger = loggers.storage

export type { StorageProvider, RangeOptions } from './types'
export { LocalStorageProvider }

/** The AWS SDK takes megabytes of memory, so only S3 storage loads it. */
let s3Module: typeof import('./providers/s3') | undefined

/** Must finish before a provider for S3 settings is built. */
export async function loadS3Provider(): Promise<void> {
  s3Module ??= await import('./providers/s3')
}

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

/** Settings it can't use throw; no other backend stands in. */
export function createStorageProvider(storage: SavedStorage): StorageProvider {
  const settings = storageSettingsSchema.safeParse(storage)
  if (!settings.success)
    throw new StorageSettingsError(settings.error.issues[0].message)
  const { provider, s3 } = settings.data
  return provider === 's3'
    ? new s3Module!.S3StorageProvider({
        ...s3,
        endpoint: s3.endpoint || undefined,
      })
    : new LocalStorageProvider()
}

type ProviderSlot = { settings: string; ref?: SavedStorage } & (
  { provider: StorageProvider } | { error: unknown }
)

// One active provider and one shared S3 client, kept across switches.
let activeSlot: ProviderSlot | undefined
let s3Slot: { settings: string; provider: StorageProvider } | undefined

/**
 * Reuse one pooled S3 provider per exact saved S3 configuration across both
 * active storage and historical-target lookups, retiring idle sockets when the
 * configuration changes.
 */
export function savedS3Provider(storage: SavedStorage): StorageProvider {
  const settings = JSON.stringify(storage.s3)
  if (s3Slot?.settings !== settings) {
    const previous = s3Slot?.provider
    const provider = createStorageProvider({ ...storage, provider: 's3' })
    s3Slot = { settings, provider }
    if (
      previous &&
      activeSlot &&
      'provider' in activeSlot &&
      activeSlot.provider === previous
    )
      activeSlot = undefined
    previous?.retire?.()
  }
  return s3Slot.provider
}

/**
 * The provider for the saved storage settings `storage`, shared by the whole
 * process and rebuilt on the first call after a save changes them. Settings
 * that can't be used throw on every call and are logged once.
 */
export function savedStorageProvider(storage: SavedStorage): StorageProvider {
  if (activeSlot?.ref === storage) {
    if ('error' in activeSlot) throw activeSlot.error
    return activeSlot.provider
  }
  const settings = JSON.stringify([storage.provider, storage.s3])
  const ref = Object.isFrozen(storage) ? storage : undefined
  let slot = activeSlot
  if (slot?.settings !== settings) {
    const previous = slot && 'provider' in slot ? slot.provider : undefined
    try {
      const provider =
        storage.provider === 's3'
          ? savedS3Provider(storage)
          : createStorageProvider(storage)
      slot = { settings, ref, provider }
      logger.info(`Using ${storage.provider} storage`, {
        ...(storage.provider === 's3' && {
          bucket: storage.s3.bucket,
          region: storage.s3.region,
          endpoint: storage.s3.endpoint,
        }),
      })
      if (previous && previous !== provider) {
        if (s3Slot?.provider === previous) s3Slot = undefined
        previous.retire?.()
      }
    } catch (error) {
      logger.error('Storage is unavailable until its settings are fixed', error)
      slot = { settings, ref, error }
    }
    activeSlot = slot
  } else if (ref && !slot.ref) {
    slot.ref = ref
  }
  if ('error' in slot) throw slot.error
  return slot.provider
}

export async function getStorageProvider(
  config?: FlareConfig
): Promise<StorageProvider> {
  const { storage } = (config ?? (await getConfig())).settings.general
  if (storage.provider === 's3') await loadS3Provider()
  return savedStorageProvider(storage)
}
