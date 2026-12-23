import { beforeEach, describe, expect, it, vi } from 'vitest'

import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import { ToolError } from '@/lib/mcp/tool'
import { integrationTools } from '@/lib/mcp/tools/integrations'

import { type Caller, callTool, refused } from './tool-call'

type Body = { action: string; id?: string } & Record<string, unknown>

const mocks = vi.hoisted(() => ({
  profiles: vi.fn(),
  boundProfile: vi.fn(),
  list: vi.fn(),
  /** What the service does with one command. */
  run: vi.fn(),
  secretUrl: vi.fn(),
  /** What judges a change to how later uploads behave, as `uploadCheck` does. */
  guard: vi.fn(),
  /** The calling token as the transaction that saves finds it. */
  tokenNow: vi.fn(),
}))
vi.mock('@/lib/config', () => ({ getConfig: async () => 'the settings' }))
vi.mock('@/lib/mcp/upload-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/upload-guard')>()),
  uploadCheck: mocks.guard,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    uploadProfile: {
      findMany: mocks.profiles,
      findFirst: mocks.boundProfile,
    },
  },
}))
/** The transaction of every command. */
const tx = vi.hoisted(() => ({
  apiToken: { findUnique: (...args: unknown[]) => mocks.tokenNow(...args) },
  uploadProfile: {
    findFirst: (...args: unknown[]) => mocks.boundProfile(...args),
  },
}))
vi.mock('@/lib/integrations/service', () => ({
  listIntegrations: mocks.list,
  runIntegrationCommand: async (
    _account: unknown,
    body: Body,
    within: (transaction: typeof tx, run: () => unknown) => unknown
  ) => within(tx, async () => mocks.run(body)),
}))
vi.mock('@/lib/mcp/transfer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/transfer')>()),
  createSecretUrl: mocks.secretUrl,
}))

const SECRET = 'flr_only-behind-the-url'
const FETCH = {
  secret_url: 'https://flare.test/api/mcp/transfer/ticket',
  secret_url_expires_at: '2026-12-23T12:15:00.000Z',
}
const created = new Date('2026-12-01T10:00:00.000Z')

const token = (row: Record<string, unknown> = {}) => ({
  id: 't-laptop',
  name: 'Laptop',
  scopes: ['files:upload'],
  profileId: null,
  uploadOptions: null,
  tool: null,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: created,
  ...row,
})
const webhook = (row: Record<string, unknown> = {}) => ({
  id: 'w-chat',
  name: 'Chat',
  url: 'https://hooks.example.com/services/path-secret?key=query-secret',
  enabled: true,
  createdAt: created,
  ...row,
})
const delivery = (id: string, row: Record<string, unknown> = {}) => ({
  id,
  webhookId: 'w-chat',
  status: 'failed',
  lastError: `Error of ${id}.`,
  ...row,
})
const agent = (row: Record<string, unknown> = {}) => ({
  id: 'a-claude',
  clientName: 'Claude',
  scopes: ['files:read'],
  createdAt: created,
  lastUsedAt: null,
  ...row,
})

/** What the account has; each test changes what it is about. */
const has = (lists: Record<string, unknown[]>) =>
  mocks.list.mockResolvedValue({
    tokens: [token()],
    webhooks: [webhook()],
    deliveries: [],
    profiles: [{ id: 'p-work', name: 'Work' }],
    connections: [agent()],
    ...lists,
  })

/** The commands that reached the service. */
const commands = () => mocks.run.mock.calls.map(([body]) => body as Body)

const uploader: Caller = {
  scopes: ['integrations:write', 'files:upload'],
}
const save = (args: Record<string, unknown>, caller: Caller = uploader) =>
  callTool(integrationTools, 'save_api_token', args, caller)
/** Who may also be told about uploads, which a webhook does. */
const reader: Caller = {
  scopes: ['integrations:write', 'files:read'],
  permissions: ['webhooks.manage', 'files.read'],
}
const saveWebhook = (args: Record<string, unknown>, caller: Caller = reader) =>
  callTool(integrationTools, 'save_webhook', args, caller)
