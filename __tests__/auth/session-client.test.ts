// @vitest-environment jsdom
import { createElement, useEffect } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { OidcAutoRedirect } from '@/components/auth/oidc-auto-redirect'
import { AuthProvider } from '@/components/providers/auth-provider'

import {
  type SessionContextValue,
  SessionProvider,
  getSession,
  signInWith,
  useSession,
} from '@/lib/auth/client'
import type { Session } from '@/lib/auth/server'

import { json } from '../helpers/mocks'

const session = {
  user: { id: 'u-1', sessionId: 's-1', name: 'Alex' },
  expires: '2099-01-01T00:00:00.000Z',
} as unknown as Session
const renamed = {
  ...session,
  user: { ...session.user, name: 'Alex Rivera' },
} as unknown as Session

type Answer = () => Response | Promise<Response>

let calls: string[]
let answer: Answer
let signInAnswer: Answer
/** The session the server holds for this browser; null once it ended. */
let serverSession: Session | null
let seen: string[]
let current: SessionContextValue | null

function stubServer() {
  calls = []
  serverSession = session
  answer = () => json(serverSession ?? {})
  signInAnswer = () => json({ url: 'http://localhost:3000/dashboard' })
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = String(input).replace(/^https?:\/\/[^/]+/, '')
    const method = init?.method ?? 'GET'
    calls.push(`${method} ${path}`)
    if (path === '/api/auth/csrf') return json({ csrfToken: 'csrf-token' })
    if (/^\/api\/auth\/(callback|signin)\//.test(path)) return signInAnswer()
    return path === '/api/auth/session' ? answer() : json({}, 404)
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

describe('updating the session', () => {
  it('keeps the session when the server answers with an error', async () => {
    answer = () => json({ error: 'Internal server error' }, 500)
    mount()
    const otherTab = listenAsAnotherTab()
    await act(async () => {
      await current!.update()
    })
    await settle()
    otherTab.close()

    expect(seen).not.toContain('unauthenticated:none')
    expect(seen.at(-1)).toBe('authenticated:Alex')
    expect(calls).toEqual(['GET /api/auth/session'])
    expect(otherTab.messages).toEqual([])
  })

  it('keeps the session when the request never reaches the server', async () => {
    answer = () => Promise.reject(new TypeError('Failed to fetch'))
    mount()
    await act(async () => {
      await current!.update()
    })
    await settle()

    expect(seen).not.toContain('unauthenticated:none')
    expect(seen.at(-1)).toBe('authenticated:Alex')
  })

  it('shows the refreshed session and tells other tabs once', async () => {
    serverSession = renamed
    mount()
    const otherTab = listenAsAnotherTab()
    await act(async () => {
      await current!.update()
    })
    await settle()
    otherTab.close()

    expect(seen.at(-1)).toBe('authenticated:Alex Rivera')
    expect(calls).toEqual(['GET /api/auth/session'])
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
  it('asks nothing after a page load, and other tabs hear whose it is', async () => {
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

    expect(calls).toEqual([])
    expect(otherTab.messages).toHaveLength(1)
    expect(seen).toEqual(['authenticated:Alex'])
  })

  it('reads the session only when a page elsewhere came with another one', async () => {
    mount()
    await settle()
    const otherTab = new BroadcastChannel('flare-auth')
    const announce = async (user: Partial<Session['user']> | null) => {
      calls.length = 0
      otherTab.postMessage({
        type: 'session',
        source: 'another-tab',
        identity: JSON.stringify(user),
      })
      await settle()
    }
    await announce(session.user)
    expect(calls).toEqual([])
    for (const user of [
      { ...session.user, id: 'u-2' },
      { ...session.user, sessionId: 's-2' },
      { ...session.user, permissions: ['files.read'] as never },
      null,
    ]) {
      await announce(user)
      expect(calls).toEqual(['GET /api/auth/session'])
    }
    otherTab.close()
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

  it('works where the browser refuses a BroadcastChannel', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('The operation is insecure.', 'SecurityError')
        }
      }
    )
    serverSession = renamed
    mount()
    await act(async () => {
      await current!.update()
    })
    expect(seen.at(-1)).toBe('authenticated:Alex Rivera')
  })
})

describe('signing in', () => {
  const password = () => signInWith('credentials', {})

  it('reports why a sign-in was refused', async () => {
    signInAnswer = () =>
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
    signInAnswer = answer
    await expect(password()).rejects.toThrow('Couldn’t sign in. Try again.')
    expect(calls).not.toContain('GET /api/auth/session')
  })

  it('says so when SSO could not start on its own', async () => {
    signInAnswer = () => new Response('<html></html>', { status: 502 })
    const { findByRole } = render(
      createElement(OidcAutoRedirect, { buttonText: 'Sign in with SSO' })
    )
    expect((await findByRole('alert')).textContent).toBe(
      'Couldn’t start sign-in. Try again.'
    )
  })
})
