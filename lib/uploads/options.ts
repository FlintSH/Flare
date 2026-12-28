import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { type FlareConfig, getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { parseInput } from '@/lib/http/request'
import { allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { validateOwnedTagIds } from '@/lib/tags/service'

import { type UploadProfileOptions, sameOption } from './defaults'
import {
  ACCOUNT_UPLOAD_SELECT,
  accountUploadOptions,
  effectiveUploadRevision,
} from './effective-settings'
import { findOwnedProfile, missingUploadProfile } from './profiles'
import {
  type ResolvedUploadOptions,
  UPLOAD_SETTING_KEYS,
  type UploadRequestOptions,
  definedEntries,
  mergeUploadOptions,
  uploadProfileOptionsSchema,
  uploadRequestOptionFields,
  uploadRequestOptionsSchema,
} from './schema'

export class UploadError extends HttpError {
  constructor(message: string, status = 400) {
    super(status, message)
    this.name = 'UploadError'
  }
}

export const hasConflictingSetting = (
  requested: Partial<UploadProfileOptions>,
  expected: Partial<UploadProfileOptions> | undefined
) =>
  UPLOAD_SETTING_KEYS.some(
    (key) =>
      requested[key] !== undefined &&
      !sameOption(requested[key], expected?.[key])
  )

/** Read controls before streaming; profile/naming cannot depend on multipart order. */
export function requestUploadOptions(
  req: Request,
  body?: UploadRequestOptions
): UploadRequestOptions {
  const searchParams = new URL(req.url).searchParams
  const pick = (
    headerName: string,
    param: 'profileId' | 'folderId',
    label: string
  ) => {
    const header = req.headers.get(headerName)
    const query = searchParams.get(param)
    if (header && query && header !== query)
      throw new UploadError(`Conflicting upload ${label} selections.`)
    const raw = header ?? query
    const value = raw ? (raw === 'none' ? null : raw) : undefined
    if (
      value !== undefined &&
      body?.[param] !== undefined &&
      value !== body[param]
    )
      throw new UploadError(`Conflicting upload ${label} selections.`)
    return value
  }
  const profileId = pick('x-upload-profile', 'profileId', 'profile')
  const folderId = pick('x-upload-folder', 'folderId', 'folder')
  return parseInput(uploadRequestOptionsSchema, {
    ...(profileId !== undefined && { profileId }),
    ...(folderId !== undefined && { folderId }),
  })
}

const NULLABLE_FIELDS = new Set([
  'password',
  'expiresAt',
  'profileId',
  'folderId',
])

/** Multipart values are strings; preserve explicit null/disabled versus inheritance. */
export function parseUploadFields(
  fields: Record<string, string>
): UploadRequestOptions {
  const values: Record<string, unknown> = {}
  for (const key of Object.keys(uploadRequestOptionFields)) {
    const raw = fields[key]
    if (raw === undefined) continue
    if (key === 'tagIds') {
      try {
        values[key] = JSON.parse(raw)
      } catch {
        throw new UploadError('Tags must be a JSON array of tag IDs.')
      }
    } else if (key === 'randomizeFileUrls') {
      values[key] = raw === 'true' ? true : raw === 'false' ? false : raw
    } else {
      values[key] =
        NULLABLE_FIELDS.has(key) && (raw === '' || raw === 'null') ? null : raw
    }
  }
  return parseInput(uploadRequestOptionsSchema, values)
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
  return token?.uploadOptions == null
    ? null
    : uploadProfileOptionsSchema.parse(token.uploadOptions)
}

/**
 * Whether a token always uploads with saved settings: those of the profile
 * it is bound to, its own, or both. No request changes them.
 */
export const tokenFixesUploads = (
  token: Pick<ApiToken, 'profileId' | 'uploadOptions'> | undefined
) => Boolean(token && (token.profileId || token.uploadOptions != null))

const fixedRefusals = (token: ApiToken) =>
  token.profileId
    ? {
        setting: 'This token cannot override its upload profile.',
        expiration: 'This token cannot override its profile expiration.',
      }
    : {
        setting: 'This token cannot override its upload settings.',
        expiration: 'This token cannot override its upload settings.',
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

function assertFixedOptions(
  refusal: { setting: string; expiration: string },
  request: UploadRequestOptions,
  expected: ResolvedUploadOptions
) {
  if (hasConflictingSetting(request, expected))
    throw new UploadError(refusal.setting, 403)
  if (request.expiresAt !== undefined)
    throw new UploadError(refusal.expiration, 403)
}

export async function resolveUploadOptions(
  user: AuthenticatedUser,
  input: UploadRequestOptions = {},
  now = new Date(),
  /** The settings, when the caller has just read them. */
  settings?: FlareConfig
): Promise<ResolvedUploadOptions> {
  const request = parseInput(uploadRequestOptionsSchema, input)
  const account = await prisma.user.findUnique({
    where: { id: user.id },
    select: ACCOUNT_UPLOAD_SELECT,
  })
  if (!account) throw new UploadError('Account no longer exists.', 401)
  const token = user.apiToken
  const fixes = tokenFixesUploads(token)
  const boundProfile = token?.profileId
  const expectedProfile = boundProfile ?? account.defaultUploadProfileId
  if (
    fixes &&
    request.profileId !== undefined &&
    request.profileId !== expectedProfile
  )
    throw new UploadError(
      boundProfile
        ? 'This token is restricted to its upload profile.'
        : 'This token cannot override its upload settings.',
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
  // The token's own settings go over the profile's.
  const { folderId: namedFolder, ...saved } = {
    ...definedEntries(profileOptions),
    ...definedEntries(tokenUploadOptions(token) ?? {}),
  }
  const [folder, config] = await Promise.all([
    savedFolder(user, namedFolder),
    settings ?? getConfig(),
  ])
  const defaults = accountUploadOptions(account, config)
  if (token && fixes) {
    const refusal = fixedRefusals(token)
    assertFixedOptions(
      refusal,
      request,
      mergeUploadOptions(defaults, saved, {}, now)
    )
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
  if (fixed) assertFixedOptions(fixed, request, resolved)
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