const remove = (args: Record<string, unknown>, caller?: Caller) =>
  callTool(integrationTools, 'delete_integration', args, caller)
const list = (caller?: Caller) =>
  callTool(integrationTools, 'list_integrations', {}, caller)

beforeEach(() => {
  vi.resetAllMocks()
  has({})
  mocks.profiles.mockResolvedValue([
    { id: 'p-work', name: 'Work' },
    { id: 'p-home', name: 'Home' },
  ])
  mocks.boundProfile.mockResolvedValue({ name: 'Screenshots' })
  mocks.guard.mockReturnValue(async () => {})
  mocks.secretUrl.mockResolvedValue({
    url: FETCH.secret_url,
    expires_at: FETCH.secret_url_expires_at,
  })
  mocks.run.mockImplementation((body: Body) => {
    // What a command leaves out stays as it is.
    const {
      action,
      id: _id,
      ...changes
    } = Object.fromEntries(
      Object.entries(body).filter(([, value]) => value !== undefined)
    )
    const saved = token({
      ...changes,
      ...(typeof changes.expiresAt === 'string' && {
        expiresAt: new Date(changes.expiresAt),
      }),
    })
    switch (action) {
      case 'create-token':
      case 'rotate-token':
        return { token: saved, secret: SECRET, secretKind: 'token' }
      case 'update-token':
        return { token: saved }
      case 'connect-tool':
        return {
          token: saved,
          download: {
            content: `TOKEN='${SECRET}'`,
            contentType: 'text/x-shellscript',
            filename: 'flare-upload.sh',
          },
        }
      case 'create-webhook':
        return {
          webhook: webhook({ id: 'w-new', name: body.name, url: body.url }),
          secret: SECRET,
          secretKind: 'webhook',
        }
      case 'update-webhook':
        return { webhook: webhook(changes) }
      case 'rotate-webhook-secret':
        return { webhook: webhook(), secret: SECRET, secretKind: 'webhook' }
      default:
        return { ok: true }
    }
  })
})

