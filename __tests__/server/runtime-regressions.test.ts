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
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RouterProvider } from '@/lib/router/context'
import {
  usePathname,
  useRouter,
  useSearchParams,
} from '@/lib/router/navigation'

import { usePreferenceSection } from '@/hooks/use-preference-section'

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
      const [section] = usePreferenceSection(SECTIONS)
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

  it('draws the section a link from another page names, not the first one', async () => {
    window.history.replaceState(null, '', '/dashboard')

    const SECTIONS = ['general', 'appearance'] as const
    const drawn = new Set<string>()
    function Settings() {
      const [section] = usePreferenceSection(SECTIONS)
      drawn.add(section)
      return null
    }
    function App() {
      const router = useRouter()
      if (usePathname() === '/dashboard/settings')
        return createElement(Settings)
      return createElement(
        'button',
        {
          onClick: () => router.push('/dashboard/settings?section=appearance'),
        },
        'Open appearance'
      )
    }
    render(createElement(RouterProvider, null, createElement(App)))
    await act(async () => {
      fireEvent.click(screen.getByText('Open appearance'))
    })

    expect([...drawn]).toEqual(['appearance'])
  })

  it('ignores cross-pathname router.push events in usePreferenceSection so destination query stays intact', async () => {
    window.history.replaceState(null, '', '/dashboard/profile?section=account')

    const PROFILE_SECTIONS = ['account', 'security'] as const
    function ProfileProbe() {
      const router = useRouter()
      const [section] = usePreferenceSection(PROFILE_SECTIONS)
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

  it('unpacks a script the build kept only compressed for a client that takes neither form', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'flare-static-'))
    const script = 'console.log("hello world")'
    const gzipFile = path.join(tempDir, 'app.js.gz')
    const pack = async (content: Buffer, time: number) => {
      await writeFile(gzipFile, content)
      await utimes(gzipFile, time, time)
    }
    await writeFile(path.join(tempDir, 'app.js.br'), 'br-bytes')
    await pack(gzipSync(script), 1_767_225_600)
    await writeFile(path.join(tempDir, 'font.woff2.gz'), gzipSync('font'))
    const serve = (
      headers: Record<string, string> = {},
      { method = 'GET', name = 'app.js' } = {}
    ) =>
      serveStaticFile(
        new Request(`http://localhost/assets/${name}`, { method, headers }),
        tempDir!,
        name,
        'public, max-age=31536000, immutable'
      )

    const packed = await serve({ 'accept-encoding': 'gzip, br' })
    expect(packed?.headers.get('content-encoding')).toBe('br')
    expect(await packed?.text()).toBe('br-bytes')

    const plain = await serve()
    expect(plain?.status).toBe(200)
    expect(await plain?.text()).toBe(script)
    expect(plain?.headers.get('content-encoding')).toBeNull()
    expect(Object.fromEntries(plain!.headers)).toMatchObject({
      'content-length': String(script.length),
      'content-type': 'text/javascript; charset=utf-8',
      vary: 'Accept-Encoding',
    })

    const head = await serve({}, { method: 'HEAD' })
    expect(head?.headers.get('content-length')).toBe(String(script.length))
    expect(await head?.text()).toBe('')
    const etag = plain!.headers.get('etag')!
    expect(etag).not.toBe(packed?.headers.get('etag'))
    expect((await serve({ 'if-none-match': etag }))?.status).toBe(304)

    // It isn't unpacked again, which would fail here, until the file changes.
    await pack(Buffer.alloc(gzipSync(script).length), 1_767_225_600)
    expect(await (await serve())?.text()).toBe(script)
    await pack(gzipSync('changed'), 1_767_225_601)
    const changed = await serve({ 'if-none-match': etag })
    expect(changed?.status).toBe(200)
    expect(await changed?.text()).toBe('changed')

    expect(await serve({}, { name: 'nope.js' })).toBeNull()
    expect(await serve({}, { name: 'font.woff2' })).toBeNull()
  })

  it('sends a file again when only its content changed, not its size or time', async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'flare-static-'))
    // The same icon in two releases, whose images give all files one time.
    const answers = []
    for (const [release, icon] of [
      ['old', '<svg id="old"/>'],
      ['new', '<svg id="new"/>'],
    ]) {
      const dir = path.join(tempDir, release)
      await mkdir(dir)
      await writeFile(path.join(dir, 'icon.svg'), icon)
      await utimes(path.join(dir, 'icon.svg'), 1_767_225_600, 1_767_225_600)
      const known = answers.at(-1)?.headers.get('etag')
      const answer = await serveStaticFile(
        new Request('http://localhost/icon.svg', {
          headers: known ? { 'if-none-match': known } : {},
        }),
        dir,
        'icon.svg',
        'public, max-age=86400'
      )
      answers.push(answer!)
      expect(answer?.status).toBe(200)
      expect(await answer?.text()).toBe(icon)
    }
  })
})
