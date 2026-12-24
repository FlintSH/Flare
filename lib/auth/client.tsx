'use client'

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import type { Session } from './server'
import { SSO_START_FAILED } from './sign-in'

export type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated'

export interface SessionContextValue {
  data: Session | null
  status: SessionStatus
  update: (data?: unknown) => Promise<Session | null>
}

export interface SignInOptions extends Record<string, unknown> {
  callbackUrl?: string
  redirect?: boolean
}

export interface SignInResponse {
  error: string | null
  status: number
  ok: boolean
  url: string | null
}

export interface SignOutOptions {
  callbackUrl?: string
  redirect?: boolean
}

export interface SignOutResponse {
  url: string
}

const AUTH_CHANNEL_NAME = 'flare-auth'
const AUTH_STORAGE_KEY = 'flare.auth.sync'
const CREDENTIAL_PROVIDERS = new Set([
  'credentials',
  'passkey',
  'passkey-recovery',
])

type SessionListener = (session: Session | null) => void
const localListeners = new Set<SessionListener>()

// Marks this tab's own messages. A BroadcastChannel delivers to every other
// channel of the same name, this tab's provider included, which has already
// been told of the change.
const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

function notifyLocalListeners(session: Session | null) {
  for (const listener of localListeners) {
    listener(session)
  }
}

function broadcastAuthChange() {
  if (typeof window === 'undefined') return
  const payload = { type: 'session', timestamp: Date.now(), source: TAB_ID }
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(AUTH_CHANNEL_NAME)
      channel.postMessage(payload)
      channel.close()
      return
    }
  } catch {
    // Fall back to localStorage below.
  }
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Storage may be unavailable in private browsing or locked-down contexts.
  }
}

function parseSessionPayload(payload: unknown): Session | null {
  if (
    payload &&
    typeof payload === 'object' &&
    'user' in payload &&
    payload.user &&
    typeof payload.user === 'object'
  ) {
    return payload as Session
  }
  return null
}

async function fetchCsrfToken(): Promise<string> {
  const response = await fetch('/api/auth/csrf', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error('Failed to fetch CSRF token')
  }
  const data = (await response.json()) as { csrfToken?: string }
  if (!data.csrfToken) {
    throw new Error('Missing CSRF token')
  }
  return data.csrfToken
}

async function fetchSessionFromServer(
  options: { broadcast?: boolean } = {}
): Promise<Session | null> {
  try {
    const response = await fetch('/api/auth/session', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    })
    // Signed out is a 200 without a user. An error, such as a proxy's 503
    // during a restart, says nothing about the session.
    if (!response.ok) return null
    const session = parseSessionPayload(await response.json())
    notifyLocalListeners(session)
    if (options.broadcast) {
      broadcastAuthChange()
    }
    return session
  } catch {
    return null
  }
}

/**
 * Asks the server to refresh this browser's session. `undefined` when the
 * refresh didn't reach a working server: offline, a proxy's 503 during a
 * restart, or a CSRF refusal.
 */
async function refreshSessionOnServer(): Promise<Session | null | undefined> {
  try {
    const csrfToken = await fetchCsrfToken()
    const response = await fetch('/api/auth/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ csrfToken }),
    })
    if (!response.ok) return undefined
    return parseSessionPayload(await response.json())
  } catch {
    return undefined
  }
}

/**
 * Synchronizes mounted `SessionProvider` instances in this tab with a fresh
 * server-returned session (for example from `/_flare/data`) without broadcasting.
 */
export function syncClientSession(session: Session | null): void {
  notifyLocalListeners(session)
}

/**
 * Reads the current browser session from `/api/auth/session`, updates any
 * mounted `SessionProvider` in this tab, and notifies other open tabs.
 */
export async function getSession(): Promise<Session | null> {
  return fetchSessionFromServer({ broadcast: true })
}

function extractUrlError(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null
  try {
    const base =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'http://localhost'
    return new URL(rawUrl, base).searchParams.get('error')
  } catch {
    return null
  }
}

/**
 * Initiates sign-in for credentials, passkey, passkey-recovery, or OIDC
 * providers. A refused sign-in comes back as `error`; throws when the server
 * didn't answer the sign-in, such as a proxy's 502 during a restart.
 */
export async function signIn(
  provider?: string,
  options?: SignInOptions
): Promise<SignInResponse | undefined> {
  if (!provider) {
    if (typeof window !== 'undefined') {
      window.location.assign('/auth/login')
    }
    return undefined
  }

  const redirect = options?.redirect ?? true
  const callbackUrl =
    typeof options?.callbackUrl === 'string'
      ? options.callbackUrl
      : typeof window !== 'undefined'
        ? window.location.href
        : '/'

  const csrfToken = await fetchCsrfToken()
  const isCredentials = CREDENTIAL_PROVIDERS.has(provider)
  const endpoint = isCredentials
    ? `/api/auth/callback/${encodeURIComponent(provider)}`
    : `/api/auth/signin/${encodeURIComponent(provider)}`

  const body = new URLSearchParams()
  body.set('csrfToken', csrfToken)
  body.set('callbackUrl', callbackUrl)
  body.set('json', 'true')
  if (options) {
    for (const [key, value] of Object.entries(options)) {
      if (
        key === 'redirect' ||
        key === 'callbackUrl' ||
        key === 'csrfToken' ||
        key === 'json' ||
        value === undefined ||
        value === null
      ) {
        continue
      }
      body.set(key, String(value))
    }
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-auth-return-redirect': '1',
    },
    body: body.toString(),
  })

  const data = (await response.json().catch(() => ({}))) as { url?: string }
  const error = isCredentials ? extractUrlError(data.url) : null

  if (!isCredentials) {
    if (!data.url) throw new Error(SSO_START_FAILED)
    if (redirect && typeof window !== 'undefined') {
      window.location.assign(data.url)
      return undefined
    }
    return {
      error: response.ok ? null : (error ?? 'OAuthSignin'),
      status: response.status,
      ok: response.ok,
      url: data.url ?? null,
    }
  }

  if (!error) {
    if (!response.ok || !data.url)
      throw new Error('Couldn’t sign in. Try again.')
    await fetchSessionFromServer({ broadcast: true })
  }

  if (redirect && data.url && typeof window !== 'undefined') {
    window.location.assign(data.url)
    return undefined
  }

  return {
    error,
    status: response.status,
    ok: response.ok && !error,
    url: error ? null : (data.url ?? null),
  }
}

