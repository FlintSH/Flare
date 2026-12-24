import { getConfig } from '@/lib/config'
import { isOidcProviderConfigured } from '@/lib/config/oidc'
import { HttpError } from '@/lib/http/errors'
import { readBody } from '@/lib/http/request'
import { createLogger } from '@/lib/logger'
import {
  getRequestContext,
  parseCookieHeader,
  withRequestContext,
} from '@/lib/runtime/request-scope'

import {
  type AuthUser,
  type CredentialsProviderConfig,
  getAuthOptions,
} from './index'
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
  setChunkedCookieHeaders,
  shouldUseSecureAuthCookies,
  verifyCsrfToken,
} from './jwt'
import {
  clearOidcCookies,
  completeOidcCallback,
  startOidcAuthorization,
} from './oidc'
import { type SessionUser, sessionEnded } from './server'
import { BROWSER_SESSION_SECONDS } from './sessions'
import { SIGN_IN_PATH, SignInError } from './sign-in'

export interface AuthHandlerOptions {
  secret?: string
}

const logger = createLogger('auth')

/**
 * Records why an SSO sign-in failed, at the error level next-auth used. The
 * person only sees a generic message, so this line is how an operator finds
 * the cause. Only the reason's message is written: never tokens or secrets.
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
  const configured = process.env.NEXTAUTH_URL
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // Fall back to the request origin if NEXTAUTH_URL is malformed.
    }
  }
  return new URL(request.url).origin
}

function resolveCallbackUrl(
  candidate: string | undefined | null,
  baseUrl: string
): string {
  if (!candidate) return baseUrl
  const trimmed = candidate.trim()
  if (!trimmed) return baseUrl
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return `${baseUrl.replace(/\/$/, '')}${trimmed}`
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.origin === new URL(baseUrl).origin) {
      return parsed.toString()
    }
  } catch {
    // Reject malformed URLs.
  }
  return baseUrl
}

function parseActionSegments(
  request: Request,
  explicitSegments?: string[]
): string[] {
  if (explicitSegments && explicitSegments.length > 0) return explicitSegments
  const pathname = new URL(request.url).pathname
  const prefix = '/api/auth/'
  const rest = pathname.startsWith(prefix)
    ? pathname.slice(prefix.length)
    : pathname.replace(/^\/+/, '')
  return rest.split('/').filter(Boolean)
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

function headerRecordFromRequest(request: Request): Record<string, string> {
  const record: Record<string, string> = {}
  request.headers.forEach((value, key) => {
    record[key.toLowerCase()] = value
  })
  return record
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
  setCookies: string[] = [],
  status = 302
): Response {
  const headers = new Headers({
    location,
    'cache-control': 'no-store',
  })
  appendCookies(headers, setCookies)
  return new Response(null, { status, headers })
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
  const options = await getAuthOptions()
  const origin = baseUrl.replace(/\/$/, '')
  const result: Record<
    string,
    {
      id: string
      name: string
      type: string
      signinUrl: string
      callbackUrl: string
    }
  > = {}
  for (const provider of options.providers) {
    result[provider.id] = {
      id: provider.id,
      name: provider.name,
      type: provider.type,
      signinUrl: `${origin}/api/auth/signin/${provider.id}`,
      callbackUrl: `${origin}/api/auth/callback/${provider.id}`,
    }
  }
  return jsonResponse(result)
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

  const decoded = await decodeJwt({ token: rawCookie, secret })
  if (!decoded?.id) {
    const cleared = clearChunkedCookieHeaders(
      names.sessionToken,
      sessionCookieOptions(secure),
      cookies.keys()
    )
    return jsonResponse({}, { setCookies: cleared })
  }

  const options = await getAuthOptions()
  try {
    const updatedToken = await options.callbacks.jwt({
      token: { ...decoded },
      ...(request.method === 'POST' ? { trigger: 'update' } : {}),
    })
    const session = await options.callbacks.session({
      session: { user: {} as SessionUser, expires: '' },
      token: updatedToken,
    })
    const reencoded = await encodeJwt({
      token: updatedToken,
      secret,
      maxAge: BROWSER_SESSION_SECONDS,
    })
    const setCookies = setChunkedCookieHeaders(
      names.sessionToken,
      reencoded,
      sessionCookieOptions(secure),
      cookies.keys()
    )
    return jsonResponse(session, { setCookies })
  } catch (error) {
    // Keep the cookie when the database failed: the session may still be good.
    if (!sessionEnded(error)) throw error
    const cleared = clearChunkedCookieHeaders(
      names.sessionToken,
      sessionCookieOptions(secure),
      cookies.keys()
    )
    return jsonResponse({}, { setCookies: cleared })
  }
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
    const errorUrl = `${baseUrl.replace(/\/$/, '')}${SIGN_IN_PATH}?csrf=true`
    return redirectOrJson(errorUrl, returnJson, { statusForJson: 403 })
  }

  const options = await getAuthOptions()
  const provider = options.providers.find(
    (item): item is CredentialsProviderConfig =>
      item.type === 'credentials' && item.id === providerId
  )
  if (!provider) {
    return jsonResponse({ error: 'Unknown provider' }, { status: 400 })
  }

  const callbackUrl = resolveCallbackUrl(
    body.callbackUrl ?? cookies.get(names.callbackUrl),
    baseUrl
  )
  const errorRedirect = (code: string) =>
    `${baseUrl.replace(/\/$/, '')}${SIGN_IN_PATH}?error=${encodeURIComponent(code)}`

  let user: AuthUser | null
  try {
    user = await provider.options.authorize(body, {
      headers: headerRecordFromRequest(request),
    })
  } catch (error) {
    const code = Object.values(SignInError).find(
      (known) => error instanceof Error && error.message === known
    )
    // Not an answer to the sign-in, such as a database failure.
    if (!code) throw error
    return redirectOrJson(errorRedirect(code), returnJson, {
      statusForJson: 401,
    })
  }

  if (!user) {
    return redirectOrJson(errorRedirect('CredentialsSignin'), returnJson, {
      statusForJson: 401,
    })
  }

  const account = { provider: provider.id, type: 'credentials' as const }
  const allowed = await options.callbacks.signIn({ user, account })
  if (allowed === false) {
    return redirectOrJson(errorRedirect('AccessDenied'), returnJson, {
      statusForJson: 403,
    })
  }
  if (typeof allowed === 'string') {
    return redirectOrJson(allowed, returnJson, { statusForJson: 401 })
  }

  const newToken = await options.callbacks.jwt({
    token: {} as AuthJWT,
    user,
    account,
  })
  const encoded = await encodeJwt({
    token: newToken,
    secret,
    maxAge: BROWSER_SESSION_SECONDS,
  })
  const setCookies = setChunkedCookieHeaders(
    names.sessionToken,
    encoded,
    sessionCookieOptions(secure),
    cookies.keys()
  )
  return redirectOrJson(callbackUrl, returnJson, {
    statusForJson: 200,
    setCookies,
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
    const errorUrl = `${baseUrl.replace(/\/$/, '')}${SIGN_IN_PATH}?csrf=true`
    return redirectOrJson(errorUrl, returnJson, { statusForJson: 403 })
  }

  const callbackUrl = resolveCallbackUrl(
    body.callbackUrl ?? cookies.get(names.callbackUrl),
    baseUrl
  )
  const rawToken = getChunkedCookie(cookies, names.sessionToken)
  if (rawToken) {
    const decoded = await decodeJwt({ token: rawToken, secret })
    if (decoded) {
      const options = await getAuthOptions()
      await options.events.signOut({ token: decoded })
    }
  }

  const cleared = clearChunkedCookieHeaders(
    names.sessionToken,
    sessionCookieOptions(secure),
    cookies.keys()
  )
  return redirectOrJson(callbackUrl, returnJson, {
    statusForJson: 200,
    setCookies: cleared,
  })
}

/**
 * `GET /api/auth/signin[/<provider>]`: next-auth's sign-in page, which is
 * Flare's login page. It never starts a sign-in; like next-auth, it passes on
 * the callback URL and an `error`, which defaults to the provider ID.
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
    const errorUrl = `${baseUrl.replace(/\/$/, '')}${SIGN_IN_PATH}?csrf=true`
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
  } catch (error) {
    logSsoFailure('callback', 'OAuthCallback', error)
    return redirectResponse(
      `${SIGN_IN_PATH}?error=OAuthCallback`,
      clearedTransient
    )
  }

  const options = await getAuthOptions()
  const user: AuthUser = {
    id: profile.sub,
    name: profile.name ?? null,
    email: profile.email ?? null,
    image: profile.picture ?? null,
  }
  const account = { provider: 'oidc', type: 'oauth' as const }

  const allowed = await options.callbacks.signIn({ user, account, profile })
  if (typeof allowed === 'string') {
    return redirectResponse(allowed, clearedTransient)
  }
  if (!allowed) {
    return redirectResponse(
      `${SIGN_IN_PATH}?error=AccessDenied`,
      clearedTransient
    )
  }

  const newToken = await options.callbacks.jwt({
    token: {} as AuthJWT,
    user,
    account,
  })
  const encoded = await encodeJwt({
    token: newToken,
    secret,
    maxAge: BROWSER_SESSION_SECONDS,
  })
  const sessionCookies = setChunkedCookieHeaders(
    names.sessionToken,
    encoded,
    sessionCookieOptions(secure),
    cookies.keys()
  )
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
    ...sessionCookies,
  ])
}

async function dispatchAuthRequest(
  request: Request,
  actionSegments: string[],
  handlerOptions: AuthHandlerOptions
): Promise<Response> {
  const [action, providerId] = actionSegments
  const method = request.method.toUpperCase()
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const baseUrl = resolveBaseUrl(request)
  const secure = shouldUseSecureAuthCookies()
  const secret = resolveAuthSecret(handlerOptions.secret)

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

/**
 * Handles all `/api/auth/*` endpoints (`csrf`, `providers`, `session`,
 * `callback/:provider`, `signout`, `signin`, `signin/oidc`, `callback/oidc`,
 * `error`).
 */
export async function handleAuthRequest(
  request: Request,
  actionSegments?: string[],
  options: AuthHandlerOptions = {}
): Promise<Response> {
  const segments = parseActionSegments(request, actionSegments)
  const answer = () =>
    dispatchAuthRequest(request, segments, options).catch((error: unknown) => {
      if (error instanceof HttpError && error.status === 413)
        return jsonResponse({ error: error.message }, { status: 413 })
      throw error
    })
  return getRequestContext() ? answer() : withRequestContext(request, answer)
}
