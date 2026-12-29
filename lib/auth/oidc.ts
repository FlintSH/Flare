import { type JWTPayload, createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { createHash } from 'node:crypto'

import { type OidcSettings, oidcIssuer } from '@/lib/config/oidc'
import { newLinkToken } from '@/lib/security/link-token'
import { safeEqual } from '@/lib/security/safe-equal'

import {
  type CookieSerializeOptions,
  authCookieNames,
  clearChunkedCookieHeaders,
  decodeJwt,
  encodeJwt,
  serializeCookie,
} from './jwt'
import type { OidcProfile } from './oidc-resolve-user'

interface OidcDiscoveryDocument {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  jwks_uri: string
  userinfo_endpoint?: string
  token_endpoint_auth_methods_supported?: string[]
  /** RFC 9207: the provider names itself in every authorization response. */
  authorization_response_iss_parameter_supported?: true
}

const DISCOVERY_TTL_MS = 5 * 60 * 1000
const TRANSIENT_COOKIE_MAX_AGE = 15 * 60
const FETCH_TIMEOUT_MS = 10_000
const MAX_DISCOVERY_REDIRECTS = 3
const MAX_DISCOVERY_BYTES = 256 * 1024
// The ID token clock tolerance openid-client applied for next-auth.
const ID_TOKEN_CLOCK_TOLERANCE_SECONDS = 10
// A key the provider replaced under the same `kid` fails verification with the
// cached set. Fetch the set again then, at most once in this period.
const JWKS_REFETCH_COOLDOWN_MS = 30_000
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const discoveryCache = new Map<
  string,
  { document: OidcDiscoveryDocument; expiresAt: number }
>()
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>()

export function clearOidcDiscoveryCache() {
  discoveryCache.clear()
  jwksCache.clear()
}

function isLoopbackHttp(url: URL): boolean {
  return (
    process.env.NODE_ENV !== 'production' &&
    url.protocol === 'http:' &&
    LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  )
}

function parseOidcIssuer(issuerUrl: string): {
  normalized: string
  allowLoopbackHttp: boolean
} {
  const normalized = issuerUrl.trim().replace(/\/+$/, '')
  if (!normalized || /[\s\\\u0000-\u001f\u007f]/.test(normalized)) {
    throw new Error(
      'OIDC issuer must be a valid URL without query, fragment or credentials'
    )
  }
  const schemeEnd = normalized.indexOf('://')
  if (schemeEnd === -1) {
    throw new Error(
      'OIDC issuer must be a valid URL without query, fragment or credentials'
    )
  }
  const pathStart = normalized.indexOf('/', schemeEnd + 3)
  if (
    pathStart !== -1 &&
    normalized
      .slice(pathStart)
      .split('/')
      .some((segment) => segment === '.' || segment === '..')
  ) {
    throw new Error(
      'OIDC issuer must be a valid URL without query, fragment or credentials'
    )
  }
  const parsed = URL.parse(normalized)
  if (
    !parsed ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(
      'OIDC issuer must be a valid URL without query, fragment or credentials'
    )
  }
  const allowLoopbackHttp = isLoopbackHttp(parsed)
  if (parsed.protocol !== 'https:' && !allowLoopbackHttp) {
    throw new Error(
      'OIDC issuer must use https (http is only allowed for loopback in development)'
    )
  }
  return { normalized, allowLoopbackHttp }
}

function isAllowedOidcEndpoint(
  value: unknown,
  allowLoopbackHttp: boolean
): value is string {
  if (typeof value !== 'string' || /[\s\u0000-\u001f\u007f]/.test(value)) {
    return false
  }
  const parsed = URL.parse(value)
  if (!parsed || parsed.username || parsed.password || parsed.hash) {
    return false
  }
  if (parsed.protocol === 'https:') return true
  return allowLoopbackHttp && isLoopbackHttp(parsed)
}

function matchesConfiguredIssuer(
  docIssuer: unknown,
  normalizedIssuer: string
): docIssuer is string {
  return (
    typeof docIssuer === 'string' &&
    (docIssuer === normalizedIssuer || docIssuer === `${normalizedIssuer}/`)
  )
}

async function readJsonBody(
  response: Response,
  maxBytes: number,
  label: string
): Promise<unknown> {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null) {
    const declared = Number(contentLength)
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`${label} response exceeded ${maxBytes} bytes`)
    }
  }

  let bytes: Uint8Array
  if (response.body) {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new Error(`${label} response exceeded ${maxBytes} bytes`)
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  } else {
    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      throw new Error(`${label} response exceeded ${maxBytes} bytes`)
    }
    bytes = new Uint8Array(buffer)
  }

  return JSON.parse(new TextDecoder().decode(bytes)) as unknown
}

