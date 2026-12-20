// @vitest-environment jsdom
import { createElement, useState } from 'react'

import {
  fetchRouteData,
  getCachedRouteData,
  invalidateRouteDataCache,
  routeDataSearch,
  sessionCacheIdentity,
} from '@/client/bootstrap'
import { serveStaticFile } from '@/server/static'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildBunSqlConfig } from '@/lib/database/pg'
import { RouterProvider } from '@/lib/router/context'
import {
  usePathname,
  useRouter,
  useSearchParams,
} from '@/lib/router/navigation'

import { usePreferenceSection } from '@/hooks/use-preference-section'

describe('buildBunSqlConfig', () => {
  it('maps ?schema= from DATABASE_URL to connection.search_path and strips it from the URL', () => {
    const config = buildBunSqlConfig(
      'postgresql://user:pass@localhost:5432/flare?schema=flare',
      10
    )
    expect(config.url).toBe('postgresql://user:pass@localhost:5432/flare')
    expect(config.connection).toEqual({ search_path: '"flare"' })
    expect(config.max).toBe(10)
    expect(config.idleTimeout).toBe(30)
    expect(config.connectionTimeout).toBe(10)
    expect(config.prepare).toBeUndefined()
  })

  it('safely double-quotes custom schema names containing quotes and whitespace', () => {
    const config = buildBunSqlConfig(
      'postgresql://user:pass@localhost:5432/flare?schema=my%20%22custom%22',
      5
    )
    expect(config.url).toBe('postgresql://user:pass@localhost:5432/flare')
    expect(config.connection).toEqual({ search_path: '"my ""custom"""' })
    expect(config.max).toBe(5)
  })

  it('strips Prisma-only params, maps pgbouncer=true and connect_timeout, and preserves standard params', () => {
    const config = buildBunSqlConfig(
      'postgresql://user:pass@localhost:5432/flare?schema=tenant_a&pgbouncer=true&connection_limit=20&pool_timeout=15&statement_cache_size=0&connect_timeout=25&socket_timeout=30&sslaccept=strict&sslmode=disable&application_name=flare',
      8
    )
    expect(config.url).toBe(
      'postgresql://user:pass@localhost:5432/flare?sslmode=disable&application_name=flare'
    )
    expect(config.connection).toEqual({ search_path: '"tenant_a"' })
    expect(config.prepare).toBe(false)
    expect(config.connectionTimeout).toBe(25)
    expect(config.max).toBe(8)
  })

  it('leaves connection and prepare unset when DATABASE_URL has no Prisma params', () => {
    const config = buildBunSqlConfig(
      'postgresql://user:pass@localhost:5432/flare',
      10
    )
    expect(config.url).toBe('postgresql://user:pass@localhost:5432/flare')
    expect(config.connection).toBeUndefined()
    expect(config.prepare).toBeUndefined()
    expect(config.connectionTimeout).toBe(10)
  })
})

describe('RouterProvider external history writes', () => {
  function SearchReader() {
    const pathname = usePathname()
    const params = useSearchParams()
    return createElement(
      'div',
      null,
      createElement('span', { 'data-testid': 'path' }, pathname),
      createElement(
        'span',
        { 'data-testid': 'file' },
        params.get('file') ?? ''
      ),
      createElement('span', { 'data-testid': 'tab' }, params.get('tab') ?? '')
    )
  }

  it('updates useSearchParams on direct window.history.pushState and replaceState calls', async () => {
    window.history.replaceState(null, '', '/dashboard')

    render(createElement(RouterProvider, null, createElement(SearchReader)))

    expect(screen.getByTestId('path').textContent).toBe('/dashboard')
    expect(screen.getByTestId('file').textContent).toBe('')

    await act(async () => {
      window.history.pushState(null, '', '/dashboard?file=abc123')
    })
    expect(screen.getByTestId('file').textContent).toBe('abc123')

    await act(async () => {
      window.history.replaceState(null, '', '/dashboard/users?tab=invites')
    })
    expect(screen.getByTestId('path').textContent).toBe('/dashboard/users')
    expect(screen.getByTestId('tab').textContent).toBe('invites')
  })

  it('switches usePreferenceSection on router.push without unmounting form state', async () => {
    window.history.replaceState(null, '', '/dashboard/settings?section=general')

    const SECTIONS = ['general', 'appearance', 'email'] as const
    function SettingsProbe() {
      const router = useRouter()
      const [section] = usePreferenceSection(SECTIONS, 'general')
      const [draft, setDraft] = useState('unsaved-value')
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'section' }, section),
        createElement('span', { 'data-testid': 'draft' }, draft),
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'find-jump',
            onClick: () =>
              router.push('/dashboard/settings?section=appearance'),
          },
          'Jump'
        ),
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'edit-draft',
            onClick: () => setDraft('edited-value'),
          },
          'Edit'
        )
      )
    }

    render(createElement(RouterProvider, null, createElement(SettingsProbe)))

    expect(screen.getByTestId('section').textContent).toBe('general')
    fireEvent.click(screen.getByTestId('edit-draft'))
    expect(screen.getByTestId('draft').textContent).toBe('edited-value')

    await act(async () => {
      fireEvent.click(screen.getByTestId('find-jump'))
    })

    expect(screen.getByTestId('section').textContent).toBe('appearance')
    expect(screen.getByTestId('draft').textContent).toBe('edited-value')
  })

  it('ignores cross-pathname router.push events in usePreferenceSection so destination query stays intact', async () => {
    window.history.replaceState(null, '', '/dashboard/profile?section=account')

    const PROFILE_SECTIONS = ['account', 'security'] as const
    function ProfileProbe() {
      const router = useRouter()
      const [section] = usePreferenceSection(PROFILE_SECTIONS, 'account')
      return createElement(
        'div',
        null,
        createElement('span', { 'data-testid': 'profile-section' }, section),
        createElement(
          'button',
          {
            type: 'button',
            'data-testid': 'jump-settings',
            onClick: () =>
              router.push('/dashboard/settings?section=appearance'),
          },
          'Jump to settings'
        )
      )
    }

    render(createElement(RouterProvider, null, createElement(ProfileProbe)))

    await act(async () => {
      fireEvent.click(screen.getByTestId('jump-settings'))
    })

    expect(window.location.pathname).toBe('/dashboard/settings')
    expect(window.location.search).toBe('?section=appearance')
  })
})

