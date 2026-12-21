/** Shared by the short-link API and tests. Browser components should use `./url`. */
import { z } from 'zod'

import {
  type AccountShortLink,
  type AccountShortLinkPage,
  SHORT_CODE_MAX_LENGTH,
  SHORT_CODE_PATTERN,
  SHORT_CODE_PATTERN_MESSAGE,
  SHORT_LINK_SCHEME_MESSAGE,
  type ShortLink,
  shortLinkUrl,
} from './url'

export {
  type AccountShortLink,
  type AccountShortLinkPage,
  SHORT_CODE_MAX_LENGTH,
  type ShortLink,
  shortLinkUrl,
}

const destination = z
  .string()
  .url()
  .refine((u) => u.startsWith('https://') || u.startsWith('http://'), {
    message: SHORT_LINK_SCHEME_MESSAGE,
  })

/**
 * A custom ending: what follows `/u/`. Letters, digits, `-` and `_`, the
 * characters generated codes use, so every code is safe in a path as typed.
 */
export const shortCodeSchema = z
  .string()
  .max(
    SHORT_CODE_MAX_LENGTH,
    `Endings can be at most ${SHORT_CODE_MAX_LENGTH} characters.`
  )
  .regex(SHORT_CODE_PATTERN, SHORT_CODE_PATTERN_MESSAGE)

export const shortLinkInputSchema = z.object({
  url: destination,
  /** Omitted or empty: a random six-character code. */
  code: z
    .string()
    .trim()
    .nullish()
    .transform((code) => code || undefined)
    .pipe(shortCodeSchema.optional()),
})

/** A link's code is fixed; only where it leads can change. */
export const shortLinkUpdateSchema = z.strictObject({ url: destination })
