import type { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { stripAdminScopes } from '@/lib/integrations/admin-scopes'

const mocks = vi.hoisted(() => ({
  recordAudit: vi.fn(),
  revokeConnection: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    agentConnection: {
      findMany: vi.fn(),
    },
  },
}))

vi.mock('@/lib/audit', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/audit')>()
  return {
    ...actual,
    recordAudit: mocks.recordAudit,
  }
})
vi.mock('@/lib/oauth/connections', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/oauth/connections')>()
  return {
    ...actual,
    revokeConnection: mocks.revokeConnection,
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.tx.$executeRaw.mockResolvedValue(0)
  mocks.tx.agentConnection.findMany.mockResolvedValue([])
})

describe('stripAdminScopes', () => {
  it('filters revokedAt: null on live connections and locks target rows in id order before updating', async () => {
    mocks.tx.agentConnection.findMany
      .mockResolvedValueOnce([]) // ended
      .mockResolvedValueOnce([{ id: 'conn-1' }, { id: 'conn-2' }]) // within
    mocks.tx.$executeRaw
      .mockResolvedValueOnce(0) // ApiToken
      .mockResolvedValueOnce(2) // AgentConnection
      .mockResolvedValueOnce(0) // AgentToken
      .mockResolvedValueOnce(0) // OAuthCode

    await stripAdminScopes(
      mocks.tx as unknown as Prisma.TransactionClient,
      'administration-off'
    )

    expect(mocks.tx.agentConnection.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ revokedAt: null }),
        orderBy: { id: 'asc' },
      })
    )
    const connectionUpdateCall = mocks.tx.$executeRaw.mock.calls[1]
    const sql = (connectionUpdateCall[0] as string[]).join('?')
    expect(sql).toMatch(
      /WITH locked AS MATERIALIZED\s*\(\s*SELECT "id" FROM "AgentConnection"[\s\S]*ORDER BY "id" FOR UPDATE\s*\)/i
    )
    expect(sql).toMatch(/UPDATE "AgentConnection"/i)
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'mcp.administration.scopesRemoved',
        details: { count: 2, reason: 'administration-off' },
      })
    )
  })
})
