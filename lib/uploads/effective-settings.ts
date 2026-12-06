import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'

import type { AccountUploadOptions, UploadProfileOptions } from './schema'
import { profileStart } from './usable-expiry'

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

export { withUsableExpiry } from './usable-expiry'

/**
 * Hash exactly the reviewable settings, excluding the clock-derived deadline.
 * They are hashed as the uploader's permissions settle them, so losing one
 * that changes the outcome changes the revision.
 */
export function effectiveUploadRevision(
  userId: string,
  profileId: string,
  account: AccountUploadOptions,
  profile: UploadProfileOptions,
  access: PermissionSubject
) {
  const effective = profileStart(account, profile, access)
  const canShare = hasPermission(access, 'files.share')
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
