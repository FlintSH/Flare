import { getConfig } from '@/lib/config'

import { createStorageProvider, savedStorageProvider } from './index'
import { LocalStorageProvider } from './providers/local'
import { s3StorageTarget, sameStorageTarget } from './targets'
import type { StorageTarget } from './targets'
import type { StorageProvider } from './types'

export class StorageTargetChangedError extends Error {}

type TargetSlot = { settings: string; provider: StorageProvider }
const targetSlotKey = Symbol.for('flare.storage.target-s3-provider')
const processState = globalThis as typeof globalThis & {
  [targetSlotKey]?: TargetSlot
}

/** Resolve recorded provenance with current credentials and no backend fallback. */
export async function getStorageProviderForTarget(
  target: StorageTarget
): Promise<StorageProvider> {
  if (target.provider === 'local') return new LocalStorageProvider()
  const { storage } = (await getConfig()).settings.general
  if (!sameStorageTarget(s3StorageTarget(storage.s3), target))
    throw new StorageTargetChangedError()
  // After a switch to local storage, the saved S3 details still reach the
  // files recorded there. Reuse one pooled client per saved S3 config so
  // historical avatars and cleanup jobs do not leak HTTP agents.
  if (storage.provider === 's3') return savedStorageProvider(storage)
  const settings = JSON.stringify(storage.s3)
  let slot = processState[targetSlotKey]
  if (slot?.settings !== settings) {
    slot = {
      settings,
      provider: createStorageProvider({ ...storage, provider: 's3' }),
    }
    processState[targetSlotKey] = slot
  }
  return slot.provider
}
