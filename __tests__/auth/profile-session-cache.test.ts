import { type ComponentType, createElement } from 'react'

import {
  QueryClient,
  QueryClientProvider,
  type QueryKey,
  QueryObserver,
  useQueryClient,
} from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AuditLog } from '@/components/audit/audit-log'
import { ProfileSessions } from '@/components/profile/security/profile-sessions'
import { SignInSecurity } from '@/components/profile/security/sign-in-security'
import { QueryProvider } from '@/components/providers/query-provider'

import {
  ACCOUNT_DATA,
  type SessionScope,
  SessionScoped,
  forgetEndedSessions,
  forgetOldAccess,
  useAccountQuery,
  useKeptAccountData,
} from '@/hooks/use-account-query'
import { useFolders } from '@/hooks/use-folders'
import { useSecurityStatus } from '@/hooks/use-security-status'
import { useTags } from '@/hooks/use-tags'

const auth = vi.hoisted(() => ({
  status: 'authenticated' as 'authenticated' | 'loading' | 'unauthenticated',
  data: null as {
    user: {
      id: string
      name: string
      sessionId: string
      permissions?: string[]
    }
  } | null,
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => auth,
  signOut: vi.fn(),
}))
// The audit log reads its filters from the address.
vi.mock('@/lib/router/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}))

let client: QueryClient
type Keys = { sessions: QueryKey; history: QueryKey }

function authenticate(id: string, sessionId = `${id}-browser`) {
  auth.status = 'authenticated'
  auth.data = { user: { id, name: id, sessionId } }
}

function render(Component: ComponentType = ProfileSessions) {
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Component))
  )
}

function latestKeys(): Keys {
  const queries = client.getQueryCache().getAll()
  const sessions = queries
    .filter((query) => query.queryKey[0] === 'profile-sessions')
    .at(-1)
  const history = queries
    .filter((query) => query.queryKey[0] === 'profile-login-history')
    .at(-1)
  expect(sessions).toBeDefined()
  expect(history).toBeDefined()
  return { sessions: sessions!.queryKey, history: history!.queryKey }
}

function seed(keys: Keys, owner: 'alice' | 'bob') {
  const timestamp = '2026-10-06T12:00:00.000Z'
  client.setQueryData(keys.sessions, {
    sessions: [
      {
        id: `${owner}-session-secret`,
        createdAt: timestamp,
        lastSeenAt: timestamp,
        expiresAt: '2026-11-05T12:00:00.000Z',
        authMethod: 'credentials',
        ipAddress: owner === 'alice' ? '192.0.2.11' : '192.0.2.22',
        userAgent: `${owner}-private-user-agent Chrome/130 Linux`,
        current: true,
      },
    ],
  })
  client.setQueryData(keys.history, {
    pages: [
      {
        attempts: [
          {
            id: `${owner}-login-secret`,
            createdAt: timestamp,
            authMethod: 'credentials',
            outcome: 'success',
            ipAddress: owner === 'alice' ? '198.51.100.11' : '198.51.100.22',
            userAgent: `${owner}-history-user-agent`,
          },
        ],
        nextCursor: `${owner}-private-history-cursor`,
      },
    ],
    pageParams: [''],
  })
}

function expectAbsent(html: string, owner: 'alice' | 'bob') {
  for (const text of [
    `${owner}-private-user-agent`,
    `${owner}-history-user-agent`,
    owner === 'alice' ? '192.0.2.11' : '192.0.2.22',
    owner === 'alice' ? '198.51.100.11' : '198.51.100.22',
  ])
    expect(html).not.toContain(text)
}

beforeEach(() => {
  // Use the production provider's actual cache defaults, then retain that same
  // client across renders as the root layout does during client-side navigation.
  function CaptureClient() {
    // eslint-disable-next-line react-hooks/globals -- a test probe captures the provider client from one static render
    client = useQueryClient()
    return null
  }
  renderToStaticMarkup(
    createElement(QueryProvider, null, createElement(CaptureClient))
  )
  authenticate('alice')
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('window', { isSecureContext: false })
})

afterEach(() => {
  client.clear()
  vi.unstubAllGlobals()
})

