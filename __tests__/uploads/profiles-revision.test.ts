import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  uploadProfile: {
    updateMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
  },
}))

vi.mock('@/lib/database/prisma', () => ({ prisma: db }))

describe('upload profile revision validation (Bug 4D)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) =>
      fn(db)
    )
    db.$queryRaw.mockResolvedValue([{ id: 'alice' }])
  })

  it('rejects a malformed revision string with 409 without issuing Prisma updateMany with Invalid Date', async () => {
    const { updateProfile } = await import('@/lib/uploads/profiles')

    await expect(
      updateProfile('alice', 'p1', 'not-a-valid-date', {
        name: 'Screenshots',
        options: { visibility: 'PRIVATE' },
      })
    ).rejects.toMatchObject({
      status: 409,
      message: 'Profile changed or was removed. Reload it before saving.',
    })

    expect(db.uploadProfile.updateMany).not.toHaveBeenCalled()
  })
})
