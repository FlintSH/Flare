import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import type { HttpError } from '@/lib/http/errors'
import {
  IntegrationError,
  listIntegrations,
  runIntegrationCommand,
} from '@/lib/integrations/service'
import { hashApiToken } from '@/lib/integrations/tokens'
import { WEBHOOK_SECRET_PURPOSE } from '@/lib/integrations/webhooks'
import { decryptSecret } from '@/lib/security/secret-box'
import { UPLOADER_CLIENT_IDS } from '@/lib/uploads/uploader-clients'

const db = vi.hoisted(() => ({
  transaction: vi.fn(),
  list: vi.fn(),
  tokens: vi.fn(),
  resolve: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    // Row locks.
    $queryRaw: vi.fn(),
    agentTransfer: { deleteMany: vi.fn() },
    apiToken: {
      count: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    config: { findUnique: vi.fn() },
    role: { findUnique: vi.fn() },
    uploadProfile: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    vaultFolder: { findFirst: vi.fn() },
    vaultTag: { count: vi.fn() },
    webhook: { delete: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
  },
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: db.transaction,
    apiToken: { findMany: db.tokens },
    webhook: { findMany: db.list },
    webhookDelivery: { findMany: db.list },
    uploadProfile: { findMany: db.list },
    agentConnection: { findMany: db.list },
  },
}))
vi.mock('@/lib/mcp/settings', () => ({
  mcpEnabled: async () => false,
  administrationOn: async () => false,
}))
vi.mock('@/lib/integrations/security', () => ({
  resolveWebhookTarget: db.resolve,
}))

const owner = { id: 'owner', permissions: ['tokens.manage', 'webhooks.manage'] }
const DAY = 86_400_000
const inDays = (days: number) => new Date(Date.now() + days * DAY)

type Row = {
  id: string
  name: string
  scopes: string[]
  profileId: string | null
  uploadOptions: unknown
  tool: string | null
  expiresAt: Date | null
  revokedAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
}
const row = (overrides: Partial<Row> = {}): Row => ({
  id: 'token',
  name: 'Client',
  scopes: ['files:upload'],
  profileId: null,
  uploadOptions: null,
  tool: null,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  ...overrides,
})

/** The saved token an update, a rotation or a deletion finds. */
function saved(overrides: Partial<Row> = {}) {
  const current = row(overrides)
  db.tx.apiToken.findFirst.mockResolvedValue(current)
  return current
}

const run = (command: Record<string, unknown>, account = owner) => {
  db.tx.user.findUnique.mockResolvedValue({
    name: 'Alice Example',
    roles: [
      {
        id: 'role-test',
        name: 'Test Role',
        description: null,
        color: '#64748b',
        position: 10,
        systemKey: null,
        permissions: account.permissions,
      },
    ],
  })
  db.tx.role.findUnique.mockResolvedValue(null)
  return runIntegrationCommand(account, command) as Promise<
    Record<string, unknown>
  >
}
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('Expected the command to be refused')
    },
    (error: unknown) => error as HttpError
  )
const INVALID = 'Check the integration settings and try again.'

/** What the command took, in order: advisory locks and the account's row. */
function locks() {
  const advisory = db.tx.$executeRaw.mock.calls.flatMap(
    ([statement], index) => {
      const sql = (statement as string[]).join('?')
      if (!sql.includes('pg_advisory_xact_lock')) return []
      const name = sql.includes('721150092')
        ? 'settings'
        : sql.includes('712347202')
          ? 'roles'
          : sql.includes('712347213')
            ? 'webhooks'
            : 'integrations'
      return [
        [db.tx.$executeRaw.mock.invocationCallOrder[index], name] as const,
      ]
    }
  )
  const rows = db.tx.$queryRaw.mock.calls.flatMap(([statement], index) =>
    (statement as string[]).join('?').includes('FROM "User"')
      ? [[db.tx.$queryRaw.mock.invocationCallOrder[index], 'account'] as const]
      : []
  )
  return [...advisory, ...rows]
    .sort(([left], [right]) => left - right)
    .map(([, name]) => name)
}

/**
 * Whose transfer URLs each statement removed, and by what, for the statements
 * that choose them so. Each passes over a URL another transaction holds.
 */
const removed = (condition: string) =>
  db.tx.$executeRaw.mock.calls.flatMap(([statement, userId, which]) => {
    const sql = (statement as string[]).join('?')
    if (!sql.includes('"AgentTransfer"') || which.sql !== condition) return []
    expect(sql).toContain('FOR UPDATE SKIP LOCKED')
    return [[userId, ...which.values]]
  })
/** The credential a token's URLs were made with. */
const transferDeletes = () => removed('"credential" = ?')
/** The token or webhook whose secret a URL would still show. */
const forgotten = () => removed(`"kind" = 'secret' AND "options"->>'of' = ?`)