describe('profile activity query ownership', () => {
  it('does not render the prior account’s fresh sessions or paginated login history after a same-tab account switch', () => {
    render()
    const alice = latestKeys()
    seed(alice, 'alice')
    const aliceMarkup = render()
    expect(aliceMarkup).toContain('alice-private-user-agent')
    expect(aliceMarkup).toContain('198.51.100.11')
    expect(aliceMarkup).toContain('Load more attempts')

    authenticate('bob')
    const bobLoading = render()
    expectAbsent(bobLoading, 'alice')
    expect(bobLoading).not.toContain('Load more attempts')
    const bob = latestKeys()
    expect(bob.sessions).not.toEqual(alice.sessions)
    expect(bob.history).not.toEqual(alice.history)
    expect(client.getQueryData(bob.history)).toBeUndefined()
    seed(bob, 'bob')
    const bobMarkup = render()
    expect(bobMarkup).toContain('bob-private-user-agent')
    expect(bobMarkup).toContain('198.51.100.22')
    expectAbsent(bobMarkup, 'alice')
  })

  it('keeps the current session’s activity for a return visit and forgets an ended session’s', () => {
    render()
    const alice = latestKeys()
    seed(alice, 'alice')
    client.setQueryData(['unrelated', 'alice'], 'kept')
    forgetEndedSessions(client, { userId: 'alice', sessionId: 'alice-browser' })
    expect(client.getQueryData(alice.sessions)).toBeDefined()
    expect(client.getQueryData(alice.history)).toBeDefined()

    forgetEndedSessions(client, { userId: 'bob', sessionId: 'bob-browser' })
    expect(client.getQueryData(alice.sessions)).toBeUndefined()
    expect(client.getQueryData(alice.history)).toBeUndefined()
    expect(client.getQueryData(['unrelated', 'alice'])).toBe('kept')

    render()
    seed(latestKeys(), 'alice')
    forgetEndedSessions(client, null)
    expect(
      client
        .getQueryCache()
        .getAll()
        .filter((query) => query.meta?.account)
    ).toEqual([])
  })

  it('keeps a page’s own copy of account data for its session only', () => {
    let probe: ReturnType<typeof useKeptAccountData<string[]>> | undefined
    function Probe() {
      // eslint-disable-next-line react-hooks/globals -- a test probe records what the hook returned in one static render
      probe = useKeptAccountData<string[]>('kept-probe')
      return null
    }
    render(Probe)
    expect(probe!.kept).toBeUndefined()
    probe!.keep(['alice-link'])
    render(Probe)
    expect(probe!.kept).toEqual(['alice-link'])
    const query = client
      .getQueryCache()
      .getAll()
      .find(({ queryKey }) => queryKey[0] === 'kept-probe')
    expect(query?.options.gcTime).toBe(ACCOUNT_DATA.gcTime)
    expect(query?.meta).toEqual({ account: true })

    authenticate('bob')
    render(Probe)
    expect(probe!.kept).toBeUndefined()
    forgetEndedSessions(client, { userId: 'bob', sessionId: 'bob-browser' })
    authenticate('alice')
    render(Probe)
    expect(probe!.kept).toBeUndefined()
  })

  it('hides cached activity once signed out even if stale user data remains', () => {
    render()
    seed(latestKeys(), 'alice')
    auth.status = 'unauthenticated'
    const html = render()
    expectAbsent(html, 'alice')
    expect(html).not.toContain('Revoke session')
    expect(html).not.toContain('Load more attempts')
  })

  it('keeps activity on screen while a session refresh is loading', () => {
    render()
    const keys = latestKeys()
    seed(keys, 'alice')
    auth.status = 'loading'
    const html = render()
    expect(html).toContain('alice-private-user-agent')
    expect(html).toContain('Load more attempts')
    expect(latestKeys()).toEqual(keys)
  })

  it('does not inherit current-session markers after the same account signs in with a new browser session', () => {
    render()
    const firstSession = latestKeys()
    seed(firstSession, 'alice')
    authenticate('alice', 'replacement-browser-session')
    const html = render()
    expectAbsent(html, 'alice')
    expect(html).not.toContain('This browser')
    expect(latestKeys().sessions).not.toEqual(firstSession.sessions)
  })

  it('ignores legacy unscoped cache entries left by an earlier application revision', () => {
    seed(
      {
        sessions: ['profile-sessions'],
        history: ['profile-login-history', 'all'],
      },
      'alice'
    )
    authenticate('bob')
    const html = render()
    expectAbsent(html, 'alice')
    expect(html).not.toContain('Load more attempts')
  })
})

function latestSecurityKey() {
  const query = client
    .getQueryCache()
    .getAll()
    .filter((entry) => entry.queryKey[0] === 'account-security')
    .at(-1)
  expect(query).toBeDefined()
  return query!.queryKey
}