async function fetchDiscoveryDocument(
  initialUrl: string,
  allowLoopbackHttp: boolean
): Promise<unknown> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const initialOrigin = new URL(initialUrl).origin
  let currentUrl = initialUrl
  let response: Response

  for (let redirects = 0; ; redirects++) {
    response = await fetch(currentUrl, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal,
    })
    if (!REDIRECT_STATUSES.has(response.status)) break

    await response.body?.cancel().catch(() => {})
    if (redirects >= MAX_DISCOVERY_REDIRECTS) {
      throw new Error(
        `OIDC discovery exceeded ${MAX_DISCOVERY_REDIRECTS} redirects`
      )
    }
    const location = response.headers.get('location')
    if (!location) {
      throw new Error('OIDC discovery redirect is missing a Location header')
    }
    let nextUrl: URL
    try {
      nextUrl = new URL(location, currentUrl)
    } catch {
      throw new Error('OIDC discovery redirected to an invalid address')
    }
    if (
      nextUrl.origin !== initialOrigin ||
      !isAllowedOidcEndpoint(nextUrl.href, allowLoopbackHttp)
    ) {
      throw new Error('OIDC discovery redirected to a disallowed address')
    }
    currentUrl = nextUrl.href
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`OIDC discovery failed with status ${response.status}`)
  }

  return readJsonBody(response, MAX_DISCOVERY_BYTES, 'OIDC discovery')
}

export async function fetchOidcDiscovery(
  issuerUrl: string
): Promise<OidcDiscoveryDocument> {
  const { normalized, allowLoopbackHttp } = parseOidcIssuer(issuerUrl)
  const cached = discoveryCache.get(normalized)
  if (cached && Date.now() < cached.expiresAt) return cached.document

  const rawDoc = await fetchDiscoveryDocument(
    `${normalized}/.well-known/openid-configuration`,
    allowLoopbackHttp
  )
  if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) {
    throw new Error('OIDC discovery document must be a JSON object')
  }
  const doc = rawDoc as Partial<OidcDiscoveryDocument>
  if (!matchesConfiguredIssuer(doc.issuer, normalized)) {
    throw new Error(
      `OIDC discovery issuer ${typeof doc.issuer === 'string' ? printable(doc.issuer) : '(missing)'} does not match configured issuer ${normalized}`
    )
  }
  // The login page navigates to the authorization endpoint, where a
  // javascript: address would run as a script of Flare's own.
  if (
    !isAllowedOidcEndpoint(doc.authorization_endpoint, allowLoopbackHttp) ||
    !isAllowedOidcEndpoint(doc.token_endpoint, allowLoopbackHttp) ||
    !isAllowedOidcEndpoint(doc.jwks_uri, allowLoopbackHttp)
  ) {
    throw new Error(
      'OIDC discovery document is missing required endpoints, or one is not an allowed https address'
    )
  }
  const hasUserinfo =
    doc.userinfo_endpoint !== undefined &&
    doc.userinfo_endpoint !== null &&
    doc.userinfo_endpoint !== ''
  if (
    hasUserinfo &&
    !isAllowedOidcEndpoint(doc.userinfo_endpoint, allowLoopbackHttp)
  ) {
    throw new Error(
      'OIDC discovery userinfo_endpoint is not an allowed https address'
    )
  }
  const validated: OidcDiscoveryDocument = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    ...(hasUserinfo
      ? { userinfo_endpoint: doc.userinfo_endpoint as string }
      : {}),
    ...(Array.isArray(doc.token_endpoint_auth_methods_supported)
      ? {
          token_endpoint_auth_methods_supported:
            doc.token_endpoint_auth_methods_supported.filter(
              (item): item is string => typeof item === 'string'
            ),
        }
      : {}),
    ...(doc.authorization_response_iss_parameter_supported === true
      ? { authorization_response_iss_parameter_supported: true as const }
      : {}),
  }
  if (discoveryCache.size > 32) discoveryCache.clear()
  discoveryCache.set(normalized, {
    document: validated,
    expiresAt: Date.now() + DISCOVERY_TTL_MS,
  })
  return validated
}

