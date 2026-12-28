import { EncryptJWT, jwtDecrypt } from 'jose'
import {
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'

import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'
import { safeEqual } from '@/lib/security/safe-equal'

import { BROWSER_SESSION_DAYS } from './security/policy'

const DEFAULT_MAX_AGE_SECONDS = BROWSER_SESSION_DAYS * 24 * 60 * 60
const CLOCK_TOLERANCE_SECONDS = 15
const MAX_DERIVED_KEYS = 16
const DIR_A256GCM_HEADER = 'eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0'
const DIR_A256GCM_AAD = Buffer.from(DIR_A256GCM_HEADER, 'ascii')
const BASE64URL_RE = /^[A-Za-z0-9_-]*$/
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

const derivedKeys = new Map<string, Buffer>()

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
function deriveNextAuthKey(secret: string, salt = ''): Buffer {
  const cacheKey = `${salt.length}:${salt}:${secret}`
  const cached = derivedKeys.get(cacheKey)
  if (cached) return cached

  const info = `NextAuth.js Generated Encryption Key${salt ? ` (${salt})` : ''}`
  const key = Buffer.from(hkdfSync('sha256', secret, salt, info, 32))
  if (derivedKeys.size >= MAX_DERIVED_KEYS) {
    const oldest = derivedKeys.keys().next().value
    if (oldest !== undefined) derivedKeys.delete(oldest)
  }
  derivedKeys.set(cacheKey, key)
  return key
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
 * Fast-path decryption for standard `{"alg":"dir","enc":"A256GCM"}` compact
 * JWEs using Node/Bun native AES-256-GCM. Returns `undefined` when the
 * protected header is non-standard so the caller can fall back to `jose`.
 */
function decodeStandardDirJwe(
  token: string,
  key: Buffer
): AuthJWT | null | undefined {
  const parts = token.split('.')
  if (parts.length !== 5) return null
  if (parts[0] !== DIR_A256GCM_HEADER) return undefined
  if (parts[1] !== '') return null

  const ivPart = parts[2]
  const cipherPart = parts[3]
  const tagPart = parts[4]
  if (
    ivPart.length !== 16 ||
    tagPart.length !== 22 ||
    cipherPart.length === 0 ||
    cipherPart.length % 4 === 1 ||
    !BASE64URL_RE.test(ivPart) ||
    !BASE64URL_RE.test(cipherPart) ||
    !BASE64URL_RE.test(tagPart)
  ) {
    return null
  }

  const iv = Buffer.from(ivPart, 'base64url')
  const ciphertext = Buffer.from(cipherPart, 'base64url')
  const tag = Buffer.from(tagPart, 'base64url')
  if (iv.byteLength !== 12 || tag.byteLength !== 16) return null

  const decipher = createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: 16,
  })
  decipher.setAAD(DIR_A256GCM_AAD)
  decipher.setAuthTag(tag)
  const chunkA = decipher.update(ciphertext)
  const chunkB = decipher.final()
  const plaintext =
    chunkB.byteLength === 0 ? chunkA : Buffer.concat([chunkA, chunkB])

  const payload: unknown = JSON.parse(UTF8_DECODER.decode(plaintext))
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null
  }

  const claims = payload as Record<string, unknown>
  const now = Math.floor(Date.now() / 1000)
  if (claims.iat !== undefined && typeof claims.iat !== 'number') return null
  if (claims.nbf !== undefined) {
    if (
      typeof claims.nbf !== 'number' ||
      claims.nbf > now + CLOCK_TOLERANCE_SECONDS
    ) {
      return null
    }
  }
  if (claims.exp !== undefined) {
    if (
      typeof claims.exp !== 'number' ||
      claims.exp <= now - CLOCK_TOLERANCE_SECONDS
    ) {
      return null
    }
  }

  return claims as AuthJWT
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
    const fast = decodeStandardDirJwe(params.token, encryptionKey)
    if (fast !== undefined) return fast
    const { payload } = await jwtDecrypt(params.token, encryptionKey, {
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    })
    return payload as AuthJWT
  } catch {
    return null
  }
}

