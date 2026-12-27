import { GET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { decodeText } from '@/components/file/viewer/preview-text'

import { auditSettled, configureAuditWriter } from '@/lib/audit'

const mocks = vi.hoisted(() => ({
  find: vi.fn(),
  storage: vi.fn(),
  count: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { file: { findUnique: mocks.find } },
}))
vi.mock('@/lib/database/counts', () => ({ countFile: mocks.count }))
vi.mock('@/lib/storage', () => ({ getStorageProvider: mocks.storage }))

afterEach(auditSettled)
afterEach(() => {
  vi.useRealTimers()
})

const text = '<h1>Résumé 東京 🌱</h1>\r\n\t\u001b[0m'
const bytes = Buffer.from(text)
const expiresAt = '2026-10-12T10:00:00+02:00'
const file = {
  id: 'paste',
  name: 'notes.html',
  path: 'owner/notes.html',
  mimeType: 'text/plain',
  visibility: 'PUBLIC',
  userId: 'owner',
  password: null,
  uploadOptions: { expiresAt },
}

function open(headers?: HeadersInit, method = 'GET') {
  const url = 'https://flare.test/owner/notes.html/raw'
  return GET(new Request(url, { headers, method }), {
    params: Promise.resolve({ userUrlId: 'owner', filename: 'notes.html' }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  configureAuditWriter(async () => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-12T07:59:59.999Z'))
  mocks.find.mockImplementation(async ({ select }) => ({
    ...file,
    isPaste: select.isPaste ? true : undefined,
  }))
  mocks.storage.mockResolvedValue({
    getFileSize: async () => bytes.length,
    getFileStream: async (
      _path: string,
      range?: { start: number; end: number }
    ) =>
      Readable.from([
        range ? bytes.subarray(range.start, range.end + 1) : bytes,
      ]),
  })
})

it('serves an HTML paste as UTF-8 plain text and refuses revalidation at its exact expiry', async () => {
  const shown = await open()
  expect(shown.status).toBe(200)
  const raw = Buffer.from(await shown.arrayBuffer())
  expect(raw).toEqual(bytes)
  expect(decodeText(raw)).toBe(text)
  expect(shown.headers.get('content-length')).toBe(String(bytes.length))
  expect(shown.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(shown.headers.get('x-content-type-options')).toBe('nosniff')
  expect(shown.headers.get('content-security-policy')).toBe('sandbox')
  const etag = shown.headers.get('etag')
  expect(etag).toMatch(/^"[\w-]{22}"$/)

  vi.setSystemTime(new Date('2026-10-12T08:00:00.000Z'))
  const expired = await open({ 'If-None-Match': etag! })
  expect(expired.status).toBe(404)
  expect(expired.headers.get('cache-control')).toBe('private, no-store')
  expect(expired.headers.has('etag')).toBe(false)
  expect(await expired.text()).toBe('')
  expect(mocks.storage).toHaveBeenCalledOnce()
  expect(mocks.count).toHaveBeenCalledExactlyOnceWith('paste', 'views')
})

it('advertises the same encoding on HEAD without sending any bytes', async () => {
  const head = await open(undefined, 'HEAD')
  expect(head.status).toBe(200)
  expect(head.body).toBeNull()
  expect(head.headers.get('content-length')).toBe(String(bytes.length))
  expect(head.headers.get('content-type')).toBe('text/plain; charset=utf-8')
})

it('refreshes raw text cached before its charset was declared', async () => {
  // The old response used the same type as an ordinary text upload.
  mocks.find.mockResolvedValueOnce({ ...file, isPaste: false })
  const cached = await open(undefined, 'HEAD')
  expect(cached.headers.get('content-type')).toBe('text/plain')
  const oldTag = cached.headers.get('etag')!
  const fresh = await open({ 'If-None-Match': oldTag })
  expect(fresh.status).toBe(200)
  expect(fresh.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(await fresh.text()).toBe(text)
  const newTag = fresh.headers.get('etag')!
  expect(newTag).not.toBe(oldTag)
  expect((await open({ 'If-None-Match': newTag })).status).toBe(304)
})

it('keeps ranges byte-based even when they split a UTF-8 character', async () => {
  const start = bytes.indexOf('🌱') + 1
  const part = await open({ Range: `bytes=${start}-` })
  expect(part.status).toBe(206)
  expect(Buffer.from(await part.arrayBuffer())).toEqual(bytes.subarray(start))
  expect(part.headers.get('content-type')).toBe('text/plain; charset=utf-8')
})
