import { GET as rawGET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { GET as contentGET } from '@/app/api/files/[...path]/route'
import {
  GET as downloadGET,
  POST as downloadPOST,
} from '@/app/api/files/[id]/download/route'
import { hashSync } from 'bcryptjs'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { cacheHeaders } from '@/lib/files/delivery'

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
  prisma: {
    file: { findUnique: mocks.findUnique, update: mocks.update },
    user: { findUnique: async () => null },
  },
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
  uploadOptions: null as Record<string, string> | null,
}

type Options = {
  range?: string
  password?: string
  method?: string
  headers?: Record<string, string>
}

function request(path: string, { range, password, method, headers }: Options) {
  const query = password ? `?${new URLSearchParams({ password })}` : ''
  return new Request(`https://flare.test${path}${query}`, {
    method,
    headers: { ...headers, ...(range && { range }) },
  })
}

const VIDEO_CACHE = 'public, max-age=0, must-revalidate, s-maxage=31536000'
const id = { params: Promise.resolve({ id: file.id }) }
const senders = [
  {
    route: 'GET /api/files/{path}',
    // Browsers play videos from here, so shared caches may keep public ones.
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
    uploadOptions: null,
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

describe('a public file with an expiry', () => {
  const [{ send }] = senders

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date'],
      now: new Date('2030-01-01T10:00:00Z'),
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is kept by no cache for longer than it lasts', async () => {
    file.uploadOptions = { expiresAt: '2030-01-01T10:01:30.900Z' }
    expect(await cacheControl(send({}))).toEqual({
      status: 200,
      cache: 'public, max-age=0, must-revalidate, s-maxage=90',
    })
    expect(cacheHeaders(file, 'public, max-age=31536000, immutable')).toEqual({
      'Cache-Control': 'public, max-age=90, immutable',
    })
  })

  it('is cached as any other once its expiry was applied', async () => {
    file.uploadOptions = {
      expiresAt: '2029-01-01T10:00:00.000Z',
      lastAppliedExpiryEvent: 'event-1',
    }
    expect((await cacheControl(send({}))).cache).toBe(VIDEO_CACHE)
    // 3.2.2 and earlier kept that mark when the file got another one.
    file.uploadOptions.expiresAt = '2030-01-01T10:01:30.900Z'
    expect((await cacheControl(send({}))).cache).toContain('s-maxage=90')
  })
})

describe.each(senders.filter(({ route }) => route.startsWith('GET')))(
  'reopening a file with $route',
  ({ route, send }) => {
    async function read(headers: Record<string, string> = {}, method = 'GET') {
      const response = await send({ headers, method })
      return {
        status: response.status,
        etag: response.headers.get('etag'),
        cache: response.headers.get('cache-control'),
        policy: response.headers.get('content-security-policy'),
        body: await response.text(),
      }
    }
    const whole = content.toString()

    it('answers 304 to a client that has the public file', async () => {
      const first = await read()
      expect(first).toMatchObject({ status: 200, body: whole })
      expect(first.etag).toMatch(/^"[\w-]{22}"$/)
      expect(await read({}, 'HEAD')).toMatchObject({
        status: 200,
        etag: first.etag,
      })
      mocks.stream.mockClear()
      mocks.update.mockClear()
      const weak = `W/${first.etag}`
      const known = [
        [first.etag!, first.etag],
        // As a proxy that compressed the file hands it on.
        [weak, weak],
        [`"x", ${first.etag}`, first.etag],
        ['*', first.etag],
      ] as const
      for (const [sent, etag] of known)
        expect(await read({ 'if-none-match': sent })).toEqual({
          ...first,
          etag,
          status: 304,
          body: '',
        })
      // Opening it again is still a view or a download.
      expect(mocks.update).toHaveBeenCalledTimes(
        route.includes('{path}') ? 0 : known.length
      )
      expect(
        await read({ 'if-none-match': first.etag! }, 'HEAD')
      ).toMatchObject({ status: 304 })
      expect(mocks.stream).not.toHaveBeenCalled()
    })

    it('sends the file again once its bytes, name or type changed', async () => {
      const { etag } = await read()
      const before = { ...file }
      for (const change of [
        { path: 'uploads/owner/other-key/clip.mp4' },
        { name: 'renamed.mp4' },
        { mimeType: 'video/webm' },
      ]) {
        Object.assign(file, before, change)
        const again = await read({ 'if-none-match': etag! })
        expect(again).toMatchObject({ status: 200, body: whole })
        expect(again.etag).not.toBe(etag)
      }
      Object.assign(file, before)
    })

    it('never confirms a copy of a file that is no longer open', async () => {
      const { etag } = await read()
      for (const known of [etag!, '*']) {
        Object.assign(file, { visibility: 'PRIVATE', password: null })
        expect(await read({ 'if-none-match': known })).toMatchObject({
          status: 404,
          etag: null,
        })
        Object.assign(file, { visibility: 'PUBLIC', password: passwordHash })
        expect(await read({ 'if-none-match': known })).toMatchObject({
          status: 401,
          etag: null,
        })
        mocks.session.mockResolvedValueOnce(owner)
        expect(await read({ 'if-none-match': known })).toMatchObject({
          status: 200,
          etag: null,
          cache: 'private, no-store',
        })
      }
    })

    it('resumes only the version the client started with', async () => {
      const { etag } = await read()
      const range = 'bytes=0-3'
      const part = { status: 206, etag, body: whole.slice(0, 4) }
      expect(await read({ range })).toMatchObject(part)
      expect(await read({ range, 'if-range': etag! })).toMatchObject(part)
      for (const other of ['"other"', `W/${etag}`, new Date().toUTCString()])
        expect(await read({ range, 'if-range': other })).toMatchObject({
          status: 200,
          body: whole,
        })
      // The owner's own private file has no tag to compare with.
      Object.assign(file, { visibility: 'PRIVATE' })
      mocks.session.mockResolvedValue(owner)
      expect(await read({ range, 'if-range': etag! })).toMatchObject({
        status: 200,
        etag: null,
        body: whole,
      })
    })
  }
)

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
