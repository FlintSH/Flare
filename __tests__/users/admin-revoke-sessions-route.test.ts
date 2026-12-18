import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  lockUserRow: vi.fn(),
  revokeSecuritySessions: vi.fn(),
  userFindUnique: vi.fn(),
  mutateAccount: vi.fn(),
}))

vi.mock('@/lib/http/access', () => ({
  requireSession: mocks.requireSession,
}))
vi.mock('@/lib/database/locks', () => ({
  lockUserRow: mocks.lockUserRow,
}))
vi.mock('@/lib/auth/security/service', () => ({
  revokeSecuritySessions: mocks.revokeSecuritySessions,
}))
vi.mock('@/lib/permissions/account-mutations', () => ({
  mutateAccount: mocks.mutateAccount,
}))
vi.mock('@/lib/logger', () => ({
  loggers: { users: { error: vi.fn() } },
}))

const { DELETE } = await import('@/app/api/users/[id]/sessions/route')

const tx = {
  user: { findUnique: mocks.userFindUnique },
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireSession.mockResolvedValue({
    user: { id: 'admin-1', permissions: ['users.sessions'] },
  })
  mocks.mutateAccount.mockImplementation(
    async (_actor, _target, _perm, fn: (txClient: typeof tx) => unknown) =>
      fn(tx)
  )
})

describe('DELETE /api/users/[id]/sessions', () => {
  it('acquires lockUserRow before calling revokeSecuritySessions', async () => {
    mocks.userFindUnique.mockResolvedValue({ id: 'target-1' })

    const response = await DELETE(
      new Request('https://flare.example/api/users/target-1/sessions', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'target-1' }) }
    )

    expect(response.status).toBe(204)
    expect(mocks.lockUserRow).toHaveBeenCalledWith(tx, 'target-1')
    expect(mocks.revokeSecuritySessions).toHaveBeenCalledWith(tx, 'target-1')
    expect(mocks.lockUserRow.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.revokeSecuritySessions.mock.invocationCallOrder[0]
    )
  })

  it('answers 404 without calling revokeSecuritySessions when the target account does not exist', async () => {
    mocks.userFindUnique.mockResolvedValue(null)

    const response = await DELETE(
      new Request('https://flare.example/api/users/missing-user/sessions', {
        method: 'DELETE',
      }),
      { params: Promise.resolve({ id: 'missing-user' }) }
    )

    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'User not found' })
    expect(mocks.lockUserRow).toHaveBeenCalledWith(tx, 'missing-user')
    expect(mocks.revokeSecuritySessions).not.toHaveBeenCalled()
  })
})
