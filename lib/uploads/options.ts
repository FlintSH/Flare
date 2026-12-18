import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { parseInput } from '@/lib/http/request'
import { allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { validateOwnedTagIds } from '@/lib/tags/service'

import {
  accountUploadOptions,
  effectiveUploadRevision,
} from './effective-settings'
import { findOwnedProfile, missingUploadProfile } from './profiles'
import {
  type ResolvedUploadOptions,
  UPLOAD_SETTING_KEYS,
  type UploadProfileOptions,
  type UploadRequestOptions,
  mergeUploadOptions,
  uploadProfileOptionsSchema,
  uploadRequestOptionFields,
  uploadRequestOptionsSchema,
} from './schema'

export { uploadProfileOptionsSchema } from './schema'
export type { UploadProfileOptions, ResolvedUploadOptions } from './schema'

export class UploadError extends HttpError {
  constructor(message: string, status = 400) {
    super(status, message)
    this.name = 'UploadError'
  }
}

/** Read controls before streaming; profile/naming cannot depend on multipart order. */
export function requestUploadOptions(req: Request): UploadRequestOptions {
  const searchParams = new URL(req.url).searchParams
  const header = req.headers.get('x-upload-profile')
  const query = searchParams.get('profileId')
  if (header && query && header !== query)
    throw new UploadError('Conflicting upload profile selections.')
  const value = header ?? query
  const folderHeader = req.headers.get('x-upload-folder')
  const folderQuery = searchParams.get('folderId')
  if (folderHeader && folderQuery && folderHeader !== folderQuery)
    throw new UploadError('Conflicting upload folder selections.')
  const folder = folderHeader ?? folderQuery
  return parseInput(uploadRequestOptionsSchema, {
    ...(value ? { profileId: value === 'none' ? null : value } : {}),
    ...(folder ? { folderId: folder === 'none' ? null : folder } : {}),
  })
}

/** Multipart values are strings; preserve explicit null/disabled versus inheritance. */
export function parseUploadFields(
  fields: Record<string, string>
): UploadRequestOptions {
  const values: Record<string, unknown> = {}
  for (const key of Object.keys(uploadRequestOptionFields)) {
    if (fields[key] === undefined) continue
    if (key === 'tagIds') {
      try {
        values[key] = JSON.parse(fields[key])
      } catch {
        throw new UploadError('Tags must be a JSON array of tag IDs.')
      }
      continue
    }
    values[key] =
      key === 'randomizeFileUrls'
        ? fields[key] === 'true'
          ? true
          : fields[key] === 'false'
            ? false
            : fields[key]
        : ['password', 'expiresAt', 'profileId', 'folderId'].includes(key) &&
            (fields[key] === '' || fields[key] === 'null')
          ? null
          : fields[key]
  }
  return parseInput(uploadRequestOptionsSchema, values)
}

function sameOption(left: unknown, right: unknown) {
  if (Array.isArray(left) && Array.isArray(right)) {
    const selected = new Set(left)
    return (
      selected.size === new Set(right).size &&
      right.every((id) => selected.has(id))
    )
  }
  return left === right
}

type ApiToken = NonNullable<AuthenticatedUser['apiToken']>

/**
 * A token's own upload settings, or null for a token without any. A stored
 * value this version cannot read throws, as a profile's does, so the upload
 * is refused before it could go out with fewer settings than were saved.
 */
export function tokenUploadOptions(
  token: Pick<ApiToken, 'uploadOptions'> | undefined
): UploadProfileOptions | null {
  const stored = token?.uploadOptions
  return stored === null || stored === undefined
    ? null
    : uploadProfileOptionsSchema.parse(stored)
}

/**
 * Whether a token always uploads with saved settings: those of the profile
 * it is bound to, its own, or both. No request changes them.
 */
export function tokenFixesUploads(
  token: Pick<ApiToken, 'profileId' | 'uploadOptions'> | undefined
): boolean {
  return Boolean(
    token &&
    (token.profileId ||
      (token.uploadOptions !== null && token.uploadOptions !== undefined))
  )
}

/**
 * What a token that fixes its uploads answers a request that states one of
 * them differently. A token bound to a profile keeps the words it has always
 * used, whether or not it also carries settings of its own.
 */
function fixedRefusals(token: ApiToken) {
  return token.profileId
    ? {
        setting: 'This token cannot override its upload profile.',
        expiration: 'This token cannot override its profile expiration.',
      }
    : {
        setting: 'This token cannot override its upload settings.',
        expiration: 'This token cannot override its upload settings.',
      }
}

/**
 * The folder saved settings name, or null when they name none, it is gone,
 * or the uploader's role cannot file uploads into folders. A folder a
 * request names is checked strictly instead; one that was saved and later
 * removed, or saved by a role that could use it, must not fail every upload
 * that follows.
 */
async function savedFolder(
  user: AuthenticatedUser,
  folderId: string | null | undefined
): Promise<string | null> {
  if (!folderId || !allows(user, 'fileIntoFolder')) return null
  const folder = await prisma.vaultFolder.findFirst({
    where: { id: folderId, userId: user.id },
    select: { id: true },
  })
  return folder?.id ?? null
}

/**
 * The options one upload uses. Each layer overrides the one before it:
 * Flare's defaults, the account's own settings, the profile (the one the
 * token is bound to, else the one the request names, else the account's
 * default), the token's own settings, and last what the request states.
 *
 * A token bound to a profile or carrying settings of its own always uploads
 * with them: a request that states one of them differently is refused, and
 * so is one that names a profile other than the one the token uploads with,
 * which is the profile it is bound to or else the account's default. The
 * folder is fixed only when those settings name one the upload can use: one
 * that still exists, for a role that may file uploads into folders.
 */
export async function resolveUploadOptions(
  user: AuthenticatedUser,
  input: UploadRequestOptions = {},
  now = new Date()
): Promise<ResolvedUploadOptions> {
  const request = parseInput(uploadRequestOptionsSchema, input)
  const account = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      randomizeFileUrls: true,
      defaultFileExpiration: true,
      defaultFileExpirationAction: true,
      defaultUploadProfileId: true,
    },
  })
  if (!account) throw new UploadError('Account no longer exists.', 401)
  const token = user.apiToken
  const fixes = Boolean(token && tokenFixesUploads(token))
  const boundProfile = token?.profileId
  if (
    boundProfile &&
    request.profileId !== undefined &&
    request.profileId !== boundProfile
  )
    throw new UploadError(
      'This token is restricted to its upload profile.',
      403
    )
  // Settings of its own sit over the account's default profile. Naming
  // another, or none, would change every setting the token leaves to it.
  if (
    fixes &&
    !boundProfile &&
    request.profileId !== undefined &&
    request.profileId !== account.defaultUploadProfileId
  )
    throw new UploadError(
      'This token cannot override its upload settings.',
      403
    )
  const profileId =
    boundProfile ??
    (request.profileId !== undefined
      ? request.profileId
      : account.defaultUploadProfileId)
  const profile = profileId
    ? await findOwnedProfile(prisma, user.id, profileId, missingUploadProfile)
    : null
  const profileOptions = profile
    ? uploadProfileOptionsSchema.parse(profile.options)
    : {}
  const definedProfile = Object.fromEntries(
    Object.entries(profileOptions).filter(([, value]) => value !== undefined)
  ) as UploadProfileOptions
  const definedToken = Object.fromEntries(
    Object.entries(tokenUploadOptions(token) ?? {}).filter(
      ([, value]) => value !== undefined
    )
  ) as UploadProfileOptions
  // The token's own settings go over the profile's.
  const { folderId: namedFolder, ...saved } = {
    ...definedProfile,
    ...definedToken,
  }
  const [folder, config] = await Promise.all([
    savedFolder(user, namedFolder),
    getConfig(),
  ])
  const defaults = accountUploadOptions(account, config)
  if (token && fixes) {
    const refusal = fixedRefusals(token)
    const fixed = mergeUploadOptions(defaults, saved, {}, now)
    for (const key of UPLOAD_SETTING_KEYS) {
      if (request[key] !== undefined && !sameOption(request[key], fixed[key]))
        throw new UploadError(refusal.setting, 403)
    }
    if (request.expiresAt !== undefined)
      throw new UploadError(refusal.expiration, 403)
    if (folder && request.folderId !== undefined && request.folderId !== folder)
      throw new UploadError(refusal.setting, 403)
  }
  const { folderId: requestedFolder, ...requested } = request
  const resolved = mergeUploadOptions(defaults, saved, requested, now)
  return {
    ...resolved,
    folderId:
      requestedFolder !== undefined
        ? await validateOwnedFolderId(user.id, requestedFolder)
        : folder,
    tagIds: await validateOwnedTagIds(user.id, resolved.tagIds),
    profileId: profile?.id ?? null,
    profileRevision: profile?.updatedAt.toISOString() ?? null,
    profileEffectiveRevision: profile
      ? effectiveUploadRevision(
          user.id,
          profile.id,
          defaults,
          profileOptions,
          hasPermission(user, 'files.share')
        )
      : null,
  }
}