const SECURE_COOKIE_NAMES: AuthCookieNames = Object.freeze({
  sessionToken: '__Secure-next-auth.session-token',
  csrfToken: '__Host-next-auth.csrf-token',
  callbackUrl: '__Secure-next-auth.callback-url',
  pkceCodeVerifier: '__Secure-next-auth.pkce.code_verifier',
  state: '__Secure-next-auth.state',
})

const INSECURE_COOKIE_NAMES: AuthCookieNames = Object.freeze({
  sessionToken: 'next-auth.session-token',
  csrfToken: 'next-auth.csrf-token',
  callbackUrl: 'next-auth.callback-url',
  pkceCodeVerifier: 'next-auth.pkce.code_verifier',
  state: 'next-auth.state',
})

let cachedSecureCookies:
  | {
      nextAuthUrl: string | undefined
      vercel: string | undefined
      secure: boolean
    }
  | undefined

export function shouldUseSecureAuthCookies(): boolean {
  const nextAuthUrl = process.env.NEXTAUTH_URL
  const vercel = process.env.VERCEL
  if (
    cachedSecureCookies &&
    cachedSecureCookies.nextAuthUrl === nextAuthUrl &&
    cachedSecureCookies.vercel === vercel
  ) {
    return cachedSecureCookies.secure
  }
  const secure =
    nextAuthUrl !== undefined
      ? publicOrigin()?.protocol === 'https:'
      : Boolean(vercel)
  cachedSecureCookies = { nextAuthUrl, vercel, secure }
  return secure
}

export function authCookieNames(
  secure = shouldUseSecureAuthCookies()
): AuthCookieNames {
  return secure ? SECURE_COOKIE_NAMES : INSECURE_COOKIE_NAMES
}

function parseChunkIndex(key: string, prefix: string): number {
  if (!key.startsWith(prefix) || key.length === prefix.length) return -1
  let index = 0
  for (let i = prefix.length; i < key.length; i++) {
    const code = key.charCodeAt(i)
    if (code < 48 || code > 57) return -1
    index = index * 10 + (code - 48)
  }
  return index
}

/**
 * Reads a cookie value, transparently reassembling `next-auth` v4 chunked
 * cookies (`${name}.0`, `${name}.1`, ...) in numeric index order when present.
 */
export function getChunkedCookie(
  cookies: Map<string, string>,
  name: string
): string | undefined {
  if (cookies.size === 0) return undefined
  const direct = cookies.get(name)
  if (direct) return direct

  const prefix = `${name}.`
  const chunks: Array<{ index: number; value: string }> = []
  for (const [key, value] of cookies.entries()) {
    const index = parseChunkIndex(key, prefix)
    if (index < 0) continue
    chunks.push({ index, value })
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
  const prefix = `${baseName}.`
  const matches: string[] = []
  for (const key of existingNames) {
    if (key === baseName || parseChunkIndex(key, prefix) >= 0) {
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

const tokenCache = new WeakMap<
  Request,
  {
    cookie: string
    secret: string | undefined
    cookieName: string
    promise: Promise<AuthJWT | null>
  }
>()

/** Decodes a request's sign-in cookie, without reading the database. */
export function getToken(request: Request): Promise<AuthJWT | null> {
  const cookieHeader = request.headers.get('cookie')
  if (!cookieHeader) return Promise.resolve(null)
  const cookieName = authCookieNames().sessionToken
  if (!cookieHeader.includes(cookieName)) return Promise.resolve(null)

  const secret = process.env.NEXTAUTH_SECRET
  const cached = tokenCache.get(request)
  if (
    cached &&
    cached.cookie === cookieHeader &&
    cached.secret === secret &&
    cached.cookieName === cookieName
  ) {
    return cached.promise
  }

  const token = getChunkedCookie(parseCookieHeader(cookieHeader), cookieName)
  const promise = decodeJwt({ token })
  tokenCache.set(request, { cookie: cookieHeader, secret, cookieName, promise })
  return promise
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
