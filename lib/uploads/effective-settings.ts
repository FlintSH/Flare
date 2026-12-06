import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'

import {
  type AccountUploadOptions,
  type ResolvedUploadOptions,
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
} from './schema'

/** An account's own upload defaults; null follows the instance's. */
export type AccountUploadDefaults = {
  randomizeFileUrls: boolean | null
  defaultFileExpiration: NonNullable<UploadProfileOptions['expiration']> | null
  defaultFileExpirationAction: NonNullable<
    UploadProfileOptions['expiryAction']
  > | null
  defaultFileVisibility: NonNullable<UploadProfileOptions['visibility']> | null
}

/**
 * What an upload starts from before its profile and request: the account's
 * own defaults, and the instance's where the account follows them.
 */
export function accountUploadOptions(
  account: AccountUploadDefaults,
  config: FlareConfig
): AccountUploadOptions {
  const instance = config.settings.general.storage.uploadDefaults
  return {
    shareStyle: config.settings.customization.published.sharing.defaultStyle,
    visibility: account.defaultFileVisibility ?? instance.visibility,
    randomizeFileUrls: account.randomizeFileUrls ?? instance.randomizeFileUrls,
    expiration: account.defaultFileExpiration ?? instance.expiration,
    expiryAction: account.defaultFileExpirationAction ?? instance.expiryAction,
    // Only when neither its length nor its action is the account's own.
    expiryFromInstance:
      account.defaultFileExpiration === null &&
      account.defaultFileExpirationAction === null,
  }
}

type ExpiryFields = Pick<
  ResolvedUploadOptions,
  'expiration' | 'expiryAction' | 'expiresAt' | 'expiryFromInstance'
>

/**
 * The instance's expiry, which nobody chose for this upload, with an action
 * the uploader can't use means no expiry, as publishing decides. Apply it
 * after every layer is merged: a profile, request or account that chose the
 * length or the action makes the expiry theirs, refused when not allowed.
 */
export function withUsableExpiry<Options extends Partial<ExpiryFields>>(
  options: Options,
  access: PermissionSubject | null | undefined
): Options {
  if (
    !options.expiryFromInstance ||
    !options.expiration ||
    options.expiration === 'DISABLED' ||
    allows(access, EXPIRY_EFFECTS[options.expiryAction ?? 'DELETE'])
  )
    return options
  return { ...options, expiration: 'DISABLED', expiresAt: null }
}

/** Hash exactly the reviewable settings, excluding the clock-derived deadline. */
export function effectiveUploadRevision(
  userId: string,
  profileId: string,
  account: UploadProfileOptions,
  profile: UploadProfileOptions,
  canShare: boolean
) {
  const effective = { ...UPLOAD_DEFAULTS, ...account, ...profile }
  return createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        userId,
        profileId,
        visibility: canShare ? effective.visibility : 'PRIVATE',
        expiration: effective.expiration,
        expiryAction: effective.expiryAction,
        randomizeFileUrls: effective.randomizeFileUrls,
        shareStyle: effective.shareStyle,
        tagIds: [...new Set(effective.tagIds)].sort(),
      })
    )
    .digest('hex')
}
