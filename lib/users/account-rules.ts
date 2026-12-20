/**
 * Plain account name and password rules, apart from the Zod schemas in
 * `account-policy.ts`, so browser components don't bundle the validator.
 */

/**
 * No path has ever accepted an empty name, and setup accepted one character,
 * so every name an account has stays valid when it is saved again.
 */
export const ACCOUNT_NAME_MIN_LENGTH = 1
export const ACCOUNT_PASSWORD_MIN_LENGTH = 8
/** bcrypt ignores everything after 72 bytes, so a longer password would be cut silently. */
export const PASSWORD_MAX_BYTES = 72

/** Whether bcrypt reads all of a password, file passwords included. */
export function fitsPasswordHash(password: string) {
  return new TextEncoder().encode(password).length <= PASSWORD_MAX_BYTES
}
