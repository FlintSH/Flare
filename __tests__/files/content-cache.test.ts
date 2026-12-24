import { GET as rawGET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { GET as contentGET } from '@/app/api/files/[...path]/route'
import {
  GET as downloadGET,
  POST as downloadPOST,
} from '@/app/api/files/[id]/download/route'
import { hashSync } from 'bcryptjs'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  size: vi.fn(),
  stream: vi.fn(),
  downloadUrl: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { file: { findUnique: mocks.findUnique, update: mocks.update } },
}))
vi.mock('@/lib/database/counts', () => ({ countFile: mocks.update }))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileSize: mocks.size,
    getFileStream: mocks.stream,
    getDownloadUrl: mocks.downloadUrl,
  }),
}))
vi.mock('@/lib/logger', () => ({
  loggers: { api: { error: vi.fn() }, files: { error: vi.fn() } },
}))

const content = Buffer.from('cache header fixture bytes')
const password = 'disposable-file-password'
const passwordHash = hashSync(password, 4)
const owner = { user: { id: 'owner', permissions: ['files.read'] } }
const moderator = { user: { id: 'moderator', permissions: ['content.read'] } }

type Visibility = 'PUBLIC' | 'PRIVATE'
const file = {
  id: 'cache-file',
  name: 'clip.mp4',
  path: 'uploads/owner/key/clip.mp4',
  urlPath: '/owner/clip.mp4',
  userId: 'owner',
  visibility: 'PUBLIC' as Visibility,
  password: null as string | null,
  mimeType: 'video/mp4',
  size: 1,
  views: 0,
  downloads: 0,
}

type Options = { range?: string; password?: string }

function request(path: string, { range, password }: Options) {
  const query = password ? `?${new URLSearchParams({ password })}` : ''
  return new Request(`https://flare.test${path}${query}`, {
    headers: range ? { range } : {},
  })
}

const VIDEO_CACHE = 'public, max-age=31536000'
const id = { params: Promise.resolve({ id: file.id }) }
const senders = [
  {
    route: 'GET /api/files/{path}',
    // Browsers play videos from here, so caches may keep public ones.
    publicCache: { 'video/mp4': VIDEO_CACHE, 'text/plain': 'no-cache' },
    send: (options: Options) =>
      contentGET(request(`/api/files${file.urlPath}`, options) as never, {
        params: Promise.resolve({ path: file.urlPath.slice(1).split('/') }),
      }),
  },
  {
    route: 'GET /{userUrlId}/{filename}/raw',
    publicCache: { 'video/mp4': null, 'text/plain': null },
    send: (options: Options) =>
      rawGET(request(`${file.urlPath}/raw`, options), {
        params: Promise.resolve({ userUrlId: 'owner', filename: 'clip.mp4' }),
      }),
  },
  {
    route: 'GET /api/files/{id}/download',
    publicCache: { 'video/mp4': null, 'text/plain': null },
    send: (options: Options) =>
      downloadGET(
        request(`/api/files/${file.id}/download`, options) as never,
        id
      ),
  },
  {
    route: 'POST /api/files/{id}/download',
    publicCache: { 'video/mp4': null, 'text/plain': null },
    // A form post never asks for a range.
    send: ({ password }: Options) =>
      downloadPOST(
        new Request(`https://flare.test/api/files/${file.id}/download`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ password }),
        }),
        id
      ),
  },
]

beforeEach(() => {
  vi.resetAllMocks()
  Object.assign(file, {
    visibility: 'PUBLIC',
    password: null,
    mimeType: 'video/mp4',
  })
  mocks.session.mockResolvedValue(null)
  mocks.findUnique.mockImplementation(async () => ({ ...file }))
  mocks.update.mockResolvedValue(file)
  mocks.size.mockResolvedValue(content.length)
  mocks.stream.mockImplementation(async (_path, range) =>
    Readable.from([
      range ? content.subarray(range.start, range.end + 1) : content,
    ])
  )
  mocks.downloadUrl.mockResolvedValue(null)
  configureAuditWriter(async () => {})
})

async function cacheControl(response: Response | Promise<Response>) {
  const resolved = await response
  await resolved.body?.cancel()
  return {
    status: resolved.status,
    cache: resolved.headers.get('cache-control'),
  }
}

describe.each(senders)('$route', ({ route, publicCache, send }) => {
  const types = ['video/mp4', 'text/plain'] as const
  const ranges = route.startsWith('POST')
    ? [undefined]
    : [undefined, 'bytes=0-3']
  const cases = types.flatMap((type) =>
    ranges.map((range) => ({ type, range }))
  )

  it.each(cases)(
    'keeps protected content out of shared caches ($type, range: $range)',
    async ({ type, range }) => {
      file.mimeType = type
      const sent = { status: range ? 206 : 200, cache: 'private, no-store' }

      file.password = passwordHash
      expect(await cacheControl(send({ range, password }))).toEqual(sent)
      mocks.session.mockResolvedValue(owner)
      expect(await cacheControl(send({ range }))).toEqual(sent)

      Object.assign(file, { password: null, visibility: 'PRIVATE' })
      for (const session of [owner, moderator]) {
        mocks.session.mockResolvedValue(session)
        expect(await cacheControl(send({ range }))).toEqual(sent)
      }
    }
  )

  it.each(cases)(
    'sends its own directive for public content ($type, range: $range)',
    async ({ type, range }) => {
      file.mimeType = type
      expect(await cacheControl(send({ range }))).toEqual({
        status: range ? 206 : 200,
        cache: publicCache[type],
      })
    }
  )

  it('does not let a cache store a denial', async () => {
    file.password = passwordHash
    for (const attempt of [undefined, 'not-the-password'])
      expect(await cacheControl(send({ password: attempt }))).toEqual({
        status: 401,
        cache: 'private, no-store',
      })

    Object.assign(file, { password: null, visibility: 'PRIVATE' })
    expect(await cacheControl(send({}))).toEqual({
      status: 404,
      cache: 'private, no-store',
    })
  })
})

it.each(senders.filter(({ route }) => route.endsWith('download')))(
  'keeps a protected signed-URL redirect out of caches ($route)',
  async ({ send }) => {
    file.visibility = 'PRIVATE'
    mocks.session.mockResolvedValue(owner)
    const signed = 'https://bucket.test/clip.mp4?X-Amz-Signature=disposable'
    mocks.downloadUrl.mockResolvedValue(signed)
    const response = await send({})
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(signed)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  }
)
