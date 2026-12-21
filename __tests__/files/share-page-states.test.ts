import { renderFileSharePage } from '@/server/html/share-file'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { DOCUMENT_CACHE_CONTROL } from '@/lib/http/document'

const mocks = vi.hoisted(() => ({
  file: undefined as unknown,
  session: null as null | {
    user: { id: string; name: string; permissions: string[] }
  },
}))

const password = 'share-page-states-1'
const image = {
  id: 'share-page-states-image',
  name: 'photo.png',
  urlPath: '/owner/photo.png',
  visibility: 'PUBLIC',
  password: null as string | null,
  userId: 'owner',
  mimeType: 'image/png',
  size: 1,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/photo.png',
  uploadOptions: null,
  folderId: null as string | null,
  user: { name: 'Owner', image: null, preferences: {} },
}
const owner = {
  user: { id: 'owner', name: 'Owner', permissions: ['files.read'] },
}

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => mocks.file,
      update: async () => mocks.file,
    },
    user: { findUnique: async () => null },
  },
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => ({
    ...actual.DEFAULT_CONFIG,
    settings: {
      ...actual.DEFAULT_CONFIG.settings,
      customization: {
        ...actual.DEFAULT_CONFIG.settings.customization,
        published: {
          ...actual.DEFAULT_CONFIG.settings.customization.published,
          brand: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.brand,
            name: 'Flare',
          },
          sharing: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.sharing,
            showFooter: false,
            showFilename: true,
          },
        },
      },
      general: {
        ...actual.DEFAULT_CONFIG.settings.general,
        credits: { showFooter: false },
      },
    },
  })
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})

async function open(guess?: string) {
  const query =
    guess === undefined ? '' : `?${new URLSearchParams({ password: guess })}`
  const response = await renderFileSharePage(
    new Request(`http://share.example/owner/photo.png${query}`, {
      headers: { 'x-real-ip': '203.0.113.93' },
    }),
    { userUrlId: 'owner', filename: 'photo.png' }
  )
  return { response, html: await response.text() }
}

const hasImagePreview = (html: string) =>
  html.includes('<img src="/api/files/owner/photo.png')

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.file = image
  mocks.session = null
})

describe('share page states', () => {
  it('shows a public file to anyone with zero external JS', async () => {
    const { response, html } = await open()
    expect(response.status).toBe(200)
    expect(hasImagePreview(html)).toBe(true)
    expect(html).toContain('aria-label="File actions"')
    expect(html).not.toContain('<script type="module"')
    expect(html).not.toContain('This file is private')
  })

  it('keeps every state out of caches and declares its length', async () => {
    const states = [
      await open(),
      await (async () => {
        mocks.file = { ...image, visibility: 'PRIVATE' }
        return open()
      })(),
      await (async () => {
        mocks.file = { ...image, password: hashSync(password, 4) }
        return open()
      })(),
      await (async () => {
        mocks.file = null
        return open()
      })(),
    ]
    for (const { response, html } of states) {
      expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
      expect(response.headers.get('content-length')).toBe(
        String(Buffer.byteLength(html))
      )
    }
    // The same address sends link-preview crawlers an embed.
    expect(states[0].response.headers.get('vary')).toBe('User-Agent')
    expect(states[2].response.headers.get('vary')).toBe('User-Agent')
  })

  it('varies on the Referer when the back link to a shared folder can show', async () => {
    mocks.file = { ...image, folderId: 'folder-1' }
    const { response } = await open()
    expect(response.headers.get('vary')).toBe('User-Agent, Referer')
  })

  it('answers not found for a private file the visitor may not see', async () => {
    mocks.file = { ...image, visibility: 'PRIVATE' }
    const { response, html } = await open()
    expect(response.status).toBe(404)
    expect(html).toContain('Page not found')
    expect(hasImagePreview(html)).toBe(false)
  })

  it('answers not found for a missing file', async () => {
    mocks.file = null
    const { response, html } = await open()
    expect(response.status).toBe(404)
    expect(html).toContain('Page not found')
  })

  it('shows a private file directly to its verified owner with private no-store caching', async () => {
    mocks.file = { ...image, visibility: 'PRIVATE' }
    mocks.session = owner
    const { response, html } = await open()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
    expect(hasImagePreview(html)).toBe(true)
  })

  it('asks for the password, then shows the file without asking again', async () => {
    mocks.file = { ...image, password: hashSync(password, 4) }
    const prompt = await open()
    expect(prompt.response.status).toBe(200)
    expect(prompt.response.headers.get('cache-control')).toBe(
      DOCUMENT_CACHE_CONTROL
    )
    expect(prompt.html).toContain('Password-protected file')
    expect(hasImagePreview(prompt.html)).toBe(false)

    const wrong = await open('not-the-password')
    expect(wrong.html).toContain('That password didn’t match.')
    expect(hasImagePreview(wrong.html)).toBe(false)

    const unlocked = await open(password)
    expect(unlocked.response.status).toBe(200)
    expect(unlocked.response.headers.get('cache-control')).toBe(
      DOCUMENT_CACHE_CONTROL
    )
    expect(hasImagePreview(unlocked.html)).toBe(true)
    expect(unlocked.html).not.toContain('Password-protected file')
    expect(unlocked.html).not.toContain('That password didn’t match.')
  })

  it('shows a protected file to its owner without the password', async () => {
    mocks.file = { ...image, password: hashSync(password, 4) }
    mocks.session = owner
    const { response, html } = await open()
    expect(response.status).toBe(200)
    expect(hasImagePreview(html)).toBe(true)
    expect(html).not.toContain('Password-protected file')
  })
})
