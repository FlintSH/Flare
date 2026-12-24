import { z } from 'zod'

import { newFilePasswordSchema } from '@/lib/files/password-policy'
import { HttpError } from '@/lib/http/errors'
import { isoDateTimeWithOffset } from '@/lib/utils/iso-datetime'

import {
  EXPIRATION_VALUES,
  PROFILE_NAME_MAX_LENGTH,
  PROFILE_TAG_LIMIT,
  UPLOAD_DEFAULTS,
  type UploadProfileInput,
  type UploadProfileOptions,
  expirationDate,
} from './defaults'

export const expirationSchema = z.enum(EXPIRATION_VALUES)

/**
 * The settings an upload profile saves, and a token that carries its own.
 * Reading them leaves out a field this version doesn't know; a known field
 * with a bad value is refused.
 */
export const uploadProfileOptionsSchema = z.object({
  visibility: z.enum(['PUBLIC', 'PRIVATE']).optional(),
  expiration: expirationSchema.optional(),
  expiryAction: z.enum(['DELETE', 'SET_PRIVATE']).optional(),
  randomizeFileUrls: z.boolean().optional(),
  shareStyle: z.enum(['minimal', 'framed', 'delivery']).optional(),
  tagIds: z.array(z.string().min(1).max(100)).max(PROFILE_TAG_LIMIT).optional(),
  /** The folder uploads go in. Null is no folder, whatever a lower layer saves. */
  folderId: z.string().min(1).max(128).nullable().optional(),
})

/**
 * The settings a request may not state differently once a token fixes its
 * uploads. The folder is apart: it is fixed only when the saved settings
 * name one.
 */
export const UPLOAD_SETTING_KEYS = (
  Object.keys(
    uploadProfileOptionsSchema.shape
  ) as (keyof UploadProfileOptions)[]
).filter(
  (key): key is Exclude<keyof UploadProfileOptions, 'folderId'> =>
    key !== 'folderId'
)

/** Saved settings as a request sends them: a profile's, or a token's own. */
export const savedUploadOptionsSchema = z.strictObject(
  uploadProfileOptionsSchema.shape
)

export const uploadProfileInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(PROFILE_NAME_MAX_LENGTH),
  options: savedUploadOptionsSchema,
})

export const uploadRecipeSchema = z.strictObject({
  format: z.literal('flare-upload-profile'),
  version: z.literal(1),
  profile: uploadProfileInputSchema,
})

/**
 * A new profile as the browser sends it, or a recipe. Only the browser's form
 * can also ask for the profile to become the default in the same request.
 */
export function newProfileSchema(
  body: unknown
): z.ZodType<UploadProfileInput & { makeDefault?: boolean }> {
  const recipe =
    typeof body === 'object' && body !== null && 'format' in body && body.format
  return recipe
    ? uploadRecipeSchema.transform((recipe) => recipe.profile)
    : uploadProfileInputSchema
        .extend({ makeDefault: z.boolean().optional() })
        .strict()
}

export const uploadRequestOptionFields = {
  ...uploadProfileOptionsSchema.shape,
  profileId: z.string().min(1).max(100).nullable().optional(),
  password: newFilePasswordSchema.nullable().optional(),
  expiresAt: isoDateTimeWithOffset.nullable().optional(),
}

export const uploadRequestOptionsSchema = z.strictObject(
  uploadRequestOptionFields
)

export type UploadRequestOptions = z.infer<typeof uploadRequestOptionsSchema>
export type ResolvedUploadOptions = Required<
  Omit<UploadProfileOptions, 'folderId'>
> & {
  profileId: string | null
  /** The destination; older in-flight uploads may omit it. */
  folderId?: string | null
  profileRevision: string | null
  /** Internal snapshot of reviewed effective settings, including inherited defaults. */
  profileEffectiveRevision?: string | null
  expiresAt: string | null
  password: string | null
}

/** The settings that are set: one present but undefined is inherited. */
export function definedEntries<T extends Record<string, unknown>>(
  value: T
): Partial<T> {
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = entry
  }
  return result as Partial<T>
}

export function mergeUploadOptions(
  account: UploadProfileOptions,
  profile: UploadProfileOptions,
  request: UploadRequestOptions,
  now = new Date()
): ResolvedUploadOptions {
  const merged = {
    ...UPLOAD_DEFAULTS,
    ...definedEntries(account),
    ...definedEntries(profile),
    ...definedEntries(request),
  }
  const expiresAt =
    request.expiresAt !== undefined
      ? request.expiresAt
      : expirationDate(merged.expiration, now)
  if (expiresAt && new Date(expiresAt) <= now)
    throw new HttpError(400, 'Expiration must be in the future.')
  return {
    ...merged,
    profileId: request.profileId ?? null,
    folderId: merged.folderId ?? null,
    profileRevision: null,
    password: request.password || null,
    expiresAt,
  }
}