describe('route data cache session isolation', () => {
  afterEach(() => {
    invalidateRouteDataCache()
    vi.restoreAllMocks()
  })

  it('isolates cached route responses by account identity', async () => {
    const userA = sessionCacheIdentity({
      user: {
        id: 'user-a',
        roles: [{ id: 'role-user', name: 'User' }],
        emailAccessRequired: false,
      },
    } as never)
    const userB = sessionCacheIdentity({
      user: {
        id: 'user-b',
        roles: [{ id: 'role-user', name: 'User' }],
        emailAccessRequired: false,
      },
    } as never)

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          title: 'Profile A',
          page: { kind: 'dashboard' },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )

    const resultA = await fetchRouteData('/dashboard/profile', '', {
      sessionIdentity: userA,
    })
    expect(resultA.title).toBe('Profile A')
    expect(getCachedRouteData('/dashboard/profile', '', userA)?.title).toBe(
      'Profile A'
    )
    expect(getCachedRouteData('/dashboard/profile', '', userB)).toBeNull()

    invalidateRouteDataCache()
    expect(getCachedRouteData('/dashboard/profile', '', userA)).toBeNull()
  })

  it('ignores client-owned query changes for Settings and Profile while keeping server-significant queries', () => {
    expect(routeDataSearch('/dashboard/settings', '?section=email')).toBe('')
    expect(
      routeDataSearch('/dashboard/settings', '?section=appearance&recovery=1')
    ).toBe('?recovery=1')
    expect(routeDataSearch('/dashboard/profile', '?section=security')).toBe('')
    expect(routeDataSearch('/dashboard', '?file=abc123')).toBe('')
    expect(routeDataSearch('/dashboard/upload', '?folder=folder-1')).toBe(
      '?folder=folder-1'
    )
    expect(routeDataSearch('/dashboard/audit', '?actorId=user-1')).toBe(
      '?actorId=user-1'
    )
    expect(routeDataSearch('/auth/register', '?invite=tok')).toBe('?invite=tok')
  })
})

describe('serveStaticFile precompressed variants', () => {
  let tempDir: string | null = null

  afterEach(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = null
    }
  })

  it('serves brotli, gzip, or raw assets according to Accept-Encoding and ETag', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'flare-static-'))
    const assetsDir = path.join(tempDir, 'assets')
    await mkdir(assetsDir, { recursive: true })
    await writeFile(
      path.join(assetsDir, 'app.js'),
      'console.log("hello world")'
    )
    await writeFile(path.join(assetsDir, 'app.js.br'), 'br-bytes')
    await writeFile(path.join(assetsDir, 'app.js.gz'), 'gz-bytes')

    const brRes = await serveStaticFile(
      new Request('http://localhost/assets/app.js', {
        headers: { 'accept-encoding': 'gzip, deflate, br' },
      }),
      assetsDir,
      'app.js',
      'public, max-age=31536000, immutable'
    )
    expect(brRes?.status).toBe(200)
    expect(brRes?.headers.get('content-encoding')).toBe('br')
    expect(brRes?.headers.get('vary')).toBe('Accept-Encoding')
    expect(await brRes?.text()).toBe('br-bytes')

    const brEtag = brRes?.headers.get('etag') ?? ''
    const notModRes = await serveStaticFile(
      new Request('http://localhost/assets/app.js', {
        headers: {
          'accept-encoding': 'br',
          'if-none-match': brEtag,
        },
      }),
      assetsDir,
      'app.js',
      'public, max-age=31536000, immutable'
    )
    expect(notModRes?.status).toBe(304)

    const gzRes = await serveStaticFile(
      new Request('http://localhost/assets/app.js', {
        headers: { 'accept-encoding': 'gzip, br;q=0' },
      }),
      assetsDir,
      'app.js',
      'public, max-age=31536000, immutable'
    )
    expect(gzRes?.headers.get('content-encoding')).toBe('gzip')
    expect(await gzRes?.text()).toBe('gz-bytes')

    const rawRes = await serveStaticFile(
      new Request('http://localhost/assets/app.js'),
      assetsDir,
      'app.js',
      'public, max-age=31536000, immutable'
    )
    expect(rawRes?.headers.get('content-encoding')).toBeNull()
    expect(await rawRes?.text()).toBe('console.log("hello world")')
  })
})
