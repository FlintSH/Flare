/**
 * Upload profile constants, defaults and browser-safe helpers, apart from the
 * Zod schemas in `schema.ts`, so client routes don't bundle the validator.
 */
import type { ExpiryAction } from '@/types/events'

import { characterCount } from '@/lib/utils/text'

export const EXPIRATION_VALUES = [
  'DISABLED',
  'HOUR',
  'DAY',
  'WEEK',
  'MONTH',
] as const
export type UploadExpiration = (typeof EXPIRATION_VALUES)[number]

export const PROFILE_NAME_MAX_LENGTH = 80
/** The most tags a profile, or one upload, can select. */
export const PROFILE_TAG_LIMIT = 20
/** The most parts S3, and so Flare, takes for one upload. */
export const MAX_UPLOAD_PARTS = 10_000
/** Proxied S3 part uploads buffer one part before calling S3. */
export const PROXY_MAX_PART_BYTES = 64 * 1024 * 1024
/** The largest recipe file the importer reads, and the largest create request. */
export const RECIPE_MAX_BYTES = 64 * 1024

export type UploadProfileOptions = {
  visibility?: 'PUBLIC' | 'PRIVATE'
  expiration?: UploadExpiration
  expiryAction?: ExpiryAction
  randomizeFileUrls?: boolean
  shareStyle?: 'minimal' | 'framed' | 'delivery'
  tagIds?: string[]
  /** The folder uploads go in. Null is no folder, whatever a lower layer saves. */
  folderId?: string | null
}

export type UploadProfileInput = {
  name: string
  options: UploadProfileOptions
}

export type UploadRecipe = {
  format: 'flare-upload-profile'
  version: 1
  profile: UploadProfileInput
}

/** A live token bound to a profile. */
export type UploadProfileUse = { id: string; name: string }

export type UploadProfileView = {
  id: string
  name: string
  options: UploadProfileOptions
  updatedAt: string
  /** The live tokens bound to the profile; only the profile list carries it. */
  usedBy?: UploadProfileUse[]
}

export const UPLOAD_DEFAULTS: Required<UploadProfileOptions> = {
  visibility: 'PUBLIC',
  expiration: 'DISABLED',
  expiryAction: 'DELETE',
  randomizeFileUrls: false,
  shareStyle: 'framed',
  tagIds: [],
  folderId: null,
}

export function expirationDate(
  expiration: Required<UploadProfileOptions>['expiration'],
  now: Date
): string | null {
  if (expiration === 'DISABLED') return null
  const date = new Date(now)
  if (expiration === 'MONTH') date.setUTCMonth(date.getUTCMonth() + 1)
  else
    date.setTime(
      date.getTime() + { HOUR: 1, DAY: 24, WEEK: 168 }[expiration] * 3_600_000
    )
  return date.toISOString()
}

export function uploadRecipe({
  name,
  options,
}: UploadProfileInput): UploadRecipe {
  return {
    format: 'flare-upload-profile',
    version: 1,
    profile: { name, options },
  }
}

const VALID_OPTION_KEYS = new Set([
  'visibility',
  'expiration',
  'expiryAction',
  'randomizeFileUrls',
  'shareStyle',
  'tagIds',
  'folderId',
  'copyFormat',
])

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const INVALID_RECIPE = 'Not a valid Flare upload profile file.'

const hasLengthBetween = (value: string, min: number, max: number) => {
  const length = characterCount(value)
  return length >= min && length <= max
}

/** Browser-safe strict validation matching `uploadRecipeSchema`. */
export function parseUploadRecipe(content: unknown): UploadRecipe {
  if (!isPlainObject(content)) throw new Error(INVALID_RECIPE)
  const keys = Object.keys(content)
  if (
    keys.length !== 3 ||
    content.format !== 'flare-upload-profile' ||
    content.version !== 1 ||
    !isPlainObject(content.profile)
  ) {
    throw new Error(INVALID_RECIPE)
  }

  const profileKeys = Object.keys(content.profile)
  if (
    profileKeys.length !== 2 ||
    typeof content.profile.name !== 'string' ||
    !isPlainObject(content.profile.options)
  ) {
    throw new Error(INVALID_RECIPE)
  }

  const name = content.profile.name.trim()
  if (!hasLengthBetween(name, 1, PROFILE_NAME_MAX_LENGTH))
    throw new Error(INVALID_RECIPE)

  const rawOptions = content.profile.options
  for (const key of Object.keys(rawOptions)) {
    if (!VALID_OPTION_KEYS.has(key)) throw new Error(INVALID_RECIPE)
  }

  const options: UploadProfileOptions = {}
  if (rawOptions.visibility !== undefined) {
    if (
      rawOptions.visibility !== 'PUBLIC' &&
      rawOptions.visibility !== 'PRIVATE'
    )
      throw new Error(INVALID_RECIPE)
    options.visibility = rawOptions.visibility
  }
  if (rawOptions.expiration !== undefined) {
    if (
      typeof rawOptions.expiration !== 'string' ||
      !(EXPIRATION_VALUES as readonly string[]).includes(rawOptions.expiration)
    )
      throw new Error(INVALID_RECIPE)
    options.expiration = rawOptions.expiration as UploadExpiration
  }
  if (rawOptions.expiryAction !== undefined) {
    if (
      rawOptions.expiryAction !== 'DELETE' &&
      rawOptions.expiryAction !== 'SET_PRIVATE'
    )
      throw new Error(INVALID_RECIPE)
    options.expiryAction = rawOptions.expiryAction
  }
  if (rawOptions.randomizeFileUrls !== undefined) {
    if (typeof rawOptions.randomizeFileUrls !== 'boolean')
      throw new Error(INVALID_RECIPE)
    options.randomizeFileUrls = rawOptions.randomizeFileUrls
  }
  if (rawOptions.shareStyle !== undefined) {
    if (
      rawOptions.shareStyle !== 'minimal' &&
      rawOptions.shareStyle !== 'framed' &&
      rawOptions.shareStyle !== 'delivery'
    )
      throw new Error(INVALID_RECIPE)
    options.shareStyle = rawOptions.shareStyle
  }
  if (rawOptions.tagIds !== undefined) {
    if (
      !Array.isArray(rawOptions.tagIds) ||
      rawOptions.tagIds.length > PROFILE_TAG_LIMIT ||
      !rawOptions.tagIds.every(
        (id) => typeof id === 'string' && hasLengthBetween(id, 1, 100)
      )
    ) {
      throw new Error(INVALID_RECIPE)
    }
    options.tagIds = [...rawOptions.tagIds]
  }
  if (rawOptions.folderId !== undefined) {
    if (
      rawOptions.folderId !== null &&
      (typeof rawOptions.folderId !== 'string' ||
        !hasLengthBetween(rawOptions.folderId, 1, 128))
    ) {
      throw new Error(INVALID_RECIPE)
    }
    options.folderId = rawOptions.folderId
  }

  return {
    format: 'flare-upload-profile',
    version: 1,
    profile: { name, options },
  }
}
