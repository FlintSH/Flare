import { hash, verify } from '@/lib/security/bun-password'

// OWASP's interactive parameters: 19 MiB of memory, 2 passes, parallelism 1.
const ARGON2ID = {
  algorithm: 'argon2id',
  memoryCost: 19_456,
  timeCost: 2,
} as const
const CURRENT_HASH_PREFIX = `$argon2id$v=19$m=${ARGON2ID.memoryCost},t=${ARGON2ID.timeCost},p=1$`

const ARGON2ID_HASH_PATTERN =
  /^\$argon2id\$v=19\$m=\d+,t=\d+,p=\d+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/
// What releases before 3.2.1 stored, through bcryptjs.
const BCRYPT_HASH_PATTERN =
  /^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/

/** Hashes a password with Argon2id, as a standard PHC string. */
export function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2ID)
}

/**
 * Checks a password against an Argon2id hash or a bcrypt hash from an earlier
 * release. A stored value that is neither never matches.
 */
export async function verifyPassword(
  plain: string,
  storedHash: string
): Promise<boolean> {
  // bcryptjs used only the first 72 bytes of a password, while Bun hashes a
  // longer one with SHA-512 first, which would never match.
  const password = BCRYPT_HASH_PATTERN.test(storedHash)
    ? new TextEncoder().encode(plain).subarray(0, 72)
    : plain
  try {
    return await verify(password, storedHash)
  } catch {
    return false
  }
}

/** Whether sign-in should replace a stored hash with a current one. */
export function needsPasswordRehash(storedHash: string): boolean {
  return (
    isPasswordHash(storedHash) && !storedHash.startsWith(CURRENT_HASH_PREFIX)
  )
}

/** Whether a stored value is a password hash rather than plain text. */
export function isPasswordHash(value: string): boolean {
  return ARGON2ID_HASH_PATTERN.test(value) || BCRYPT_HASH_PATTERN.test(value)
}
