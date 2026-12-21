import { type JWTPayload, createRemoteJWKSet, jwtVerify } from 'jose'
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
}

const DISCOVERY_TTL_MS = 5 * 60 * 1000
const TRANSIENT_COOKIE_MAX_AGE = 15 * 60
const FETCH_TIMEOUT_MS = 10_000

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
  }
  if (process.env.NODE_ENV !== 'test') {
    cache.set(normalized, {
      document: validated,
      expiresAt: Date.now() + DISCOVERY_TTL_MS,
    })
  }
  return validated
}

function getRemoteJwks(jwksUri: string) {
  if (process.env.NODE_ENV === 'test') {
    return createRemoteJWKSet(new URL(jwksUri))
  }
  const cache = jwksCache()
  let jwks = cache.get(jwksUri)
  if (!jwks) {
    if (cache.size > 32) cache.clear()
    jwks = createRemoteJWKSet(new URL(jwksUri))
    cache.set(jwksUri, jwks)
  }
  return jwks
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
  access_token?: string
  id_token?: string
  token_type?: string
  error?: string
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asBooleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function extractProfile(payload: JWTPayload): OidcProfile {
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('OIDC ID token is missing sub claim')
  }
  return {
    sub: payload.sub,
    email: asStringOrNull(payload.email),
    email_verified: asBooleanOrNull(payload.email_verified),
    name: asStringOrNull(payload.name),
    picture: asStringOrNull(payload.picture),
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
      `OIDC token exchange failed with status ${tokenResponse.status}`
    )
  }
  const tokens = (await tokenResponse.json()) as TokenEndpointResponse
  if (!tokens.id_token) {
    throw new Error('OIDC token response did not include an id_token')
  }

  const jwks = getRemoteJwks(discovery.jwks_uri)
  const { payload } = await jwtVerify(tokens.id_token, jwks, {
    issuer: discovery.issuer,
    audience: params.oidc.clientId,
    clockTolerance: 15,
  })

  const profile = extractProfile(payload)

  // If the ID token omits profile fields and the provider exposes a userinfo
  // endpoint, enrich missing claims while requiring an identical `sub`.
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
        if (userinfo.sub === profile.sub) {
          profile.email = profile.email ?? asStringOrNull(userinfo.email)
          profile.email_verified =
            profile.email_verified ?? asBooleanOrNull(userinfo.email_verified)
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