describe('what a token made by an agent may do', () => {
  it('uploads and nothing else unless the call says more', async () => {
    const { structured } = await save({ name: 'Server backups' })
    expect(commands()).toEqual([
      expect.objectContaining({
        action: 'create-token',
        name: 'Server backups',
        scopes: ['files:upload'],
      }),
    ])
    expect(structured).toMatchObject({
      created: true,
      token: { scopes: ['files:upload'] },
      ...FETCH,
      secret_file: 'flare-token.txt',
    })
  })

  it('takes only permissions the HTTP API has a use for, never agent access', async () => {
    const everything: Caller = {
      scopes: [
        'integrations:write',
        'files:upload',
        'files:read',
        'files:content',
        'files:delete',
        'urls:read',
        'urls:write',
        'account:write',
        'admin:users',
        'mcp',
      ],
    }
    await save(
      {
        name: 'All of them',
        scopes: ['files:upload', 'files:read', 'urls:read', 'urls:write'],
      },
      everything
    )
    for (const scope of [
      'mcp',
      'files:content',
      'files:organize',
      'files:share',
      'files:delete',
      'account:write',
      'integrations:write',
      'invites:write',
      'admin:read',
      'admin:users',
      'admin:content',
      'admin:settings',
    ])
      await expect(
        save({ name: 'Too much', scopes: [scope] }, everything),
        scope
      ).rejects.toThrow()
    expect(commands()).toHaveLength(1)
  })

  it('never holds a permission the connection lacks, and says which', async () => {
    const message = await refused(
      save({ name: 'Reader', scopes: ['files:upload', 'files:read'] }),
      'denied'
    )
    expect(message).toContain('"Read files" (files:read)')
    expect(message).not.toContain('files:upload')
    // The permission a token gets when the call names none counts too.
    expect(
      await refused(
        save({ name: 'Uploader' }, { scopes: ['integrations:write'] }),
        'denied'
      )
    ).toContain('files:upload')
    await refused(
      save(
        { name: 'ShareX', tool: 'sharex' },
        { scopes: ['integrations:write'] }
      ),
      'denied'
    )
    await refused(save({ token: 'Laptop', scopes: ['urls:write'] }), 'denied')
    expect(commands()).toEqual([])
  })

  it.each([
    ['a new secret', { new_secret: true }],
    ['a new name', { name: 'Renamed' }],
    ['a profile', { profile: 'Work' }],
    ['an end', { expires_at: '2030-01-01T00:00:00Z' }],
    ['fewer permissions', { scopes: ['files:upload'] }],
  ])(
    'cannot reach a token with more than the connection holds for %s',
    async (_what, change) => {
      for (const scopes of [
        ['files:upload', 'files:read'],
        // One for agents, whose other permission the connection has.
        ['files:upload', 'mcp'],
      ]) {
        has({ tokens: [token({ scopes })] })
        await refused(save({ token: 'Laptop', ...change }), 'denied')
      }
      expect(commands()).toEqual([])
      expect(mocks.secretUrl).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['a new secret', { new_secret: true }],
    ['a new name', { name: 'Renamed' }],
  ])(
    'cannot reach a token its owner gave more just before %s is saved',
    async (_what, change) => {
      mocks.run.mockReturnValue({
        token: token({ scopes: ['files:upload', 'files:read'] }),
        secret: SECRET,
        secretKind: 'token',
      })
      expect(
        await refused(save({ token: 'Laptop', ...change }), 'denied')
      ).toContain('files:read')
      expect(mocks.secretUrl).not.toHaveBeenCalled()
    }
  )

  it.each([
    [
      'bound to a profile',
      { profileId: 'p-shots', uploadOptions: null },
      /"Screenshots"/,
    ],
    [
      'with upload settings of its own',
      { profileId: null, uploadOptions: { visibility: 'PRIVATE' } },
      /upload settings are fixed/,
    ],
  ])(
    'is not made by a token %s, whose uploads would escape its settings',
    async (_what, settings, why) => {
      const fixed: Caller = {
        ...uploader,
        signedIn: {
          apiToken: { id: 't-agent', scopes: ['mcp'], ...settings },
        },
      }
      expect(await refused(save({ name: 'Free' }, fixed), 'denied')).toMatch(
        why
      )
      await refused(save({ token: 'Laptop', profile: 'none' }, fixed), 'denied')
      expect(commands()).toEqual([])
    }
  )

  it.each([
    ['bound to a profile', { profileId: 'p-shots', uploadOptions: null }],
    [
      'given upload settings of its own',
      { profileId: null, uploadOptions: { visibility: 'PRIVATE' } },
    ],
  ])(
    'is not made by a token that was %s while the call waited',
    async (_what, settings) => {
      const free: Caller = {
        ...uploader,
        signedIn: {
          apiToken: { id: 't-agent', scopes: ['mcp'], profileId: null },
        },
      }
      mocks.tokenNow.mockResolvedValue(settings)
      for (const change of [
        { name: 'Free' },
        { name: 'Free', tool: 'bash' },
        { token: 'Laptop', profile: 'none' },
        { token: 'Laptop', new_secret: true },
      ])
        expect(await refused(save(change, free), 'denied')).toContain(
          'it cannot create or change API tokens'
        )
      expect(mocks.tokenNow).toHaveBeenCalledWith({
        where: { id: 't-agent' },
        select: { profileId: true, uploadOptions: true },
      })
      expect(commands()).toEqual([])
      expect(mocks.secretUrl).not.toHaveBeenCalled()

      // One that still chooses its own goes on.
      mocks.tokenNow.mockResolvedValue({ profileId: null, uploadOptions: null })
      await save({ name: 'Free' }, free)
      expect(commands()).toHaveLength(1)
    }
  )
})

