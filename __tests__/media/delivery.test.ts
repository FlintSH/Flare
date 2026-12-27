import { GET as direct } from '@/app/(raw)/[userUrlId]/[filename]/direct/route'
import { GET as media } from '@/app/(raw)/[userUrlId]/[filename]/media/route'
import { hashSync } from 'bcryptjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  session: vi.fn(),
  sign: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { file: { findUnique: mocks.find } },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({ getPublicUrl: mocks.sign }),
}))

const video = {
  id: 'media-file',
  name: 'clip.webm',
  urlPath: '/owner/clip.webm',
  path: 'owner/storage/clip.webm',
  mimeType: 'video/webm',
  visibility: 'PUBLIC',
  userId: 'owner',
  password: null,
}
const owner = { user: { id: 'owner', permissions: ['files.read'] } }
const password = 'watch with me&now'
const protectedFile = { ...video, password: hashSync(password, 4) }

beforeEach(() => {
  vi.resetAllMocks()
  configureAuditWriter(async () => {})
  mocks.find.mockResolvedValue(video)
  mocks.session.mockResolvedValue(null)
  mocks.sign.mockResolvedValue(null)
})
afterEach(async () => {
  vi.useRealTimers()
  await auditSettled()
})

describe.each([
  ['media', media],
  ['direct', direct],
] as const)('playback address from /%s', (suffix, get) => {
  function request(value?: string) {
    const url = new URL('https://flare.test' + video.urlPath + '/' + suffix)
    if (value) url.searchParams.set('password', value)
    return get(new Request(url), {
      params: Promise.resolve({ userUrlId: 'owner', filename: video.name }),
    })
  }

  async function playback(value?: string) {
    const response = await request(value)
    expect(response.status).toBe(suffix === 'media' ? 302 : 200)
    return suffix === 'media'
      ? response.headers.get('location')
      : (await response.json()).url
  }

  it('only carries a password through to raw when it unlocked the file', async () => {
    expect(await playback('obsolete')).toBe('/owner/clip.webm/raw')
    mocks.find.mockResolvedValue(protectedFile)
    expect((await request('incorrect')).status).toBe(401)
    expect(await playback(password)).toBe(
      '/owner/clip.webm/raw?password=watch+with+me%26now'
    )
    mocks.session.mockResolvedValue(owner)
    expect(await playback('unchecked')).toBe('/owner/clip.webm/raw')
  })

  it('does not hand out a signed URL if public access ends during signing', async () => {
    const expires = new Date('2026-10-12T08:00:00Z')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(expires.getTime() - 1)
    mocks.find.mockImplementation(async () => ({
      ...video,
      uploadOptions: { expiresAt: expires.toISOString() },
    }))
    const signed = 'https://storage.example/clip.webm?signature=temporary'
    mocks.sign.mockImplementation(async () => {
      vi.setSystemTime(expires)
      return signed
    })
    const response = await request()
    expect(mocks.sign).toHaveBeenCalledOnce()
    expect(response.status).toBe(404)
    expect(response.headers.has('location')).toBe(false)
    expect(await response.text()).toBe('')
    // Expiration makes the file private. Its owner still has access.
    mocks.session.mockResolvedValue(owner)
    expect(await playback()).toBe(signed)
  })
})
