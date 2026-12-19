import { HttpError } from '@/lib/http/errors'
import { s3StorageTarget, sameStorageTarget } from '@/lib/storage/targets'

import { type FlareConfig, configSchema } from './index'
import { oidcIssuer } from './oidc'
import type { SettingsPatch } from './patch'

type Storage = FlareConfig['settings']['general']['storage']
type StoragePatch = NonNullable<
  NonNullable<SettingsPatch['general']>['storage']
>

/** The endpoint as the settings will save it, so a comparison sees what is saved. */
const savedEndpoint = (value: string | undefined) =>
  configSchema.shape.settings.shape.general.shape.storage.shape.s3.shape.endpoint.parse(
    value
  )

const DESTINATION_FIELDS = [
  'bucket',
  'region',
  'endpoint',
  'forcePathStyle',
] as const

export type StorageDestinationField = (typeof DESTINATION_FIELDS)[number]

/** What a storage patch does to where files go. */
export function storageChange(saved: Storage, patch: StoragePatch) {
  const provider = patch.provider ?? saved.provider
  const s3 = {
    ...saved.s3,
    ...patch.s3,
    endpoint:
      patch.s3?.endpoint === undefined
        ? saved.s3.endpoint
        : savedEndpoint(patch.s3.endpoint),
  }
  const before = s3StorageTarget(saved.s3)
  const after = s3StorageTarget(s3)
  const fields = sameStorageTarget(before, after)
    ? []
    : DESTINATION_FIELDS.filter((field) => {
        const a = before[field]
        const b = after[field]
        return typeof a === 'string' && typeof b === 'string'
          ? a.trim() !== b.trim()
          : a !== b
      })
  return {
    providerFrom: saved.provider,
    providerTo: provider,
    s3Fields: fields,
    /**
     * Whether saved keys would reach a destination they were not saved
     * for: another bucket, region, endpoint or addressing, or S3 taking
     * over uploads. A switch to local storage sends them nowhere new; they
     * stay with the unchanged S3 destination for the files stored there.
     */
    keysMove:
      fields.length > 0 || (provider === 's3' && saved.provider !== 's3'),
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether the destination fields a request sent have the types the schema saves. */
function wellTypedStorage(storage: unknown): storage is StoragePatch {
  if (!isObject(storage)) return false
  if (storage.provider !== undefined && typeof storage.provider !== 'string')
    return false
  if (storage.s3 === undefined) return true
  const s3 = storage.s3
  if (!isObject(s3)) return false
  return (
    ['bucket', 'region', 'endpoint', 'accessKeyId', 'secretAccessKey'].every(
      (field) => s3[field] === undefined || typeof s3[field] === 'string'
    ) &&
    (s3.forcePathStyle === undefined || typeof s3.forcePathStyle === 'boolean')
  )
}

/** Whether a patch keeps saved S3 keys for a destination they were not saved for. */
export function storageKeysMove(saved: Storage, patch: StoragePatch) {
  const change = storageChange(saved, patch)
  const savedKeys = Boolean(saved.s3.accessKeyId || saved.s3.secretAccessKey)
  const bothGiven = Boolean(patch.s3?.accessKeyId && patch.s3?.secretAccessKey)
  return { change, moves: change.keysMove && savedKeys && !bothGiven }
}

/** Whether a patch keeps the saved OIDC client secret for a different issuer. */
export function oidcSecretMoves(
  saved: FlareConfig['settings']['general']['oidc'],
  patch: NonNullable<NonNullable<SettingsPatch['general']>['oidc']>
) {
  if (patch.issuer === undefined || patch.clientSecret) return false
  if (!saved.clientSecret) return false
  return oidcIssuer({ issuer: patch.issuer.trim() }) !== oidcIssuer(saved)
}

/**
 * Refuses a settings change that would send a saved secret somewhere it was
 * not saved for. Blank secret fields keep the saved value, so without this a
 * person allowed to change the S3 destination or the OIDC issuer could point
 * it at a server they control and receive the saved keys. Run it after blank
 * credentials are dropped, against the settings as saved.
 */
export function refuseMovedCredentials(
  saved: FlareConfig['settings'],
  patch: SettingsPatch
) {
  const storage = patch.general?.storage
  // A value of the wrong type is left for the settings schema to refuse with
  // its own 400, rather than compared here.
  if (
    storage &&
    wellTypedStorage(storage) &&
    storageKeysMove(saved.general.storage, storage).moves
  )
    throw new HttpError(
      400,
      'Enter the access key ID and secret access key again when changing the S3 bucket, region, endpoint or path style, or when switching to S3. Saved keys are only sent to the destination they were saved for.'
    )
  const oidc = patch.general?.oidc
  if (
    oidc &&
    isObject(oidc) &&
    (oidc.issuer === undefined || typeof oidc.issuer === 'string') &&
    oidcSecretMoves(saved.general.oidc, oidc)
  )
    throw new HttpError(
      400,
      'Enter the client secret again when changing the OIDC issuer. A saved secret is only sent to the issuer it was saved for.'
    )
}
