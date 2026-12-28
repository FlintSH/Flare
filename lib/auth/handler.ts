import { getConfig, readConfig } from '@/lib/config'
import { isOidcProviderConfigured, oidcIssuer } from '@/lib/config/oidc'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { readBody } from '@/lib/http/request'
import { createLogger } from '@/lib/logger'
import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { publicOrigin } from '@/lib/security/public-origin'

import { credentialSignIns, resolveSsoSignIn, startSession } from './index'
import {
  type AuthJWT,
  type CookieSerializeOptions,
  authCookieNames,
  clearChunkedCookieHeaders,
  createCsrfToken,
  decodeJwt,
  encodeJwt,
  getChunkedCookie,
  parseCsrfCookie,
  resolveAuthSecret,
  serializeCookie,
  setAuthCookieHeaders,
  shouldUseSecureAuthCookies,
  verifyCsrfToken,
} from './jwt'
import {
  clearOidcCookies,
  completeOidcCallback,
  startOidcAuthorization,
} from './oidc'
import { SecurityError } from './security/shared'
import { sessionFor } from './server'
import { BROWSER_SESSION_SECONDS, signOutBrowserSession } from './sessions'
import { SIGN_IN_PATH, SignInError } from './sign-in'

const logger = createLogger('auth')

/**
 * Records why an SSO sign-in failed. The person only sees a generic message,
 * so this line is how an operator finds the cause. Only the reason's message
 * is written: never tokens or secrets.
 */
function logSsoFailure(
  step: 'start' | 'callback',
  code: string,
  reason: unknown
) {
  const text = (reason instanceof Error ? reason.message : String(reason))
    .replace(/\p{Cc}+/gu, ' ')
    .slice(0, 500)
  logger.error(`SSO sign-in failed: ${text}`, undefined, { step, code })
}

function resolveBaseUrl(request: Request): string {
  return (publicOrigin() ?? new URL(request.url)).origin
}

function resolveCallbackUrl(
  candidate: string | undefined | null,
  baseUrl: string
): string {
  if (!candidate) return baseUrl
  const trimmed = candidate.trim()
  if (!trimmed) return baseUrl
  // A path is parsed too: the address goes into a header, which can't hold
  // every character a path arrives with.
  const parsed = URL.parse(
    trimmed.startsWith('/') && !trimmed.startsWith('//')
      ? `${baseUrl}${trimmed}`
      : trimmed
  )
  return parsed?.origin === baseUrl ? parsed.href : baseUrl
}

/** A passkey response may hold 64 KiB of JSON, up to three times that in a form. */
const AUTH_BODY_LIMIT = 256 * 1024

async function readBodyParams(
  request: Request
): Promise<Record<string, string>> {
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? ''
  try {
    const text = (await readBody(request, AUTH_BODY_LIMIT)).toString('utf8')
    if (!contentType.includes('application/json')) {
      return Object.fromEntries(new URLSearchParams(text))
    }
    const parsed = JSON.parse(text) as Record<string, unknown>
    const out: Record<string, string> = {}
    if (parsed && typeof parsed === 'object') {
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'string') out[key] = value
        else if (typeof value === 'number' || typeof value === 'boolean')
          out[key] = String(value)
      }
    }
    return out
  } catch (error) {
    if (error instanceof HttpError) throw error
    return {}
  }
}

function wantsJsonRedirect(
  request: Request,
  body?: Record<string, string>
): boolean {
  return (
    request.headers.get('x-auth-return-redirect') === '1' ||
    body?.json === 'true'
  )
}

function sessionCookieOptions(secure: boolean): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: BROWSER_SESSION_SECONDS,
  }
}

function csrfCookieOptions(secure: boolean): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  }
}

/** The cookie that signs a browser in, in place of any it sent. */
async function sessionCookies(
  { id, sessionVersion, sessionId, authTime, authMethod }: AuthJWT,
  cookies: Map<string, string>,
  secret: string,
  secure: boolean
): Promise<string[]> {
  const value = await encodeJwt({
    // Cookies of earlier versions also copied account fields. Leave them out.
    token: { id, sessionVersion, sessionId, authTime, authMethod },
    secret,
    maxAge: BROWSER_SESSION_SECONDS,
  })
  return setAuthCookieHeaders(
    authCookieNames(secure).sessionToken,
    value,
    sessionCookieOptions(secure),
    cookies.keys()
  )
}

function clearedSessionCookies(cookies: Map<string, string>, secure: boolean) {
  return clearChunkedCookieHeaders(
    authCookieNames(secure).sessionToken,
    sessionCookieOptions(secure),
    cookies.keys()
  )
}

function appendCookies(headers: Headers, setCookies: string[]) {
  for (const cookie of setCookies) {
    headers.append('set-cookie', cookie)
  }
}