/** The provider's key set, fetched again at most once per cooldown on a miss. */
export function createOidcJwks(jwksUri: string) {
  return createRemoteJWKSet(new URL(jwksUri), {
    cooldownDuration: JWKS_REFETCH_COOLDOWN_MS,
  })
}

function getRemoteJwks(jwksUri: string) {
  let jwks = jwksCache.get(jwksUri)
  if (!jwks) {
    if (jwksCache.size > 32) jwksCache.clear()
    jwks = createOidcJwks(jwksUri)
    jwksCache.set(jwksUri, jwks)
  }
  return jwks
}

/**
 * Verifies the ID token's signature, `iss`, `aud`, `exp`, `nbf` and the
 * presence of the claims OpenID Connect requires. When the cached key set
 * cannot verify it, the provider may have replaced a key: fetch the set once
 * more, unless it was fetched within the cooldown, and verify again.
 */
export async function verifyIdToken(
  idToken: string,
  jwks: ReturnType<typeof createRemoteJWKSet>,
  expected: { issuer: string; clientId: string }
) {
  const verify = () =>
    jwtVerify(idToken, jwks, {
      issuer: expected.issuer,
      audience: expected.clientId,
      requiredClaims: ['iss', 'sub', 'aud', 'exp', 'iat'],
      clockTolerance: ID_TOKEN_CLOCK_TOLERANCE_SECONDS,
    })
  try {
    return await verify()
  } catch (error) {
    const keyMismatch =
      error instanceof errors.JWSSignatureVerificationFailed ||
      error instanceof errors.JWKSNoMatchingKey
    if (!keyMismatch || jwks.coolingDown) throw error
    await jwks.reload()
    return verify()
  }
}

function tokenHash(value: string, alg: string): string | null {
  // The hash of the ID token's own algorithm, as OpenID Connect Core 3.1.3.6
  // and openid-client define it. jose verifies EdDSA with Ed25519 only. An
  // algorithm without a defined hash, such as ML-DSA, gets none, and a token
  // under it that carries at_hash is refused, as openid-client refused it.
  const sha = /^(?:HS|RS|PS|ES)(256|384|512)$/.exec(alg)?.[1]
  const digest = sha
    ? createHash(`sha${sha}`).update(value).digest()
    : alg === 'EdDSA' || alg === 'Ed25519'
      ? createHash('sha512').update(value).digest()
      : null
  return digest
    ? digest.subarray(0, digest.length / 2).toString('base64url')
    : null
}

/**
 * The ID token checks openid-client made beyond the signature and the
 * registered claims: authorized party, nonce, and the access token hash.
 * Flare requests no nonce, so any nonce claim is refused.
 */
export function checkIdTokenClaims(
  payload: JWTPayload,
  expected: {
    clientId: string
    alg: string
    accessToken?: unknown
  }
) {
  if (Array.isArray(payload.aud) && payload.aud.length > 1 && !payload.azp) {
    throw new Error(
      'OIDC ID token names several audiences without an azp claim'
    )
  }
  if (payload.azp !== undefined && payload.azp !== expected.clientId) {
    throw new Error('OIDC ID token azp claim names another client')
  }
  if (payload.nonce) {
    throw new Error('OIDC ID token has a nonce claim, but Flare requested none')
  }
  if (expected.accessToken && payload.at_hash !== undefined) {
    const computed =
      typeof expected.accessToken === 'string'
        ? tokenHash(expected.accessToken, expected.alg)
        : null
    if (
      typeof payload.at_hash !== 'string' ||
      !payload.at_hash ||
      computed === null ||
      payload.at_hash !== computed
    ) {
      throw new Error('OIDC ID token at_hash does not match the access token')
    }
  }
}

function oidcCookieOptions(
  secure: boolean,
  maxAge = TRANSIENT_COOKIE_MAX_AGE
): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge,
  }
}

