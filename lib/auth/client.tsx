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

type SessionStatus = 'loading' | 'authenticated' | 'unauthenticated'

export interface SessionContextValue {
  data: Session | null
  status: SessionStatus
  update: () => Promise<void>
}

const AUTH_CHANNEL_NAME = 'flare-auth'

type SessionListener = (session: Session | null) => void
const localListeners = new Set<SessionListener>()

// Marks this tab's own messages. A BroadcastChannel delivers to every other
// channel of the same name, this tab's provider included, which has already
// been told of the change.
const TAB_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

/**
 * Gives this tab's mounted `SessionProvider` a session the server just
 * answered, such as `/_flare/data`'s, without telling other tabs.
 */
export function syncClientSession(session: Session | null) {
  for (const listener of localListeners) {
    listener(session)
  }
}

/** Null where the browser refuses one, as Firefox does with site data blocked. */
function openAuthChannel() {
  try {
    return new BroadcastChannel(AUTH_CHANNEL_NAME)
  } catch {
    return null
  }
}

/** Who is signed in with what access, to compare between tabs. */
function identityOf(session: Session | null) {
  return JSON.stringify(session?.user ?? null)
}

/**
 * Tells other tabs whose session the server sent with this page. Only a tab
 * that shows another one reads its session again.
 */
export function announceSession(session: Session | null) {
  broadcastAuthChange(identityOf(session))
}

function broadcastAuthChange(identity?: string) {
  const channel = openAuthChannel()
  channel?.postMessage({
    type: 'session',
    timestamp: Date.now(),
    source: TAB_ID,
    identity,
  })
  channel?.close()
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

/**
 * Reads this browser's session from the server and gives it to this tab.
 * `undefined`, with the tab's session left as it is, when no working server
 * answered: offline, or a proxy's 503 during a restart.
 */
async function readSession(): Promise<Session | null | undefined> {
  try {
    const response = await fetch('/api/auth/session', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return undefined
    const session = parseSessionPayload(await response.json())
    syncClientSession(session)
    return session
  } catch {
    return undefined
  }
}

/** Reads the session as `readSession` does and tells other open tabs. */
export async function getSession() {
  const session = await readSession()
  if (session !== undefined) broadcastAuthChange()
  return session
}

/** Posts to an auth endpoint with the CSRF token; `url` is where it leads next. */
async function postAuth(endpoint: string, fields: Record<string, string>) {
  const csrfToken = await fetchCsrfToken()
  const response = await fetch(`/api/auth/${endpoint}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-auth-return-redirect': '1',
    },
    body: new URLSearchParams({ ...fields, csrfToken }).toString(),
  })
  const { url } = (await response.json().catch(() => ({}))) as { url?: string }
  return { ok: response.ok, url }
}

/**
 * Leaves for the identity provider, which returns to `callbackUrl`. Throws when
 * the server didn't answer, such as a proxy's 502 during a restart.
 */
export async function signInWithSso(callbackUrl: string) {
  const { url } = await postAuth('signin/oidc', { callbackUrl })
  if (!url) throw new Error(SSO_START_FAILED)
  window.location.assign(url)
}

/**
 * Signs in with a password, a passkey or a passkey recovery code. `error` is
 * the server's code for a refusal, one of `SignInError` or `CredentialsSignin`.
 * Throws when the server didn't answer the sign-in.
 */
export async function signInWith(
  method: 'credentials' | 'passkey' | 'passkey-recovery',
  fields: Record<string, string>
): Promise<{ ok: boolean; error: string | null }> {
  const { ok, url } = await postAuth(`callback/${method}`, fields)
  const error = url
    ? new URL(url, window.location.origin).searchParams.get('error')
    : null
  if (error) return { ok: false, error }
  if (!ok || !url) throw new Error('Couldn’t sign in. Try again.')
  await getSession()
  return { ok: true, error: null }
}

/** Signs this browser out, tells other open tabs and leaves for `callbackUrl`. */
export async function signOut(callbackUrl: string) {
  const { ok, url } = await postAuth('signout', { callbackUrl })
  if (!ok) throw new Error('Failed to sign out')
  syncClientSession(null)
  broadcastAuthChange()
  window.location.assign(url || callbackUrl)
}

const SessionContext = createContext<SessionContextValue>({
  data: null,
  status: 'unauthenticated',
  update: async () => {
    await getSession()
  },
})

export function SessionProvider({
  session: initialSession,
  children,
}: Readonly<{ session?: Session | null; children: ReactNode }>) {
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
    if (!hasInitialSession) void readSession()
  }, [hasInitialSession])

  useEffect(() => {
    const channel = openAuthChannel()
    if (channel) {
      channel.onmessage = (event: MessageEvent) => {
        const { source, identity } = event.data as {
          source?: string
          identity?: string
        }
        if (source !== TAB_ID && identity !== identityOf(dataRef.current))
          void readSession()
      }
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void readSession()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      channel?.close()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const update = useCallback(async () => {
    setStatus('loading')
    if ((await getSession()) === undefined)
      setStatus(dataRef.current ? 'authenticated' : 'unauthenticated')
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
  return useContext(SessionContext)
}
