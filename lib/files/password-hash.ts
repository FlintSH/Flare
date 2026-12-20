import { hashPassword } from '@/lib/security/password-hash'

/**
 * The stored form of a file password: its Argon2id PHC hash, or null for no
 * password. An empty password counts as none, so it removes an existing one.
 * Separate from `password-policy.ts`, which the browser bundles.
 */
export async function hashFilePassword(
  password: string | null | undefined
): Promise<string | null> {
  return password ? hashPassword(password) : null
}