function settings({ enabled = true, administration = false } = {}) {
  const config = structuredClone(DEFAULT_CONFIG)
  config.settings.general.mcp.enabled = enabled
  config.settings.general.mcp.administration = administration
  db.tx.config.findUnique.mockResolvedValue({ value: config })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY', '')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY_FILE', '')
  vi.stubEnv(
    'NEXTAUTH_SECRET',
    'test-secret-for-integrations-at-least-32-characters'
  )
  vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
  db.transaction.mockImplementation(
    (work: (tx: typeof db.tx) => Promise<unknown>) => work(db.tx)
  )
  db.tx.apiToken.count.mockResolvedValue(0)
  // A written row answers what was written over what was found.
  db.tx.apiToken.create.mockImplementation(async ({ data }) =>
    row({ ...data, id: 'created' })
  )
  db.tx.apiToken.update.mockImplementation(async ({ data }) => {
    const { hash: _hash, ...changes } = data
    const current = await db.tx.apiToken.findFirst()
    return {
      ...row(),
      ...current,
      ...changes,
      ...(changes.uploadOptions === Prisma.DbNull && { uploadOptions: null }),
    }
  })
  db.tx.user.findUnique.mockResolvedValue({ name: 'Alice Example' })
  db.tx.vaultTag.count.mockImplementation(
    async ({ where }) => where.id.in.length
  )
  db.tx.vaultFolder.findFirst.mockImplementation(async ({ where }) => ({
    id: where.id,
  }))
  db.tx.uploadProfile.findFirst.mockImplementation(async ({ where }) => ({
    id: where.id,
  }))
})
afterEach(() => vi.unstubAllEnvs())

describe('upload settings on a new token', () => {
  const create = (extra: Record<string, unknown>) =>
    run({
      action: 'create-token',
      name: 'Client',
      scopes: ['files:upload'],
      ...extra,
    })

  it('saves settings whose tags and folder are the account’s, and answers them', async () => {
    const uploadOptions = {
      visibility: 'PRIVATE',
      expiration: 'DAY',
      tagIds: ['work', 'receipts'],
      folderId: 'marketing',
    }
    const result = await create({ uploadOptions })
    expect(db.tx.apiToken.create.mock.calls[0][0].data).toMatchObject({
      userId: 'owner',
      scopes: ['files:upload'],
      uploadOptions,
    })
    expect(result).toMatchObject({
      token: { id: 'created', uploadOptions, tool: null },
      secret: expect.stringMatching(/^flr_[\w-]{43}$/),
      secretKind: 'token',
    })
    expect(db.tx.vaultTag.count).toHaveBeenCalledWith({
      where: { userId: 'owner', id: { in: ['work', 'receipts'] } },
    })
    expect(db.tx.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'marketing', userId: 'owner' },
      select: { id: true },
    })
  })

  it('takes the account’s row before the integration lock for every token creation, matching canonical User -> IntegrationChanges order', async () => {
    await create({ uploadOptions: { visibility: 'PRIVATE' } })
    expect(locks()).toEqual(['account', 'integrations'])
    db.tx.$executeRaw.mockClear()
    db.tx.$queryRaw.mockClear()
    await create({ profileId: 'screens' })
    expect(locks()).toEqual(['account', 'integrations'])
    db.tx.$executeRaw.mockClear()
    db.tx.$queryRaw.mockClear()
    await create({})
    expect(locks()).toEqual(['account', 'integrations'])
  })

  it('reads settings with nothing chosen as no settings', async () => {
    for (const uploadOptions of [{}, null, undefined]) {
      db.tx.apiToken.create.mockClear()
      await create({ uploadOptions })
      expect(db.tx.apiToken.create.mock.calls[0][0].data).not.toHaveProperty(
        'uploadOptions'
      )
    }
  })

  it('needs the upload scope, as a profile does', async () => {
    const error = await refusal(
      create({
        scopes: ['files:read'],
        uploadOptions: { visibility: 'PRIVATE' },
      })
    )
    expect(error).toBeInstanceOf(IntegrationError)
    expect(error.message).toBe(
      'Enable the upload scope to give this token upload settings.'
    )
    // Settings with nothing chosen ask for nothing.
    await expect(
      create({ scopes: ['files:read'], uploadOptions: {} })
    ).resolves.toMatchObject({ secretKind: 'token' })
  })

  it('refuses a tag or a folder that is not the account’s, as an uncached 400', async () => {
    db.tx.vaultTag.count.mockResolvedValue(0)
    const tag = await refusal(create({ uploadOptions: { tagIds: ['theirs'] } }))
    expect(tag).toBeInstanceOf(IntegrationError)
    expect([tag.status, tag.message, tag.headers]).toEqual([
      400,
      'One or more tags are unavailable. Choose your tags again.',
      { 'cache-control': 'no-store' },
    ])
    db.tx.vaultFolder.findFirst.mockResolvedValue(null)
    const folder = await refusal(
      create({ uploadOptions: { folderId: 'theirs' } })
    )
    expect([folder.status, folder.message]).toEqual([400, 'Folder not found.'])
    expect(db.tx.apiToken.create).not.toHaveBeenCalled()
  })

  it.each([
    [{ password: 'secret-for-all' }],
    [{ expiresAt: '2027-01-01T00:00:00.000Z' }],
    [{ profileId: 'other' }],
    [{ visibility: 'HIDDEN' }],
    [{ tagIds: 'work' }],
    [{ tagIds: Array.from({ length: 21 }, (_, index) => `t${index}`) }],
    [{ folderId: '' }],
    [['visibility']],
    ['PRIVATE'],
  ])('refuses settings a profile could not save: %j', async (uploadOptions) => {
    const error = await refusal(create({ uploadOptions }))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.transaction).not.toHaveBeenCalled()
  })

  it('drops the copy format older clients still send', async () => {
    await create({
      uploadOptions: { copyFormat: 'markdown', expiration: 'HOUR' },
    })
    expect(db.tx.apiToken.create.mock.calls[0][0].data.uploadOptions).toEqual({
      expiration: 'HOUR',
    })
  })
})