describe('save_api_token', () => {
  it('binds a profile by name, and tells no profile and no end from nothing said', async () => {
    await save({ name: 'Camera', profile: 'home' })
    expect(commands().at(-1)).toMatchObject({ profileId: 'p-home' })

    const { structured } = await save({ token: 'laptop', profile: 'Work' })
    expect(commands().at(-1)).toMatchObject({
      action: 'update-token',
      id: 't-laptop',
      profileId: 'p-work',
    })
    expect(structured).toMatchObject({
      created: false,
      token: { profile: 'Work' },
    })

    await save({ token: 'Laptop', profile: 'None' })
    expect(commands().at(-1)).toMatchObject({ profileId: null })
    await save({ token: 'Laptop', expires_at: null })
    expect(commands().at(-1)).toMatchObject({ expiresAt: null })
    // Left out, both stay as they are.
    await save({ token: 'Laptop', name: 'Old laptop' })
    expect(commands().at(-1)!.profileId).toBeUndefined()
    expect(commands().at(-1)!.expiresAt).toBeUndefined()
  })

  it('refuses a profile the account does not have before it saves anything', async () => {
    expect(await refused(save({ name: 'Camera', profile: 'Wrok' }))).toContain(
      'No upload profile matches "Wrok"'
    )
    expect(commands()).toEqual([])
  })

  it('reads an end in any time zone', async () => {
    await save({ name: 'Trip', expires_at: '2027-01-02T01:30:00+02:00' })
    expect(commands()[0]).toMatchObject({
      expiresAt: '2027-01-01T23:30:00.000Z',
    })
  })

  it("makes a tool's own file, and hands that out in place of a bare token", async () => {
    const { structured, sent } = await save({
      name: 'Arch',
      tool: 'flameshot',
      tool_options: { useWayland: true },
      profile: 'Work',
    })
    expect(commands()).toEqual([
      {
        action: 'connect-tool',
        tool: 'flameshot',
        toolOptions: { useWayland: true },
        name: 'Arch',
        profileId: 'p-work',
      },
    ])
    expect(structured).toMatchObject({
      token: { tool: 'flameshot' },
      ...FETCH,
      secret_file: 'flare-upload.sh',
    })
    expect(sent).not.toContain(SECRET)
  })

  it('refuses what a tool file cannot have', async () => {
    await refused(
      save({ name: 'Arch', tool: 'bash', scopes: ['files:upload'] })
    )
    await refused(
      save({ name: 'Arch', tool: 'bash', expires_at: '2030-01-01T00:00:00Z' })
    )
    // The file of a token that exists is made again with a new secret.
    expect(await refused(save({ token: 'Laptop', tool: 'bash' }))).toContain(
      'new_secret'
    )
    expect(commands()).toEqual([])
  })

  it('makes a lost tool file again with the options given', async () => {
    has({ tokens: [token({ tool: 'flameshot' })] })
    await save({
      token: 'Laptop',
      new_secret: true,
      tool_options: { useWayland: true },
    })
    expect(commands()).toEqual([
      {
        action: 'rotate-token',
        id: 't-laptop',
        toolOptions: { useWayland: true },
      },
    ])
  })

  it('refuses tool options that would reach no file, rather than drop them', async () => {
    const tool_options = { useWayland: true }
    expect(await refused(save({ name: 'New', tool_options }))).toContain(
      '`tool`'
    )
    expect(
      await refused(save({ token: 'Laptop', new_secret: true, tool_options }))
    ).toContain('This token was not made for a tool.')
    has({ tokens: [token({ tool: 'flameshot' })] })
    const message = await refused(
      save({ token: 'Laptop', name: 'Renamed', tool_options })
    )
    expect(message).toContain('`new_secret: true`')
    expect(message).not.toContain('not made for a tool')
    expect(commands()).toEqual([])
  })

  it('judges another profile by what it does to the uploads of the token, before it saves', async () => {
    const judged: unknown[] = []
    mocks.guard.mockImplementation(
      (_context, _effects, _config, change, tokenId) =>
        async (within: unknown) => {
          const { token: after } = change({
            token: { name: 'Laptop', profileId: 'p-home', options: {} },
          })
          judged.push([within, tokenId, after.profileId])
          throw new ToolError(
            'Uploads with the token "Laptop" would be public.',
            'denied'
          )
        }
    )
    for (const profile of ['Work', 'none'])
      expect(
        await refused(save({ token: 'Laptop', profile }), 'denied')
      ).toContain('would be public')
    expect(judged).toEqual([
      [tx, 't-laptop', 'p-work'],
      [tx, 't-laptop', null],
    ])
    expect(commands()).toEqual([])
    // Nothing else about a token changes what its uploads become, and a new
    // one uploads as everything with its profile already does.
    await save({ token: 'Laptop', name: 'Renamed' })
    await save({ token: 'Laptop', new_secret: true })
    await save({ name: 'Camera', profile: 'Work' })
    expect(judged).toHaveLength(2)
    expect(commands()).toHaveLength(3)
  })

  it('refuses a call that would do nothing or two things', async () => {
    expect(await refused(save({ scopes: ['files:upload'] }))).toContain(
      '`name`'
    )
    expect(await refused(save({ name: '   ' }))).toContain('`name`')
    await refused(save({ name: 'New', new_secret: true }))
    expect(await refused(save({ token: 'Laptop' }))).toContain(
      'Nothing to change'
    )
    await refused(save({ token: 'Laptop', new_secret: false }))
    await refused(save({ token: 'Laptop', new_secret: true, name: 'Two' }))
    await refused(save({ token: 'Laptop', new_secret: true, expires_at: null }))
    expect(commands()).toEqual([])
  })

  it('finds a token by ID or by a name only one live token has', async () => {
    has({
      tokens: [
        token({ id: 't-1', name: 'Phone' }),
        token({ id: 't-2', name: 'phone' }),
        token({ id: 't-3', name: 'Tablet', revokedAt: created }),
        token({ id: 't-4', name: 'Tablet' }),
        token({ id: 't-5', name: 'Gone', revokedAt: created }),
      ],
    })
    expect(await refused(save({ token: 'PHONE', new_secret: true }))).toContain(
      'Several'
    )
    expect(await refused(save({ token: 'Gone', name: 'Back' }))).toContain(
      'No API token matches "Gone"'
    )
    await save({ token: 't-2', new_secret: true })
    await save({ token: ' tablet ', new_secret: true })
    expect(commands().map(({ id }) => id)).toEqual(['t-2', 't-4'])
  })
})

