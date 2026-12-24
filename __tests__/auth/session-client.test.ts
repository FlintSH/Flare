// @vitest-environment jsdom
import { createElement, useEffect } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { OidcAutoRedirect } from '@/components/auth/oidc-auto-redirect'
import { AuthProvider } from '@/components/providers/auth-provider'

import {
  type SessionContextValue,
  SessionProvider,
  getSession,
  signIn,
  useSession,
} from '@/lib/auth/client'
import type { Session } from '@/lib/auth/server'

const session = {
  user: { id: 'u-1', sessionId: 's-1', name: 'Alex' },
  expires: '2099-01-01T00:00:00.000Z',
} as unknown as Session
const renamed = {
  ...session,
  user: { ...session.user, name: 'Alex Rivera' },
} as unknown as Session

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

type Answer = (init?: RequestInit) => Response | Promise<Response>

let calls: string[]
let answers: { csrf: Answer; post: Answer; get: Answer; signIn: Answer }
/** The session the server holds for this browser; null once it ended. */
let serverSession: Session | null
let seen: string[]
let current: SessionContextValue | null

function stubServer() {
  calls = []
  serverSession = session
  answers = {
    csrf: () => json({ csrfToken: 'csrf-token' }),
    post: () => json(serverSession ?? {}),
    get: () => json(serverSession ?? {}),
    signIn: () => json({ url: 'http://localhost:3000/dashboard' }),
  }
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '')
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    if (path === '/api/auth/csrf') return answers.csrf(init)
    if (path === '/api/auth/session')
      return method === 'POST' ? answers.post(init) : answers.get(init)
    if (/^\/api\/auth\/(callback|signin)\//.test(path))
      return answers.signIn(init)
    return json({}, 404)
  })
}

function Probe() {
  const value = useSession()
  const label = `${value.status}:${value.data?.user?.name ?? 'none'}`
  useEffect(() => {
    current = value
    if (seen.at(-1) !== label) seen.push(label)
  }, [value, label])
  return null
}

function mount() {
  render(
    createElement(SessionProvider, {
      session,
      refetchOnWindowFocus: false,
      children: createElement(Probe),
    })
  )
}

/** Lets fetches, BroadcastChannel deliveries and React updates finish. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 60))
  })
}

/** Messages another tab's provider would receive. */
function listenAsAnotherTab() {
  const messages: unknown[] = []
  const channel = new BroadcastChannel('flare-auth')
  channel.onmessage = (event) => messages.push(event.data)
  return { messages, close: () => channel.close() }
}

beforeEach(() => {
  seen = []
  current = null
  stubServer()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('updating the session', () => {
  it('keeps the session when the server answers with an error', async () => {
    answers.post = () =>
      new Response('<html>503 Service Unavailable</html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      })
    mount()
    const otherTab = listenAsAnotherTab()
    let result: unknown
    await act(async () => {
      result = await current!.update()
    })
    await settle()
    otherTab.close()

    expect(result).toBeNull()
    expect(seen).not.toContain('unauthenticated:none')
    expect(seen.at(-1)).toBe('authenticated:Alex')
    expect(calls).toEqual(['GET /api/auth/csrf', 'POST /api/auth/session'])
    expect(otherTab.messages).toEqual([])
  })

  it('keeps the session when the request never reaches the server', async () => {
    for (const fail of ['csrf', 'post'] as const) {
      cleanup()
      seen = []
      stubServer()
      // The server is unreachable for whatever the tab asks next, too.
      answers[fail] = () => Promise.reject(new TypeError('Failed to fetch'))
      answers.get = () => Promise.reject(new TypeError('Failed to fetch'))
      mount()
      await act(async () => {
        await current!.update()
      })
      await settle()

      expect(seen, fail).not.toContain('unauthenticated:none')
      expect(seen.at(-1), fail).toBe('authenticated:Alex')
    }
  })

  it('shows the refreshed session and tells other tabs once', async () => {
    serverSession = renamed
    mount()
    const otherTab = listenAsAnotherTab()
    let result: Session | null = null
    await act(async () => {
      result = await current!.update()
    })
    await settle()
    otherTab.close()

    expect(result).toEqual(renamed)
    expect(seen.at(-1)).toBe('authenticated:Alex Rivera')
    expect(calls).toEqual(['GET /api/auth/csrf', 'POST /api/auth/session'])
    expect(otherTab.messages).toHaveLength(1)
  })

  it('signs the tab out when the server says the session ended', async () => {
    serverSession = null
    mount()
    await act(async () => {
      await current!.update()
    })
    await settle()
    expect(seen.at(-1)).toBe('unauthenticated:none')
  })
})

describe('reading the session in one tab', () => {
  it('reads the session once per page load', async () => {
    const otherTab = listenAsAnotherTab()
    render(
      createElement(QueryClientProvider, {
        client: new QueryClient(),
        children: createElement(AuthProvider, {
          session,
          children: createElement(Probe),
        }),
      })
    )
    await settle()
    otherTab.close()

    expect(calls).toEqual(['GET /api/auth/session'])
    // Other open tabs still hear of the load, as they did with next-auth.
    expect(otherTab.messages).toHaveLength(1)
    expect(seen).toEqual(['authenticated:Alex'])
  })

  it('keeps the session when the server answers with an error', async () => {
    mount()
    answers.get = () => new Response('<html>502</html>', { status: 502 })
    await act(async () => {
      await getSession()
    })
    expect(seen).toEqual(['authenticated:Alex'])
  })

  it('asks the server once in the tab that calls getSession()', async () => {
    mount()
    await settle()
    calls.length = 0
    await act(async () => {
      await getSession()
    })
    await settle()
    expect(calls).toEqual(['GET /api/auth/session'])
  })

  it('reads the session once when another tab changes it', async () => {
    mount()
    await settle()
    calls.length = 0
    const otherTab = new BroadcastChannel('flare-auth')
    otherTab.postMessage({ type: 'session', timestamp: Date.now() })
    otherTab.close()
    await settle()
    expect(calls).toEqual(['GET /api/auth/session'])
  })
})

describe('signing in', () => {
  const password = () => signIn('credentials', { redirect: false })

  it('reports why a sign-in was refused', async () => {
    answers.signIn = () =>
      json(
        { url: 'http://localhost:3000/auth/login?error=CredentialsSignin' },
        401
      )
    expect(await password()).toMatchObject({
      ok: false,
      error: 'CredentialsSignin',
    })
  })

  it.each<[string, Answer]>([
    [
      'a proxy error page',
      () => new Response('<html></html>', { status: 502 }),
    ],
    [
      'a failure in the server',
      () => json({ error: 'Internal server error' }, 500),
    ],
    [
      'a refused CSRF token',
      () => json({ url: 'http://localhost:3000/auth/login?csrf=true' }, 403),
    ],
  ])('fails on %s instead of passing for signed in', async (_case, answer) => {
    answers.signIn = answer
    await expect(password()).rejects.toThrow('Couldn’t sign in. Try again.')
    expect(calls).not.toContain('GET /api/auth/session')
  })

  it('says so when SSO could not start on its own', async () => {
    answers.signIn = () => new Response('<html></html>', { status: 502 })
    const { findByRole } = render(
      createElement(OidcAutoRedirect, { buttonText: 'Sign in with SSO' })
    )
    expect((await findByRole('alert')).textContent).toBe(
      'Couldn’t start sign-in. Try again.'
    )
  })
})