describe('update-token', () => {
  const update = (changes: Record<string, unknown>, account = owner) =>
    run({ action: 'update-token', id: 'token', ...changes }, account)
  const written = () => db.tx.apiToken.update.mock.calls[0][0]

  it('renames the account’s own live token without touching its secret', async () => {
    saved()
    const result = await update({ name: '  Laptop  ' })
    expect(db.tx.apiToken.findFirst).toHaveBeenCalledWith({
      where: { id: 'token', userId: 'owner', revokedAt: null },
      select: expect.not.objectContaining({ hash: true }),
    })
    expect(written()).toEqual({
      where: { id: 'token' },
      data: { name: 'Laptop' },
      select: expect.not.objectContaining({ hash: true }),
    })
    // No secret comes back: it did not change.
    expect(result).toEqual({
      token: expect.objectContaining({ name: 'Laptop' }),
    })
    expect(locks()).toEqual(['integrations'])
  })

  it('refuses a token of another account, a revoked one and one that is not there', async () => {
    db.tx.apiToken.findFirst.mockResolvedValue(null)
    const error = await refusal(update({ name: 'Mine now' }))
    expect(error).toBeInstanceOf(IntegrationError)
    expect([error.status, error.message, error.headers]).toEqual([
      400,
      'Token not found or already revoked.',
      { 'cache-control': 'no-store' },
    ])
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
  })

  it.each([
    [{ action: 'update-token' }],
    [{ action: 'update-token', id: '' }],
    [{ action: 'update-token', id: 'token', name: '' }],
    [{ action: 'update-token', id: 'token', scopes: [] }],
    [{ action: 'update-token', id: 'token', scopes: ['admin:everything'] }],
    [{ action: 'update-token', id: 'token', expiresAt: 'tomorrow' }],
    [{ action: 'update-token', id: 'token', name: 'A', userId: 'other' }],
    [{ action: 'update-token', id: 'token', name: 'A', tool: 'sharex' }],
    [{ action: 'update-token', id: 'token', name: 'A', revokedAt: null }],
    [{ action: 'update-token', id: 'token', name: 'A', hash: 'chosen' }],
  ])('refuses the malformed command %j', async (command) => {
    const error = await refusal(run(command))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.transaction).not.toHaveBeenCalled()
  })

  it('refuses a command that changes nothing', async () => {
    saved()
    const error = await refusal(update({}))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
  })

  describe('permissions', () => {
    it('saves each scope once and holds a token for agents to the rules of a new one', async () => {
      saved({ scopes: ['files:upload'] })
      await update({ scopes: ['files:upload', 'urls:write', 'files:upload'] })
      expect(written().data).toEqual({ scopes: ['files:upload', 'urls:write'] })

      // Agent access exists only while the MCP server is on, with what the
      // role can use.
      settings({ enabled: false })
      expect((await refusal(update({ scopes: ['mcp'] }))).message).toBe(
        'The MCP server is turned off on this instance, so tokens cannot have Agent access.'
      )
      settings({ enabled: true })
      expect(
        (await refusal(update({ scopes: ['mcp', 'files:delete'] }))).message
      ).toBe(
        'Your role does not allow "Delete files". Remove it and try again.'
      )
      expect(
        (await refusal(update({ scopes: ['files:read', 'files:content'] })))
          .message
      ).toBe(
        'Agent access is needed for "Read file contents". Enable Agent access on the token, or remove it.'
      )
    })

    it('never adds an administration scope, even for an administrator while administration is on', async () => {
      const administrator = { id: 'owner', permissions: ['administrator'] }
      settings({ administration: true })
      saved({ scopes: ['mcp', 'files:read'], expiresAt: inDays(7) })
      expect(
        (
          await refusal(
            update(
              { scopes: ['mcp', 'files:read', 'admin:read'] },
              administrator
            )
          )
        ).message
      ).toBe(
        '"View administration" can only be granted when a token is created. Remove it, or create a new token.'
      )
      saved({ scopes: ['mcp', 'admin:read'], expiresAt: inDays(7) })
      expect(
        (
          await refusal(
            update(
              {
                scopes: ['mcp', 'admin:read', 'admin:users', 'admin:settings'],
              },
              administrator
            )
          )
        ).message
      ).toBe(
        '"Manage users and roles", "Change instance settings" can only be granted when a token is created. Remove them, or create a new token.'
      )
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    })

    it('keeps the ones it holds under the shared settings and role lock, and can take them away', async () => {
      const administrator = { id: 'owner', permissions: ['administrator'] }
      settings({ administration: true })
      saved({
        scopes: ['mcp', 'admin:read', 'admin:users'],
        expiresAt: inDays(7),
      })
      await update({ scopes: ['mcp', 'admin:read'] }, administrator)
      expect(written().data).toEqual({ scopes: ['mcp', 'admin:read'] })
      // The switch and roles are read under the shared lock that turning them off takes exclusively.
      expect(locks()).toEqual(['settings', 'roles', 'integrations'])

      db.tx.$executeRaw.mockClear()
      db.tx.apiToken.update.mockClear()
      await update({ scopes: ['mcp', 'files:read'] }, administrator)
      expect(written().data).toEqual({ scopes: ['mcp', 'files:read'] })
      expect(locks()).toEqual(['settings', 'roles', 'integrations'])

      db.tx.$executeRaw.mockClear()
      db.tx.apiToken.update.mockClear()
      await update({ scopes: ['files:read'] }, administrator)
      expect(written().data).toEqual({ scopes: ['files:read'] })
      expect(locks()).toEqual(['integrations'])
    })

    it('cannot keep one while administration is off, when the switch already took it', async () => {
      const administrator = { id: 'owner', permissions: ['administrator'] }
      settings({ administration: false })
      // Turning administration off strips the scope from every token.
      saved({ scopes: ['mcp'], expiresAt: inDays(7) })
      expect(
        (
          await refusal(
            update({ scopes: ['mcp', 'admin:read'] }, administrator)
          )
        ).message
      ).toBe(
        '"View administration" can only be granted when a token is created. Remove it, or create a new token.'
      )
      // And one that still holds it is refused by the switch itself.
      saved({ scopes: ['mcp', 'admin:read'], expiresAt: inDays(7) })
      expect(
        (
          await refusal(
            update({ scopes: ['mcp', 'admin:read'] }, administrator)
          )
        ).message
      ).toMatch(/^Administration through MCP is turned off on this instance/)
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    })

    it('leaves a screenshot tool’s connection with uploading alone', async () => {
      saved({ tool: 'sharex' })
      for (const scopes of [
        ['files:upload', 'urls:write'],
        ['urls:write'],
        ['files:upload', 'mcp'],
      ])
        expect((await refusal(update({ scopes }))).message).toBe(
          'A screenshot tool connection only uploads files, so its permissions cannot change.'
        )
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()
      // Its name, its settings and the same scope can be saved.
      await expect(
        update({ name: 'ShareX at work', scopes: ['files:upload'] })
      ).resolves.toMatchObject({ token: { tool: 'sharex' } })
    })
  })

  describe('expiration', () => {
    it('sets, moves and removes the expiration of a token without administration', async () => {
      saved({ expiresAt: inDays(7) })
      const later = inDays(400).toISOString()
      await update({ expiresAt: later })
      expect(written().data).toEqual({ expiresAt: new Date(later) })
      db.tx.apiToken.update.mockClear()
      await update({ expiresAt: null })
      expect(written().data).toEqual({ expiresAt: null })
    })

    it('refuses a date that has passed', async () => {
      saved()
      expect(
        (await refusal(update({ expiresAt: inDays(-1).toISOString() }))).message
      ).toBe('Token expiration must be in the future.')
    })

    it('never moves the expiration of a token with administration later', async () => {
      settings({ administration: true })
      saved({ scopes: ['mcp', 'admin:read'], expiresAt: inDays(30) })
      for (const expiresAt of [
        inDays(31).toISOString(),
        inDays(90).toISOString(),
        null,
      ])
        expect((await refusal(update({ expiresAt }))).message).toBe(
          'A token with administration permissions cannot have its expiration moved later. Choose an earlier date, or create a new token.'
        )
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()
      // Sooner is always allowed, and so is the date it has.
      const sooner = inDays(3).toISOString()
      await update({ expiresAt: sooner })
      expect(written().data).toEqual({ expiresAt: new Date(sooner) })
    })

    it('holds that line in the command that drops the administration scopes', async () => {
      settings({ administration: true })
      saved({ scopes: ['mcp', 'admin:read'], expiresAt: inDays(30) })
      expect(
        (await refusal(update({ scopes: ['mcp'], expiresAt: null }))).message
      ).toMatch(/cannot have its expiration moved later/)
    })

    it('cannot bring back an expired token that holds administration', async () => {
      settings({ administration: true })
      saved({ scopes: ['mcp', 'admin:read'], expiresAt: inDays(-2) })
      expect(
        (await refusal(update({ expiresAt: inDays(5).toISOString() }))).message
      ).toMatch(/cannot have its expiration moved later/)
    })

    it('counts an expired token that works again against the limit', async () => {
      saved({ expiresAt: inDays(-2) })
      db.tx.apiToken.count.mockResolvedValue(50)
      expect(
        (await refusal(update({ expiresAt: inDays(5).toISOString() }))).message
      ).toBe(
        'Delete a connection you no longer use before creating another (limit 50).'
      )
      expect(db.tx.apiToken.count).toHaveBeenCalledWith({
        where: {
          userId: 'owner',
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
        },
      })
      db.tx.apiToken.count.mockResolvedValue(49)
      await expect(
        update({ expiresAt: inDays(5).toISOString() })
      ).resolves.toHaveProperty('token')
      // A live token is not counted again.
      db.tx.apiToken.count.mockClear()
      saved({ expiresAt: inDays(2) })
      await update({ expiresAt: inDays(5).toISOString() })
      expect(db.tx.apiToken.count).not.toHaveBeenCalled()
    })
  })

  describe('upload settings', () => {
    it('binds to one of the account’s profiles under the account’s row lock, and unbinds with null', async () => {
      saved()
      await update({ profileId: 'screens' })
      expect(db.tx.uploadProfile.findFirst).toHaveBeenCalledWith({
        where: { id: 'screens', userId: 'owner' },
      })
      expect(written().data).toEqual({ profileId: 'screens' })
      expect(locks()).toEqual(['account', 'integrations'])

      db.tx.apiToken.update.mockClear()
      saved({ profileId: 'screens' })
      await update({ profileId: null })
      expect(written().data).toEqual({ profileId: null })
    })

    it.each([
      [{ profileId: null }],
      [{ uploadOptions: null }],
      [{ uploadOptions: {} }],
      [{ name: 'Renamed', profileId: null, uploadOptions: null }],
    ])(
      'takes the account’s row to take them away with %j, as deleting a tag, a folder or a profile does before it rewrites the token',
      async (cleared) => {
        saved({ profileId: 'screens', uploadOptions: { tagIds: ['tag'] } })
        await update(cleared)
        expect(locks()).toEqual(['account', 'integrations'])
      }
    )

    it('leaves the account’s row alone for a change that writes neither', async () => {
      saved({ profileId: 'screens', uploadOptions: { tagIds: ['tag'] } })
      await update({ name: 'Renamed' })
      expect(written().data).toEqual({ name: 'Renamed' })
      expect(locks()).toEqual(['integrations'])
    })

    it('refuses a profile that is not the account’s', async () => {
      saved()
      db.tx.uploadProfile.findFirst.mockResolvedValue(null)
      expect((await refusal(update({ profileId: 'theirs' }))).message).toBe(
        'Choose one of your upload profiles and enable the upload scope.'
      )
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    })

    it('saves settings of its own, checked as a new token’s are', async () => {
      saved()
      const uploadOptions = { visibility: 'PRIVATE', folderId: 'marketing' }
      const result = await update({ uploadOptions })
      expect(written().data).toEqual({ uploadOptions })
      expect(result).toMatchObject({ token: { uploadOptions } })
      expect(locks()).toEqual(['account', 'integrations'])

      db.tx.vaultFolder.findFirst.mockResolvedValue(null)
      expect(
        (await refusal(update({ uploadOptions: { folderId: 'theirs' } })))
          .message
      ).toBe('Folder not found.')
    })

    it('clears them with null, and with a set that chooses nothing', async () => {
      for (const uploadOptions of [null, {}]) {
        db.tx.apiToken.update.mockClear()
        saved({ uploadOptions: { visibility: 'PRIVATE' } })
        const result = await update({ uploadOptions })
        expect(written().data).toEqual({ uploadOptions: Prisma.DbNull })
        expect(result).toMatchObject({ token: { uploadOptions: null } })
      }
    })

    it('needs the upload scope for what it is given and for what it keeps', async () => {
      saved({ scopes: ['files:read'] })
      expect((await refusal(update({ profileId: 'screens' }))).message).toBe(
        'Choose one of your upload profiles and enable the upload scope.'
      )
      expect(
        (await refusal(update({ uploadOptions: { visibility: 'PRIVATE' } })))
          .message
      ).toBe('Enable the upload scope to give this token upload settings.')

      // Dropping the scope while a profile or settings stay is refused...
      saved({ profileId: 'screens' })
      expect((await refusal(update({ scopes: ['files:read'] }))).message).toBe(
        'Choose one of your upload profiles and enable the upload scope.'
      )
      saved({ uploadOptions: {} })
      expect((await refusal(update({ scopes: ['files:read'] }))).message).toBe(
        'Enable the upload scope to give this token upload settings.'
      )
      expect(db.tx.apiToken.update).not.toHaveBeenCalled()

      // ...until the same command clears them.
      saved({ profileId: 'screens', uploadOptions: { visibility: 'PRIVATE' } })
      await update({
        scopes: ['files:read'],
        profileId: null,
        uploadOptions: null,
      })
      expect(written().data).toEqual({
        scopes: ['files:read'],
        profileId: null,
        uploadOptions: Prisma.DbNull,
      })
    })

    it('can add the upload scope and a profile in one command', async () => {
      saved({ scopes: ['files:read'] })
      await update({
        scopes: ['files:read', 'files:upload'],
        profileId: 'screens',
      })
      expect(written().data).toEqual({
        scopes: ['files:read', 'files:upload'],
        profileId: 'screens',
      })
    })
  })
})

