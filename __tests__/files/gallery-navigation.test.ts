import { GET } from '@/app/api/files/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AccessError } from '@/lib/http/errors'

const mocks = vi.hoisted(() => ({
  requireAccount: vi.fn(),
  transaction: vi.fn(),
  file: { count: vi.fn(), findMany: vi.fn() },
  transactionFile: { findFirst: vi.fn(), count: vi.fn(), findMany: vi.fn() },
  expiration: vi.fn(),
}))

vi.mock('@/lib/http/access', () => ({ requireAccount: mocks.requireAccount }))
// Visual search is off in these tests; its own suites cover it.
vi.mock('@/lib/search/visual/search', () => ({
  visualMatchIds: async () => [],
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { file: mocks.file, $transaction: mocks.transaction },
}))
vi.mock('@/lib/logger', () => ({ loggers: { api: { error: vi.fn() } } }))
vi.mock('@/lib/config', () => ({ getConfig: vi.fn() }))
vi.mock('@/lib/files/expiry', () => ({
  getFilesExpirationInfo: async (ids: string[]) =>
    new Map(
      await Promise.all(
        ids.map(async (id) => [id, await mocks.expiration(id)] as const)
      )
    ),
}))
vi.mock('@/lib/uploads/direct', () => ({}))

const anchor = {
  id: 'current-image',
  name: 'holiday.jpg',
  size: 2048,
  views: 5,
  downloads: 2,
  uploadedAt: new Date('2026-09-16T12:00:00Z'),
}
const imagesWhere = {
  AND: [{ userId: 'owner' }, { mimeType: { startsWith: 'image/' } }],
}

function file(id: string) {
  return {
    ...anchor,
    id,
    urlPath: `/${id}`,
    mimeType: 'image/jpeg',
    visibility: 'PRIVATE',
    password: 'stored-password-hash',
    user: { urlId: 'owner-url' },
    tags: [{ tag: { id: 'tag-work', name: 'Work' } }],
  }
}

function request(params: Record<string, string> = {}) {
  return GET(
    new Request(
      `https://flare.example/api/files?${new URLSearchParams({
        galleryAnchor: anchor.id,
        galleryDirection: 'next',
        limit: '10',
        ...params,
      })}`
    )
  )
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAccount.mockResolvedValue({ id: 'owner' })
  mocks.transaction.mockImplementation(async (callback) =>
    callback({ file: mocks.transactionFile })
  )
  mocks.transactionFile.findFirst.mockResolvedValue(anchor)
  mocks.transactionFile.count
    .mockResolvedValueOnce(50)
    .mockResolvedValueOnce(25)
  mocks.transactionFile.findMany.mockResolvedValue([
    file('neighbor-a'),
    file('neighbor-b'),
  ])
  mocks.expiration.mockResolvedValue(null)
})