function jsonResponse(
  body: unknown,
  init: { status?: number; setCookies?: string[] } = {}
): Response {
  const headers = new Headers({
    'content-type': 'application/json',
    'cache-control': 'no-store',
  })
  if (init.setCookies) appendCookies(headers, init.setCookies)
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers,
  })
}

function redirectResponse(
  location: string,
  setCookies: string[] = []
): Response {
  const headers = new Headers({
    location,
    'cache-control': 'no-store',
  })
  appendCookies(headers, setCookies)
  return new Response(null, { status: 302, headers })
}

function redirectOrJson(
  url: string,
  returnJson: boolean,
  options: { statusForJson?: number; setCookies?: string[] } = {}
): Response {
  if (returnJson) {
    return jsonResponse(
      { url },
      { status: options.statusForJson ?? 200, setCookies: options.setCookies }
    )
  }
  return redirectResponse(url, options.setCookies)
}

async function handleCsrf(
  cookies: Map<string, string>,
  secret: string,
  secure: boolean
): Promise<Response> {
  const names = authCookieNames(secure)
  const existing = parseCsrfCookie(cookies.get(names.csrfToken), secret)
  if (existing.valid) {
    return jsonResponse({ csrfToken: existing.csrfToken })
  }
  const { csrfToken, cookieValue } = createCsrfToken(secret)
  const setCookie = serializeCookie(
    names.csrfToken,
    cookieValue,
    csrfCookieOptions(secure)
  )
  return jsonResponse({ csrfToken }, { setCookies: [setCookie] })
}

async function handleProviders(baseUrl: string): Promise<Response> {
  const { oidc } = (await getConfig()).settings.general
  const providers = credentialSignIns.map(({ id, name }) => ({
    id,
    name,
    type: 'credentials',
  }))
  if (isOidcProviderConfigured(oidc))
    providers.push({
      id: 'oidc',
      name: oidc.buttonText || 'SSO',
      type: 'oauth',
    })
  return jsonResponse(
    Object.fromEntries(
      providers.map((provider) => [
        provider.id,
        {
          ...provider,
          signinUrl: `${baseUrl}/api/auth/signin/${provider.id}`,
          callbackUrl: `${baseUrl}/api/auth/callback/${provider.id}`,
        },
      ])
    )
  )
}

async function handleSession(
  request: Request,
  cookies: Map<string, string>,
  secret: string,
  secure: boolean
): Promise<Response> {
  const names = authCookieNames(secure)

  if (request.method === 'POST') {
    const body = await readBodyParams(request)
    if (
      !verifyCsrfToken(cookies.get(names.csrfToken), body.csrfToken, secret)
    ) {
      return jsonResponse({ error: 'Invalid CSRF token' }, { status: 403 })
    }
  }

  const rawCookie = getChunkedCookie(cookies, names.sessionToken)
  if (!rawCookie) {
    return jsonResponse({})
  }

  const token = await decodeJwt({ token: rawCookie, secret })
  const session = token?.id ? await sessionFor(token) : null
  if (!token || !session)
    return jsonResponse(
      {},
      { setCookies: clearedSessionCookies(cookies, secure) }
    )
  return jsonResponse(session, {
    setCookies: await sessionCookies(token, cookies, secret, secure),
  })
}

async function handleCredentialsCallback(
  request: Request,
  providerId: string,
  cookies: Map<string, string>,
  baseUrl: string,
  secret: string,
  secure: boolean
): Promise<Response> {
  const body = await readBodyParams(request)
  const returnJson = wantsJsonRedirect(request, body)
  const names = authCookieNames(secure)

  if (!verifyCsrfToken(cookies.get(names.csrfToken), body.csrfToken, secret)) {
    const errorUrl = `${baseUrl}${SIGN_IN_PATH}?csrf=true`
    return redirectOrJson(errorUrl, returnJson, { statusForJson: 403 })
  }

  const provider = credentialSignIns.find(({ id }) => id === providerId)
  if (!provider) {
    return jsonResponse({ error: 'Unknown provider' }, { status: 400 })
  }

  const callbackUrl = resolveCallbackUrl(
    body.callbackUrl ?? cookies.get(names.callbackUrl),
    baseUrl
  )
  const errorRedirect = (code: string) =>
    `${baseUrl}${SIGN_IN_PATH}?error=${encodeURIComponent(code)}`

  let token
  try {
    const user = await provider.authorize(body, request.headers)
    token = user && (await startSession(user, provider.id, request.headers))
  } catch (error) {
    const code = Object.values(SignInError).find(
      (known) => error instanceof Error && error.message === known
    )
    // A SecurityError: the account's sessions ended while it was signing in.
    // Anything else is no answer to the sign-in, such as a database failure.
    if (!code && !(error instanceof SecurityError)) throw error
    return redirectOrJson(
      errorRedirect(code ?? 'CredentialsSignin'),
      returnJson,
      { statusForJson: 401 }
    )
  }

  if (!token) {
    return redirectOrJson(errorRedirect('CredentialsSignin'), returnJson, {
      statusForJson: 401,
    })
  }

  return redirectOrJson(callbackUrl, returnJson, {
    setCookies: await sessionCookies(token, cookies, secret, secure),
  })
}

