import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ImageType } from '@/lib/customization/image'
import { type ImageUse, imageRule, ownImage } from '@/lib/mcp/tools/own-image'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import { contextFor, refused } from './tool-call'

const mocks = vi.hoisted(() => ({ file: vi.fn(), stream: vi.fn() }))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/files/delivery', () => ({ findFile: mocks.file }))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({ getFileStream: mocks.stream }),
}))

const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const GIF = Buffer.from('GIF89a')
const LIMIT = 64

const icon = (types: ImageType[] = ['image/png', 'image/jpeg']): ImageUse => ({
  a: 'a favicon',
  the: 'the favicon',
  policy: { types, maxBytes: LIMIT, tooLarge: '', wrongType: '' },
  hiddenEffect: 'avatar_private_file',
})

/** The file the account names, and the bytes storage has for it. */
function stores(row: Record<string, unknown>, bytes: Buffer = PNG) {
  mocks.file.mockResolvedValue({
    id: 'f1',
    userId: 'owner',
    name: 'icon.png',
    mimeType: 'image/png',
    size: bytes.length / 1024 / 1024,
    path: 'uploads/f1',
    visibility: 'PUBLIC',
    password: null,
    ...row,
  })
  mocks.stream.mockImplementation(
    async (_path: string, { start, end }: { start: number; end: number }) =>
      Readable.from([bytes.subarray(start, end + 1)])
  )
}
const read = (scopes: string[] = []) =>
  ownImage(
    contextFor('update_profile', { scopes, permissions: DEFAULT_PERMISSIONS }),
    'f1',
    icon()
  )

beforeEach(() => vi.resetAllMocks())

describe('ownImage', () => {
  it('says what the bytes are, whatever the file was stored as', async () => {
    const jpeg = Buffer.from('ffd8ffe000104a464946', 'hex')
    stores({}, jpeg)
    const image = await read()
    expect(image.type).toBe('image/jpeg')
    expect(image.bytes.equals(jpeg)).toBe(true)
  })

  it.each([
    ['another type', { mimeType: 'image/svg+xml' }, 'image/svg+xml'],
    ['a size over the limit', { size: 1 }, '1048576 bytes'],
    ['no bytes', { size: 0 }, 'not such an image'],
    ['a private file', { visibility: 'PRIVATE' }, 'is private'],
    ['a password', { password: 'a-hash' }, 'protected by a password'],
  ])('refuses %s without reading the file', async (_what, row, words) => {
    stores(row)
    const hidden = 'visibility' in row || 'password' in row
    expect(await refused(read(), hidden ? 'denied' : 'failure')).toContain(
      words
    )
    expect(mocks.stream).not.toHaveBeenCalled()
  })

  it.each([
    ['is larger than its record says', Buffer.alloc(LIMIT + 9, PNG), 'over 64'],
    ['is not an image', Buffer.from('<svg onload=1>'), 'not such an image'],
    ['is an image of a type not taken here', GIF, 'not such an image'],
  ])('refuses a file that %s', async (_what, bytes, words) => {
    stores({ size: 8 / 1024 / 1024 }, bytes)
    expect(await refused(read())).toContain(words)
    // One byte over the limit is enough to tell.
    expect(mocks.stream.mock.calls[0][1]).toEqual({ start: 0, end: LIMIT })
  })

  it('takes a hidden file for a connection that may change sharing', async () => {
    stores({ visibility: 'PRIVATE', password: 'a-hash' })
    expect((await read(['files:share'])).type).toBe('image/png')
  })

  it("answers for someone else's file as for none", async () => {
    stores({ userId: 'sam' })
    const theirs = await refused(read())
    mocks.file.mockResolvedValue(null)
    expect(await refused(read())).toBe(theirs)
    expect(mocks.stream).not.toHaveBeenCalled()
  })
})

describe('imageRule', () => {
  it('reads as a sentence for one type and for several', () => {
    expect(imageRule(icon())).toBe(
      'A favicon is a PNG or JPEG image of at most 64 B.'
    )
    expect(imageRule(icon(['image/png']))).toContain('is a PNG image')
    expect(imageRule(icon(['image/png', 'image/gif', 'image/webp']))).toContain(
      'a PNG, GIF or WebP image'
    )
  })
})
