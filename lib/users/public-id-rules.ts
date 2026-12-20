/**
 * Plain public-ID rules and draft helpers, apart from the Zod schemas in
 * `public-id.ts`, so browser components don't bundle the validator.
 */

/**
 * First path segments that belong to Flare's own routes or are held back for
 * them, in any letter case. No URL ID or vanity ID may be one, they are never
 * read as a URL ID, and generated URL IDs avoid them.
 */
export const RESERVED_PUBLIC_IDS = [
  'api',
  'auth',
  'dashboard',
  'admin',
  'settings',
  'setup',
  'raw',
  'direct',
  'u',
  'profile',
  'avatars',
  '_next',
] as const

export const URL_ID_LENGTH = 5
export const VANITY_ID_MIN_LENGTH = 3
export const VANITY_ID_MAX_LENGTH = 32

/**
 * A path segment that can name an account, as a regular expression source:
 * letters, digits and inner hyphens, as long as a vanity ID may be. Every URL
 * ID fits it too, and it rules out the one-letter `/s/` and `/u/` routes.
 */
export const PUBLIC_ID_PATTERN = `[A-Za-z0-9][A-Za-z0-9-]{${VANITY_ID_MIN_LENGTH - 2},${VANITY_ID_MAX_LENGTH - 2}}[A-Za-z0-9]`

export function isReservedPublicId(id: string) {
  return (RESERVED_PUBLIC_IDS as readonly string[]).includes(id.toLowerCase())
}

/**
 * Whether a URL ID being typed can still become valid: only its length may
 * fall short. A reserved ID is left for the save to refuse with its reason.
 */
export function isUrlIdDraft(value: string) {
  return value.length <= URL_ID_LENGTH && /^[A-Za-z0-9]*$/.test(value)
}

/**
 * A vanity ID as its field keeps it while it is typed: the characters a
 * vanity ID can hold, as typed, up to its longest length.
 */
export function vanityIdDraft(value: string) {
  return value.replace(/[^A-Za-z0-9-]/g, '').slice(0, VANITY_ID_MAX_LENGTH)
}