/**
 * Signs out the current browser session via `/api/auth/signout`, clears local
 * state, and notifies other open tabs.
 */
export async function signOut(
  options?: SignOutOptions
): Promise<SignOutResponse | undefined> {
  const redirect = options?.redirect ?? true
  const callbackUrl =
    options?.callbackUrl ??
    (typeof window !== 'undefined' ? window.location.href : '/')

  const csrfToken = await fetchCsrfToken()
  const body = new URLSearchParams({
    csrfToken,
    callbackUrl,
    json: 'true',
  })

  const response = await fetch('/api/auth/signout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-auth-return-redirect': '1',
    },
    body: body.toString(),
  })
  if (!response.ok) {
    throw new Error('Failed to sign out')
  }

  const data = (await response.json().catch(() => ({}))) as { url?: string }
  const url = data.url || callbackUrl
  notifyLocalListeners(null)
  broadcastAuthChange()

  if (redirect && typeof window !== 'undefined') {
    window.location.assign(url)
    return undefined
  }
  return { url }
}

const SessionContext = createContext<SessionContextValue | undefined>(undefined)

export interface SessionProviderProps {
  session?: Session | null
  children: ReactNode
  refetchOnWindowFocus?: boolean
}

export function SessionProvider({
  session: initialSession,
  children,
  refetchOnWindowFocus = true,
}: Readonly<SessionProviderProps>) {
  const hasInitialSession = initialSession !== undefined
  const [data, setData] = useState<Session | null>(initialSession ?? null)
  const [status, setStatus] = useState<SessionStatus>(() =>
    hasInitialSession
      ? initialSession
        ? 'authenticated'
        : 'unauthenticated'
      : 'loading'
  )
  const lastInitialRef = useRef(initialSession)

  useEffect(() => {
    if (
      initialSession !== undefined &&
      initialSession !== lastInitialRef.current
    ) {
      lastInitialRef.current = initialSession
      setData(initialSession)
      setStatus(initialSession ? 'authenticated' : 'unauthenticated')
    }
  }, [initialSession])

  // The session a failed refresh keeps.
  const dataRef = useRef(data)
  useEffect(() => {
    dataRef.current = data
  }, [data])

  const applySession = useCallback((next: Session | null) => {
    setData(next)
    setStatus(next ? 'authenticated' : 'unauthenticated')
  }, [])

  useEffect(() => {
    localListeners.add(applySession)
    return () => {
      localListeners.delete(applySession)
    }
  }, [applySession])

  useEffect(() => {
    if (!hasInitialSession) {
      void fetchSessionFromServer({ broadcast: false })
    }
  }, [hasInitialSession])

  useEffect(() => {
    if (typeof window === 'undefined') return

    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(AUTH_CHANNEL_NAME)
        channel.onmessage = (event: MessageEvent) => {
          if ((event.data as { source?: unknown } | null)?.source === TAB_ID)
            return
          void fetchSessionFromServer({ broadcast: false })
        }
      } catch {
        channel = null
      }
    }

    const onStorage = (event: StorageEvent) => {
      if (event.key === AUTH_STORAGE_KEY) {
        void fetchSessionFromServer({ broadcast: false })
      }
    }
    window.addEventListener('storage', onStorage)

    const onVisibilityChange = () => {
      if (refetchOnWindowFocus && document.visibilityState === 'visible') {
        void fetchSessionFromServer({ broadcast: false })
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      channel?.close()
      window.removeEventListener('storage', onStorage)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [refetchOnWindowFocus])

  const update = useCallback(async (): Promise<Session | null> => {
    setStatus('loading')
    const next = await refreshSessionOnServer()
    if (next === undefined) {
      // Keep the session as it was rather than sign the page out, as
      // next-auth did.
      const kept = dataRef.current
      setStatus(kept ? 'authenticated' : 'unauthenticated')
      return null
    }
    notifyLocalListeners(next)
    broadcastAuthChange()
    return next
  }, [])

  const value = useMemo<SessionContextValue>(
    () => ({ data, status, update }),
    [data, status, update]
  )

  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  )
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext)
  if (!context) {
    return {
      data: null,
      status: 'unauthenticated',
      update: () => fetchSessionFromServer({ broadcast: true }),
    }
  }
  return context
}
