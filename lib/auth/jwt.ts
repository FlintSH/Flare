import { EncryptJWT, jwtDecrypt } from 'jose'
import {
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto'

import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'

import { BROWSER_SESSION_DAYS } from './security/policy'

const DEFAULT_MAX_AGE_SECONDS = BROWSER_SESSION_DAYS * 24 * 60 * 60
const CLOCK_TOLERANCE_SECONDS = 15

/**
 * Maximum cookie byte length per chunk, matching `next-auth` v4's `SessionStore`
 * (`4096 - 163 = 3933` bytes including cookie name and attributes).
 */
export const AUTH_COOKIE_CHUNK_SIZE = 3933

export interface AuthJWT extends Record<string, unknown> {
  id: string
  sessionVersion: number
  sessionId?: string
  sessionExpiresAt?: string
  name?: string | null
  email?: string | null
  image?: string | null
  emailAccessRequired?: boolean
  authTime?: number
  authMethod?: string
  iat?: number
  exp?: number
  jti?: string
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
export function deriveNextAuthKey(secret: string, salt = ''): Uint8Array {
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

function toCookieMap(
  cookies: Map<string, string> | Record<string, string>
): Map<string, string> {
  if (cookies instanceof Map) return cookies
  return new Map(Object.entries(cookies))
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Reads a cookie value, transparently reassembling `next-auth` v4 chunked
 * cookies (`${name}.0`, `${name}.1`, ...) in numeric index order when present.
 */
export function getChunkedCookie(
  cookies: Map<string, string> | Record<string, string>,
  name: string
): string | undefined {
  const map = toCookieMap(cookies)
  const direct = map.get(name)
  if (direct) return direct

  const chunkPattern = new RegExp(`^${escapeRegExp(name)}\\.(\\d+)$`)
  const chunks: Array<{ index: number; value: string }> = []
  for (const [key, value] of map.entries()) {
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
 * Builds `Set-Cookie` header strings for a single or chunked auth cookie,
 * clearing any obsolete chunks from earlier requests.
 */
export function setChunkedCookieHeaders(
  name: string,
  value: string,
  options: CookieSerializeOptions,
  existingCookieNames: Iterable<string> = []
): string[] {
  const existing = new Set(
    matchingChunkedCookieNames(existingCookieNames, name)
  )
  const clearOptions: CookieSerializeOptions = {
    ...options,
    maxAge: 0,
    expires: new Date(0),
  }

  const singleHeader = serializeCookie(name, value, options)
  if (Buffer.byteLength(singleHeader, 'utf8') <= AUTH_COOKIE_CHUNK_SIZE) {
    const headers = [singleHeader]
    for (const stale of existing) {
      if (stale !== name) {
        headers.push(serializeCookie(stale, '', clearOptions))
      }
    }
    return headers
  }

  // Reserve room for `${name}.999` + attribute overhead.
  const emptyChunkSize = Buffer.byteLength(
    serializeCookie(`${name}.999`, '', options),
    'utf8'
  )
  const chunkPayloadSize = Math.max(1, AUTH_COOKIE_CHUNK_SIZE - emptyChunkSize)
  const headers: string[] = []
  const written = new Set<string>()
  let index = 0
  for (let offset = 0; offset < value.length; offset += chunkPayloadSize) {
    const chunkName = `${name}.${index}`
    written.add(chunkName)
    headers.push(
      serializeCookie(
        chunkName,
        value.slice(offset, offset + chunkPayloadSize),
        options
      )
    )
    index += 1
  }

  for (const stale of existing) {
    if (!written.has(stale)) {
      headers.push(serializeCookie(stale, '', clearOptions))
    }
  }
  return headers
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

function readCookieHeaderFromRequest(
  req:
    | Request
    | {
        headers?: Headers | Record<string, string | string[] | undefined>
        cookies?: Map<string, string> | Record<string, string>
      }
): Map<string, string> {
  if ('cookies' in req && req.cookies) {
    if (req.cookies instanceof Map) return req.cookies
    if (typeof (req.cookies as { getAll?: unknown }).getAll === 'function') {
      const map = new Map<string, string>()
      for (const entry of (
        req.cookies as unknown as {
          getAll(): Array<{ name: string; value: string }>
        }
      ).getAll()) {
        if (!map.has(entry.name)) map.set(entry.name, entry.value)
      }
      return map
    }
    return toCookieMap(req.cookies as Record<string, string>)
  }

  const headers = req.headers
  if (!headers) return new Map()
  if (headers instanceof Headers || typeof headers.get === 'function') {
    return parseCookieHeader((headers as Headers).get('cookie'))
  }
  const raw =
    (headers as Record<string, string | string[] | undefined>).cookie ??
    (headers as Record<string, string | string[] | undefined>).Cookie
  const headerValue = Array.isArray(raw) ? raw.join('; ') : (raw ?? null)
  return parseCookieHeader(headerValue)
}

/**
 * Decodes the `next-auth` v4 session cookie (including chunked cookies) from a
 * Web `Request` without hitting the database.
 */
export async function getToken(params: {
  req:
    | Request
    | {
        headers?: Headers | Record<string, string | string[] | undefined>
        cookies?: Map<string, string> | Record<string, string>
      }
  secret?: string
  secureCookie?: boolean
  cookieName?: string
}): Promise<AuthJWT | null> {
  const cookies = readCookieHeaderFromRequest(params.req)
  const secure = params.secureCookie ?? shouldUseSecureAuthCookies()
  const cookieName = params.cookieName ?? authCookieNames(secure).sessionToken
  const rawToken = getChunkedCookie(cookies, cookieName)
  if (!rawToken) return null
  return decodeJwt({ token: rawToken, secret: params.secret })
}

function csrfHash(token: string, secret: string): string {
  return createHash('sha256').update(`${token}${secret}`).digest('hex')
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/**
 * Generates a `next-auth` v4 double-submit CSRF token and signed cookie value
 * (`${csrfToken}|${sha256(csrfToken + secret)}`).
 */
export function createCsrfToken(secret?: string): {
  csrfToken: string
  cookieValue: string
} {
  const resolvedSecret = resolveAuthSecret(secret)
  const csrfToken = randomBytes(32).toString('hex')
  const cookieValue = `${csrfToken}|${csrfHash(csrfToken, resolvedSecret)}`
  return { csrfToken, cookieValue }
}

/**
 * Parses and validates a `next-auth.csrf-token` cookie value, supporting both
 * raw `|` and percent-encoded `%7C` separators.
 */
export function parseCsrfCookie(
  cookieValue: string | undefined,
  secret?: string
): { csrfToken: string; valid: boolean } {
  if (!cookieValue) return { csrfToken: '', valid: false }
  let resolvedSecret: string
  try {
    resolvedSecret = resolveAuthSecret(secret)
  } catch {
    return { csrfToken: '', valid: false }
  }
  const delimiter = cookieValue.includes('|')
    ? '|'
    : cookieValue.includes('%7C')
      ? '%7C'
      : cookieValue.includes('%7c')
        ? '%7c'
        : null
  if (!delimiter) return { csrfToken: '', valid: false }

  const splitIndex = cookieValue.indexOf(delimiter)
  const csrfToken = cookieValue.slice(0, splitIndex)
  const providedHash = cookieValue.slice(splitIndex + delimiter.length)
  if (!csrfToken || !providedHash) return { csrfToken: '', valid: false }

  const expectedHash = csrfHash(csrfToken, resolvedSecret)
  return {
    csrfToken,
    valid: safeEqualUtf8(expectedHash, providedHash),
  }
}

/**
 * Verifies the CSRF double-submit pair: the cookie's HMAC/hash matches the
 * server secret AND the submitted token matches the cookie's token.
 */
export function verifyCsrfToken(
  cookieValue: string | undefined,
  submittedToken: string | undefined | null,
  secret?: string
): boolean {
  if (!submittedToken) return false
  const parsed = parseCsrfCookie(cookieValue, secret)
  if (!parsed.valid) return false
  return safeEqualUtf8(parsed.csrfToken, submittedToken)
}