describe('delete-token', () => {
  const remove = (id = 'token') => run({ action: 'delete-token', id })

  it('removes the account’s own token, live or revoked, with its transfer URLs', async () => {
    db.tx.apiToken.deleteMany.mockResolvedValue({ count: 1 })
    await expect(remove()).resolves.toEqual({ ok: true })
    // Its own, whatever its state.
    expect(db.tx.apiToken.deleteMany).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'token', userId: 'owner' },
    })
    expect(transferDeletes()).toEqual([['owner', 'token:token']])
    expect(forgotten()).toEqual([['owner', 'token']])
    expect(locks()).toEqual(['integrations'])
  })

  it('refuses a token that is not there or not the account’s, and touches nothing', async () => {
    db.tx.apiToken.deleteMany.mockResolvedValue({ count: 0 })
    const error = await refusal(remove('theirs'))
    expect(error).toBeInstanceOf(IntegrationError)
    expect([error.status, error.message]).toEqual([400, 'Token not found.'])
    expect(transferDeletes()).toEqual([])
    expect(forgotten()).toEqual([])
  })
})

describe('revoke-token', () => {
  it('drops the URL that would still show its secret, and no other', async () => {
    db.tx.apiToken.updateMany.mockResolvedValue({ count: 1 })
    await run({ action: 'revoke-token', id: 'token' })
    expect(forgotten()).toEqual([['owner', 'token']])
    expect(transferDeletes()).toEqual([])
    // It holds the token's row and not the account's, so it waits for none.
    expect(db.tx.agentTransfer.deleteMany).not.toHaveBeenCalled()

    db.tx.$executeRaw.mockClear()
    db.tx.apiToken.updateMany.mockResolvedValue({ count: 0 })
    await refusal(run({ action: 'revoke-token', id: 'theirs' }))
    expect(forgotten()).toEqual([])
  })
})

