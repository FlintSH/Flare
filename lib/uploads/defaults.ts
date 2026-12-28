/**
 * Upload profile constants, defaults and browser-safe helpers, apart from the
 * Zod schemas in `schema.ts`, so client routes don't bundle the validator.
 */
import type { z } from 'zod'

import type { uploadProfileOptionsSchema, uploadRecipeSchema } from './schema'

export const EXPIRATION_VALUES = [
  'DISABLED',
  'HOUR',
  'DAY',
  'WEEK',
  'MONTH',
] as const

export const PROFILE_NAME_MAX_LENGTH = 80
/** The most tags a profile, or one upload, can select. */
export const PROFILE_TAG_LIMIT = 20
/** The most parts S3, and so Flare, takes for one upload. */
export const MAX_UPLOAD_PARTS = 10_000
/** Proxied S3 part uploads buffer one part before calling S3. */
export const PROXY_MAX_PART_BYTES = 64 * 1024 * 1024
/**
 * How much of a file's start decides what type its bytes are. A caller that
 * names the type itself reads the same bytes, so the two always agree.
 */
export const TYPE_CHECK_BYTES = 4100
/** The largest recipe file the importer reads, and the largest create request. */
export const RECIPE_MAX_BYTES = 64 * 1024

export type UploadProfileOptions = z.infer<typeof uploadProfileOptionsSchema>
export type UploadRecipe = z.infer<typeof uploadRecipeSchema>
export type UploadProfileInput = UploadRecipe['profile']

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

/** The settings that are set: one present but undefined is inherited. */
export function definedEntries<T extends Record<string, unknown>>(
  value: T
): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined)
  ) as Partial<T>
}

export function mergeOptionLayers(
  ...layers: readonly UploadProfileOptions[]
): Required<UploadProfileOptions> {
  return Object.assign({}, UPLOAD_DEFAULTS, ...layers.map(definedEntries))
}

export function sameOption(left: unknown, right: unknown) {
  if (Array.isArray(left) && Array.isArray(right)) {
    const selected = new Set(left)
    return (
      selected.size === new Set(right).size &&
      right.every((id) => selected.has(id))
    )
  }
  return left === right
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
