import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { HttpError } from '@/lib/http/errors'
import {
  IntegrationError,
  runIntegrationCommand,
} from '@/lib/integrations/service'

const db = vi.hoisted(() => ({
  transaction: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    apiToken: {
      count: vi.fn(),
      create: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    agentConnection: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    config: { findUnique: vi.fn() },
    role: { findUnique: vi.fn() },
    uploadProfile: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    vaultFolder: { findFirst: vi.fn() },
    vaultTag: { count: vi.fn() },
    webhook: {
      count: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: db.transaction,
    webhook: { count: db.tx.webhook.count, findFirst: db.tx.webhook.findFirst },
  },
}))
vi.mock('@/lib/integrations/security', () => ({
  resolveWebhookTarget: vi.fn(async () => ({})),
}))

const DAY = 86_400_000
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString()

function setDbRoles(permissions: string[]) {
  db.tx.user.findUnique.mockResolvedValue({
    roles: [
      {
        id: 'role-live',
        name: 'Live Role',
        description: null,
        color: '#64748b',
        position: 10,
        systemKey: null,
        permissions,
      },
    ],
  })
  db.tx.role.findUnique.mockResolvedValue(null)
}

function setMcpConfig({ enabled = true, administration = true } = {}) {
  const config = structuredClone(DEFAULT_CONFIG)
  config.settings.general.mcp.enabled = enabled
  config.settings.general.mcp.administration = administration
  db.tx.config.findUnique.mockResolvedValue({ value: config })
}

function lockOrder(): string[] {
  const advisory = db.tx.$executeRaw.mock.calls.flatMap(([statement], i) => {
    const sql = (statement as string[]).join('?')
    const labels: Record<string, string> = {
      'pg_advisory_xact_lock_shared(721150092)': 'settings-shared',
      'pg_advisory_xact_lock_shared(712347202)': 'roles-shared',
    }
    // One statement can take several, from left to right.
    return [...sql.matchAll(/pg_advisory_xact_lock\w*\([^)]*\)/g)].map(
      ([lock]) =>
        [
          db.tx.$executeRaw.mock.invocationCallOrder[i],
          labels[lock] ?? sql,
        ] as const
    )
  })
  const rows = db.tx.$queryRaw.mock.calls.flatMap(([statement], i) =>
    (statement as string[]).join('?').includes('FROM "User"')
      ? [[db.tx.$queryRaw.mock.invocationCallOrder[i], 'user-row'] as const]
      : []
  )
  return [...advisory, ...rows]
    .sort(([a], [b]) => a - b)
    .map(([, label]) => label)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY', '')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY_FILE', '')
  vi.stubEnv(
    'NEXTAUTH_SECRET',
    'test-secret-for-role-demotion-race-at-least-32-chars'
  )
  vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
  db.transaction.mockImplementation(
    (work: (tx: typeof db.tx) => Promise<unknown>) => work(db.tx)
  )
  db.tx.apiToken.count.mockResolvedValue(0)
  db.tx.apiToken.create.mockResolvedValue({ id: 'created' })
  db.tx.apiToken.update.mockResolvedValue({ id: 'token' })
  db.tx.agentConnection.updateMany.mockResolvedValue({ count: 1 })
  db.tx.webhook.count.mockResolvedValue(0)
  db.tx.webhook.create.mockResolvedValue({
    id: 'hook-1',
    name: 'Receiver',
    url: 'https://hooks.example/flare',
    enabled: true,
    createdAt: new Date(),
  })
  setMcpConfig({ enabled: true, administration: true })
})

afterEach(() => vi.unstubAllEnvs())