describe('rotate-token', () => {
  const rotate = (extra: Record<string, unknown> = {}) =>
    run({ action: 'rotate-token', id: 'token', ...extra })
  const written = () => db.tx.apiToken.update.mock.calls[0][0]
  const OWN_URLS = { userId: 'owner', credential: 'token:token' }
  /** Which transfer URLs it removes, waiting for those in use. */
  const waitedFor = () =>
    db.tx.agentTransfer.deleteMany.mock.calls.map(([{ where }]) => where)

  it('gives a plain token a new secret, answered once, and changes nothing else', async () => {
    saved({ scopes: ['files:upload', 'urls:write'], expiresAt: inDays(3) })
    const result = await rotate()
    expect(result).toEqual({
      token: expect.objectContaining({
        id: 'token',
        scopes: ['files:upload', 'urls:write'],
      }),
      secret: expect.stringMatching(/^flr_[\w-]{43}$/),
      secretKind: 'token',
    })
    // Only the digest is stored, and only the digest is written.
    expect(written()).toEqual({
      where: { id: 'token' },
      data: { hash: hashApiToken(result.secret as string) },
      select: expect.not.objectContaining({ hash: true }),
    })
    expect(JSON.stringify(result.token)).not.toContain(result.secret)
    // What an agent made with the old secret goes with it. The token lives
    // on, so none in use is passed over, and waiting for it takes the account
    // first. The URL that would show the old secret goes too.
    expect(waitedFor()).toEqual([OWN_URLS])
    expect(transferDeletes()).toEqual([])
    expect(forgotten()).toEqual([['owner', 'token']])
    expect(locks()).toEqual(['account', 'integrations'])
  })

  it('finds only the account’s own token that is not revoked', async () => {
    db.tx.apiToken.findFirst.mockResolvedValue(null)
    const error = await refusal(rotate())
    expect(error.message).toBe('Token not found or already revoked.')
    expect(db.tx.apiToken.findFirst).toHaveBeenCalledWith({
      where: { id: 'token', userId: 'owner', revokedAt: null },
      select: { id: true, name: true, tool: true },
    })
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    expect(waitedFor()).toEqual([])
  })

  it('does not extend a token: one that expired stays expired', async () => {
    saved({ expiresAt: inDays(-1) })
    const result = await rotate()
    expect(result.token).toMatchObject({ expiresAt: expect.any(Date) })
    expect(written().data).toEqual({ hash: expect.any(String) })
  })

  it('refuses tool switches on a token that is no tool’s', async () => {
    saved()
    const error = await refusal(rotate({ toolOptions: { useWayland: true } }))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
  })

  it('refuses a connection whose tool it does not know, and replaces nothing', async () => {
    saved({ tool: 'greenshot', name: 'Desk' })
    for (const extra of [{}, { toolOptions: { useWayland: true } }]) {
      const error = await refusal(rotate(extra))
      expect([error.status, error.message]).toEqual([
        400,
        'This connection is for a screenshot tool this version of Flare does not know, so its file cannot be downloaded again. Delete it and connect the tool again.',
      ])
    }
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    expect(waitedFor()).toEqual([])
  })

  it.each(UPLOADER_CLIENT_IDS)(
    'answers a %s connection with its file again, holding the new secret',
    async (tool) => {
      saved({ tool, name: 'Desk' })
      const result = (await rotate()) as {
        token: Row
        download: { filename: string; contentType: string; content: string }
      }
      // The secret is in the file and nowhere else.
      expect(result).not.toHaveProperty('secret')
      expect(result).not.toHaveProperty('secretKind')
      const [secret] = result.download.content.match(/flr_[\w-]{43}/) ?? []
      expect(secret).toBeDefined()
      expect(written().data).toEqual({ hash: hashApiToken(secret!) })
      expect(result.download.content).toContain(
        'https://files.example/api/files'
      )
      expect(result.download.content).not.toContain('profileId')
      expect(result.download.filename).toMatch(/^alice-example-/)
      expect(result.token).toMatchObject({ id: 'token', tool })
      expect(waitedFor()).toEqual([OWN_URLS])
      expect(forgotten()).toEqual([['owner', 'token']])
    }
  )

  it('writes the file with the switches it is given, and replaces nothing when they are wrong', async () => {
    saved({ tool: 'spectacle' })
    const result = (await rotate({
      toolOptions: { scriptType: 'recording', useWayland: true },
    })) as { download: { filename: string; content: string } }
    expect(result.download.filename).toBe(
      'alice-example-spectacle-recording.sh'
    )
    expect(result.download.content).toContain('wl-copy')

    db.tx.apiToken.update.mockClear()
    db.tx.agentTransfer.deleteMany.mockClear()
    const error = await refusal(
      rotate({ toolOptions: { captureMode: '$(reboot)' } })
    )
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.tx.apiToken.update).not.toHaveBeenCalled()
    expect(waitedFor()).toEqual([])
  })

  it.each([
    [{ action: 'rotate-token' }],
    [{ action: 'rotate-token', id: 'token', toolOptions: 'wayland' }],
    [{ action: 'rotate-token', id: 'token', secret: 'flr_chosen' }],
    [{ action: 'rotate-token', id: 'token', scopes: ['files:read'] }],
  ])('refuses the malformed command %j', async (command) => {
    const error = await refusal(run(command))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.transaction).not.toHaveBeenCalled()
  })
})

