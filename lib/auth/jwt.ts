import { EncryptJWT, jwtDecrypt } from 'jose'
import { createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto'

import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'
import { safeEqual } from '@/lib/security/safe-equal'

import { BROWSER_SESSION_DAYS } from './security/policy'

const DEFAULT_MAX_AGE_SECONDS = BROWSER_SESSION_DAYS * 24 * 60 * 60
const CLOCK_TOLERANCE_SECONDS = 15

/** What a sign-in cookie holds; everything else about the account is read live. */
export interface AuthJWT extends Record<string, unknown> {
  id: string
  sessionVersion: number
  sessionId?: string
  authTime?: number
  authMethod?: string
}

export interface CookieSerializeOptions {
  httpOnly?: boolean
  sameSite?: 'lax' | 'strict' | 'none'
  secure?: boolean
  path?: string
  maxAge?: number
  expires?: Date
}

export interface AuthCookieNames {
  sessionToken: string
  csrfToken: string
  callbackUrl: string
  pkceCodeVerifier: string
  state: string
}

export function resolveAuthSecret(explicit?: string): string {
  const secret = explicit ?? process.env.NEXTAUTH_SECRET
  if (!secret) {
    throw new Error('NEXTAUTH_SECRET is not set')
  }
  return secret
}

/**
 * Derives the exact 32-byte AES-256-GCM key used by `next-auth` v4.24.15 via
 * HKDF-SHA256 (`info = "NextAuth.js Generated Encryption Key"`, empty salt for
 * session cookies).
 */
function deriveNextAuthKey(secret: string, salt = ''): Uint8Array {
  const info = `NextAuth.js Generated Encryption Key${salt ? ` (${salt})` : ''}`
  return new Uint8Array(hkdfSync('sha256', secret, salt, info, 32))
}

/**
 * Encodes a payload into a `next-auth` v4 byte-compatible compact JWE
 * (`alg: "dir"`, `enc: "A256GCM"`).
 */
export async function encodeJwt(params: {
  token: Record<string, unknown>
  secret?: string
  maxAge?: number
  salt?: string
}): Promise<string> {
  const secret = resolveAuthSecret(params.secret)
  const maxAge = params.maxAge ?? DEFAULT_MAX_AGE_SECONDS
  const encryptionKey = deriveNextAuthKey(secret, params.salt ?? '')
  const now = Math.floor(Date.now() / 1000)

  return new EncryptJWT({ ...params.token })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt(now)
    .setExpirationTime(now + maxAge)
    .setJti(randomUUID())
    .encrypt(encryptionKey)
}

/**
 * Decrypts a `next-auth` v4 compatible compact JWE (`clockTolerance: 15`).
 * Returns `null` on missing, malformed, tampered, or expired tokens.
 */
export async function decodeJwt(params: {
  token?: string
  secret?: string
  salt?: string
}): Promise<AuthJWT | null> {
  if (!params.token) return null
  try {
    const secret = resolveAuthSecret(params.secret)
    const encryptionKey = deriveNextAuthKey(secret, params.salt ?? '')
    const { payload } = await jwtDecrypt(params.token, encryptionKey, {
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    })
    return payload as AuthJWT
  } catch {
    return null
  }
}

export function shouldUseSecureAuthCookies(): boolean {
  if (process.env.NEXTAUTH_URL !== undefined) {
    return publicOrigin()?.protocol === 'https:'
  }
  return Boolean(process.env.VERCEL)
}

export function authCookieNames(
  secure = shouldUseSecureAuthCookies()
): AuthCookieNames {
  const prefix = secure ? '__Secure-' : ''
  return {
    sessionToken: `${prefix}next-auth.session-token`,
    csrfToken: `${secure ? '__Host-' : ''}next-auth.csrf-token`,
    callbackUrl: `${prefix}next-auth.callback-url`,
    pkceCodeVerifier: `${prefix}next-auth.pkce.code_verifier`,
    state: `${prefix}next-auth.state`,
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Reads a cookie value, transparently reassembling `next-auth` v4 chunked
 * cookies (`${name}.0`, `${name}.1`, ...) in numeric index order when present.
 */
export function getChunkedCookie(
  cookies: Map<string, string>,
  name: string
): string | undefined {
  const direct = cookies.get(name)
  if (direct) return direct

  const chunkPattern = new RegExp(`^${escapeRegExp(name)}\\.(\\d+)$`)
  const chunks: Array<{ index: number; value: string }> = []
  for (const [key, value] of cookies.entries()) {
    const match = chunkPattern.exec(key)
    if (!match) continue
    chunks.push({ index: Number(match[1]), value })
  }
  if (chunks.length === 0) return undefined
  chunks.sort((a, b) => a.index - b.index)
  return chunks.map((chunk) => chunk.value).join('')
}

/** Lists all cookie names belonging to `baseName` (exact name and numeric chunks). */
export function matchingChunkedCookieNames(
  existingNames: Iterable<string>,
  baseName: string
): string[] {
  const chunkPattern = new RegExp(`^${escapeRegExp(baseName)}\\.(\\d+)$`)
  const matches: string[] = []
  for (const key of existingNames) {
    if (key === baseName || chunkPattern.test(key)) {
      matches.push(key)
    }
  }
  return matches
}

/** Serializes a single HTTP `Set-Cookie` header value. */
export function serializeCookie(
  name: string,
  value: string,
  options: CookieSerializeOptions = {}
): string {
  const parts = [`${name}=${value}`]
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`)
  }
  if (options.expires) {
    parts.push(`Expires=${options.expires.toUTCString()}`)
  }
  if (options.path) {
    parts.push(`Path=${options.path}`)
  }
  if (options.httpOnly) {
    parts.push('HttpOnly')
  }
  if (options.secure) {
    parts.push('Secure')
  }
  if (options.sameSite) {
    const formatted =
      options.sameSite === 'strict'
        ? 'Strict'
        : options.sameSite === 'none'
          ? 'None'
          : 'Lax'
    parts.push(`SameSite=${formatted}`)
  }
  return parts.join('; ')
}

/**
 * Builds the `Set-Cookie` headers that set an auth cookie and clear the chunks
 * an earlier Flare split it into.
 */
export function setAuthCookieHeaders(
  name: string,
  value: string,
  options: CookieSerializeOptions,
  existingCookieNames: Iterable<string>
): string[] {
  const chunks = matchingChunkedCookieNames(existingCookieNames, name).filter(
    (existing) => existing !== name
  )
  return [
    serializeCookie(name, value, options),
    ...chunks.map((chunk) =>
      serializeCookie(chunk, '', {
        ...options,
        maxAge: 0,
        expires: new Date(0),
      })
    ),
  ]
}

/**
 * Builds `Set-Cookie` headers that expire `name` and every chunk `${name}.<n>`
 * observed in the incoming request.
 */
export function clearChunkedCookieHeaders(
  name: string,
  options: CookieSerializeOptions,
  existingCookieNames: Iterable<string> = []
): string[] {
  const clearOptions: CookieSerializeOptions = {
    ...options,
    maxAge: 0,
    expires: new Date(0),
  }
  const namesToClear = new Set<string>([
    name,
    ...matchingChunkedCookieNames(existingCookieNames, name),
  ])
  return Array.from(namesToClear, (cookieName) =>
    serializeCookie(cookieName, '', clearOptions)
  )
}

/** Decodes a request's sign-in cookie, without reading the database. */
export async function getToken(request: Request): Promise<AuthJWT | null> {
  const token = getChunkedCookie(
    parseCookieHeader(request.headers.get('cookie')),
    authCookieNames().sessionToken
  )
  return decodeJwt({ token })
}

function csrfHash(token: string, secret: string): string {
  return createHash('sha256').update(`${token}${secret}`).digest('hex')
}

/**
 * Generates a `next-auth` v4 double-submit CSRF token and signed cookie value
 * (`${csrfToken}|${sha256(csrfToken + secret)}`).
 */
export function createCsrfToken(secret: string): {
  csrfToken: string
  cookieValue: string
} {
  const csrfToken = randomBytes(32).toString('hex')
  const cookieValue = `${csrfToken}|${csrfHash(csrfToken, secret)}`
  return { csrfToken, cookieValue }
}

/** Parses and validates a decoded `next-auth.csrf-token` cookie value. */
export function parseCsrfCookie(
  cookieValue: string | undefined,
  secret: string
): { csrfToken: string; valid: boolean } {
  const [csrfToken = '', providedHash = ''] = cookieValue?.split('|') ?? []
  return {
    csrfToken,
    valid:
      csrfToken !== '' && safeEqual(csrfHash(csrfToken, secret), providedHash),
  }
}

/**
 * Verifies the CSRF double-submit pair: the cookie's HMAC/hash matches the
 * server secret AND the submitted token matches the cookie's token.
 */
export function verifyCsrfToken(
  cookieValue: string | undefined,
  submittedToken: string | undefined,
  secret: string
): boolean {
  if (!submittedToken) return false
  const parsed = parseCsrfCookie(cookieValue, secret)
  return parsed.valid && safeEqual(parsed.csrfToken, submittedToken)
}
