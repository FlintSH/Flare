import { z } from 'zod'

import { PASSWORD_MAX_BYTES } from '@/lib/users/account-rules'

import {
  FILE_PASSWORD_MIN_LENGTH,
  filePasswordHint,
  filePasswordProblem,
} from './password-rules'

export { FILE_PASSWORD_MIN_LENGTH, filePasswordHint }

/**
 * A new file password. An empty string keeps its existing meaning: no
 * password for an upload, or removing the password from an existing file.
 */
export const newFilePasswordSchema = z.string().superRefine((value, ctx) => {
  const failed = value === '' ? null : filePasswordProblem(value)
  if (failed)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        failed === 'too_short'
          ? `File passwords must be at least ${FILE_PASSWORD_MIN_LENGTH} characters.`
          : `File passwords must be at most ${PASSWORD_MAX_BYTES} bytes.`,
    })
})

/** The message for a rejected password field, if that is what failed. */
export function filePasswordIssue(error: unknown): string | null {
  if (!(error instanceof z.ZodError)) return null
  const issue = error.issues.find((entry) => entry.path.at(-1) === 'password')
  return issue?.message ?? null
}