describe('connect-tool', () => {
  const connect = (extra: Record<string, unknown> = {}) =>
    run({ action: 'connect-tool', tool: 'sharex', name: 'ShareX', ...extra })
  const created = () => db.tx.apiToken.create.mock.calls[0][0].data

  it.each(UPLOADER_CLIENT_IDS)(
    'makes %s a token of its own that only uploads, answered as its file',
    async (tool) => {
      const result = (await connect({ tool, name: 'Desk' })) as {
        token: Row
        download: { filename: string; contentType: string; content: string }
      }
      const [secret] = result.download.content.match(/flr_[\w-]{43}/) ?? []
      expect(secret).toBeDefined()
      expect(created()).toEqual({
        userId: 'owner',
        name: 'Desk',
        hash: hashApiToken(secret!),
        scopes: ['files:upload'],
        tool,
        profileId: undefined,
      })
      expect(result).not.toHaveProperty('secret')
      expect(result.token).toMatchObject({ id: 'created', tool })
      expect(result.download.content).toContain(
        'https://files.example/api/files'
      )
      // The token carries the settings, so the address names no profile.
      expect(result.download.content).not.toContain('profileId')
      expect(result.download.contentType).toBe(
        ['sharex', 'itake'].includes(tool) ? 'application/json' : 'text/plain'
      )
    }
  )

  it('names an iTake uploader after the connection', async () => {
    const result = (await connect({ tool: 'itake', name: 'Mac mini' })) as {
      download: { filename: string; content: string }
    }
    expect(JSON.parse(result.download.content).name).toBe('Flare — Mac mini')
    expect(result.download.filename).toBe('alice-example-itake.itup')
  })

  it('saves the profile and the settings the connection uploads with', async () => {
    await connect({
      profileId: 'screens',
      uploadOptions: { tagIds: ['shots'], folderId: 'captures' },
    })
    expect(created()).toMatchObject({
      profileId: 'screens',
      uploadOptions: { tagIds: ['shots'], folderId: 'captures' },
      scopes: ['files:upload'],
    })
    expect(locks()).toEqual(['account', 'integrations'])

    db.tx.uploadProfile.findFirst.mockResolvedValue(null)
    expect((await refusal(connect({ profileId: 'theirs' }))).message).toBe(
      'Choose one of your upload profiles and enable the upload scope.'
    )
  })

  it('counts against the 50 live tokens an account may hold', async () => {
    db.tx.apiToken.count.mockResolvedValue(50)
    expect((await refusal(connect())).message).toBe(
      'Delete a connection you no longer use before creating another (limit 50).'
    )
    expect(db.tx.apiToken.create).not.toHaveBeenCalled()
  })

  it('creates nothing when a switch has a value the tool does not take', async () => {
    const error = await refusal(
      connect({ tool: 'flameshot', toolOptions: { useWayland: 'yes' } })
    )
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.tx.apiToken.create).not.toHaveBeenCalled()
  })

  it.each([
    [{ action: 'connect-tool', name: 'No tool' }],
    [{ action: 'connect-tool', tool: 'greenshot', name: 'Unknown' }],
    [{ action: 'connect-tool', tool: 'sharex' }],
    // A tool's connection never takes scopes or an expiration of its own.
    [{ action: 'connect-tool', tool: 'sharex', name: 'A', scopes: ['mcp'] }],
    [
      {
        action: 'connect-tool',
        tool: 'sharex',
        name: 'A',
        expiresAt: '2027-01-01T00:00:00.000Z',
      },
    ],
  ])('refuses the malformed command %j', async (command) => {
    const error = await refusal(run(command))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.transaction).not.toHaveBeenCalled()
  })
})

