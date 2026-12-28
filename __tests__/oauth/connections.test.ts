import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import {
  connectionHolds,
  effectiveScopes,
  lockConnection,
  revokeConnection,
} from '@/lib/oauth/connections'

import { fakeDatabase } from './fake-database'

vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

describe('what a token pair can do', () => {
  const granted = ['files:read', 'files:content', 'urls:read']

  it('is the whole grant when the pair has no ceiling of its own', () => {
    expect(effectiveScopes(granted, { narrowed: false, scopes: [] })).toEqual(
      granted
    )
    // The column is ignored unless the pair is narrowed.
    expect(
      effectiveScopes(granted, { narrowed: false, scopes: ['files:read'] })
    ).toEqual(granted)
  })

  it('is the grant within the ceiling of a narrowed pair', () => {
    expect(
      effectiveScopes(granted, {
        narrowed: true,
        scopes: ['urls:read', 'files:delete', 'files:read'],
      })
    ).toEqual(['files:read', 'urls:read'])
    expect(effectiveScopes(granted, { narrowed: true, scopes: [] })).toEqual([])
    expect(
      effectiveScopes([], { narrowed: true, scopes: ['files:read'] })
    ).toEqual([])
  })

  it('never holds the marker or a scope that does not exist, whatever the rows hold', () => {
    expect(
      effectiveScopes(['mcp', 'files:read', 'admin:everything'], {
        narrowed: true,
        scopes: ['mcp', 'files:read', 'admin:everything'],
      })
    ).toEqual(['files:read'])
    expect(effectiveScopes(['mcp'], { narrowed: false, scopes: [] })).toEqual(
      []
    )
  })

  it('is stated in catalog order, each scope once', () => {
    expect(
      effectiveScopes(
        ['urls:write', 'files:read', 'files:upload', 'files:read'],
        {
          narrowed: false,
          scopes: [],
        }
      )
    ).toEqual(['files:upload', 'files:read', 'urls:write'])
  })
})

it('leaves one place that signs an account out everywhere, which ends its agents too', () => {
  const writers = ['app', 'lib', 'server'].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(folder, name))
      .filter((file) =>
        /sessionVersion:\s*\{\s*increment/.test(readFileSync(file, 'utf8'))
      )
  )
  expect(writers).toEqual(['lib/auth/security/service.ts'])
})

describe('whether a connection still holds what an upload needs', () => {
  const tx = (row: unknown) =>
    ({
      $queryRaw: vi.fn(async () => []),
      agentConnection: { findUnique: vi.fn(async () => row) },
    }) as never

  it.each([
    [
      { revokedAt: null, scopes: ['files:upload', 'files:read'] },
      ['files:upload'],
      true,
    ],
    [{ revokedAt: null, scopes: ['files:upload'] }, [], true],
    [{ revokedAt: null, scopes: ['files:read'] }, ['files:upload'], false],
    [
      { revokedAt: null, scopes: ['files:upload'] },
      ['files:upload', 'files:read'],
      false,
    ],
    [
      { revokedAt: new Date(), scopes: ['files:upload'] },
      ['files:upload'],
      false,
    ],
    [{ revokedAt: new Date(0), scopes: ['files:upload'] }, [], false],
    [null, ['files:upload'], false],
    [null, [], false],
  ])('for %j needing %j: %s', async (row, scopes, expected) => {
    const client = tx(row)
    expect(await connectionHolds(client, 'c1', scopes)).toBe(expected)
    expect(
      (client as { agentConnection: { findUnique: ReturnType<typeof vi.fn> } })
        .agentConnection.findUnique
    ).toHaveBeenCalledWith({
      where: {
        id: 'c1',
        tokens: { some: { refreshExpiresAt: { gt: expect.any(Date) } } },
      },
      select: { revokedAt: true, scopes: true, createdAt: true },
    })
  })

  it('requires at least one unexpired refresh token', async () => {
    const db = fakeDatabase()
    db.tables.connections.push({
      id: 'c1',
      userId: 'u1',
      revokedAt: null,
      scopes: ['files:upload'],
      createdAt: new Date(),
    })
    // No tokens at all -> false.
    expect(
      await connectionHolds(db.client as never, 'c1', ['files:upload'])
    ).toBe(false)
    // Only an expired token -> false.
    db.tables.tokens.push({
      id: 't-expired',
      connectionId: 'c1',
      refreshExpiresAt: new Date(Date.now() - 1000),
    })
    expect(
      await connectionHolds(db.client as never, 'c1', ['files:upload'])
    ).toBe(false)
    // With an unexpired token -> true.
    db.tables.tokens.push({
      id: 't-live',
      connectionId: 'c1',
      refreshExpiresAt: new Date(Date.now() + 60_000),
    })
    expect(
      await connectionHolds(db.client as never, 'c1', ['files:upload'])
    ).toBe(true)
  })
})

describe('locking a connection row', () => {
  it('scopes the row lock to userId when provided, including from revokeConnection', async () => {
    const queries: Array<{ sql: string; values: unknown[] }> = []
    const tx = {
      $queryRaw: vi.fn(
        async (strings: TemplateStringsArray, ...values: unknown[]) => {
          queries.push({ sql: strings.join('?'), values })
          return []
        }
      ),
      agentConnection: {
        updateMany: vi.fn(async () => ({ count: 0 })),
      },
      agentToken: { deleteMany: vi.fn() },
      $executeRaw: vi.fn(),
    }
    await lockConnection(tx as never, 'c1')
    await lockConnection(tx as never, 'c1', 'u1')
    await revokeConnection(
      tx as never,
      { id: 'c2', userId: 'u2' },
      'disconnected'
    )
    expect(queries).toEqual([
      {
        sql: 'SELECT "id" FROM "AgentConnection" WHERE "id" = ? FOR UPDATE',
        values: ['c1'],
      },
      {
        sql: 'SELECT "id" FROM "AgentConnection" WHERE "id" = ? AND "userId" = ? FOR UPDATE',
        values: ['c1', 'u1'],
      },
      {
        sql: 'SELECT "id" FROM "AgentConnection" WHERE "id" = ? AND "userId" = ? FOR UPDATE',
        values: ['c2', 'u2'],
      },
    ])
  })
})