describe('a new secret', () => {
  it.each([
    ['of a token', () => save({ name: 'New' })],
    ["of a tool's file", () => save({ name: 'New', tool: 'bash' })],
    [
      'that replaces the one of a token',
      () => save({ token: 'Laptop', new_secret: true }),
    ],
    [
      'of a webhook',
      () => saveWebhook({ name: 'New', url: 'https://a.example' }),
    ],
    [
      'that replaces the one of a webhook',
      () => saveWebhook({ webhook: 'Chat', new_secret: true }),
    ],
  ])(
    '%s is only behind the URL, not in the answer or the audit event',
    async (_what, make) => {
      const { sent, audit, structured } = await make()
      const [within, , , , secret, of] = mocks.secretUrl.mock.calls[0]
      expect(within).toBe(tx)
      expect(secret.content).toContain(SECRET)
      // What it belongs to, so the URL goes when that gets another or ends.
      expect(of).toMatch(/^[tw]-/)
      expect(structured).toMatchObject({
        [of.startsWith('t-') ? 'token' : 'webhook']: { id: of },
        ...FETCH,
        secret_file: secret.filename,
      })
      expect(sent).not.toContain(SECRET)
      expect(JSON.stringify(audit)).not.toContain(SECRET)
    }
  )

  it('is not made when the access of the connection ended while the call waited', async () => {
    const recheck = async () => {
      throw new ToolError('This connection was disconnected.', 'denied')
    }
    await refused(save({ name: 'Late' }, { ...uploader, recheck }), 'denied')
    await refused(
      saveWebhook(
        { name: 'Late', url: 'https://a.example' },
        { ...reader, recheck }
      ),
      'denied'
    )
    await refused(remove({ token: 'Laptop' }, { recheck }), 'denied')
    expect(commands()).toEqual([])
    expect(mocks.secretUrl).not.toHaveBeenCalled()
  })

  it('is not made for a permission the connection lost while the call waited', async () => {
    const recheck = async (_tx: unknown, giving: readonly string[] = []) => {
      if (giving.includes('files:upload'))
        throw new ToolError('This connection lost the access.', 'denied')
    }
    for (const change of [
      { name: 'Late' },
      { name: 'Late', tool: 'bash' },
      { token: 'Laptop', new_secret: true },
    ])
      await refused(save(change, { ...uploader, recheck }), 'denied')
    expect(mocks.secretUrl).not.toHaveBeenCalled()
  })

  it('is not offered from an address a shell would read as a command', async () => {
    const origin = 'https://flare.test/$(id)'
    await refused(save({ name: 'New' }, { ...uploader, origin }))
    await refused(
      saveWebhook(
        { name: 'New', url: 'https://a.example' },
        { ...reader, origin }
      )
    )
    expect(commands()).toEqual([])
  })
})

