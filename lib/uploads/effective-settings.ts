import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'

import { UPLOAD_DEFAULTS, type UploadProfileOptions } from './defaults'
import { definedEntries } from './schema'

export const ACCOUNT_UPLOAD_SELECT = {
  defaultUploadProfileId: true,
  randomizeFileUrls: true,
  defaultFileExpiration: true,
  defaultFileExpirationAction: true,
} as const

export function accountUploadOptions(
  account: {
    randomizeFileUrls: boolean
    defaultFileExpiration: NonNullable<UploadProfileOptions['expiration']>
    defaultFileExpirationAction: NonNullable<
      UploadProfileOptions['expiryAction']
    >
  },
  config: FlareConfig
): UploadProfileOptions {
  return {
    shareStyle: config.settings.customization.published.sharing.defaultStyle,
    randomizeFileUrls: account.randomizeFileUrls,
    expiration: account.defaultFileExpiration,
    expiryAction: account.defaultFileExpirationAction,
  }
}

/**
 * Hash exactly the reviewable settings, excluding the clock-derived deadline.
 * The folder is part of them only while one is saved, so a profile without a
 * folder keeps the revision it had before profiles could save one.
 */
export function effectiveUploadRevision(
  userId: string,
  profileId: string,
  account: UploadProfileOptions,
  profile: UploadProfileOptions,
  canShare: boolean
) {
  const effective = {
    ...UPLOAD_DEFAULTS,
    ...definedEntries(account),
    ...definedEntries(profile),
  }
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
        ...(effective.folderId ? { folderId: effective.folderId } : {}),
      })
    )
    .digest('hex')
}