async function handleSignOut(
  request: Request,
  cookies: Map<string, string>,
  baseUrl: string,
  secret: string,
  secure: boolean
): Promise<Response> {
  const body = await readBodyParams(request)
  const returnJson = wantsJsonRedirect(request, body)
  const names = authCookieNames(secure)

  if (!verifyCsrfToken(cookies.get(names.csrfToken), body.csrfToken, secret)) {
    const errorUrl = `${baseUrl}${SIGN_IN_PATH}?csrf=true`
    return redirectOrJson(errorUrl, returnJson, { statusForJson: 403 })
  }

  const callbackUrl = resolveCallbackUrl(
    body.callbackUrl ?? cookies.get(names.callbackUrl),
    baseUrl
  )
  const rawToken = getChunkedCookie(cookies, names.sessionToken)
  if (rawToken) {
    const token = await decodeJwt({ token: rawToken, secret })
    if (token?.id && token.sessionId)
      await signOutBrowserSession(token.id, token.sessionId)
  }

  return redirectOrJson(callbackUrl, returnJson, {
    setCookies: clearedSessionCookies(cookies, secure),
  })
}

/**
 * `GET /api/auth/signin[/<provider>]` leads to the login page and never starts
 * a sign-in. It passes on the callback URL and an `error`, which defaults to
 * the provider ID.
 */
function handleSignInPage(
  request: Request,
  cookies: Map<string, string>,
  baseUrl: string,
  secure: boolean,
  providerId?: string
): Response {
  const query = new URL(request.url).searchParams
  const callbackUrl = resolveCallbackUrl(
    query.get('callbackUrl') ||
      cookies.get(authCookieNames(secure).callbackUrl),
    baseUrl
  )
  const error = query.get('error') ?? providerId
  return redirectResponse(
    `${SIGN_IN_PATH}?callbackUrl=${encodeURIComponent(callbackUrl)}${
      error ? `&error=${encodeURIComponent(error)}` : ''
    }`
  )
}

/** `POST /api/auth/signin/oidc` with the CSRF token: starts an SSO sign-in. */
async function handleOidcSignIn(
  request: Request,
  cookies: Map<string, string>,
  baseUrl: string,
  secret: string,
  secure: boolean
): Promise<Response> {
  const names = authCookieNames(secure)
  const body = await readBodyParams(request)
  const returnJson = wantsJsonRedirect(request, body)
  if (!verifyCsrfToken(cookies.get(names.csrfToken), body.csrfToken, secret)) {
    const errorUrl = `${baseUrl}${SIGN_IN_PATH}?csrf=true`
    return redirectOrJson(errorUrl, returnJson, { statusForJson: 403 })
  }

  const config = await getConfig()
  const oidc = config.settings.general.oidc
  if (!isOidcProviderConfigured(oidc)) {
    return redirectOrJson(`${SIGN_IN_PATH}?error=OAuthSignin`, returnJson, {
      statusForJson: 400,
    })
  }

  const callbackUrl = resolveCallbackUrl(
    body.callbackUrl ??
      new URL(request.url).searchParams.get('callbackUrl') ??
      cookies.get(names.callbackUrl),
    baseUrl
  )

  try {
    const { authorizationUrl, setCookieHeaders } = await startOidcAuthorization(
      {
        oidc,
        baseUrl,
        callbackUrl,
        secret,
        secure,
      }
    )
    return redirectOrJson(authorizationUrl, returnJson, {
      statusForJson: 200,
      setCookies: setCookieHeaders,
    })
  } catch (error) {
    logSsoFailure('start', 'OAuthSignin', error)
    return redirectOrJson(`${SIGN_IN_PATH}?error=OAuthSignin`, returnJson, {
      statusForJson: 500,
    })
  }
}