describe('save_webhook', () => {
  it('creates one that is paused from the start when asked to', async () => {
    const { structured, audit } = await saveWebhook({
      name: 'Builds',
      url: 'https://ci.example.com/hook/path-secret',
      enabled: false,
    })
    expect(commands()).toEqual([
      {
        action: 'create-webhook',
        name: 'Builds',
        url: 'https://ci.example.com/hook/path-secret',
      },
      { action: 'toggle-webhook', id: 'w-new', enabled: false },
    ])
    expect(structured).toMatchObject({
      created: true,
      webhook: { id: 'w-new', host: 'ci.example.com', enabled: false },
      ...FETCH,
    })
    expect(audit).toMatchObject({
      targetType: 'webhook',
      targetId: 'w-new',
      targetName: 'Builds',
    })
  })

  it.each<[string, Caller, string]>([
    [
      'the scope',
      { ...reader, scopes: ['integrations:write'] },
      '"Read files" (files:read)',
    ],
    ['the role', { ...reader, permissions: ['webhooks.manage'] }, 'files.read'],
  ])(
    'needs %s that reads files to have uploads reported somewhere',
    async (_what, caller, missing) => {
      for (const change of [
        { name: 'New', url: 'https://a.example' },
        { webhook: 'Chat', url: 'https://a.example' },
        { webhook: 'Chat', name: 'Renamed', url: 'https://a.example' },
        { webhook: 'Chat', enabled: true },
      ])
        expect(await refused(saveWebhook(change, caller), 'denied')).toContain(
          missing
        )
      expect(commands()).toEqual([])
      // Whatever leaves the reports where the owner sent them needs neither.
      for (const change of [
        { webhook: 'Chat', name: 'Renamed' },
        { webhook: 'Chat', enabled: false },
        { webhook: 'Chat', new_secret: true },
        { webhook: 'Chat', test: true },
      ])
        await saveWebhook(change, caller)
      expect(commands().map(({ action }) => action)).toEqual([
        'update-webhook',
        'toggle-webhook',
        'rotate-webhook-secret',
        'test-webhook',
      ])
    }
  )

  it('keeps what it saved, and its secret, when a later step is refused', async () => {
    const answer = mocks.run.getMockImplementation()!
    mocks.run.mockImplementation((body: Body) => {
      if (body.action === 'test-webhook')
        throw new HttpError(400, 'Webhook test limit reached.')
      if (body.action === 'toggle-webhook')
        throw new ToolError('This connection was disconnected.', 'denied')
      return answer(body)
    })
    const { structured, audit } = await saveWebhook({
      name: 'Builds',
      url: 'https://ci.example.com/hook',
      enabled: false,
      test: true,
    })
    expect(structured).toMatchObject({
      created: true,
      webhook: { enabled: true },
      ...FETCH,
      test_sent: false,
      note: 'This connection was disconnected. Webhook test limit reached.',
    })
    // The log shows that a part was denied, though the call is answered.
    expect(audit.outcome).toBe('denied')
  })

  it('does not call it a denial when a later step only failed', async () => {
    const answer = mocks.run.getMockImplementation()!
    mocks.run.mockImplementation((body: Body) => {
      if (body.action === 'test-webhook')
        throw new HttpError(400, 'Webhook test limit reached.')
      return answer(body)
    })
    const { structured, audit } = await saveWebhook({
      webhook: 'Chat',
      name: 'Renamed',
      test: true,
    })
    expect(structured.note).toBe('Webhook test limit reached.')
    expect(audit.outcome).toBeUndefined()
  })

  it('still answers with the secret when Flare itself fails at a later step', async () => {
    const logged = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    const answer = mocks.run.getMockImplementation()!
    const lost = new Error('Connection to 10.0.0.5 was lost')
    mocks.run.mockImplementation((body: Body) => {
      if (body.action === 'toggle-webhook') throw lost
      return answer(body)
    })
    const { structured, sent } = await saveWebhook({
      name: 'Builds',
      url: 'https://ci.example.com/hook',
      enabled: false,
    })
    expect(structured).toMatchObject({
      created: true,
      webhook: { enabled: true },
      ...FETCH,
      note: expect.stringContaining('Call list_integrations'),
    })
    expect(sent).not.toContain('10.0.0.5')
    expect(logged).toHaveBeenCalledExactlyOnceWith(expect.any(String), lost)
    logged.mockRestore()
  })

  it.each([
    ['a refusal', new HttpError(400, 'Webhook queue is full.')],
    ['a denial', new HttpError(403, 'You do not have permission.')],
    [
      'an ended connection',
      new ToolError('This connection was disconnected.', 'denied'),
    ],
    [
      'a fault of the server',
      new HttpError(503, 'The database is not available.'),
    ],
  ])(
    'fails with %s as it is when nothing it was asked for was done',
    async (_what, error) => {
      const logged = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
      mocks.run.mockImplementation(() => {
        throw error
      })
      await expect(saveWebhook({ webhook: 'Chat', test: true })).rejects.toBe(
        error
      )
      logged.mockRestore()
    }
  )

  it('sends again only the failed deliveries of that webhook, and counts those taken', async () => {
    has({
      deliveries: [
        delivery('d-1'),
        delivery('d-2', { status: 'delivered' }),
        delivery('d-3', { webhookId: 'w-other' }),
        delivery('d-4'),
        delivery('d-5'),
      ],
    })
    const answer = mocks.run.getMockImplementation()!
    mocks.run.mockImplementation((body: Body) => {
      if (body.id !== 'd-1')
        throw new HttpError(400, 'Wait one minute before retrying.')
      return answer(body)
    })
    const { structured } = await saveWebhook({
      webhook: 'Chat',
      retry_failed: true,
    })
    expect(commands().map(({ id }) => id)).toEqual(['d-1', 'd-4', 'd-5'])
    expect(structured).toMatchObject({
      retried: 1,
      // Said once, however many deliveries it was said about.
      note: 'Wait one minute before retrying.',
    })
  })

  it('leaves a webhook alone that already is what the call asks for', async () => {
    const { structured } = await saveWebhook({ webhook: 'Chat', enabled: true })
    expect(commands()).toEqual([])
    expect(structured).toMatchObject({
      created: false,
      webhook: { enabled: true },
    })
  })

  it('refuses a new one without a name or address, and a change with nothing in it', async () => {
    await refused(saveWebhook({ url: 'https://a.example' }))
    await refused(saveWebhook({ name: 'Builds' }))
    await refused(saveWebhook({ enabled: true }))
    await refused(saveWebhook({ webhook: 'Chat' }))
    await refused(saveWebhook({ webhook: 'Mail', enabled: false }))
    expect(commands()).toEqual([])
  })
})