export async function startOidcAuthorization(params: {
  oidc: OidcSettings
  baseUrl: string
  callbackUrl: string
  secret: string
  secure: boolean
}): Promise<{ authorizationUrl: string; setCookieHeaders: string[] }> {
  const issuerUrl = oidcIssuer(params.oidc)
  const discovery = await fetchOidcDiscovery(issuerUrl)

  const codeVerifier = newLinkToken()
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url')
  const state = newLinkToken()

  const redirectUri = `${params.baseUrl}/api/auth/callback/oidc`
  const authUrl = new URL(discovery.authorization_endpoint)
  authUrl.searchParams.set('client_id', params.oidc.clientId)
  authUrl.searchParams.set('scope', 'openid email profile')
  authUrl.searchParams.set('response_type', 'code')
  authUrl.searchParams.set('redirect_uri', redirectUri)
  authUrl.searchParams.set('code_challenge', codeChallenge)
  authUrl.searchParams.set('code_challenge_method', 'S256')
  authUrl.searchParams.set('state', state)

  const names = authCookieNames(params.secure)
  const [encodedPkce, encodedState] = await Promise.all([
    encodeJwt({
      token: { value: codeVerifier },
      secret: params.secret,
      maxAge: TRANSIENT_COOKIE_MAX_AGE,
      salt: names.pkceCodeVerifier,
    }),
    encodeJwt({
      token: { value: state },
      secret: params.secret,
      maxAge: TRANSIENT_COOKIE_MAX_AGE,
      salt: names.state,
    }),
  ])

  const transientOptions = oidcCookieOptions(params.secure)
  const setCookieHeaders = [
    serializeCookie(names.pkceCodeVerifier, encodedPkce, transientOptions),
    serializeCookie(names.state, encodedState, transientOptions),
    serializeCookie(names.callbackUrl, encodeURIComponent(params.callbackUrl), {
      httpOnly: true,
      sameSite: 'lax',
      secure: params.secure,
      path: '/',
    }),
  ]

  return { authorizationUrl: authUrl.toString(), setCookieHeaders }
}

export function clearOidcCookies(
  secure: boolean,
  existingCookieNames: Iterable<string> = []
): string[] {
  const names = authCookieNames(secure)
  const options = oidcCookieOptions(secure, 0)
  return [
    ...clearChunkedCookieHeaders(
      names.pkceCodeVerifier,
      options,
      existingCookieNames
    ),
    ...clearChunkedCookieHeaders(names.state, options, existingCookieNames),
  ]
}

interface TokenEndpointResponse {
  access_token?: unknown
  id_token?: unknown
  token_type?: string
}

/**
 * A text claim. PostgreSQL can't store a NUL or half of an emoji, so text with
 * one counts as missing.
 */
function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.isWellFormed() &&
    !value.includes('\0')
    ? value
    : null
}

function asBooleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/** Control characters and length removed, for a provider's text in a log line. */
function printable(value: unknown, max = 200): string {
  return String(value)
    .replace(/\p{Cc}+/gu, ' ')
    .slice(0, max)
}

/**
 * The subject as accounts record it. OpenID Connect requires a string, but
 * next-auth also accepted a number, so accounts linked through a provider
 * that sends one keep `issuer|<number>`. JSON rounds larger numbers, so two
 * people's could read as one.
 */
function subjectOf(value: unknown): string | null {
  if (typeof value === 'string') return asStringOrNull(value)
  return Number.isSafeInteger(value) ? String(value) : null
}

function extractProfile(payload: JWTPayload): OidcProfile {
  const sub = subjectOf(payload.sub)
  if (!sub) {
    throw new Error(
      'OIDC ID token has no sub claim Flare can store exactly; a number above 9007199254740991 must be sent as text'
    )
  }
  return {
    sub,
    email: asStringOrNull(payload.email),
    email_verified: asBooleanOrNull(payload.email_verified),
    name: asStringOrNull(payload.name),
    picture: asStringOrNull(payload.picture),
  }
}

async function tokenErrorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as Record<string, unknown>
    if (typeof body.error !== 'string') return ''
    const description =
      typeof body.error_description === 'string'
        ? ` (${printable(body.error_description)})`
        : ''
    return `: ${printable(body.error, 100)}${description}`
  } catch {
    return ''
  }
}

