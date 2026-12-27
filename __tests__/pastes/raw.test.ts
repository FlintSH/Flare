import { GET } from '@/app/(raw)/[userUrlId]/[filename]/raw/route'
import { Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'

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

it('serves an HTML paste as plain text and refuses revalidation at its exact expiry', async () => {
  configureAuditWriter(async () => {})
  const bytes = Buffer.from('<h1>Résumé</h1>\r\n')
  const expiresAt = '2026-10-12T10:00:00+02:00'
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-12T07:59:59.999Z'))
  mocks.find.mockImplementation(async () => ({
    id: 'paste',
    name: 'notes.html',
    path: 'owner/notes.html',
    mimeType: 'text/plain',
    visibility: 'PUBLIC',
    userId: 'owner',
    password: null,
    uploadOptions: { expiresAt },
  }))
  mocks.storage.mockResolvedValue({
    getFileSize: async () => bytes.length,
    getFileStream: async () => Readable.from([bytes]),
  })
  const open = (headers?: HeadersInit) =>
    GET(new Request('https://flare.test/owner/notes.html/raw', { headers }), {
      params: Promise.resolve({ userUrlId: 'owner', filename: 'notes.html' }),
    })

  const shown = await open()
  expect(shown.status).toBe(200)
  expect(Buffer.from(await shown.arrayBuffer())).toEqual(bytes)
  expect(shown.headers.get('content-length')).toBe(String(bytes.length))
  expect(shown.headers.get('content-type')).toBe('text/plain')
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