describe('delete_integration', () => {
  it('deletes the one thing the call names', async () => {
    const answers = [
      await remove({ token: 'laptop' }),
      await remove({ webhook: 'w-chat' }),
      await remove({ agent: 'Claude' }),
    ]
    expect(commands()).toEqual([
      { action: 'delete-token', id: 't-laptop' },
      { action: 'delete-webhook', id: 'w-chat' },
      { action: 'disconnect-agent', id: 'a-claude' },
    ])
    expect(answers.map(({ structured }) => structured)).toEqual([
      { deleted: 'token', id: 't-laptop', name: 'Laptop' },
      { deleted: 'webhook', id: 'w-chat', name: 'Chat' },
      { deleted: 'agent', id: 'a-claude', name: 'Claude' },
    ])
    expect(answers.map(({ audit }) => audit.targetType)).toEqual([
      'token',
      'webhook',
      'agent_connection',
    ])
  })

  it('refuses none and more than one', async () => {
    await refused(remove({}))
    await refused(remove({ token: 'Laptop', webhook: 'Chat' }))
    expect(commands()).toEqual([])
  })

  it('needs the permission for what it deletes, not just one of the two', async () => {
    const webhooksOnly: Caller = { permissions: ['webhooks.manage'] }
    const tokensOnly: Caller = { permissions: ['tokens.manage'] }
    for (const [args, caller, missing] of [
      [{ token: 'Laptop' }, webhooksOnly, 'tokens.manage'],
      [{ agent: 'Claude' }, webhooksOnly, 'tokens.manage'],
      [{ webhook: 'Chat' }, tokensOnly, 'webhooks.manage'],
    ] as const)
      expect(await refused(remove(args, caller), 'denied')).toContain(missing)
    expect(commands()).toEqual([])
  })

  it('never ends the connection it is called with', async () => {
    await refused(
      remove(
        { token: 't-laptop' },
        {
          signedIn: {
            apiToken: { id: 't-laptop', scopes: ['mcp'], profileId: null },
          },
        }
      ),
      'denied'
    )
    await refused(
      remove(
        { agent: 'Claude' },
        { signedIn: { agentConnection: { id: 'a-claude', scopes: [] } } }
      ),
      'denied'
    )
    expect(commands()).toEqual([])
  })
})

