import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'

import {
  type AccountUploadOptions,
  type ResolvedUploadOptions,
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
} from './schema'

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

/**
 * What an upload with this profile starts from before its own choices, as
 * publishing settles it. A profile that picks only an action the uploader
 * can use keeps the instance's length.
 */
export function profileStart(
  account: AccountUploadOptions,
  profile: UploadProfileOptions,
  access: PermissionSubject | null | undefined
): Required<UploadProfileOptions> {
  const { expiryFromInstance, ...own } = account
  const {
    expiryFromInstance: _,
    expiresAt: __,
    ...start
  } = withUsableExpiry(
    {
      ...UPLOAD_DEFAULTS,
      ...own,
      ...profile,
      expiresAt: undefined,
      expiryFromInstance:
        expiryFromInstance === true &&
        profile.expiration === undefined &&
        profile.expiryAction === undefined,
    },
    access
  )
  return start
}
