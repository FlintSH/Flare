import { type JWTPayload, createRemoteJWKSet, errors, jwtVerify } from 'jose'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type { FlareConfig } from '@/lib/config'
import { oidcIssuer } from '@/lib/config/oidc'

import {
  type CookieSerializeOptions,
  authCookieNames,
  clearChunkedCookieHeaders,
  decodeJwt,
  encodeJwt,
  serializeCookie,
} from './jwt'
import type { OidcProfile } from './oidc-resolve-user'

type OidcSettings = FlareConfig['settings']['general']['oidc']

export interface OidcDiscoveryDocument {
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
// The ID token clock tolerance openid-client applied for next-auth.
const ID_TOKEN_CLOCK_TOLERANCE_SECONDS = 10
// A key the provider replaced under the same `kid` fails verification with the
// cached set. Fetch the set again then, at most once in this period.
const JWKS_REFETCH_COOLDOWN_MS = 30_000

const discoveryCacheKey = Symbol.for('flare.auth.oidc-discovery-cache')
const jwksCacheKey = Symbol.for('flare.auth.oidc-jwks-cache')

const processState = globalThis as typeof globalThis & {
  [discoveryCacheKey]?: Map<
    string,
    { document: OidcDiscoveryDocument; expiresAt: number }
  >
  [jwksCacheKey]?: Map<string, ReturnType<typeof createRemoteJWKSet>>
}

function discoveryCache() {
  return (processState[discoveryCacheKey] ??= new Map())
}

function jwksCache() {
  return (processState[jwksCacheKey] ??= new Map())
}

export function clearOidcDiscoveryCache() {
  discoveryCache().clear()
  jwksCache().clear()
}

export async function fetchOidcDiscovery(
  issuerUrl: string
): Promise<OidcDiscoveryDocument> {
  const normalized = issuerUrl.replace(/\/+$/, '')
  const cache = discoveryCache()
  if (process.env.NODE_ENV !== 'test') {
    const cached = cache.get(normalized)
    if (cached && Date.now() < cached.expiresAt) return cached.document
  }

  const response = await fetch(
    `${normalized}/.well-known/openid-configuration`,
    {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    }
  )
  if (!response.ok) {
    throw new Error(`OIDC discovery failed with status ${response.status}`)
  }
  const doc = (await response.json()) as Partial<OidcDiscoveryDocument>
  if (
    typeof doc.issuer !== 'string' ||
    typeof doc.authorization_endpoint !== 'string' ||
    typeof doc.token_endpoint !== 'string' ||
    typeof doc.jwks_uri !== 'string'
  ) {
    throw new Error('OIDC discovery document is missing required endpoints')
  }
  const validated: OidcDiscoveryDocument = {
    issuer: doc.issuer,
    authorization_endpoint: doc.authorization_endpoint,
    token_endpoint: doc.token_endpoint,
    jwks_uri: doc.jwks_uri,
    ...(typeof doc.userinfo_endpoint === 'string'
      ? { userinfo_endpoint: doc.userinfo_endpoint }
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
  if (process.env.NODE_ENV !== 'test') {
    cache.set(normalized, {
      document: validated,
      expiresAt: Date.now() + DISCOVERY_TTL_MS,
    })
  }
  return validated
}

/** The provider's key set, fetched again at most once per cooldown on a miss. */
export function createOidcJwks(jwksUri: string) {
  return createRemoteJWKSet(new URL(jwksUri), {
    cooldownDuration: JWKS_REFETCH_COOLDOWN_MS,
  })
}

function getRemoteJwks(jwksUri: string) {
  if (process.env.NODE_ENV === 'test') return createOidcJwks(jwksUri)
  const cache = jwksCache()
  let jwks = cache.get(jwksUri)
  if (!jwks) {
    if (cache.size > 32) cache.clear()
    jwks = createOidcJwks(jwksUri)
    cache.set(jwksUri, jwks)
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
    nonce?: string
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
  if (
    (payload.nonce || expected.nonce !== undefined) &&
    payload.nonce !== expected.nonce
  ) {
    throw new Error(
      expected.nonce === undefined
        ? 'OIDC ID token has a nonce claim, but Flare requested none'
        : 'OIDC ID token nonce does not match the request'
    )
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

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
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

  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url')
  const state = randomBytes(32).toString('base64url')

  const redirectUri = `${params.baseUrl.replace(/\/$/, '')}/api/auth/callback/oidc`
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

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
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
 * that sends one keep `issuer|<number>`.
 */
function subjectOf(value: unknown): string | null {
  if (typeof value === 'string') return value.length > 0 ? value : null
  return typeof value === 'number' && Number.isFinite(value)
    ? String(value)
    : null
}

function extractProfile(payload: JWTPayload): OidcProfile {
  const sub = subjectOf(payload.sub)
  if (!sub) {
    throw new Error('OIDC ID token is missing sub claim')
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
  const redirectUri = `${params.baseUrl.replace(/\/$/, '')}/api/auth/callback/oidc`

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
      }
    } catch {
      // Best-effort userinfo enrichment; ID token claims remain authoritative.
    }
  }

  return { profile }
}