/**
 * The options an upload ends with: what it started with, and what the form
 * or the completing request states once the bytes have arrived. Those can
 * no longer change the profile, the naming or the folder, which the upload
 * began with, with one exception: asking for no folder, which needs nothing
 * checked, files the upload in none, as `X-Upload-Folder: none` does. A
 * token that fixes its uploads is refused that, as it is refused the header.
 */
export function applyUploadOverrides(
  user: AuthenticatedUser,
  resolved: ResolvedUploadOptions,
  input: UploadRequestOptions
): ResolvedUploadOptions {
  const request = parseInput(uploadRequestOptionsSchema, input)
  const fixed =
    user.apiToken && tokenFixesUploads(user.apiToken)
      ? fixedRefusals(user.apiToken)
      : null
  const folder = resolved.folderId ?? null
  const unfiled = request.folderId === null && folder !== null
  if (unfiled && fixed) throw new UploadError(fixed.setting, 403)
  if (request.folderId !== undefined && request.folderId !== folder && !unfiled)
    throw new UploadError(
      'The upload folder cannot change after upload starts. Select it using X-Upload-Folder before uploading.'
    )
  if (
    request.profileId !== undefined &&
    request.profileId !== resolved.profileId
  )
    throw new UploadError(
      'The upload profile cannot change after upload starts.',
      403
    )
  if (
    request.randomizeFileUrls !== undefined &&
    request.randomizeFileUrls !== resolved.randomizeFileUrls
  )
    throw new UploadError(
      'The naming strategy cannot change after upload starts.'
    )
  if (fixed) {
    for (const key of UPLOAD_SETTING_KEYS) {
      if (
        request[key] !== undefined &&
        !sameOption(request[key], resolved[key])
      )
        throw new UploadError(fixed.setting, 403)
    }
    if (request.expiresAt !== undefined)
      throw new UploadError(fixed.expiration, 403)
  }
  const { folderId: _folder, ...requested } = request
  const merged = mergeUploadOptions({}, resolved, {
    ...requested,
    expiresAt:
      request.expiresAt !== undefined
        ? request.expiresAt
        : request.expiration !== undefined
          ? undefined
          : resolved.expiresAt,
  })
  return {
    ...merged,
    folderId: unfiled ? null : folder,
    profileId: resolved.profileId,
    profileRevision: resolved.profileRevision,
    password:
      request.password !== undefined ? request.password : resolved.password,
  }
}
