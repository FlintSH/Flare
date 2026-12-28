import { GET } from '@/app/(raw)/[userUrlId]/[filename]/direct/route'
import { GET as media } from '@/app/(raw)/[userUrlId]/[filename]/media/route'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findUnique: vi.fn(),
  publicUrl: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { findUnique: mocks.findUnique },
    user: { findUnique: async () => null },
  },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({ getPublicUrl: mocks.publicUrl }),
}))

const video = {
  id: 'video',
  name: 'preview.webm',
  userId: 'owner',
  visibility: 'PUBLIC',
  password: null as string | null,
  urlPath: '/owner/preview.webm',
  path: 'preview.webm',
  mimeType: 'video/webm',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(null)
  mocks.findUnique.mockResolvedValue(video)
  mocks.publicUrl.mockResolvedValue(null)
})

describe('direct video playback URL', () => {
  it('preserves special characters in a protected local video password', async () => {
    const password = 'watch+share&safe?<>#100%'
    // The stored hash is of the exact password: a 200 means the access check
    // received it intact.
    mocks.findUnique.mockResolvedValue({
      ...video,
      password: hashSync(password, 4),
    })
    const query = new URLSearchParams({ password })
    const response = await GET(
      new Request(`https://flare.example/owner/preview.webm/direct?${query}`),
      {
        params: Promise.resolve({
          userUrlId: 'owner',
          filename: 'preview.webm',
        }),
      }
    )
    expect(response.status).toBe(200)
    const playback = new URL(
      (await response.json()).url,
      'https://flare.example'
    )
    expect(playback.pathname).toBe('/owner/preview.webm/raw')
    expect([...playback.searchParams]).toEqual([['password', password]])
    expect(playback.hash).toBe('')
  })

  it('encodes a name from an earlier build so the playback URL reaches it', async () => {
    // Earlier builds could keep `#`, `%` or spaces in a URL name; returned
    // as typed, the URL ended at the `#`.
    mocks.findUnique.mockResolvedValue({
      ...video,
      urlPath: '/owner/clip #2 50%.webm',
      path: 'clip.webm',
    })
    const response = await GET(
      new Request(
        'https://flare.example/owner/clip%20%232%2050%25.webm/direct'
      ),
      {
        params: Promise.resolve({
          userUrlId: 'owner',
          filename: 'clip #2 50%.webm',
        }),
      }
    )
    const { url } = await response.json()
    expect(url).toBe('/owner/clip%20%232%2050%25.webm/raw')
    expect(
      decodeURIComponent(new URL(url, 'https://flare.example').pathname)
    ).toBe('/owner/clip #2 50%.webm/raw')
  })

  it('does not disclose a playback URL when file access is denied', async () => {
    mocks.findUnique.mockResolvedValue({ ...video, visibility: 'PRIVATE' })
    mocks.publicUrl.mockResolvedValue('https://bucket.example/preview.webm')
    const response = await GET(
      new Request('https://flare.example/owner/preview.webm/direct'),
      {
        params: Promise.resolve({
          userUrlId: 'owner',
          filename: 'preview.webm',
        }),
      }
    )
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })
})

// A bucket answers without the sandbox `/raw` has, and browsers take the last
// type of a list, so `video/x, text/html` would open as a page there.
describe('the type a bucket is asked to send', () => {
  async function playback(get: typeof GET, mimeType: string) {
    mocks.findUnique.mockResolvedValue({ ...video, mimeType })
    mocks.publicUrl.mockResolvedValue('https://bucket.example/signed')
    const response = await get(
      new Request('https://flare.example/owner/preview.webm/play'),
      {
        params: Promise.resolve({
          userUrlId: 'owner',
          filename: 'preview.webm',
        }),
      }
    )
    return response.headers.get('location') ?? (await response.json()).url
  }

  it.each([
    ['direct', 'video/x, text/html', GET],
    ['direct', 'video/x, image/svg+xml', GET],
    ['media', 'video/x, text/html', media],
    ['media', 'audio/x, text/html', media],
  ])('/%s sends %s from Flare, not the bucket', async (_route, type, get) => {
    expect(await playback(get, type)).toBe('/owner/preview.webm/raw')
    expect(mocks.publicUrl).not.toHaveBeenCalled()
  })

  it.each([
    ['video/webm;codecs=vp9,opus', 'video/webm'],
    ['video/x;a=,text/html', 'video/x'],
    ['audio/mpeg', 'audio/mpeg'],
  ])('signs %s as %s', async (type, signed) => {
    expect(await playback(media, type)).toBe('https://bucket.example/signed')
    expect(mocks.publicUrl).toHaveBeenCalledWith('preview.webm', signed)
  })
})