function seedSecurity(key: QueryKey, owner: string) {
  client.setQueryData(key, {
    twoFactorEnabled: true,
    recoveryCodesRemaining: 7,
    hasPassword: true,
    passkeys: [
      {
        id: `${owner}-passkey-id`,
        name: `${owner}-private-passkey-name`,
        createdAt: '2026-10-06T12:00:00.000Z',
        lastUsedAt: null,
      },
    ],
    canUseRecentPasskey: false,
    canUseRecentRecovery: false,
    canUseRecentPasskeyRecovery: false,
    canUseRecentSso: false,
    passkeysAvailable: true,
    passkeyRequired: false,
    passkeyRecoveryCodesRemaining: 0,
  })
}

describe('adjacent sign-in security query ownership', () => {
  it('keeps passkey names and security status scoped to both account and current browser session', () => {
    render(SignInSecurity)
    const alice = latestSecurityKey()
    seedSecurity(alice, 'alice')
    expect(render(SignInSecurity)).toContain('alice-private-passkey-name')
    authenticate('bob')
    expect(render(SignInSecurity)).not.toContain('alice-private-passkey-name')
    const bob = latestSecurityKey()
    expect(bob).not.toEqual(alice)
    seedSecurity(bob, 'bob')
    expect(render(SignInSecurity)).toContain('bob-private-passkey-name')
    authenticate('bob', 'replacement-browser-session')
    expect(render(SignInSecurity)).not.toContain('bob-private-passkey-name')
    expect(latestSecurityKey()).not.toEqual(bob)
  })

  it('hides sign-in controls and hook data once signed out, even with a populated account cache', async () => {
    render(SignInSecurity)
    seedSecurity(latestSecurityKey(), 'alice')
    auth.status = 'unauthenticated'
    expect(render(SignInSecurity)).toBe('')
    let security: ReturnType<typeof useSecurityStatus> | undefined
    function DirectStatusConsumer() {
      // eslint-disable-next-line react-hooks/globals -- a test probe records what the hook returned in one static render
      security = useSecurityStatus()
      return null
    }
    render(DirectStatusConsumer)
    expect(security?.data).toBeUndefined()
    const query = client.getQueryCache().find({
      queryKey: latestSecurityKey(),
      exact: true,
    })!
    const observer = new QueryObserver(client, {
      ...query.options,
      queryKey: query.queryKey,
    })
    const unsubscribe = observer.subscribe(() => {})
    await Promise.resolve()
    unsubscribe()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores legacy unscoped security status retained by the root query provider', () => {
    seedSecurity(['account-security'], 'alice')
    authenticate('bob')
    expect(render(SignInSecurity)).not.toContain('alice-private-passkey-name')
  })
})

describe('private account query lifetime', () => {
  it.each([
    ['profile-sessions', ProfileSessions, '/api/profile/sessions'],
    [
      'profile-login-history',
      ProfileSessions,
      '/api/profile/login-history?outcome=all',
    ],
    ['account-security', SignInSecurity, '/api/auth/security'],
  ] as const)(
    'cancels the %s network read when its last account observer unmounts',
    async (prefix, Component, path) => {
      render(Component)
      const query = client
        .getQueryCache()
        .getAll()
        .find((entry) => entry.queryKey[0] === prefix)!
      let signal: AbortSignal | undefined
      vi.mocked(fetch).mockImplementation((_url, options) => {
        signal = options?.signal ?? undefined
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          )
        })
      })
      const observer = new QueryObserver(client, {
        ...query.options,
        queryKey: query.queryKey,
      })
      const unsubscribe = observer.subscribe(() => {})
      await Promise.resolve()
      expect(fetch).toHaveBeenCalledWith(
        path,
        expect.objectContaining({
          cache: 'no-store',
          signal: expect.any(AbortSignal),
        })
      )
      expect(signal?.aborted).toBe(false)
      expect(query.options.gcTime).toBe(ACCOUNT_DATA.gcTime)
      expect(observer.options.staleTime).toBe(0)
      unsubscribe()
      expect(signal?.aborted).toBe(true)
    }
  )
})

function AuditViewer() {
  return createElement(AuditLog, { initialPerson: null })
}