describe('anchored image navigation API', () => {
  it('uses one repeatable-read snapshot for anchor validation, image counts, and results', async () => {
    await request()
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
    })
    expect(mocks.transactionFile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [imagesWhere, { id: anchor.id }] },
      })
    )
    expect(mocks.transactionFile.count).toHaveBeenNthCalledWith(1, {
      where: imagesWhere,
    })
    expect(mocks.file.count).not.toHaveBeenCalled()
    expect(mocks.file.findMany).not.toHaveBeenCalled()
  })

  it('applies owner, image type, and all selected filters when validating the anchor', async () => {
    await request({
      search: 'holiday',
      types: 'image/jpeg,image/png',
      visibility: 'private,hasPassword',
      dateFrom: '2026-01-01T00:00:00.000Z',
      dateTo: '2026-12-31T23:59:59.999Z',
    })
    const filteredWhere = {
      AND: [
        {
          userId: 'owner',
          AND: [
            {
              OR: [
                { name: { contains: 'holiday', mode: 'insensitive' } },
                { ocrText: { contains: 'holiday', mode: 'insensitive' } },
              ],
            },
            { mimeType: { in: ['image/jpeg', 'image/png'] } },
            {
              uploadedAt: {
                gte: new Date('2026-01-01T00:00:00.000Z'),
                lte: new Date('2026-12-31T23:59:59.999Z'),
              },
            },
            { OR: [{ visibility: 'PRIVATE' }, { password: { not: null } }] },
          ],
        },
        { mimeType: { startsWith: 'image/' } },
      ],
    }
    expect(mocks.transactionFile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [filteredWhere, { id: anchor.id }] },
      })
    )
    expect(mocks.transactionFile.count).toHaveBeenNthCalledWith(1, {
      where: filteredWhere,
    })
    expect(
      mocks.transactionFile.findMany.mock.calls[0][0].where.AND[0]
    ).toEqual(filteredWhere)
  })

  it.each([
    ['next', 'newest', 'uploadedAt', 'lte'],
    ['previous', 'newest', 'uploadedAt', 'gte'],
    ['next', 'smallest', 'size', 'gte'],
  ] as const)(
    'starts reading at the open image for %s in %s order',
    async (galleryDirection, sortBy, field, bound) => {
      await request({ galleryDirection, sortBy })
      const { where } = mocks.transactionFile.findMany.mock.calls[0][0]
      expect(where.AND[1][field]).toEqual({ [bound]: anchor[field] })
    }
  )

  it('returns the same 404 for a missing or ineligible anchor without exposing counts', async () => {
    mocks.transactionFile.findFirst.mockResolvedValue(null)
    const response = await request()
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Image not found',
    })
    expect(mocks.transactionFile.count).not.toHaveBeenCalled()
    expect(mocks.transactionFile.findMany).not.toHaveBeenCalled()
  })

  it.each(['next', 'previous'])(
    'returns the current anchor rank at an empty %s boundary',
    async (galleryDirection) => {
      mocks.transactionFile.findMany.mockResolvedValue([])
      const response = await request({ galleryDirection })
      const body = await response.json()
      expect(body.data).toEqual([])
      expect(body.pagination.offset).toBe(25)
    }
  )

  it('preserves public metadata and expiry without returning password hashes', async () => {
    const expiresAt = new Date('2026-12-01T00:00:00Z')
    mocks.expiration.mockResolvedValue({ expiresAt, action: 'SET_PRIVATE' })
    const response = await request()
    const body = await response.json()
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(body.data[0]).toMatchObject({
      id: 'neighbor-a',
      hasPassword: true,
      expiresAt: expiresAt.toISOString(),
      expiryAction: 'SET_PRIVATE',
      tags: [{ id: 'tag-work', name: 'Work' }],
    })
    expect(body.data[0]).not.toHaveProperty('password')
  })

  it('sends no expiry time or action for a file without one', async () => {
    const body = await (await request()).json()
    expect(body.data[0]).toMatchObject({ expiresAt: null, expiryAction: null })
  })

  it.each<Record<string, string>>([
    { galleryDirection: 'invalid' },
    { galleryDirection: '' },
    { galleryAnchor: '' },
    { limit: '-1' },
    { limit: '2.5' },
    { limit: 'infinite' },
    { page: '0' },
  ])('rejects malformed navigation parameters %j', async (parameters) => {
    expect((await request(parameters)).status).toBe(400)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('filters the normal paginated list to direct folder contents and includes membership', async () => {
    mocks.file.count.mockResolvedValue(1)
    mocks.file.findMany.mockResolvedValue([
      { ...file('own'), folderId: 'folder-work' },
    ])
    const response = await GET(
      new Request(
        'https://flare.example/api/files?folder=folder-work&tag=untagged'
      )
    )
    const where = {
      userId: 'owner',
      AND: [
        { folderId: 'folder-work', folder: { userId: 'owner' } },
        { tags: { none: { excluded: false } } },
      ],
    }
    expect(mocks.file.count).toHaveBeenCalledWith({ where })
    expect(mocks.file.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where })
    )
    expect(mocks.file.findMany.mock.calls[0][0].select).toMatchObject({
      folderId: true,
      tags: {
        where: { excluded: false },
        select: { tag: { select: { id: true, name: true } } },
      },
    })
    expect((await response.json()).data[0].folderId).toBe('folder-work')
  })

  it('caps requested neighbor windows at 100 images', async () => {
    const response = await request({ limit: '1000' })
    expect((await response.json()).pagination.limit).toBe(100)
    expect(mocks.transactionFile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 100 })
    )
  })

  it('requires authentication before accessing an anchor', async () => {
    mocks.requireAccount.mockRejectedValue(new AccessError(401, 'Denied'))
    expect((await request()).status).toBe(401)
    expect(mocks.transaction).not.toHaveBeenCalled()
  })
})