async function handleOidcCallback(
  request: Request,
  cookies: Map<string, string>,
  baseUrl: string,
  secret: string,
  secure: boolean
): Promise<Response> {
  const names = authCookieNames(secure)
  const clearedTransient = clearOidcCookies(secure, cookies.keys())
  const url = new URL(request.url)
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const providerError = url.searchParams.get('error')

  if (providerError || !code || !state) {
    const description = url.searchParams.get('error_description')
    logSsoFailure(
      'callback',
      'OAuthCallback',
      providerError
        ? `the provider answered ${providerError}${description ? ` (${description.slice(0, 200)})` : ''}`
        : `the provider's response has no ${code ? 'state' : 'code'}`
    )
    return redirectResponse(
      `${SIGN_IN_PATH}?error=OAuthCallback`,
      clearedTransient
    )
  }

  const config = await getConfig()
  const oidc = config.settings.general.oidc
  if (!isOidcProviderConfigured(oidc)) {
    logSsoFailure('callback', 'OAuthCallback', 'SSO is not configured')
    return redirectResponse(
      `${SIGN_IN_PATH}?error=OAuthCallback`,
      clearedTransient
    )
  }

  let profile
  let saved
  try {
    const completed = await completeOidcCallback({
      oidc,
      baseUrl,
      secret,
      secure,
      cookies,
      code,
      state,
      iss: url.searchParams.get('iss'),
    })
    profile = completed.profile
    // The provider can take many seconds to answer, and getConfig keeps the
    // settings this request started with.
    saved = (await readConfig(prisma)).settings.general.oidc
    if (
      !isOidcProviderConfigured(saved) ||
      oidcIssuer(saved) !== oidcIssuer(oidc)
    )
      throw new Error('SSO was turned off or its issuer changed meanwhile')
  } catch (error) {
    logSsoFailure('callback', 'OAuthCallback', error)
    return redirectResponse(
      `${SIGN_IN_PATH}?error=OAuthCallback`,
      clearedTransient
    )
  }

  const signIn = await resolveSsoSignIn(profile, saved, request.headers)
  if ('refusal' in signIn)
    return redirectResponse(signIn.refusal, clearedTransient)

  let token
  try {
    token = await startSession(signIn.user, 'oidc', request.headers)
  } catch (error) {
    // The account's sessions ended while it was signing in.
    if (!(error instanceof SecurityError)) throw error
    logSsoFailure('callback', 'OAuthCallback', error)
    return redirectResponse(
      `${SIGN_IN_PATH}?error=OAuthCallback`,
      clearedTransient
    )
  }
  const callbackUrl = resolveCallbackUrl(
    cookies.get(names.callbackUrl),
    baseUrl
  )
  const clearCallbackCookie = serializeCookie(names.callbackUrl, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: 0,
    expires: new Date(0),
  })

  return redirectResponse(callbackUrl, [
    ...clearedTransient,
    clearCallbackCookie,
    ...(await sessionCookies(token, cookies, secret, secure)),
  ])
}

/**
 * Answers all `/api/auth/*` endpoints (`csrf`, `providers`, `session`,
 * `callback/:provider`, `signout`, `signin`, `signin/oidc`, `callback/oidc`,
 * `error`).
 */
async function answerAuthRequest(request: Request): Promise<Response> {
  const [action, providerId] = new URL(request.url).pathname
    .slice('/api/auth/'.length)
    .split('/')
  const method = request.method.toUpperCase()
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const baseUrl = resolveBaseUrl(request)
  const secure = shouldUseSecureAuthCookies()
  const secret = resolveAuthSecret()

  if (action === 'csrf' && method === 'GET') {
    return handleCsrf(cookies, secret, secure)
  }

  if (action === 'providers' && method === 'GET') {
    return handleProviders(baseUrl)
  }

  if (action === 'session' && (method === 'GET' || method === 'POST')) {
    return handleSession(request, cookies, secret, secure)
  }

  if (action === 'signout' && method === 'POST') {
    return handleSignOut(request, cookies, baseUrl, secret, secure)
  }

  if (action === 'signin' && method === 'GET') {
    return handleSignInPage(request, cookies, baseUrl, secure, providerId)
  }

  if (action === 'signin' && providerId === 'oidc' && method === 'POST') {
    return handleOidcSignIn(request, cookies, baseUrl, secret, secure)
  }

  if (action === 'callback' && providerId === 'oidc' && method === 'GET') {
    return handleOidcCallback(request, cookies, baseUrl, secret, secure)
  }

  if (action === 'callback' && providerId && method === 'POST') {
    return handleCredentialsCallback(
      request,
      providerId,
      cookies,
      baseUrl,
      secret,
      secure
    )
  }

  if (action === 'error' && method === 'GET') {
    const search = new URL(request.url).search
    return redirectResponse(`${SIGN_IN_PATH}${search}`)
  }

  return jsonResponse({ error: 'Unknown auth action' }, { status: 404 })
}

export async function handleAuthRequest(request: Request): Promise<Response> {
  try {
    return await answerAuthRequest(request)
  } catch (error) {
    if (error instanceof HttpError && error.status === 413)
      return jsonResponse({ error: error.message }, { status: 413 })
    throw error
  }
}
