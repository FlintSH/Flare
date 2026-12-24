import { setAssetManifestForTest } from '@/server/html/manifest'
import { renderSpaShell } from '@/server/html/shell'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Session } from '@/lib/auth/server'
import { pageSetupStatus } from '@/lib/setup/status'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
}))

vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => actual.DEFAULT_CONFIG
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})
vi.mock('@/lib/database/prisma', () => ({
  prisma: { user: { findFirst: mocks.findFirst } },
}))

function readBootstrap(html: string): Record<string, unknown> {
  const match =
    /<script id="__FLARE_BOOTSTRAP__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html
    )
  expect(match, 'expected __FLARE_BOOTSTRAP__ script').not.toBeNull()
  return JSON.parse(match![1]) as Record<string, unknown>
}

async function renderShell(sessionLoader: () => Promise<unknown>) {
  const [setupComplete, session] = await Promise.all([
    pageSetupStatus(),
    sessionLoader().catch(() => undefined),
  ])
  const response = await renderSpaShell({
    bootstrap: { setupComplete, session: session as Session | null },
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
  return response.text()
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findFirst.mockResolvedValue({ id: 'admin' })
  setAssetManifestForTest({
    'app/fonts/Inter-latin.woff2': {
      file: 'assets/Inter-latin-test.woff2',
      src: 'app/fonts/Inter-latin.woff2',
    },
  })
})

afterEach(() => {
  setAssetManifestForTest()
})

describe('SPA HTML shell', () => {
  it('renders the shell with font preload, theme initializer, root mount, and setup state', async () => {
    for (const [account, completed] of [
      [{ id: 'admin' }, true],
      [null, false],
    ] as const) {
      mocks.findFirst.mockResolvedValue(account)
      const html = await renderShell(async () => null)
      expect(html).toContain('<!DOCTYPE html>')
      expect(html).toContain('<div id="root"></div>')
      expect(html).toContain(
        '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/Inter-latin-test.woff2">'
      )
      expect(html).toContain('<style id="theme-initializer">')
      expect(readBootstrap(html)).toEqual({
        setupComplete: completed,
        session: null,
      })
    }
  })

  it('leaves setupComplete unknown while the database cannot be read', async () => {
    mocks.findFirst.mockRejectedValue(new Error("Can't reach database"))
    const html = await renderShell(async () => null)
    expect(html).toContain('<div id="root"></div>')
    expect(readBootstrap(html).setupComplete).toBeUndefined()
  })

  it('hands the request’s session to the browser, signed in or out', async () => {
    const signedIn = await renderShell(async () => ({ user: { id: 'alice' } }))
    expect(readBootstrap(signedIn).session).toEqual({ user: { id: 'alice' } })

    const signedOut = await renderShell(async () => null)
    expect(readBootstrap(signedOut).session).toBeNull()
  })

  it('lets the browser ask for the session when the server cannot read it', async () => {
    const html = await renderShell(async () => {
      throw new Error('NEXTAUTH_SECRET is missing')
    })
    expect(html).toContain('<div id="root"></div>')
    expect(readBootstrap(html)).not.toHaveProperty('session')
  })

  it('safely escapes script-breaking characters and line separators in bootstrap JSON', async () => {
    const payload = {
      title: '</script><script>alert(1)</script>&\u2028\u2029',
    }
    const response = await renderSpaShell({ bootstrap: payload })
    const html = await response.text()
    expect(html).not.toContain('</script><script>alert(1)')
    expect(html).toContain('\\u003c/script\\u003e')
    expect(html).toContain('\\u0026')
    expect(html).toContain('\\u2028')
    expect(html).toContain('\\u2029')
    expect(readBootstrap(html)).toEqual(payload)
  })
})