describe('update-webhook', () => {
  const update = (changes: Record<string, unknown>) =>
    run({ action: 'update-webhook', id: 'hook', ...changes })

  beforeEach(() => {
    db.tx.webhook.findFirst.mockResolvedValue({ id: 'hook' })
    db.tx.webhook.update.mockImplementation(async ({ data }) => ({
      id: 'hook',
      ...data,
    }))
  })

  it('resolves a new address before it takes any lock, as a new webhook’s is', async () => {
    const result = await update({ url: 'https://hooks.example/new' })
    expect(db.resolve).toHaveBeenCalledExactlyOnceWith(
      'https://hooks.example/new'
    )
    expect(db.resolve.mock.invocationCallOrder[0]).toBeLessThan(
      db.transaction.mock.invocationCallOrder[0]
    )
    expect(db.tx.webhook.findFirst).toHaveBeenCalledWith({
      where: { id: 'hook', userId: 'owner' },
    })
    expect(db.tx.webhook.update).toHaveBeenCalledWith({
      where: { id: 'hook' },
      data: { url: 'https://hooks.example/new' },
      // Never the secret.
      select: {
        id: true,
        name: true,
        url: true,
        enabled: true,
        createdAt: true,
      },
    })
    expect(result).toEqual({
      webhook: { id: 'hook', url: 'https://hooks.example/new' },
    })
    expect(locks()).toEqual(['integrations', 'webhooks'])
  })

  it('saves nothing when the address is refused', async () => {
    db.resolve.mockRejectedValue(
      new IntegrationError('Webhook URLs must use HTTPS.')
    )
    expect(
      (await refusal(update({ url: 'http://hooks.example/new' }))).message
    ).toBe('Webhook URLs must use HTTPS.')
    expect(db.transaction).not.toHaveBeenCalled()
  })

  it('renames without resolving anything', async () => {
    await expect(update({ name: ' Renamed ' })).resolves.toEqual({
      webhook: { id: 'hook', name: 'Renamed' },
    })
    expect(db.resolve).not.toHaveBeenCalled()
  })

  it('refuses a webhook that is not the account’s, and a command that changes nothing', async () => {
    db.tx.webhook.findFirst.mockResolvedValue(null)
    expect((await refusal(update({ name: 'Mine' }))).message).toBe(
      'Webhook not found.'
    )
    const empty = await refusal(update({}))
    expect([empty.status, empty.message]).toEqual([400, INVALID])
    expect(db.tx.webhook.update).not.toHaveBeenCalled()
  })

  it.each([
    [{ action: 'update-webhook', name: 'No id' }],
    [{ action: 'update-webhook', id: 'hook', url: 'x'.repeat(2049) }],
    [{ action: 'update-webhook', id: 'hook', name: 'A', enabled: false }],
    [{ action: 'update-webhook', id: 'hook', name: 'A', secret: 'whsec_x' }],
  ])('refuses the malformed command %j', async (command) => {
    const error = await refusal(run(command))
    expect([error.status, error.message]).toEqual([400, INVALID])
    expect(db.transaction).not.toHaveBeenCalled()
  })
})

