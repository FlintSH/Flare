import {
  type ShareIslandProps,
  renderFileSharePage,
} from '@/server/html/share-file'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'

/**
 * What the share page hands its browser island is serialized into the page for
 * every visitor, whatever the markup shows. These tests parse the serialized
 * island payload and inspect the full HTML to verify nothing private leaks.
 */
const mocks = vi.hoisted(() => ({
  file: undefined as unknown,
  session: null as unknown,
  sharing: {} as Record<string, unknown>,
}))

const password = 'client-props-1'
const stored = {
  id: 'share-page-client-props',
  name: 'Quarterly budget.csv',
  urlPath: '/owner/q3.csv',
  visibility: 'PUBLIC',
  password: hashSync(password, 4),
  userId: 'owner-account-id',
  mimeType: 'text/csv',
  size: 1.5,
  path: 'uploads/owner/storage-key/q3.csv',
  uploadOptions: { expiresAt: null, profileId: 'private-profile-id' },
  folderId: 'private-folder-id',
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  user: {
    name: 'Private Person',
    image: '/api/avatars/private.jpg',
    preferences: {},
  },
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
            defaultStyle: 'framed' as const,
            showFooter: false,
            showFilename: true,
            showSize: true,
            showUploader: true,
            ...mocks.sharing,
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

function unescapeAttr(raw: string): string {
  return raw
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function readIslandProps(html: string): ShareIslandProps {
  const match = /id="flare-share-island"[^>]*data-props="([^"]+)"/.exec(html)
  expect(match, 'expected #flare-share-island data-props').not.toBeNull()
  return JSON.parse(unescapeAttr(match![1])) as ShareIslandProps
}

async function open(fileOverride?: Record<string, unknown>) {
  mocks.file = fileOverride ?? stored
  const urlPath = (mocks.file as { urlPath: string }).urlPath
  const filename = urlPath.split('/').pop()!
  const url = `http://share.example/owner/${encodeURIComponent(filename)}?${new URLSearchParams({ password })}`
  const response = await renderFileSharePage(
    new Request(url, { headers: { 'x-real-ip': '203.0.113.95' } }),
    { userUrlId: 'owner', filename }
  )
  expect(response.status).toBe(200)
  const html = await response.text()
  return { html, island: readIslandProps(html) }
}

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.sharing = {}
})

describe('what the share page sends to the browser', () => {
  it('sends the viewer fields and nothing else about the file', async () => {
    const { html, island } = await open()
    const file = {
      id: stored.id,
      name: stored.name,
      urlPath: stored.urlPath,
      visibility: 'PUBLIC',
      mimeType: 'text/csv',
      size: 1572864,
      kind: 'csv',
    }
    expect(island).toEqual({ file, verifiedPassword: password })
    // Never the stored password hash, the owner, the storage key, the
    // folder, the upload profile or the uploader's profile in the island props.
    const sent = JSON.stringify(island)
    for (const secret of [
      stored.password,
      stored.userId,
      'storage-key',
      stored.folderId,
      'private-profile-id',
      'Private Person',
      'private.jpg',
    ])
      expect(sent, secret).not.toContain(secret)

    // Private fields must never appear anywhere in the rendered HTML either.
    for (const secret of [
      stored.password,
      stored.userId,
      'storage-key',
      stored.folderId,
      'private-profile-id',
    ])
      expect(html, secret).not.toContain(secret)
  })

  // The name is still in the file's address, which the page can't hide.
  it('sends a stand-in for a hidden filename', async () => {
    mocks.sharing = { showFilename: false }
    const { html, island } = await open()
    expect(island.file).toMatchObject({ name: 'Shared file', kind: 'csv' })
    expect(JSON.stringify(island)).not.toContain('Quarterly')
    expect(html).not.toContain('Quarterly')
  })

  it('leaves out the size when sizes are hidden', async () => {
    mocks.sharing = { showSize: false }
    const { island } = await open()
    expect(island.file).not.toHaveProperty('size')
  })

  it('tells the viewer a tab-separated file’s delimiter', async () => {
    const { island } = await open({
      ...stored,
      name: 'cities.tsv',
      urlPath: '/owner/cities.tsv',
    })
    expect(island.file).toMatchObject({ kind: 'csv', delimiter: '\t' })
  })

  it('ships zero external JS modules and no island mount for native media types', async () => {
    mocks.file = {
      ...stored,
      id: 'share-page-native-img',
      name: 'sunset.png',
      urlPath: '/owner/sunset.png',
      mimeType: 'image/png',
      password: null,
    }
    const response = await renderFileSharePage(
      new Request('http://share.example/owner/sunset.png', {
        headers: { 'x-real-ip': '203.0.113.95' },
      }),
      { userUrlId: 'owner', filename: 'sunset.png' }
    )
    const html = await response.text()
    expect(html).not.toContain('flare-share-island')
    expect(html).not.toContain('<script type="module"')
  })
})
