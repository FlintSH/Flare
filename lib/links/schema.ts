/** Shared by the short-link API and tests. Browser components should use `./url`. */
import { z } from 'zod'

import { validateShortCode, validateShortLinkDestination } from './url'

const checked = (validate: (value: string) => string | null) =>
  z.string().superRefine((value, ctx) => {
    const message = validate(value)
    if (message) ctx.addIssue({ code: 'custom', message })
  })

const destination = checked(validateShortLinkDestination)

/**
 * A custom ending: what follows `/u/`. Letters, digits, `-` and `_`, the
 * characters generated codes use, so every code is safe in a path as typed.
 */
export const shortCodeSchema = checked(validateShortCode)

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