export async function completeOidcCallback(params: {
  oidc: OidcSettings
  baseUrl: string
  secret: string
  secure: boolean
  cookies: Map<string, string>
  code: string
  state: string
  /** The authorization response's `iss` parameter (RFC 9207), when sent. */
  iss?: string | null
}): Promise<{ profile: OidcProfile }> {
  const names = authCookieNames(params.secure)
  const rawStateCookie = params.cookies.get(names.state)
  const rawPkceCookie = params.cookies.get(names.pkceCodeVerifier)
  if (!rawStateCookie || !rawPkceCookie) {
    throw new Error('Missing OIDC verification cookies')
  }

  const [statePayload, pkcePayload] = await Promise.all([
    decodeJwt({
      token: rawStateCookie,
      secret: params.secret,
      salt: names.state,
    }),
    decodeJwt({
      token: rawPkceCookie,
      secret: params.secret,
      salt: names.pkceCodeVerifier,
    }),
  ])

  const expectedState =
    typeof statePayload?.value === 'string' ? statePayload.value : null
  const codeVerifier =
    typeof pkcePayload?.value === 'string' ? pkcePayload.value : null

  if (
    !expectedState ||
    !codeVerifier ||
    !safeEqual(expectedState, params.state)
  ) {
    throw new Error('Invalid OIDC state parameter')
  }

  const issuerUrl = oidcIssuer(params.oidc)
  const discovery = await fetchOidcDiscovery(issuerUrl)
  // RFC 9207, as openid-client checked it: a response from another provider
  // carries its own issuer, and a provider that names itself always does.
  if (typeof params.iss === 'string') {
    if (params.iss !== discovery.issuer) {
      throw new Error(
        `OIDC authorization response iss ${printable(params.iss)} is not the issuer ${discovery.issuer}`
      )
    }
  } else if (discovery.authorization_response_iss_parameter_supported) {
    throw new Error('OIDC authorization response is missing the iss parameter')
  }
  const redirectUri = `${params.baseUrl}/api/auth/callback/oidc`

  const supportedAuth = discovery.token_endpoint_auth_methods_supported
  const useClientSecretPost =
    Array.isArray(supportedAuth) &&
    !supportedAuth.includes('client_secret_basic') &&
    supportedAuth.includes('client_secret_post')

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: redirectUri,
    code_verifier: codeVerifier,
  })
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  }
  if (useClientSecretPost) {
    form.set('client_id', params.oidc.clientId)
    form.set('client_secret', params.oidc.clientSecret)
  } else {
    const basic = Buffer.from(
      `${encodeURIComponent(params.oidc.clientId)}:${encodeURIComponent(params.oidc.clientSecret)}`
    ).toString('base64')
    headers.authorization = `Basic ${basic}`
  }

  const tokenResponse = await fetch(discovery.token_endpoint, {
    method: 'POST',
    headers,
    body: form.toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!tokenResponse.ok) {
    throw new Error(
      `OIDC token exchange failed with status ${tokenResponse.status}${await tokenErrorDetail(tokenResponse)}`
    )
  }
  const tokens = (await tokenResponse.json()) as TokenEndpointResponse
  if (typeof tokens.id_token !== 'string' || !tokens.id_token) {
    throw new Error('OIDC token response did not include an id_token')
  }

  const { payload, protectedHeader } = await verifyIdToken(
    tokens.id_token,
    getRemoteJwks(discovery.jwks_uri),
    { issuer: discovery.issuer, clientId: params.oidc.clientId }
  )
  checkIdTokenClaims(payload, {
    clientId: params.oidc.clientId,
    alg: protectedHeader.alg,
    accessToken: tokens.access_token,
  })

  const profile = extractProfile(payload)

  // If the ID token omits the email and the provider exposes a userinfo
  // endpoint, take it from there while requiring the same `sub`.
  if (
    !profile.email &&
    discovery.userinfo_endpoint &&
    typeof tokens.access_token === 'string' &&
    tokens.access_token.length > 0
  ) {
    try {
      const userinfoResponse = await fetch(discovery.userinfo_endpoint, {
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          accept: 'application/json',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (userinfoResponse.ok) {
        const userinfo = (await userinfoResponse.json()) as Record<
          string,
          unknown
        >
        if (subjectOf(userinfo.sub) === profile.sub) {
          const email = asStringOrNull(userinfo.email)
          if (email) {
            // The ID token's email_verified, if any, describes no address.
            // Only the response that supplied the address can vouch for it.
            profile.email = email
            profile.email_verified = asBooleanOrNull(userinfo.email_verified)
          }
          profile.name = profile.name ?? asStringOrNull(userinfo.name)
          profile.picture = profile.picture ?? asStringOrNull(userinfo.picture)
        }
      } else {
        await userinfoResponse.body?.cancel().catch(() => {})
      }
    } catch {
      // Best-effort userinfo enrichment; ID token claims remain authoritative.
    }
  }

  return { profile }
}
