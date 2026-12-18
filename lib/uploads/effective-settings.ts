import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'

import { UPLOAD_DEFAULTS, type UploadProfileOptions } from './schema'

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
function definedOptions(options: UploadProfileOptions): UploadProfileOptions {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined) result[key] = value
  }
  return result as UploadProfileOptions
}

export function effectiveUploadRevision(
  userId: string,
  profileId: string,
  account: UploadProfileOptions,
  profile: UploadProfileOptions,
  canShare: boolean
) {
  const effective = {
    ...UPLOAD_DEFAULTS,
    ...definedOptions(account),
    ...definedOptions(profile),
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
