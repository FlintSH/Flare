import { type FileAccessDenied, retryAfterMinutes } from '@/lib/files/access'

/** Copy shared by every file password prompt. */
export const FILE_PASSWORD_TITLE = 'Password-protected file'
export const FILE_PASSWORD_DESCRIPTION =
  'Enter the password from the sender to open this file.'

export type FilePasswordProblem =
  { kind: 'invalid'; message: string } | { kind: 'limited'; message: string }

/** The one message for a refused password, or null for a first visit. */
export function filePasswordProblem(
  access: FileAccessDenied
): FilePasswordProblem | null {
  if (access.reason === 'password_rate_limited')
    return {
      kind: 'limited',
      message: `Too many incorrect passwords were entered for this file. Wait ${retryAfterMinutes(access)} min, then try again.`,
    }
  if (access.reason === 'password_invalid')
    return {
      kind: 'invalid',
      message:
        'That password didn’t match. Check with the sender and try again.',
    }
  return null
}
