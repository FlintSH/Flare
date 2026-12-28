import { createHash, randomBytes } from 'node:crypto'

/**
 * A random secret: 256 bits in base64url, 43 characters. Shared folders,
 * invites, emailed account links and sign-in challenges carry one.
 */
export const newLinkToken = () => randomBytes(32).toString('base64url')

/** Whether a value is written like a link token, before anything looks it up. */
export const isLinkToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)

export const sha256Hex = (value: string) =>
  createHash('sha256').update(value).digest('hex')