describe('administrator audit account boundary', () => {
  it('does not mount the audit viewer for a new account without audit.read', () => {
    auth.data!.user.permissions = ['audit.read']
    expect(render(AuditViewer)).toContain('Audit events')
    authenticate('bob')
    auth.data!.user.permissions = ['files.read']
    expect(render(AuditViewer)).toBe('')
  })

  it('hides the audit viewer once signed out even if prior administrator details remain', () => {
    auth.data!.user.permissions = ['administrator']
    auth.status = 'unauthenticated'
    expect(render(AuditViewer)).toBe('')
  })

  it('keeps the audit viewer while a session refresh is loading', () => {
    auth.data!.user.permissions = ['administrator']
    auth.status = 'loading'
    expect(render(AuditViewer)).toContain('Audit events')
  })
})

function LibraryAssociations() {
  const { tags } = useTags()
  const { folders } = useFolders()
  return createElement('p', null, JSON.stringify({ tags, folders }))
}

describe('library association query ownership', () => {
  function keys() {
    return ['vault-tags', 'vault-folders'].map(
      (prefix) =>
        client
          .getQueryCache()
          .getAll()
          .filter((query) => query.queryKey[0] === prefix)
          .at(-1)!.queryKey
    )
  }
  function seedAssociations(owner: string) {
    for (const key of keys())
      client.setQueryData(key, [
        { id: `${owner}-private-id`, name: `${owner}-private-name` },
      ])
  }

  it('isolates tags and folders across accounts and replacement browser sessions', () => {
    render(LibraryAssociations)
    const alice = keys()
    seedAssociations('alice')
    expect(render(LibraryAssociations)).toContain('alice-private-name')
    authenticate('bob')
    expect(render(LibraryAssociations)).not.toContain('alice-private')
    const bob = keys()
    expect(bob).not.toEqual(alice)
    seedAssociations('bob')
    expect(render(LibraryAssociations)).toContain('bob-private-name')
    authenticate('bob', 'replacement-browser')
    expect(render(LibraryAssociations)).not.toContain('bob-private')
    expect(keys()).not.toEqual(bob)
  })

  it('hides association caches and removes query identity once signed out even with stale session data', async () => {
    render(LibraryAssociations)
    seedAssociations('alice')
    auth.status = 'unauthenticated'
    expect(render(LibraryAssociations)).not.toContain('alice-private')
    for (const key of keys()) {
      // The query that stays names no account or browser session.
      expect(key).not.toContain('alice')
      expect(key).not.toContain('alice-browser')
      const query = client.getQueryCache().find({ queryKey: key, exact: true })!
      const observer = new QueryObserver(client, {
        ...query.options,
        queryKey: key,
      })
      const unsubscribe = observer.subscribe(() => {})
      await Promise.resolve()
      unsubscribe()
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['vault-tags', '/api/tags'],
    ['vault-folders', '/api/folders'],
  ])(
    'cancels %s reads when the old library observer unmounts',
    async (prefix, url) => {
      render(LibraryAssociations)
      const query = client
        .getQueryCache()
        .getAll()
        .find((entry) => entry.queryKey[0] === prefix)!
      let signal: AbortSignal | undefined
      vi.mocked(fetch).mockImplementation((_url, options) => {
        signal = options?.signal ?? undefined
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          )
        })
      })
      const observer = new QueryObserver(client, {
        ...query.options,
        queryKey: query.queryKey,
      })
      const unsubscribe = observer.subscribe(() => {})
      await Promise.resolve()
      expect(fetch).toHaveBeenCalledWith(
        url,
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          cache: 'no-store',
        })
      )
      expect(signal?.aborted).toBe(false)
      expect(query.options.gcTime).toBe(ACCOUNT_DATA.gcTime)
      unsubscribe()
      expect(signal?.aborted).toBe(true)
    }
  )
})