describe('rotate-webhook-secret', () => {
  it('stores a new signing secret encrypted and answers it once', async () => {
    db.tx.webhook.findFirst.mockResolvedValue({ id: 'hook' })
    db.tx.webhook.update.mockResolvedValue({ id: 'hook', name: 'Receiver' })
    const result = await run({ action: 'rotate-webhook-secret', id: 'hook' })
    expect(result).toEqual({
      webhook: { id: 'hook', name: 'Receiver' },
      secret: expect.stringMatching(/^whsec_[\w-]{43}$/),
      secretKind: 'webhook',
    })
    const { where, data, select } = db.tx.webhook.update.mock.calls[0][0]
    expect(where).toEqual({ id: 'hook' })
    expect(Object.keys(data)).toEqual(['secret'])
    expect(data.secret).not.toContain(result.secret)
    expect(decryptSecret(data.secret, WEBHOOK_SECRET_PURPOSE)).toBe(
      result.secret
    )
    expect(select).not.toHaveProperty('secret')
    expect(db.tx.webhook.findFirst).toHaveBeenCalledWith({
      where: { id: 'hook', userId: 'owner' },
    })
    // A URL that still showed the secret before this one would mislead.
    expect(forgotten()).toEqual([['owner', 'hook']])
    expect(locks()).toEqual(['integrations', 'webhooks'])
  })

  it('refuses a webhook that is not the account’s', async () => {
    db.tx.webhook.findFirst.mockResolvedValue(null)
    expect(
      (await refusal(run({ action: 'rotate-webhook-secret', id: 'theirs' })))
        .message
    ).toBe('Webhook not found.')
    expect(db.tx.webhook.update).not.toHaveBeenCalled()
    expect(forgotten()).toEqual([])
  })
})

describe('delete-webhook', () => {
  it('drops the URL that would still show its signing secret', async () => {
    db.tx.webhook.findFirst.mockResolvedValue({ id: 'hook' })
    await run({ action: 'delete-webhook', id: 'hook' })
    expect(db.tx.webhook.delete).toHaveBeenCalledExactlyOnceWith({
      where: { id: 'hook' },
    })
    expect(forgotten()).toEqual([['owner', 'hook']])
  })
})

describe('token rows on the integrations screen', () => {
  it('carry each token’s tool and its upload settings, never a secret', async () => {
    db.list.mockResolvedValue([])
    db.tokens.mockResolvedValue([
      row({ id: 'plain' }),
      row({
        id: 'tool',
        tool: 'sharex',
        uploadOptions: { visibility: 'PRIVATE', copyFormat: 'raw' },
      }),
      row({ id: 'left', uploadOptions: {} }),
      // Saved by a later version: shown as settings with nothing chosen.
      row({ id: 'unreadable', uploadOptions: { visibility: 'HIDDEN' } }),
    ])
    const { tokens } = await listIntegrations(owner)
    expect(
      tokens.map(({ id, tool, uploadOptions }) => [id, tool, uploadOptions])
    ).toEqual([
      ['plain', null, null],
      ['tool', 'sharex', { visibility: 'PRIVATE' }],
      ['left', null, {}],
      ['unreadable', null, {}],
    ])
    const { select } = db.tokens.mock.calls[0][0]
    expect(select).toMatchObject({ uploadOptions: true, tool: true })
    expect(select).not.toHaveProperty('hash')
  })
})
