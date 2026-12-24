import { renderFileSharePage } from '@/server/html/share-file'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'

const mocks = vi.hoisted(() => ({
  file: undefined as unknown,
  storage: 'local' as 'local' | 's3',
}))

const file = {
  id: 'share-page-urls-file',
  name: 'photo.png',
  urlPath: '/owner/photo.png',
  visibility: 'PUBLIC',
  password: null as string | null,
  userId: 'owner',
  mimeType: 'image/png',
  size: 1,
  path: 'uploads/owner/key/photo.png',
  uploadOptions: null,
  folderId: null,
  views: 0,
  uploadedAt: new Date('2026-11-12T10:00:00Z'),
  user: { name: 'Owner', image: null, preferences: {} },
}

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/counts', () => ({ countFile: async () => {} }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => mocks.file,
    },
  },
}))
vi.mock('@/lib/files/video-poster', () => ({
  readyVideoPoster: async () => null,
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({ kind: mocks.storage }),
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
          sharing: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.sharing,
            showFooter: false,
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

async function open(filename: string, password?: string) {
  const query =
    password === undefined ? '' : `?${new URLSearchParams({ password })}`
  const response = await renderFileSharePage(
    new Request(
      `http://share.example/owner/${encodeURIComponent(filename)}${query}`,
      {
        headers: { host: 'share.example', 'x-real-ip': '203.0.113.92' },
      }
    ),
    { userUrlId: 'owner', filename }
  )
  expect(response.status).toBe(200)
  return response.text()
}

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.file = file
  mocks.storage = 'local'
})

describe('share page addresses', () => {
  it('links a preview to the share page and its image on the requested host', async () => {
    const html = await open('photo.png')
    const raw = 'http://share.example/owner/photo.png/raw'
    expect(html).toContain(
      '<meta property="og:url" content="http://share.example/owner/photo.png">'
    )
    expect(html).toContain(`<meta property="og:image" content="${raw}">`)
    expect(html).toContain(`<meta name="twitter:image" content="${raw}">`)
  })

  it('encodes a name from an earlier build so previews reach the file', async () => {
    // Unencoded, the preview URL ended at the `#` and lost its `/raw`.
    mocks.file = { ...file, urlPath: '/owner/notes #1.png' }
    const html = await open('notes #1.png')
    const raw = 'http://share.example/owner/notes%20%231.png/raw'
    expect(html).toContain(
      '<meta property="og:url" content="http://share.example/owner/notes%20%231.png">'
    )
    expect(html).toContain(`<meta property="og:image" content="${raw}">`)
    expect(html).toContain(`<meta name="twitter:image" content="${raw}">`)
  })

  it('plays a video from its raw URL when storage has no URL of its own', async () => {
    mocks.file = {
      ...file,
      name: 'clip.webm',
      urlPath: '/owner/clip 50%.webm',
      mimeType: 'video/webm',
    }
    const html = await open('clip 50%.webm')
    expect(html).toContain(
      '<meta property="og:url" content="http://share.example/owner/clip%2050%25.webm">'
    )
    expect(html).toContain(
      '<meta property="og:video" content="http://share.example/owner/clip%2050%25.webm/raw">'
    )
    expect(html).toContain('<video ')
    expect(html).toContain('src="/api/files/owner/clip%2050%25.webm"')
  })

  it('gives a video page a Twitter card of its poster', async () => {
    mocks.file = {
      ...file,
      name: 'clip.webm',
      urlPath: '/owner/clip.webm',
      mimeType: 'video/webm',
    }
    const html = await open('clip.webm')
    expect(html.match(/<meta name="twitter:[^>]*>/g)).toEqual([
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="clip.webm (1 MB)">',
      '<meta name="twitter:description" content="Uploaded by Owner">',
      '<meta name="twitter:image" content="http://share.example/video-poster.png">',
      '<meta name="twitter:image:width" content="1920">',
      '<meta name="twitter:image:height" content="1080">',
    ])
  })

  it('plays a video from its media address when storage signs its URLs', async () => {
    // A signed URL in a preview stops working when it expires.
    mocks.storage = 's3'
    mocks.file = {
      ...file,
      name: 'clip.webm',
      urlPath: '/owner/clip.webm',
      mimeType: 'video/webm',
    }
    const html = await open('clip.webm')
    expect(html).toContain(
      '<meta property="og:video" content="http://share.example/owner/clip.webm/media">'
    )
    expect(html).toContain('src="/owner/clip.webm/media"')
  })

  it('submits the password form to the file page, encoded', async () => {
    mocks.file = {
      ...file,
      id: 'share-page-urls-protected',
      urlPath: '/owner/what?-1.png',
      password: hashSync('correct horse', 4),
    }
    const html = await open('what?-1.png')
    expect(html).toContain('action="/owner/what%3F-1.png"')
  })
})
