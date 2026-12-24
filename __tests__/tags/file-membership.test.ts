import { GET } from '@/app/api/files/tags/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { fileTagMembership } from '@/lib/tags/membership'

const mocks = vi.hoisted(() => ({
  requireAccount: vi.fn(),
  query: vi.fn(),
}))
vi.mock('@/lib/http/access', () => ({ requireAccount: mocks.requireAccount }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $queryRaw: mocks.query },
}))

function request(query: string) {
  return new Request(`https://flare.test/api/files/tags?${query}`)
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAccount.mockResolvedValue({ id: 'owner' })
})

describe('current file tag memberships', () => {
  it.each([
    '',
    'fileIds=',
    'fileIds=one,,two',
    'fileIds=%20',
    'fileIds=one&fileIds=two',
    `fileIds=${'a'.repeat(129)}`,
    `fileIds=${Array.from({ length: 101 }, (_, index) => `f${index}`).join(',')}`,
  ])(
    'rejects malformed or oversized selection %s before querying',
    async (query) => {
      expect((await GET(request(query))).status).toBe(400)
      expect(mocks.query).not.toHaveBeenCalled()
    }
  )

  it('accepts exactly 100 files in one parameterized query', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `f${index}`)
    mocks.query.mockResolvedValue(ids.map((id) => ({ id, tags: [] })))
    expect((await GET(request(`fileIds=${ids.join(',')}`))).status).toBe(200)
    expect(mocks.query).toHaveBeenCalledTimes(1)
    expect(mocks.query.mock.calls[0][0].values).toHaveLength(102)
  })

  it('returns an empty list without querying when fileTagMembership receives no IDs', async () => {
    await expect(fileTagMembership('owner', [])).resolves.toEqual([])
    expect(mocks.query).not.toHaveBeenCalled()
  })
})
