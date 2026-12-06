import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'

import {
  type AccountUploadOptions,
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
  config: FlareConfig,
  access?: PermissionSubject | null
): AccountUploadOptions {
  const instance = config.settings.general.storage.uploadDefaults
  const expirationFromInstance = account.defaultFileExpiration === null
  const expiryAction =
    account.defaultFileExpirationAction ?? instance.expiryAction
  const expiration =
    // The instance's expiry with an action this account can't use means no
    // expiry for it. An expiry someone chose is refused instead, later.
    expirationFromInstance &&
    access &&
    !allows(access, EXPIRY_EFFECTS[expiryAction])
      ? 'DISABLED'
      : (account.defaultFileExpiration ?? instance.expiration)
  return {
    shareStyle: config.settings.customization.published.sharing.defaultStyle,
    visibility: account.defaultFileVisibility ?? instance.visibility,
    randomizeFileUrls: account.randomizeFileUrls ?? instance.randomizeFileUrls,
    expiration,
    expiryAction,
    expirationFromInstance,
  }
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