describe('list_integrations', () => {
  it('shows where a webhook sends without the address, which can hold a secret', async () => {
    has({
      deliveries: [
        delivery('d-2'),
        delivery('d-1'),
        delivery('d-0', { webhookId: 'w-other', lastError: 'Not this one.' }),
      ],
    })
    const { structured, sent } = await list()
    expect(structured.webhooks).toEqual([
      {
        id: 'w-chat',
        name: 'Chat',
        host: 'hooks.example.com',
        enabled: true,
        created_at: created.toISOString(),
        failed_deliveries: 2,
        last_error: 'Error of d-2.',
      },
    ])
    expect(sent).not.toMatch(/path-secret|query-secret/)
  })

  it('leaves out the lists the role does not manage, rather than show them empty', async () => {
    // The service answers an empty list there, which would read as "none".
    has({ tokens: [], profiles: [] })
    mocks.list.mockResolvedValueOnce({
      tokens: [],
      webhooks: [webhook()],
      deliveries: [],
      profiles: [],
    })
    expect(
      Object.keys((await list({ permissions: ['webhooks.manage'] })).structured)
    ).toEqual(['webhooks'])
    has({ webhooks: [] })
    expect(
      Object.keys((await list({ permissions: ['tokens.manage'] })).structured)
    ).toEqual(['tokens', 'agents'])
  })

  it('says which connection is calling, what has ended and what a token uploads with', async () => {
    has({
      tokens: [
        token({ id: 't-agent', name: 'Agent', scopes: ['files:read', 'mcp'] }),
        token({ id: 't-old', name: 'Old', expiresAt: created }),
        token({ id: 't-off', name: 'Off', revokedAt: created }),
        token({ id: 't-work', name: 'Shots', profileId: 'p-work' }),
        token({ id: 't-own', name: 'Own', uploadOptions: {} }),
      ],
    })
    const { structured } = await list({
      signedIn: { apiToken: { id: 't-agent', scopes: [], profileId: null } },
    })
    const said = (structured.tokens as Record<string, unknown>[]).map(
      ({ name, this_connection, ended, profile, own_upload_settings }) => [
        name,
        { this_connection, ended, profile, own_upload_settings },
      ]
    )
    expect(Object.fromEntries(said)).toEqual({
      Agent: { this_connection: true },
      Old: { ended: true },
      Off: { ended: true },
      Shots: { profile: 'Work' },
      Own: { own_upload_settings: true },
    })
  })
})