describe('integration command role demotion race protection', () => {
  it('refuses create-token with agent or admin scopes when roles were demoted after the session snapshot', async () => {
    // Pre-transaction session snapshot still claims administrator.
    const staleAdmin = { id: 'owner', permissions: ['administrator'] }
    // Inside the transaction, the account has already been demoted to basic files.read + tokens.manage.
    setDbRoles(['tokens.manage', 'files.read'])

    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'create-token',
        name: 'Stale Admin Token',
        scopes: ['mcp', 'admin:read'],
        expiresAt: inDays(7),
      })
    ).rejects.toThrow(IntegrationError)

    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'create-token',
        name: 'Stale Delete Token',
        scopes: ['mcp', 'files:delete'],
      })
    ).rejects.toThrow('Your role does not allow "Delete files".')

    // Even if tokens.manage itself was revoked, returns 403 and creates nothing.
    setDbRoles(['files.read'])
    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'create-token',
        name: 'No Tokens Manage',
        scopes: ['mcp', 'files:read'],
      })
    ).rejects.toMatchObject({ status: 403 })

    expect(db.tx.apiToken.create).not.toHaveBeenCalled()
  })

  it('refuses update-token with agent scopes when roles were demoted after the session snapshot', async () => {
    const staleSnapshot = {
      id: 'owner',
      permissions: ['tokens.manage', 'files.delete'],
    }
    db.tx.apiToken.findFirst.mockResolvedValue({
      id: 'token-1',
      name: 'Agent',
      scopes: ['mcp', 'files:read'],
      profileId: null,
      uploadOptions: null,
      tool: null,
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: null,
      createdAt: new Date(),
    })
    // Demoted before transaction: lost files.delete.
    setDbRoles(['tokens.manage', 'files.read'])

    await expect(
      runIntegrationCommand(staleSnapshot, {
        action: 'update-token',
        id: 'token-1',
        scopes: ['mcp', 'files:read', 'files:delete'],
      })
    ).rejects.toThrow('Your role does not allow "Delete files".')

    // Demoted before transaction: lost tokens.manage.
    setDbRoles(['files.read', 'files.delete'])
    await expect(
      runIntegrationCommand(staleSnapshot, {
        action: 'update-token',
        id: 'token-1',
        scopes: ['mcp', 'files:read'],
      })
    ).rejects.toMatchObject({ status: 403 })

    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
  })

  it('refuses update-agent when roles were demoted after the session snapshot', async () => {
    const staleAdmin = { id: 'owner', permissions: ['administrator'] }
    db.tx.agentConnection.findFirst.mockResolvedValue({
      scopes: ['files:read', 'admin:read'],
    })
    // Demoted before transaction: lost files.delete and admin permissions.
    setDbRoles(['tokens.manage', 'files.read'])

    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'update-agent',
        id: 'conn-1',
        scopes: ['files:read', 'files:delete'],
      })
    ).rejects.toThrow('Your role does not allow "Delete files".')

    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'update-agent',
        id: 'conn-1',
        scopes: ['files:read', 'admin:read'],
      })
    ).rejects.toThrow(IntegrationError)

    // Lost tokens.manage completely -> 403 HttpError.
    setDbRoles(['files.read'])
    await expect(
      runIntegrationCommand(staleAdmin, {
        action: 'update-agent',
        id: 'conn-1',
        scopes: ['files:read'],
      })
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof HttpError && err.status === 403
    )

    expect(db.tx.agentConnection.updateMany).not.toHaveBeenCalled()
  })

  it('locks settings, roles and the account in that order, before it reads the config and the role', async () => {
    const admin = { id: 'owner', permissions: ['administrator'] }
    setDbRoles(['administrator'])
    db.tx.uploadProfile.findFirst.mockResolvedValue({ id: 'prof-1' })

    await runIntegrationCommand(admin, {
      action: 'create-token',
      name: 'Agent Uploader',
      scopes: ['mcp', 'files:upload'],
      profileId: 'prof-1',
    })

    // The order of lib/database/locks.ts.
    expect(lockOrder()).toEqual(['settings-shared', 'roles-shared', 'user-row'])
    // Both shared locks happen before config and role queries.
    const roleLockCall = db.tx.$executeRaw.mock.invocationCallOrder[0]
    expect(roleLockCall).toBeLessThan(
      db.tx.config.findUnique.mock.invocationCallOrder[0]
    )
    expect(roleLockCall).toBeLessThan(
      db.tx.user.findUnique.mock.invocationCallOrder[0]
    )
  })

  it('rechecks role authority under lockRoleChangesShared for plain REST tokens and webhooks too', async () => {
    const stale = {
      id: 'owner',
      permissions: ['tokens.manage', 'webhooks.manage'],
    }
    setDbRoles(['files.read'])
    db.tx.webhook.findFirst.mockResolvedValue({ id: 'hook-1' })

    for (const command of [
      { action: 'create-token', name: 'REST', scopes: ['files:upload'] },
      { action: 'connect-tool', tool: 'sharex', name: 'ShareX' },
      {
        action: 'create-webhook',
        name: 'Hook',
        url: 'https://hooks.example/flare',
      },
      { action: 'delete-webhook', id: 'hook-1' },
    ]) {
      db.tx.$executeRaw.mockClear()
      db.tx.$queryRaw.mockClear()
      await expect(runIntegrationCommand(stale, command)).rejects.toSatisfy(
        (err: unknown) => err instanceof HttpError && err.status === 403
      )
      expect(lockOrder(), command.action).toEqual([
        'settings-shared',
        'roles-shared',
        'user-row',
      ])
    }
    expect(db.tx.apiToken.create).not.toHaveBeenCalled()
    expect(db.tx.webhook.create).not.toHaveBeenCalled()
    expect(db.tx.webhook.delete).not.toHaveBeenCalled()
  })
})
