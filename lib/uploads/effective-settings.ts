import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'

import { type UploadProfileOptions, mergeOptionLayers } from './defaults'

const ACCOUNT_UPLOAD_SELECT = {
  defaultUploadProfileId: true,
  randomizeFileUrls: true,
  defaultFileExpiration: true,
  defaultFileExpirationAction: true,
} as const

export const findAccountUploadSettings = (
  db: Pick<Prisma.TransactionClient, 'user'>,
  userId: string
) =>
  db.user.findUnique({ where: { id: userId }, select: ACCOUNT_UPLOAD_SELECT })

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
  const effective = mergeOptionLayers(account, profile)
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