// next-auth's update() reports `loading` while it keeps the session it
// refreshes, as after saving a profile name or editing your own roles.
describe('session refresh', () => {
  const PROBE = 'refresh-probe'
  function AccountData() {
    const { data } = useAccountQuery<string>(PROBE, '/api/profile')
    return createElement('p', null, data ?? 'empty')
  }
  const probes = () =>
    client
      .getQueryCache()
      .findAll({ queryKey: [PROBE] })
      .map((query) => query.queryKey)

  it('keeps account data under the same key until the refresh ends', () => {
    render(AccountData)
    const [key] = probes()
    client.setQueryData(key, 'alice-display-name')
    auth.status = 'loading'
    expect(render(AccountData)).toContain('alice-display-name')
    expect(probes()).toEqual([key])
    auth.status = 'authenticated'
    expect(render(AccountData)).toContain('alice-display-name')
    expect(probes()).toEqual([key])
  })

  it('keeps sign-in security data under the same key during the refresh', () => {
    render(SignInSecurity)
    const key = latestSecurityKey()
    seedSecurity(key, 'alice')
    auth.status = 'loading'
    function PasskeyName() {
      const { data } = useSecurityStatus()
      return createElement('p', null, data?.passkeys[0].name ?? 'none')
    }
    expect(render(PasskeyName)).toContain('alice-private-passkey-name')
    expect(latestSecurityKey()).toEqual(key)
  })

  it('renders SessionScoped content during the refresh, and its loading state only before a session is known', () => {
    const files = (scope: SessionScope) => `Files of ${scope.userId}`
    function Scoped() {
      return SessionScoped({
        loading: 'Checking your session',
        signedOut: 'Signed out',
        children: files,
      })
    }
    auth.status = 'loading'
    expect(render(Scoped)).toBe('Files of alice')
    auth.data = null
    expect(render(Scoped)).toBe('Checking your session')
    auth.status = 'unauthenticated'
    expect(render(Scoped)).toBe('Signed out')
  })
})

// Answers outside account data, such as Settings' indexing details, share
// one key across accounts, and what they hold depends on the reader's access.
describe('answers read with access the session no longer has', () => {
  const alice = { userId: 'alice', access: 'administrator' }
  const LIVE = ['settings', 'search-index', 'live']
  const STATUS = ['settings', 'search-index', true, true]
  const KEPT = ['kept-probe', 'alice', 'alice-browser']
  const BOBS = ['kept-probe', 'bob', 'bob-browser']
  let unsubscribe = () => {}

  /** Alice's answers: one on screen, one no page shows, and a kept page. */
  function seedAlice() {
    client.setQueryData(LIVE, 'alice-private-photo.png')
    client.setQueryDefaults(['kept-probe'], ACCOUNT_DATA)
    client.setQueryData(KEPT, 'alice-kept-page')
    client.setQueryData(STATUS, 'status-on-screen')
    const readStatus = vi.fn(async () => 'status-read-again')
    const observer = new QueryObserver(client, {
      queryKey: STATUS,
      queryFn: readStatus,
      staleTime: Infinity,
    })
    unsubscribe = observer.subscribe(() => {})
    return readStatus
  }

  afterEach(() => unsubscribe())

  it('forgets every answer but account data when another account signs in', () => {
    seedAlice()
    client.setQueryData(BOBS, 'bob-kept-page')
    forgetOldAccess(client, alice, { userId: 'bob', access: alice.access })
    expect(client.getQueryData(LIVE)).toBeUndefined()
    expect(client.getQueryData(STATUS)).toBeUndefined()
    // Account data goes with its session, in `forgetEndedSessions`.
    expect(client.getQueryData(KEPT)).toBe('alice-kept-page')
    expect(client.getQueryData(BOBS)).toBe('bob-kept-page')
  })

  it('forgets every answer but account data when the account signs out', () => {
    seedAlice()
    forgetOldAccess(client, alice, null)
    expect(client.getQueryData(LIVE)).toBeUndefined()
    expect(client.getQueryData(STATUS)).toBeUndefined()
  })

  it('keeps answers on screen and reads them again when the roles change', async () => {
    const readStatus = seedAlice()
    forgetOldAccess(client, alice, { userId: 'alice', access: 'viewer' })
    expect(client.getQueryData(LIVE)).toBeUndefined()
    expect(client.getQueryData(KEPT)).toBeUndefined()
    expect(client.getQueryData(STATUS)).toBe('status-on-screen')
    await vi.waitFor(() =>
      expect(client.getQueryData(STATUS)).toBe('status-read-again')
    )
    expect(readStatus).toHaveBeenCalledOnce()
  })

  it('keeps what was read signed out when someone signs in', () => {
    client.setQueryData(['setup-status'], { completed: true })
    client.setQueryData(LIVE, 'public-answer')
    forgetOldAccess(client, null, alice)
    expect(client.getQueryData(['setup-status'])).toEqual({ completed: true })
    expect(client.getQueryData(LIVE)).toBe('public-answer')
  })

  it('changes nothing while the account and its access stay', () => {
    const readStatus = seedAlice()
    forgetOldAccess(client, alice, { ...alice })
    expect(client.getQueryData(LIVE)).toBe('alice-private-photo.png')
    expect(client.getQueryData(KEPT)).toBe('alice-kept-page')
    expect(client.getQueryData(STATUS)).toBe('status-on-screen')
    expect(readStatus).not.toHaveBeenCalled()
  })
})
