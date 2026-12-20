import { PASSWORD_MAX_BYTES, fitsPasswordHash } from '@/lib/users/account-rules'

/** Same floor as account passwords. Existing shorter file passwords keep working. */
export const FILE_PASSWORD_MIN_LENGTH = 8

export type FilePasswordProblem = 'too_short' | 'too_long'

export function filePasswordProblem(
  password: string
): FilePasswordProblem | null {
  if (password.length < FILE_PASSWORD_MIN_LENGTH) return 'too_short'
  if (!fitsPasswordHash(password)) return 'too_long'
  return null
}

/** Form hint for a new file password, or null when it is acceptable. */
export function filePasswordHint(password: string): string | null {
  switch (filePasswordProblem(password)) {
    case 'too_short':
      return `Use at least ${FILE_PASSWORD_MIN_LENGTH} characters.`
    case 'too_long':
      return `Use at most ${PASSWORD_MAX_BYTES} bytes. Some characters, such as emoji, use several.`
    default:
      return null
  }
}
