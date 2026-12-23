import type { Prisma } from '@prisma/client'
import { Readable } from 'node:stream'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { UPLOADER_CLIENT_IDS } from '@/lib/uploads/uploader-clients/catalog'

import { contextFor, refused } from './tool-call'

vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: async () => null,
}))
const stored = vi.hoisted(() => ({ bytes: Buffer.alloc(0) }))
vi.mock('@/lib/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/storage')>()),
  getStorageProvider: async () => ({
    kind: 'local',
    target: { provider: 'local' },
    getFileStream: async () => Readable.from([stored.bytes]),
  }),
}))
// A missing model would be downloaded.
vi.mock('@/lib/search/visual/model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/search/visual/model')>()),
  modelState: async () => ({ status: 'ready' }),
}))
vi.mock('@/lib/ocr/model', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ocr/model')>()),
  ocrModelState: async () => ({ status: 'ready' }),
}))

const databaseUrl = process.env.FLARE_MCP_TOOLS_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

const ORIGIN = 'https://files.example.com'
const AGENT = 'flr_tools-suite-agent-token-0123456789abcdefghijklm'
const LAPTOP = 'flr_tools-suite-laptop-token-0123456789abcdefghijkl'
const ADMIN = 'flr_tools-suite-admin-token-0123456789abcdefghijklm'

suite.sequential("the agent's tools against disposable PostgreSQL", () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let audit: typeof import('@/lib/audit')
  let config: typeof import('@/lib/config')
  let locks: typeof import('@/lib/database/locks')
  let tokens: typeof import('@/lib/integrations/tokens')
  let permissions: typeof import('@/lib/permissions/catalog')
  let route: typeof import('@/app/api/mcp/route')
  let transfer: typeof import('@/app/api/mcp/transfer/[ticket]/route')
  const events: Prisma.AuditEventCreateManyInput[] = []

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/flare_mcp_tools_test'
    )
      throw new Error('Use the disposable local flare_mcp_tools_test database')
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv('NEXTAUTH_URL', ORIGIN)
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'tools-suite-session-secret-of-at-least-32-characters'
    )
    prisma = (await import('@/lib/database/prisma')).prisma
    audit = await import('@/lib/audit')
    config = await import('@/lib/config')
    locks = await import('@/lib/database/locks')
    tokens = await import('@/lib/integrations/tokens')
    permissions = await import('@/lib/permissions/catalog')
    route = await import('@/app/api/mcp/route')
    transfer = await import('@/app/api/mcp/transfer/[ticket]/route')
    audit.configureAuditWriter(async (event) => {
      events.push(event)
    })
  })

  beforeEach(async () => {
    await audit.auditSettled()
    // Users take their tokens, webhooks, files, folders and tags with them.
    await prisma.user.deleteMany()
    await prisma.oAuthClient.deleteMany()
    await prisma.role.deleteMany()
    await prisma.config.deleteMany()
    await configure({})
    await prisma.role.create({
      data: {
        name: 'Everyone',
        position: 0,
        systemKey: 'everyone',
        permissions: [...permissions.DEFAULT_PERMISSIONS],
      },
    })
    for (const id of ['alex', 'sam'])
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: `legacy-${id}` },
      })
    await prisma.apiToken.createMany({
      data: [
        {
          id: 'token-agent',
          userId: 'alex',
          name: 'Agent',
          hash: tokens.hashApiToken(AGENT),
          scopes: [
            'mcp',
            'files:read',
            'files:content',
            'files:upload',
            'files:organize',
            'integrations:write',
          ],
        },
        {
          id: 'token-laptop',
          userId: 'alex',
          name: 'Laptop',
          hash: tokens.hashApiToken(LAPTOP),
          scopes: ['files:upload'],
        },
      ],
    })
    events.length = 0
  })

  afterEach(() => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', '')
  })

  afterAll(async () => {
    await audit?.auditSettled()
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  /** Saves the instance settings, with the MCP server on. */
  async function configure(
    general: Record<string, unknown>,
    settings: Record<string, unknown> = {}
  ) {
    const value = structuredClone(config.DEFAULT_CONFIG)
    Object.assign(value.settings, settings)
    Object.assign(value.settings.general, general)
    value.settings.general.mcp.enabled = true
    const saved = { value: value as unknown as Prisma.InputJsonValue }
    await prisma.config.upsert({
      where: { key: 'flare_config' },
      create: { key: 'flare_config', ...saved },
      update: saved,
    })
  }

  type Answer = Record<string, never>
  /** One tool call through the real route. `sent` is all the agent gets. */
  async function call(
    name: string,
    args: Record<string, unknown>,
    token: string
  ) {
    const response = await route.POST(
      new Request(`${ORIGIN}/api/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': '2026-07-28',
          'mcp-method': 'tools/call',
          'mcp-name': name,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name,
            arguments: args,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': '2026-07-28',
              'io.modelcontextprotocol/clientInfo': {
                name: 'test',
                version: '1',
              },
              'io.modelcontextprotocol/clientCapabilities': {},
            },
          },
        }),
      })
    )
    const sent = await response.text()
    expect(response.status, sent).toBe(200)
    const { result } = JSON.parse(sent) as {
      result: {
        isError?: boolean
        content: { text: string }[]
        structuredContent?: Answer
      }
    }
    return { ...result, sent }
  }
  async function answered(
    name: string,
    args: Record<string, unknown>,
    token = AGENT
  ) {
    const result = await call(name, args, token)
    expect(result.isError, result.content[0].text).toBeFalsy()
    return { answer: result.structuredContent!, sent: result.sent }
  }
  async function refusal(
    name: string,
    args: Record<string, unknown>,
    token = AGENT
  ) {
    const result = await call(name, args, token)
    expect(result.isError, result.content[0].text).toBe(true)
    return result.content[0].text
  }

  /** What a transfer URL of this instance answers. */
  const fetchUrl = (url: string) =>
    transfer.GET(new Request(url), {
      params: Promise.resolve({ ticket: url.slice(url.lastIndexOf('/') + 1) }),
    })

  /**
   * Runs `change` in a transaction of its own, starts the work, and commits
   * once the work is waiting for it. `then` is part of that transaction too,
   * run while the work waits.
   */
  async function whileWaiting<T>(
    change: (tx: Prisma.TransactionClient) => Promise<unknown>,
    work: () => Promise<T>,
    then?: (tx: Prisma.TransactionClient) => Promise<unknown>
  ): Promise<T> {
    let started!: () => void
    const changed = new Promise<void>((resolve) => (started = resolve))
    let commit!: () => void
    const go = new Promise<void>((resolve) => (commit = resolve))
    const holding = prisma.$transaction(
      async (tx) => {
        await change(tx)
        started()
        await go
        await then?.(tx)
      },
      { timeout: 20_000 }
    )
    await Promise.race([changed, holding])
    const working = work()
    for (let attempt = 0; ; attempt++) {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS "waiting" FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
      `
      if (waiting) break
      if (attempt > 500) throw new Error('Nothing came to wait for a lock')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    commit()
    await holding
    return working
  }

  const everyoneWithout = (permission: string) => ({
    where: { systemKey: 'everyone' },
    data: {
      permissions: permissions.DEFAULT_PERMISSIONS.filter(
        (held) => held !== permission
      ),
    },
  })

  describe('API tokens and webhooks', () => {
    /** Every row a call about them could write. */
    const rows = async () => ({
      tokens: await prisma.apiToken.findMany({
        orderBy: { id: 'asc' },
        omit: { lastUsedAt: true },
      }),
      webhooks: await prisma.webhook.findMany({ orderBy: { id: 'asc' } }),
      agents: await prisma.agentConnection.findMany({ orderBy: { id: 'asc' } }),
      transfers: await prisma.agentTransfer.findMany({
        orderBy: { id: 'asc' },
      }),
    })
    /** The account a token signs in to the HTTP API as, to upload. */
    async function signsIn(secret: string) {
      const { getAuthenticatedUser } = await import('@/lib/auth/api-auth')
      return getAuthenticatedUser(
        new Request(`${ORIGIN}/api/files`, {
          method: 'POST',
          headers: { authorization: `Bearer ${secret}` },
        })
      )
    }
    const secretIn = (text: string) =>
      /flr_[A-Za-z0-9_-]{20,}/.exec(text)?.[0] ?? ''

    it('hands a new token out once, and never to the conversation or the audit log', async () => {
      const { answer, sent } = await answered('save_api_token', {
        name: 'Backups',
      })
      const { secret_url: url, token } = answer as unknown as {
        secret_url: string
        token: { id: string }
      }
      await audit.auditSettled()
      const kept = JSON.stringify([events, await rows()])
      const response = await fetchUrl(url)
      expect(response.headers.get('cache-control')).toContain('no-store')
      const secret = (await response.text()).trim()
      expect(await signsIn(secret)).toMatchObject({
        id: 'alex',
        apiToken: { id: token.id, scopes: ['files:upload'], profileId: null },
      })
      expect(sent).not.toContain(secret)
      expect(kept).not.toContain(secret)
      expect((await fetchUrl(url)).status).toBe(404)
    })

    it.each(UPLOADER_CLIENT_IDS)(
      'makes a working file for %s, and another when it is lost',
      async (tool) => {
        const made = await answered('save_api_token', { name: 'Shots', tool })
        const first = await (
          await fetchUrl(made.answer.secret_url as string)
        ).text()
        const signedIn = await signsIn(secretIn(first))
        expect(signedIn).toMatchObject({ id: 'alex' })
        const again = await answered('save_api_token', {
          token: 'Shots',
          new_secret: true,
        })
        const second = await (
          await fetchUrl(again.answer.secret_url as string)
        ).text()
        expect(await signsIn(secretIn(first))).toBeNull()
        expect((await signsIn(secretIn(second)))?.apiToken).toEqual(
          signedIn!.apiToken
        )
      }
    )

    it('changes a token in every way it offers, and only in the way asked', async () => {
      const profile = await prisma.uploadProfile.create({
        data: { userId: 'alex', name: 'Work', options: {} },
      })
      const laptop = () =>
        prisma.apiToken.findUniqueOrThrow({
          where: { id: 'token-laptop' },
          select: {
            name: true,
            scopes: true,
            profileId: true,
            expiresAt: true,
            hash: true,
          },
        })
      let expected = await laptop()
      for (const [change, saved] of [
        [{ name: 'Old laptop' }, { name: 'Old laptop' }],
        [{ profile: 'work' }, { profileId: profile.id }],
        [
          { expires_at: '2099-01-01T02:00:00+02:00' },
          { expiresAt: new Date('2099-01-01T00:00:00.000Z') },
        ],
        [
          { scopes: ['files:read', 'files:upload'] },
          { scopes: ['files:read', 'files:upload'] },
        ],
        [{ profile: 'none' }, { profileId: null }],
        [{ expires_at: null }, { expiresAt: null }],
      ] as const) {
        await answered('save_api_token', { token: 'token-laptop', ...change })
        expected = { ...expected, ...saved } as typeof expected
        expect(await laptop(), JSON.stringify(change)).toEqual(expected)
      }
    })

    it('creates, changes, tests and deletes a webhook, and signs with the secret handed out', async () => {
      vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
      const { decryptSecret } = await import('@/lib/security/secret-box')
      const { WEBHOOK_SECRET_PURPOSE } =
        await import('@/lib/integrations/webhooks')
      const signingSecret = async () =>
        decryptSecret(
          (await prisma.webhook.findFirstOrThrow()).secret,
          WEBHOOK_SECRET_PURPOSE
        )
      const made = await answered('save_webhook', {
        name: 'Builds',
        url: 'https://localhost/hook/path-secret',
        test: true,
      })
      expect(made.answer).toMatchObject({
        created: true,
        test_sent: true,
        webhook: { host: 'localhost' },
      })
      const secret = await signingSecret()
      expect(
        await (await fetchUrl(made.answer.secret_url as string)).text()
      ).toBe(`${secret}\n`)
      expect(made.sent).not.toContain(secret)
      expect(made.sent).not.toContain('path-secret')

      // Failed a while ago, so it may be sent again at once.
      await prisma.webhookDelivery.updateMany({ data: { status: 'failed' } })
      await prisma.$executeRaw`UPDATE "WebhookDelivery" SET "updatedAt" = now() - interval '1 hour'`
      const changed = await answered('save_webhook', {
        webhook: 'builds',
        name: 'Deploys',
        new_secret: true,
        retry_failed: true,
      })
      expect(changed.answer).toMatchObject({ created: false, retried: 1 })
      expect(await signingSecret()).not.toBe(secret)
      expect(
        await (await fetchUrl(changed.answer.secret_url as string)).text()
      ).toBe(`${await signingSecret()}\n`)

      await answered('save_webhook', { webhook: 'Deploys', enabled: false })
      expect(await prisma.webhook.findFirst()).toMatchObject({
        name: 'Deploys',
        enabled: false,
      })
      // A paused webhook sends nothing, which the service says.
      expect(
        await refusal('save_webhook', { webhook: 'Deploys', test: true })
      ).toContain('Enable this webhook')
      await answered('delete_integration', { webhook: 'Deploys' })
      expect(await prisma.webhook.count()).toBe(0)
    })

    it('saves no webhook for an address inside the network', async () => {
      expect(
        await refusal('save_webhook', {
          name: 'Router',
          url: 'https://127.0.0.1/hook',
        })
      ).toContain('public IP addresses')
      expect(await prisma.webhook.count()).toBe(0)
      expect(await prisma.agentTransfer.count()).toBe(0)
    })

    it('ends an agent and a token at once', async () => {
      await prisma.oAuthClient.create({
        data: { id: 'client', name: 'Claude', redirectUris: [] },
      })
      const connection = await prisma.agentConnection.create({
        data: {
          userId: 'alex',
          clientId: 'client',
          clientName: 'Claude',
          redirectUri: 'https://claude.example/callback',
          scopes: ['files:read'],
          tokens: {
            create: {
              accessHash: 'access',
              refreshHash: 'refresh',
              accessExpiresAt: new Date(Date.now() + 60_000),
              refreshExpiresAt: new Date(Date.now() + 60_000),
            },
          },
        },
      })
      await answered('delete_integration', { agent: 'Claude' })
      await answered('delete_integration', { token: 'Laptop' })
      expect(
        await prisma.agentConnection.findUnique({
          where: { id: connection.id },
        })
      ).toMatchObject({ revokedReason: 'disconnected' })
      expect(await signsIn(LAPTOP)).toBeNull()
    })

    it.each([
      ['a new token', 'save_api_token', { name: 'Late' }, 'tokens.manage'],
      [
        'a new secret',
        'save_api_token',
        { token: 'Laptop', new_secret: true },
        'tokens.manage',
      ],
      [
        'a new webhook',
        'save_webhook',
        { name: 'Late', url: 'https://localhost/hook' },
        'webhooks.manage',
      ],
      [
        'a deletion',
        'delete_integration',
        { token: 'Laptop' },
        'tokens.manage',
      ],
    ])(
      'saves nothing of %s when the role stops allowing it while the call waits',
      async (_what, name, args, permission) => {
        vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
        const before = await rows()
        const text = await whileWaiting(
          async (tx) => {
            await locks.lockRoleChanges(tx)
            await tx.role.update(everyoneWithout(permission))
          },
          () => refusal(name, args)
        )
        expect(text).toContain(permission)
        expect(await rows()).toEqual(before)
      }
    )

    it('saves nothing when the connection lost its permission while the call waited', async () => {
      const text = await whileWaiting(
        async (tx) => {
          await locks.lockIntegrationChanges(tx, 'alex')
          await tx.apiToken.update({
            where: { id: 'token-agent' },
            data: { scopes: ['mcp', 'files:upload'] },
          })
        },
        () => refusal('save_api_token', { token: 'Laptop', new_secret: true })
      )
      expect(text).toContain('lost the access')
      expect(await signsIn(LAPTOP)).not.toBeNull()
      expect(await prisma.agentTransfer.count()).toBe(0)
    })

    it('gives a token nothing the connection lost while the call waited', async () => {
      const text = await whileWaiting(
        // As the browser saves an edit of the agent's own token.
        async (tx) => {
          await locks.lockIntegrationChanges(tx, 'alex')
          await tx.apiToken.update({
            where: { id: 'token-agent' },
            data: { scopes: ['mcp', 'files:upload', 'integrations:write'] },
          })
        },
        () =>
          refusal('save_api_token', { name: 'Reader', scopes: ['files:read'] })
      )
      expect(text).toContain('lost the access')
      expect((await rows()).tokens).toHaveLength(2)
      expect(await prisma.agentTransfer.count()).toBe(0)
    })

    it('keeps no URL made with a secret that was replaced, not even one in use', async () => {
      const { runIntegrationCommand } =
        await import('@/lib/integrations/service')
      const { answer } = await answered('create_upload_url', { files: 2 })
      await answered('create_upload_url', {})
      const { agentTransfer } = prisma
      const { hashApiToken } = tokens
      const url = String(answer.upload_url)
      const used = await agentTransfer.findUniqueOrThrow({
        where: {
          secretHash: hashApiToken(url.slice(url.lastIndexOf('/') + 1)),
        },
      })
      await whileWaiting(
        // A file is starting to arrive through it.
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "AgentTransfer" WHERE "id" = ${used.id} FOR UPDATE`
          await tx.agentUpload.create({
            data: { transferId: used.id, key: 'arriving' },
          })
        },
        () =>
          runIntegrationCommand(
            { id: 'alex', permissions: ['tokens.manage'] },
            { action: 'rotate-token', id: 'token-agent' }
          )
      )
      expect(await agentTransfer.count()).toBe(0)
      expect(await prisma.agentUpload.count()).toBe(0)
    })

    it.each<[string, string, Record<string, unknown>]>([
      ['a URL for uploads', 'create_upload_url', {}],
      ['a URL for downloads', 'create_download_url', { files: ['kept'] }],
      ['a token', 'save_api_token', { name: 'Late' }],
      ['a new secret', 'save_api_token', { token: 'Laptop', new_secret: true }],
      [
        'a webhook',
        'save_webhook',
        { name: 'Late', url: 'https://localhost/hook' },
      ],
    ])(
      'makes %s no more for a call signed in with a secret replaced while it waits',
      async (_what, name, args) => {
        vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
        await prisma.file.create({ data: file('kept') })
        const before = await rows()
        const next = 'flr_tools-suite-agent-token-after-it-was-replaced-'
        const text = await whileWaiting(
          // As the browser gives the agent's own token a new secret.
          async (tx) => {
            await locks.lockUserRow(tx, 'alex')
            await locks.lockIntegrationChanges(tx, 'alex')
            await tx.apiToken.update({
              where: { id: 'token-agent' },
              data: { hash: tokens.hashApiToken(next) },
            })
          },
          () => refusal(name, args)
        )
        expect(text).toContain('This connection was disconnected')
        const after = await rows()
        expect(after.transfers).toEqual([])
        expect(after.webhooks).toEqual([])
        expect(after.tokens.map(({ id }) => id)).toEqual(
          before.tokens.map(({ id }) => id)
        )
        expect(await signsIn(LAPTOP)).not.toBeNull()
        // The new secret goes on where the earlier one stopped.
        await answered(name, args, next)
      }
    )

    it.each<[string, string, Record<string, unknown>]>([
      ['a token', 'save_api_token', { name: 'Free' }],
      ['a new secret', 'save_api_token', { token: 'Laptop', new_secret: true }],
      ['an upload profile', 'save_upload_profile', { name: 'Free' }],
      [
        'a changed profile',
        'save_upload_profile',
        { profile: 'Old', name: 'New' },
      ],
      ['a deleted profile', 'delete_upload_profile', { profile: 'Old' }],
      ['an upload default', 'update_profile', { randomize_file_urls: true }],
    ])(
      'saves nothing of %s once the token is bound to a profile while the call waits',
      async (_what, name, args) => {
        await prisma.apiToken.update({
          where: { id: 'token-agent' },
          data: { scopes: { push: 'account:write' } },
        })
        const bound = await prisma.uploadProfile.create({
          data: { userId: 'alex', name: 'Kiosk', options: {} },
        })
        await prisma.uploadProfile.create({
          data: { userId: 'alex', name: 'Old', options: {} },
        })
        const state = async () => ({
          tokens: (await rows()).tokens.map(({ id, hash }) => ({ id, hash })),
          profiles: await prisma.uploadProfile.findMany({
            orderBy: { id: 'asc' },
          }),
          account: await prisma.user.findUnique({
            where: { id: 'alex' },
            select: { randomizeFileUrls: true },
          }),
        })
        const before = await state()
        const text = await whileWaiting(
          // As the browser saves an edit of the agent's own token.
          async (tx) => {
            await locks.lockIntegrationChanges(tx, 'alex')
            await tx.apiToken.update({
              where: { id: 'token-agent' },
              data: { profileId: bound.id },
            })
          },
          () => refusal(name, args)
        )
        expect(text).toContain('bound to the upload profile "Kiosk"')
        expect(await state()).toEqual(before)
        expect(await prisma.agentTransfer.count()).toBe(0)
      }
    )

    it('shows no secret that was replaced, or whose token or webhook is gone', async () => {
      vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
      const secret = async (name: string, args: Record<string, unknown>) =>
        String((await answered(name, args)).answer.secret_url)
      const status = async (url: string) => (await fetchUrl(url)).status
      const other = await secret('save_api_token', { name: 'Other' })

      const first = await secret('save_api_token', { name: 'Backups' })
      const second = await secret('save_api_token', {
        token: 'Backups',
        new_secret: true,
      })
      expect(await status(first)).toBe(404)
      const shown = await fetchUrl(second)
      expect(await signsIn((await shown.text()).trim())).not.toBeNull()
      const third = await secret('save_api_token', {
        token: 'Backups',
        new_secret: true,
      })
      await answered('delete_integration', { token: 'Backups' })
      expect(await status(third)).toBe(404)

      const hook = { name: 'Builds', url: 'https://localhost/hook' }
      const signing = await secret('save_webhook', hook)
      const newer = await secret('save_webhook', {
        webhook: 'Builds',
        new_secret: true,
      })
      expect(await status(signing)).toBe(404)
      await answered('delete_integration', { webhook: 'Builds' })
      expect(await status(newer)).toBe(404)

      // Revoking one in the browser, which keeps its row, does the same.
      const { runIntegrationCommand } =
        await import('@/lib/integrations/service')
      const revoked = await secret('save_api_token', { name: 'Trip' })
      const { id } = await prisma.apiToken.findFirstOrThrow({
        where: { name: 'Trip' },
      })
      await runIntegrationCommand(
        { id: 'alex', permissions: ['tokens.manage'] },
        { action: 'revoke-token', id }
      )
      expect(await status(revoked)).toBe(404)
      expect(await status(other)).toBe(200)
    })

    it.each([
      ['revoke-token', 'save_api_token', { name: 'Trip' }],
      ['delete-token', 'save_api_token', { name: 'Trip' }],
      [
        'rotate-webhook-secret',
        'save_webhook',
        { name: 'Trip', url: 'https://localhost/hook' },
      ],
      [
        'delete-webhook',
        'save_webhook',
        { name: 'Trip', url: 'https://localhost/hook' },
      ],
    ] as const)(
      '%s in the browser does not wait for an account deletion that holds the secret',
      async (action, tool, made) => {
        vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
        await answered(tool, made)
        const owned = { where: { name: 'Trip' }, select: { id: true } }
        const { id } =
          tool === 'save_webhook'
            ? await prisma.webhook.findFirstOrThrow(owned)
            : await prisma.apiToken.findFirstOrThrow(owned)
        const { runIntegrationCommand } =
          await import('@/lib/integrations/service')
        await prisma.$transaction(async (tx) => {
          // The deletion comes to the secret first, and to its token or
          // webhook after it.
          const held = await tx.$queryRaw<unknown[]>`
            SELECT 1 FROM "AgentTransfer"
            WHERE "userId" = 'alex' AND "kind" = 'secret' FOR UPDATE
          `
          expect(held).toHaveLength(1)
          await runIntegrationCommand(
            {
              id: 'alex',
              permissions: ['tokens.manage', 'webhooks.manage'],
            },
            { action, id }
          )
        })
      }
    )

    it('moves a token to no profile that does what the connection may not', async () => {
      const profile = (name: string, options: Prisma.InputJsonObject) =>
        prisma.uploadProfile.create({ data: { userId: 'alex', name, options } })
      const hidden = await profile('Hidden', { visibility: 'PRIVATE' })
      const open = await profile('Open', { visibility: 'PUBLIC' })
      await profile('Short', { visibility: 'PRIVATE', expiration: 'DAY' })
      await prisma.apiToken.update({
        where: { id: 'token-laptop' },
        data: { profileId: hidden.id },
      })
      const before = await rows()
      const move = { token: 'Laptop', name: 'Moved' }
      for (const target of ['Open', 'none']) {
        const text = await refusal('save_api_token', {
          ...move,
          profile: target,
        })
        expect(text).toContain(
          'Uploads with the token "Laptop" would be public'
        )
        expect(text).toContain('files:share')
      }
      expect(
        await refusal('save_api_token', { ...move, profile: 'Short' })
      ).toContain('files:delete')
      expect(await rows()).toEqual(before)

      await prisma.apiToken.update({
        where: { id: 'token-agent' },
        data: { scopes: { push: ['files:share', 'files:delete'] } },
      })
      for (const target of ['Short', 'Hidden', 'Open'])
        await answered('save_api_token', {
          ...move,
          token: 'token-laptop',
          profile: target,
        })
      expect(
        await prisma.apiToken.findUnique({
          where: { id: 'token-laptop' },
          select: { name: true, profileId: true },
        })
      ).toEqual({ name: 'Moved', profileId: open.id })
    })

    it('gives no secret for a token its owner gave more while the call waited', async () => {
      const text = await whileWaiting(
        // As the browser saves an edit of the token.
        async (tx) => {
          await locks.lockIntegrationChanges(tx, 'alex')
          await tx.apiToken.update({
            where: { id: 'token-laptop' },
            data: { scopes: ['files:upload', 'urls:read', 'urls:write'] },
          })
        },
        () => refusal('save_api_token', { token: 'Laptop', new_secret: true })
      )
      expect(text).toContain('urls:write')
      expect(await signsIn(LAPTOP)).not.toBeNull()
      expect(await prisma.agentTransfer.count()).toBe(0)
    })

    it('makes no token, and replaces no secret, that nobody could fetch', async () => {
      await prisma.agentTransfer.createMany({
        data: Array.from({ length: 20 }, (_, index) => ({
          userId: 'alex',
          credential: 'token:token-agent',
          kind: 'secret',
          secretHash: `waiting-${index}`,
          expiresAt: new Date(Date.now() + 60_000),
        })),
      })
      const before = await rows()
      for (const args of [
        { name: 'One too many' },
        { token: 'Laptop', new_secret: true },
      ])
        expect(await refusal('save_api_token', args)).toContain(
          'secrets waiting to be fetched'
        )
      expect(await rows()).toEqual(before)
    })
  })

  const file = (
    id: string,
    data: Partial<Prisma.FileUncheckedCreateInput> = {}
  ): Prisma.FileUncheckedCreateInput => ({
    id,
    userId: 'alex',
    name: `${id}.txt`,
    urlPath: `/alex/${id}`,
    path: `uploads/${id}`,
    mimeType: 'text/plain',
    size: 1,
    ...data,
  })

  describe('files named by filters', () => {
    beforeEach(async () => {
      const owned = { userId: 'alex' }
      await prisma.vaultFolder.createMany({
        data: [
          { id: 'work', name: 'Work', normalizedName: 'work', ...owned },
          { id: 'home', name: 'Home', normalizedName: 'home', ...owned },
        ],
      })
      await prisma.vaultFolder.create({
        data: {
          id: 'reports',
          name: 'Reports',
          normalizedName: 'reports',
          parentId: 'work',
          ...owned,
        },
      })
      await prisma.vaultTag.createMany({
        data: [
          { id: 'invoice', name: 'Invoice', normalizedName: 'invoice' },
          { id: 'old', name: 'Old', normalizedName: 'old' },
          { id: 'seen', name: 'Seen', normalizedName: 'seen' },
        ].map((tag) => ({ ...tag, ...owned })),
      })
      await prisma.file.createMany({
        data: [
          file('report', {
            name: 'Quarterly report.pdf',
            mimeType: 'application/pdf',
            folderId: 'reports',
            visibility: 'PRIVATE',
            uploadedAt: new Date('2026-05-01T09:00:00Z'),
          }),
          file('scan', {
            name: 'scan.png',
            mimeType: 'image/png',
            ocrText: 'QUARTERLY totals',
            isOcrProcessed: true,
            folderId: 'work',
            uploadedByAgent: true,
            uploadedAt: new Date('2026-05-02T09:00:00Z'),
          }),
          file('photo', {
            name: 'holiday.JPG',
            mimeType: 'image/jpeg',
            password: 'a-hash',
            uploadedAt: new Date('2026-05-03T23:30:00Z'),
          }),
          file('clip', {
            name: 'clip_2.mp4',
            mimeType: 'video/mp4',
            folderId: 'home',
            uploadedAt: new Date('2026-05-04T00:00:00Z'),
          }),
          file('notes', {
            name: '100% done.txt',
            visibility: 'PRIVATE',
            uploadedByAgent: true,
            uploadedAt: new Date('2026-05-05T12:00:00Z'),
          }),
          file('foreign', {
            userId: 'sam',
            name: 'Quarterly report.pdf',
            urlPath: '/sam/foreign',
            mimeType: 'application/pdf',
          }),
        ],
      })
      await prisma.vaultFileTag.createMany({
        data: [
          { fileId: 'report', tagId: 'invoice' },
          { fileId: 'scan', tagId: 'invoice' },
          { fileId: 'scan', tagId: 'old' },
          { fileId: 'clip', tagId: 'old' },
          // Taken off by hand: the file does not have it.
          { fileId: 'notes', tagId: 'invoice', excluded: true },
        ],
      })
    })

    const seen = async () =>
      (
        await prisma.vaultFileTag.findMany({
          where: { tagId: 'seen' },
          orderBy: { fileId: 'asc' },
        })
      ).map(({ fileId }) => fileId)

    it.each<[string, Record<string, unknown>, string[]]>([
      ['a name in any case', { query: 'HOLIDAY' }, ['photo']],
      [
        'a word in a name or an image',
        { query: 'quarterly' },
        ['report', 'scan'],
      ],
      ['a percent sign', { query: '100%' }, ['notes']],
      ['an underscore', { query: 'p_2' }, ['clip']],
      ['signs that stand for no other text', { query: 'h%day' }, []],
      ['nor for another letter', { query: 'c_ip' }, []],
      ['a backslash', { query: '\\' }, []],
      ['a family of types', { type: 'image' }, ['photo', 'scan']],
      ['a family with its slash', { type: 'Video/' }, ['clip']],
      ['one type', { type: 'application/pdf' }, ['report']],
      ['a folder, without the ones in it', { folder: 'Work' }, ['scan']],
      [
        'a folder and the ones in it',
        { folder: 'Work', subfolders: true },
        ['report', 'scan'],
      ],
      ['a folder path', { folder: 'work/reports' }, ['report']],
      ['no folder', { folder: 'none' }, ['notes', 'photo']],
      ['a tag', { tag: 'invoice' }, ['report', 'scan']],
      ['no tag', { tag: 'none' }, ['notes', 'photo']],
      [
        'not having a tag',
        { without_tag: 'Old' },
        ['notes', 'photo', 'report'],
      ],
      ['public', { visibility: 'public' }, ['clip', 'photo', 'scan']],
      ['private', { visibility: 'private' }, ['notes', 'report']],
      ['a password', { visibility: 'password' }, ['photo']],
      ['an agent', { uploaded_by: 'agent' }, ['notes', 'scan']],
      ['a person', { uploaded_by: 'person' }, ['clip', 'photo', 'report']],
      [
        'times in another zone, without the last one',
        {
          uploaded_after: '2026-05-04T01:30:00+02:00',
          uploaded_before: '2026-05-04T02:00:00+02:00',
        },
        ['photo'],
      ],
      ['a day on', { uploaded_after: '2026-05-04' }, ['clip', 'notes']],
      [
        'the days before one',
        { uploaded_before: '2026-05-04' },
        ['photo', 'report', 'scan'],
      ],
      [
        'several at once',
        { tag: 'Invoice', without_tag: 'Old', visibility: 'private' },
        ['report'],
      ],
      ['a type nothing has', { type: 'audio' }, []],
      ['a slash, which is no type', { type: '/' }, []],
      ['tags no file has together', { tag: 'old', query: 'report' }, []],
    ])(
      'reach the files search_files lists, in every tool, by %s',
      async (_what, filters, expected) => {
        const found = await answered('search_files', filters)
        const listed = (found.answer.files as { id: string }[])
          .map(({ id }) => id)
          .sort()
        expect(listed).toEqual(expected)
        expect(found.answer.total).toBe(expected.length)
        for (const by of ['type', 'tag', 'folder'])
          expect(
            (await answered('summarize_files', { by, ...filters })).answer.files
          ).toBe(expected.length)

        const change = {
          matching: filters,
          expected_total: expected.length || 1,
          add: ['Seen'],
        }
        if (!expected.length) {
          expect(await refusal('tag_files', change)).toContain('match 0 files')
          expect(
            await refusal('create_download_url', { matching: filters })
          ).toContain('No file matches')
          return
        }
        const set = await answered('create_download_url', {
          matching: filters,
        })
        expect(set.answer.files).toBe(expected.length)
        const lines = await (await fetchUrl(set.answer.url as string)).text()
        expect(
          lines
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line).id)
            .sort()
        ).toEqual(expected)
        expect((await answered('tag_files', change)).answer.matched).toEqual({
          ok: expected.length,
        })
        expect(await seen()).toEqual(expected)
      }
    )

    it('reach every level below a folder, and no folder beside it', async () => {
      const folder = (id: string, name: string, parentId?: string) => ({
        id,
        name,
        normalizedName: name.toLowerCase(),
        parentId,
        userId: 'alex',
      })
      await prisma.vaultFolder.createMany({
        data: [folder('year', '2026', 'reports'), folder('works', 'Works')],
      })
      await prisma.vaultFolder.create({ data: folder('may', 'May', 'year') })
      await prisma.file.createMany({
        data: [
          file('deep', { folderId: 'may' }),
          file('beside', { folderId: 'works' }),
        ],
      })
      const found = async (filters: Record<string, unknown>) =>
        (
          (await answered('search_files', filters)).answer.files as {
            id: string
          }[]
        )
          .map(({ id }) => id)
          .sort()
      expect(await found({ folder: 'Work', subfolders: true })).toEqual([
        'deep',
        'report',
        'scan',
      ])
      expect(await found({ folder: 'may', subfolders: true })).toEqual(['deep'])
      expect(await found({ folder: 'Work', subfolders: false })).toEqual([
        'scan',
      ])
      expect(await found({ folder: '2026', subfolders: true })).toEqual([
        'deep',
      ])
    })

    it('change nothing when a file came or went since they were counted', async () => {
      const change = { matching: { type: 'image' }, add: ['Seen'] }
      await prisma.file.create({
        data: file('new', { name: 'new.png', mimeType: 'image/png' }),
      })
      expect(
        await refusal('tag_files', { ...change, expected_total: 2 })
      ).toContain('match 3 files, not 2')
      await prisma.file.deleteMany({ where: { id: { in: ['new', 'scan'] } } })
      expect(
        await refusal('tag_files', { ...change, expected_total: 2 })
      ).toContain('match 1 files, not 2')
      expect(await seen()).toEqual([])
    })

    it('change up to a thousand files in one call, and none beyond that', async () => {
      await prisma.file.createMany({
        data: Array.from({ length: 1000 }, (_, index) =>
          file(`log-${index}`, { mimeType: 'text/x-log' })
        ),
      })
      const change = {
        matching: { type: 'text/x-log' },
        expected_total: 1000,
        add: ['Seen'],
      }
      await prisma.file.create({
        data: file('log-last', { mimeType: 'text/x-log' }),
      })
      expect(await refusal('tag_files', change)).toContain('match 1001 files')
      expect(await seen()).toEqual([])
      await prisma.file.delete({ where: { id: 'log-last' } })
      expect((await answered('tag_files', change)).answer.matched).toEqual({
        ok: 1000,
      })
      expect(await seen()).toHaveLength(1000)
      const moved = { matching: change.matching, expected_total: 1000 }
      expect(
        (await answered('move_files', { ...moved, folder: 'Work/Reports' }))
          .answer
      ).toEqual({ moved: 1000, folder: 'Work/Reports' })
      expect(await prisma.file.count({ where: { folderId: 'reports' } })).toBe(
        1001
      )
    })

    it('move all files or none, and tag all files or none, when one goes meanwhile', async () => {
      await prisma.file.createMany({
        data: Array.from({ length: 250 }, (_, index) =>
          file(`log-${index}`, { mimeType: 'text/x-log' })
        ),
      })
      const change = { matching: { type: 'text/x-log' } }
      for (const [left, name, rest] of [
        [250, 'move_files', { folder: 'Work' }],
        [249, 'tag_files', { add: ['Seen'] }],
      ] as const) {
        const said = await whileWaiting(
          async (tx) => {
            await locks.lockUserRow(tx, 'alex')
            await tx.file.delete({ where: { id: `log-${left - 1}` } })
          },
          () => refusal(name, { ...change, expected_total: left, ...rest })
        )
        expect(said).toMatch(/no longer available|unavailable/)
      }
      expect(await prisma.file.count({ where: { folderId: 'work' } })).toBe(1)
      expect(await seen()).toEqual([])
    })

    it('leave what moved out from under a folder while they ran', async () => {
      await prisma.apiToken.update({
        where: { id: 'token-agent' },
        data: { scopes: ['mcp', 'files:read', 'files:share'] },
      })
      await prisma.file.create({
        data: file('late', {
          folderId: 'reports',
          uploadedAt: new Date('2026-05-06T12:00:00Z'),
        }),
      })
      const { answer } = await whileWaiting(
        // The second of the three is held while the last one's folder moves.
        (tx) =>
          tx.$queryRaw`SELECT "id" FROM "File" WHERE "id" = 'scan' FOR UPDATE`,
        () =>
          answered('set_file_sharing', {
            matching: { folder: 'Work', subfolders: true },
            expected_total: 3,
            visibility: 'private',
          }),
        (tx) =>
          tx.vaultFolder.update({
            where: { id: 'reports' },
            data: { parentId: null },
          })
      )
      expect(answer.matched).toMatchObject({
        ok: 2,
        failed: 1,
        failures: [
          {
            id: 'late',
            error: 'It no longer matched the filters when its turn came.',
          },
        ],
      })
      expect(
        await prisma.file.findUnique({
          where: { id: 'late' },
          select: { visibility: true },
        })
      ).toEqual({ visibility: 'PUBLIC' })
    })

    it('tag no file before the account is theirs to change', async () => {
      const change = { matching: { type: 'image' }, expected_total: 2 }
      const { answer } = await whileWaiting(
        (tx) => locks.lockUserRow(tx, 'alex'),
        () => answered('tag_files', { ...change, add: ['Seen'] }),
        // Whoever holds the account finds every one of its files free.
        (tx) =>
          tx.vaultFileTag.createMany({
            data: ['photo', 'scan'].map((fileId) => ({
              fileId,
              tagId: 'seen',
            })),
          })
      )
      expect(answer.matched).toEqual({ ok: 2 })
      expect(await seen()).toEqual(['photo', 'scan'])
    })

    it.each<
      [
        string,
        (tx: Prisma.TransactionClient) => Promise<unknown>,
        string,
        string | undefined,
      ]
    >([
      [
        'the connection may not any more',
        (tx) =>
          tx.apiToken.update({
            where: { id: 'token-agent' },
            data: { scopes: ['mcp', 'files:read'] },
          }),
        'This connection was disconnected',
        'denied',
      ],
      [
        'the role may not any more',
        async (tx) => {
          await tx.role.update(everyoneWithout('files.share'))
        },
        "The account's role stopped holding files.share",
        'denied',
      ],
      [
        'it no longer matches',
        (tx) =>
          tx.file.update({
            where: { id: 'photo' },
            data: { mimeType: 'application/pdf' },
          }),
        'It no longer matched the filters when its turn came.',
        'success',
      ],
    ])(
      'leave a file whose turn comes when %s',
      async (_what, change, reason, outcome) => {
        await prisma.apiToken.update({
          where: { id: 'token-agent' },
          data: { scopes: ['mcp', 'files:read', 'files:share'] },
        })
        // The first of the two is held, so the change comes between them, and
        // late enough for the call to ask again what it may do.
        const { answer } = await whileWaiting(
          (tx) =>
            tx.$queryRaw`SELECT "id" FROM "File" WHERE "id" = 'scan' FOR UPDATE`,
          () =>
            answered('set_file_sharing', {
              matching: { type: 'image' },
              expected_total: 2,
              visibility: 'private',
            }),
          async (tx) => {
            await change(tx)
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        )
        expect(answer.matched).toEqual({
          ok: 1,
          failed: 1,
          failures: [
            {
              id: 'photo',
              name: 'holiday.JPG',
              ok: false,
              error: expect.stringContaining(reason),
            },
          ],
        })
        expect(
          await prisma.file.findMany({
            where: { id: { in: ['photo', 'scan'] } },
            select: { id: true, visibility: true },
            orderBy: { id: 'asc' },
          })
        ).toEqual([
          { id: 'photo', visibility: 'PUBLIC' },
          { id: 'scan', visibility: 'PRIVATE' },
        ])
        await audit.auditSettled()
        expect(
          events.find(({ action }) => action === 'mcp.set_file_sharing')
        ).toMatchObject({ outcome })
      }
    )

    it('find through a download URL what matches when it is used', async () => {
      const lines = async (url: unknown) => {
        const text = await (await fetchUrl(url as string)).text()
        return text
          .split('\n')
          .flatMap((line) => (line ? JSON.parse(line).id : []))
          .sort()
      }
      const urlFor = async (matching: object) =>
        (await answered('create_download_url', { matching })).answer.url
      const images = await urlFor({ type: 'image' })
      const below = await urlFor({ folder: 'Work', subfolders: true })
      const reports = await urlFor({ folder: 'Work/Reports' })
      const fresh = await urlFor({ without_tag: 'Old' })
      expect(await lines(images)).toEqual(['photo', 'scan'])
      expect(await lines(below)).toEqual(['report', 'scan'])

      // A type and a folder the account did not have when they were made.
      await prisma.vaultFolder.create({
        data: {
          id: 'year',
          name: '2026',
          normalizedName: '2026',
          parentId: 'reports',
          userId: 'alex',
        },
      })
      await prisma.file.create({
        data: file('later', { mimeType: 'image/avif', folderId: 'year' }),
      })
      expect(await lines(images)).toEqual(['later', 'photo', 'scan'])
      expect(await lines(below)).toEqual(['later', 'report', 'scan'])

      // Without the folder or the tag it was about, a URL finds what is left.
      await prisma.file.updateMany({
        where: { folderId: { in: ['reports', 'year'] } },
        data: { folderId: null },
      })
      await prisma.vaultFolder.deleteMany({
        where: { id: { in: ['reports', 'year'] } },
      })
      await prisma.vaultTag.delete({ where: { id: 'old' } })
      expect(await lines(below)).toEqual(['scan'])
      expect(await lines(reports)).toEqual([])
      expect(await lines(fresh)).toEqual([
        'clip',
        'later',
        'notes',
        'photo',
        'report',
        'scan',
      ])
    })

    it('reach up to ten thousand folders below one, and refuse more', async () => {
      const folders = Array.from({ length: 10_001 }, (_, index) => ({
        id: `sub-${index}`,
        name: `Sub ${index}`,
        normalizedName: `sub ${index}`,
        // A chain at first, then all beside each other.
        parentId: index && index < 30 ? `sub-${index - 1}` : 'home',
        userId: 'alex',
      }))
      await prisma.vaultFolder.createMany({ data: folders.slice(0, -1) })
      await prisma.file.createMany({
        data: ['sub-29', 'sub-9999'].map((folderId) =>
          file(folderId, { folderId })
        ),
      })
      const below = { folder: 'Home', subfolders: true }
      const found = await answered('search_files', below)
      expect(found.answer.total).toBe(3)
      await prisma.vaultFolder.createMany({ data: folders.slice(-1) })
      expect(await refusal('search_files', below)).toBe(
        'This folder has more than 10000 folders in it, too many for `subfolders`. Name one further down.'
      )
    })

    it("find another account's files by the same signs, for a moderator", async () => {
      const { accountFilesWhere } = await import('@/lib/files/manage')
      const found = async (query: { search?: string; type?: string }) =>
        (
          await prisma.file.findMany({
            where: accountFilesWhere('alex', {
              search: '',
              type: '',
              visibility: '',
              ...query,
            }),
            select: { id: true },
          })
        ).map(({ id }) => id)
      expect(await found({ search: 'p_2' })).toEqual(['clip'])
      expect(await found({ search: 'c_ip' })).toEqual([])
      expect(await found({ search: 'h%day' })).toEqual([])
      expect(await found({ search: '100%' })).toEqual(['notes'])
      expect(await found({ type: 'video/' })).toEqual(['clip'])
      expect(await found({ type: 'video_' })).toEqual([])
      expect(await found({ type: '%' })).toEqual([])
    })
  })

  describe('summarizeFiles', () => {
    let summary: typeof import('@/lib/files/summary')
    let filters: typeof import('@/lib/files/list-filters')
    const MB = 1024 * 1024

    beforeAll(async () => {
      summary = await import('@/lib/files/summary')
      filters = await import('@/lib/files/list-filters')
    })

    const count = (
      by: import('@/lib/files/summary').SummaryGroup,
      {
        timezone = 'UTC',
        ...params
      }: { timezone?: string } & Record<string, string> = {}
    ) =>
      summary.summarizeFiles(
        filters.fileListFilters('alex', new URLSearchParams(params)).sql,
        { by, timezone, search: 'search' in params }
      )
    /** The groups as `[key, files]`, in the order given. */
    const counted = async (...args: Parameters<typeof count>) =>
      (await count(...args)).groups.map(({ key, files }) => [key, files])

    it('counts by what the files are, the largest group first', async () => {
      await prisma.vaultFolder.create({
        data: {
          id: 'work',
          userId: 'alex',
          name: 'Work',
          normalizedName: 'work',
        },
      })
      await prisma.file.createMany({
        data: [
          file('a', { size: 1 }),
          file('b', { size: 2, visibility: 'PRIVATE', folderId: 'work' }),
          file('c', {
            size: 9,
            mimeType: 'image/png',
            uploadedByAgent: true,
            password: 'a-hash',
          }),
          file('d', { size: 4, mimeType: 'video/mp4', folderId: 'work' }),
          file('sams', { userId: 'sam', urlPath: '/sam/x', size: 500 }),
        ],
      })
      expect(await count('type')).toEqual({
        total: { files: 4, bytes: 16 * MB },
        groups: [
          { key: 'image/png', files: 1, bytes: 9 * MB },
          { key: 'video/mp4', files: 1, bytes: 4 * MB },
          { key: 'text/plain', files: 2, bytes: 3 * MB },
        ],
      })
      expect(await counted('folder')).toEqual([
        [null, 2],
        ['work', 2],
      ])
      // A password does not make a public file private.
      expect(await counted('visibility')).toEqual([
        ['public', 3],
        ['private', 1],
      ])
      expect(await counted('uploaded_by')).toEqual([
        ['agent', 1],
        ['person', 3],
      ])
    })

    it('counts a file under each of its tags and once in the total', async () => {
      await prisma.vaultTag.createMany({
        data: ['a', 'b', 'c'].map((id) => ({
          id,
          userId: 'alex',
          name: id,
          normalizedName: id,
        })),
      })
      await prisma.file.createMany({
        data: [
          file('both', { size: 5 }),
          file('one', { size: 2 }),
          file('taken-off', { size: 1 }),
          file('never', { size: 0.5 }),
        ],
      })
      await prisma.vaultFileTag.createMany({
        data: [
          { fileId: 'both', tagId: 'a' },
          { fileId: 'both', tagId: 'b' },
          { fileId: 'one', tagId: 'a' },
          { fileId: 'one', tagId: 'c', excluded: true },
          { fileId: 'taken-off', tagId: 'c', excluded: true },
        ],
      })
      expect(await count('tag')).toEqual({
        total: { files: 4, bytes: 8.5 * MB },
        groups: [
          { key: 'a', files: 2, bytes: 7 * MB },
          { key: 'b', files: 1, bytes: 5 * MB },
          { key: null, files: 2, bytes: 1.5 * MB },
        ],
      })
      // Narrowed to one tag, the others its files have are still counted.
      expect(await counted('tag', { tag: 'b' })).toEqual([
        ['a', 1],
        ['b', 1],
      ])
    })

    it('starts days where the account lives, also when the clocks change', async () => {
      await prisma.file.createMany({
        data: [
          // 29 March 2026 has 23 hours in Berlin, 25 October has 25.
          ['spring-before', '2026-03-28T22:59:59Z'],
          ['spring-first', '2026-03-28T23:00:00Z'],
          ['spring-last', '2026-03-29T21:59:59Z'],
          ['spring-after', '2026-03-29T22:00:00Z'],
          ['autumn-first', '2026-10-24T22:00:00Z'],
          ['autumn-last', '2026-10-25T22:59:59Z'],
          ['autumn-after', '2026-10-25T23:00:00Z'],
          ['new-year', '2026-12-31T23:00:00Z'],
        ].map(([id, uploadedAt]) =>
          file(id, { uploadedAt: new Date(uploadedAt) })
        ),
      })
      const timezone = 'Europe/Berlin'
      expect(await counted('day', { timezone })).toEqual([
        ['2027-01-01', 1],
        ['2026-10-26', 1],
        ['2026-10-25', 2],
        ['2026-03-30', 1],
        ['2026-03-29', 2],
        ['2026-03-28', 1],
      ])
      expect(await counted('month', { timezone })).toEqual([
        ['2027-01', 1],
        ['2026-10', 3],
        ['2026-03', 4],
      ])
      expect(await counted('year', { timezone })).toEqual([
        ['2027', 1],
        ['2026', 7],
      ])
      expect(await counted('year')).toEqual([['2026', 8]])
    })

    it.each(['Mars/Olympus', '+02:00', "UTC'; --", ''])(
      'refuses %j as a time zone',
      async (timezone) => {
        await expect(count('day', { timezone })).rejects.toMatchObject({
          status: 400,
        })
      }
    )

    it('adds up exact bytes far past two gigabytes', async () => {
      const sizes = [5_000_000_001, 3_000_000_003, 1_234_567, 1]
      await prisma.file.createMany({
        data: sizes.map((bytes, index) =>
          file(`big-${index}`, { size: bytes / MB })
        ),
      })
      const bytes = sizes.reduce((sum, size) => sum + size, 0)
      expect(await count('type')).toEqual({
        total: { files: 4, bytes },
        groups: [{ key: 'text/plain', files: 4, bytes }],
      })
    })

    it('answers nothing, not a group of nothing, when no file matches', async () => {
      expect(await count('tag', { search: 'no such words' })).toEqual({
        total: { files: 0, bytes: 0 },
        groups: [],
      })
    })

    it('names folders by their path and tags by name in the tool', async () => {
      await prisma.vaultFolder.create({
        data: {
          id: 'work',
          userId: 'alex',
          name: 'Work',
          normalizedName: 'work',
          children: {
            create: {
              id: 'reports',
              userId: 'alex',
              name: 'Reports',
              normalizedName: 'reports',
            },
          },
        },
      })
      await prisma.vaultTag.create({
        data: {
          id: 'invoice',
          userId: 'alex',
          name: 'Invoice',
          normalizedName: 'invoice',
        },
      })
      await prisma.file.createMany({
        data: [file('a', { size: 2, folderId: 'reports' }), file('b')],
      })
      await prisma.vaultFileTag.create({
        data: { fileId: 'a', tagId: 'invoice' },
      })
      const groups = async (by: string) =>
        (await answered('summarize_files', { by })).answer.groups
      expect(await groups('folder')).toEqual([
        { name: 'Work/Reports', id: 'reports', files: 1, size_bytes: 2 * MB },
        { name: 'none', files: 1, size_bytes: MB },
      ])
      expect(await groups('tag')).toMatchObject([
        { name: 'Invoice', id: 'invoice' },
        { name: 'none' },
      ])
    })
  })

  describe('an image that becomes public', () => {
    let ownImage: typeof import('@/lib/mcp/tools/own-image').ownImage
    const use = {
      a: 'an avatar',
      the: 'the avatar',
      policy: { types: ['image/png'] as const, maxBytes: 1024 } as never,
      hiddenEffect: 'avatar_private_file',
    }
    beforeAll(async () => {
      ;({ ownImage } = await import('@/lib/mcp/tools/own-image'))
      stored.bytes = Buffer.from('89504e470d0a1a0a00', 'hex')
    })
    beforeEach(async () => {
      await prisma.file.create({
        data: file('logo', {
          name: 'logo.png',
          mimeType: 'image/png',
          size: 9 / 1024 / 1024,
        }),
      })
    })
    const read = (scopes: string[] = ['account:write', 'files:content']) => {
      const context = contextFor('update_profile', {
        scopes,
        permissions: permissions.DEFAULT_PERMISSIONS,
      })
      context.principal.user.id = 'alex'
      return ownImage(context, 'logo', use)
    }
    const publish = (image: Awaited<ReturnType<typeof read>>) =>
      prisma.$transaction((tx) => image.stillShareable(tx))

    it('is refused if its owner hid it after it was read, unless the connection may share it', async () => {
      const image = await read()
      await publish(image)
      const allowed = await read([
        'account:write',
        'files:content',
        'files:share',
      ])
      for (const [data, word] of [
        [{ visibility: 'PRIVATE' }, 'private'],
        [{ visibility: 'PUBLIC', password: 'a-hash' }, 'protected'],
      ] as const) {
        await prisma.file.update({ where: { id: 'logo' }, data })
        expect(await refused(publish(image), 'denied')).toContain(word)
        await publish(allowed)
      }
    })

    it('is refused, without waiting, while its owner is changing or deleting it', async () => {
      const image = await read()
      await prisma.$transaction(async (tx) => {
        await tx.file.update({
          where: { id: 'logo' },
          data: { visibility: 'PRIVATE' },
        })
        expect(await refused(publish(image))).toContain(
          'is being changed right now'
        )
      })
      await prisma.file.delete({ where: { id: 'logo' } })
      expect(await refused(publish(image))).toContain('was deleted')
    })

    it('cannot be hidden between that check and the commit', async () => {
      const image = await read()
      await prisma.$transaction(async (tx) => {
        await image.stillShareable(tx)
        await expect(
          prisma.$transaction(async (other) => {
            await other.$executeRaw`SET LOCAL lock_timeout = '100ms'`
            await other.file.update({
              where: { id: 'logo' },
              data: { visibility: 'PRIVATE' },
            })
          })
        ).rejects.toThrow(/lock timeout/)
      })
    })
  })

  describe('starting and pausing indexing', () => {
    let index: typeof import('@/lib/search/manage-index')
    beforeAll(async () => {
      index = await import('@/lib/search/manage-index')
    })
    beforeEach(async () => {
      await configure({ visualSearch: { enabled: true } })
      await prisma.file.createMany({
        data: [
          file('a', { mimeType: 'image/png' }),
          file('b', { mimeType: 'image/png' }),
          file('text'),
        ],
      })
    })
    const waiting = () =>
      prisma.file.count({ where: { searchIndexPendingAt: { not: null } } })
    const said = async () => {
      await audit.auditSettled()
      return events
        .filter(({ action }) => action.startsWith('search_index.'))
        .map(({ action, details }) => [action, details])
    }

    it('says in the audit log how many files each took on or off', async () => {
      expect(await index.indexExistingFiles()).toBe(2)
      expect(await waiting()).toBe(2)
      expect(await index.pauseIndexing()).toBe(2)
      expect(await waiting()).toBe(0)
      expect(await said()).toEqual([
        ['search_index.queued', { count: 2 }],
        ['search_index.cleared', { count: 2 }],
      ])
    })

    it('changes and records nothing when the last check refuses', async () => {
      const gone = async () => {
        throw new Error('This connection was disconnected.')
      }
      await expect(index.indexExistingFiles(gone)).rejects.toThrow(
        'disconnected'
      )
      expect(await waiting()).toBe(0)
      await index.indexExistingFiles()
      await expect(index.pauseIndexing(gone)).rejects.toThrow('disconnected')
      expect(await waiting()).toBe(2)
      expect(await said()).toHaveLength(1)
    })

    it('queues files while a deletion holds their account', async () => {
      await configure({
        visualSearch: { enabled: true },
        ocr: { enabled: true },
      })
      await prisma.$transaction(async (tx) => {
        await locks.lockUserRow(tx, 'alex')
        // The deletion waits for a file next. Were this to wait for the
        // account in turn, one of them would have to fail.
        expect(await index.indexExistingFiles()).toBe(2)
      })
      expect(await prisma.file.count({ where: { ocrQueued: true } })).toBe(2)
    })

    it('counts a file once that needs both kinds of reading, and asks again for the text of one that waits', async () => {
      await configure({
        visualSearch: { enabled: true },
        ocr: { enabled: true },
      })
      const since = new Date('2026-05-01T00:00:00Z')
      await prisma.file.update({
        where: { id: 'b' },
        data: { searchIndexPendingAt: since },
      })
      await prisma.searchIndexFailure.create({
        data: {
          fileId: 'b',
          userId: 'alex',
          attempts: 3,
          error: 'Unreadable',
          gaveUpAt: since,
        },
      })
      expect(await index.indexExistingFiles()).toBe(1)
      const queue = { id: true, ocrQueued: true, searchIndexPendingAt: true }
      expect(
        await prisma.file.findMany({ select: queue, orderBy: { id: 'asc' } })
      ).toEqual([
        { id: 'a', ocrQueued: true, searchIndexPendingAt: expect.any(Date) },
        // It keeps its place.
        { id: 'b', ocrQueued: true, searchIndexPendingAt: since },
        { id: 'text', ocrQueued: false, searchIndexPendingAt: null },
      ])
      expect(await prisma.searchIndexFailure.findFirst()).toMatchObject({
        attempts: 0,
        gaveUpAt: null,
      })
      expect(await index.indexExistingFiles()).toBe(0)
    })

    it.each<[string, () => Promise<unknown>]>([
      ['queued', () => index.indexExistingFiles()],
      ['taken off the queue', () => index.pauseIndexing()],
      [
        'moved',
        async () =>
          (await import('@/lib/folders/service')).moveFilesToFolder('alex', {
            fileIds: ['file-3', 'file-1', 'file-2'],
            folderId: null,
          }),
      ],
      [
        'taken out of a folder that goes',
        async () =>
          (await import('@/lib/folders/service')).deleteFolder('alex', 'box'),
      ],
      [
        'deleted with their folder',
        async () =>
          (await import('@/lib/folders/service')).deleteFolder('alex', 'box', {
            files: 3,
            subfolders: 0,
          }),
      ],
    ])(
      'takes files that are %s in one order, so two changes never cross',
      async (what, change) => {
        await prisma.vaultFolder.create({
          data: {
            id: 'box',
            userId: 'alex',
            name: 'Box',
            normalizedName: 'box',
          },
        })
        await prisma.file.deleteMany()
        // Stored the other way round.
        for (const id of ['file-3', 'file-2', 'file-1'])
          await prisma.file.create({
            data: file(id, {
              mimeType: 'image/png',
              folderId: 'box',
              ...(what !== 'queued' && { searchIndexPendingAt: new Date() }),
            }),
          })
        await whileWaiting(
          (tx) =>
            tx.$queryRaw`SELECT 1 FROM "File" WHERE "id" = 'file-1' FOR UPDATE`,
          change,
          // While it waits for the first, it holds none of the others.
          (tx) =>
            tx.$queryRaw`SELECT 1 FROM "File" WHERE "id" <> 'file-1' FOR UPDATE NOWAIT`
        )
      }
    )

    it.each(['indexExistingFiles', 'pauseIndexing'] as const)(
      'lets no role change commit between the check and what %s saves',
      async (name) => {
        const check = async () => {
          await expect(
            prisma.$transaction(async (other) => {
              await other.$executeRaw`SET LOCAL lock_timeout = '100ms'`
              await locks.lockRoleChanges(other)
            })
          ).rejects.toThrow(/lock timeout/)
        }
        await index[name](check)
      }
    )
  })

  describe('the instance, for an administrator', () => {
    const mcp = { enabled: true, administration: true }
    const mailOn = {
      enabled: true,
      smtp: { host: 'smtp.invalid', authentication: false },
      fromAddress: 'flare@example.com',
      publicUrl: ORIGIN,
    }
    beforeEach(async () => {
      await configure({ mcp }, { email: mailOn })
      await prisma.user.create({
        data: {
          id: 'boss',
          name: 'Boss',
          urlId: 'boss',
          uploadToken: 'legacy-boss',
          email: 'boss@example.com',
          password: 'not-a-real-hash',
          roles: {
            create: {
              name: 'Administrator',
              position: 100,
              systemKey: 'administrator',
              permissions: ['administrator'],
            },
          },
        },
      })
      await prisma.apiToken.create({
        data: {
          id: 'token-admin',
          userId: 'boss',
          name: 'Administration',
          hash: tokens.hashApiToken(ADMIN),
          scopes: [
            'mcp',
            'files:read',
            'files:content',
            'admin:read',
            'admin:users',
            'admin:content',
            'admin:settings',
          ],
          expiresAt: new Date(Date.now() + 24 * 3_600_000),
        },
      })
      await prisma.user.update({
        where: { id: 'sam' },
        data: { name: 'Quimby', email: 'quimby@example.com' },
      })
      await prisma.mailOutbox.createMany({
        data: [
          mail('notice', { lastError: 'Connection refused' }),
          mail('expired', { expiresAt: new Date(Date.now() - 1000) }),
          mail('orphan', { purpose: 'verify' }),
          mail('delivered', { status: 'sent' }),
        ],
      })
    })
    const mail = (id: string, data: object) => ({
      id,
      userId: 'sam',
      purpose: 'password_changed',
      recipient: 'quimby@example.com',
      payload: 'sealed',
      status: 'failed',
      ...data,
    })

    it('hears how it is doing, without names its connection may not read', async () => {
      const sams = { userId: 'sam', mimeType: 'image/png' }
      await prisma.file.createMany({
        data: [
          file('waiting', {
            ...sams,
            name: 'holiday.png',
            searchIndexPendingAt: new Date(),
          }),
          file('failed', { ...sams, name: 'passport.png', size: 4000 }),
        ],
      })
      await prisma.searchIndexFailure.create({
        data: {
          fileId: 'failed',
          userId: 'sam',
          error: 'The image could not be read',
          attempts: 3,
          gaveUpAt: new Date(),
        },
      })
      const { answer } = await answered('get_instance_status', {}, ADMIN)
      expect(answer).toMatchObject({
        health: {
          storage: { provider: 'local', files_bytes: 4001 * 1024 * 1024 },
          needs_attention: expect.arrayContaining([
            expect.objectContaining({
              title: expect.stringContaining('3 failed emails'),
            }),
          ]),
        },
        search_index: {
          waiting: 1,
          failed: 1,
          accounts: [{ id: 'sam', name: 'Quimby', waiting: 1, failed: 1 }],
          failures: [{ file: 'passport.png', will_retry: false }],
        },
        email_deliveries: { state: 'degraded', failed: 3, sent: 1 },
      })

      await prisma.apiToken.update({
        where: { id: 'token-admin' },
        data: { scopes: ['mcp', 'admin:read'] },
      })
      const { sent } = await answered('get_instance_status', {}, ADMIN)
      // Its connection may list accounts, but not other accounts' files.
      expect(sent).toContain('Quimby')
      for (const name of ['quimby', 'holiday', 'passport'])
        expect(sent).not.toContain(name)
      const role = await prisma.role.findFirstOrThrow({
        where: { systemKey: 'administrator' },
      })
      await prisma.role.update({
        where: { id: role.id },
        data: { systemKey: null, permissions: ['settings.read'] },
      })
      expect(
        (await answered('get_instance_status', {}, ADMIN)).sent
      ).not.toContain('Quimby')
    })

    it('sends failed emails again, but never one whose link is gone', async () => {
      const { answer } = await answered(
        'retry_emails',
        { messages: ['orphan', 'notice', 'expired', 'delivered', 'unknown'] },
        ADMIN
      )
      expect(answer).toEqual({
        queued: ['notice'],
        refused: ['orphan', 'expired', 'delivered', 'unknown'],
      })
      expect(
        await prisma.mailOutbox.findMany({
          where: { status: 'pending' },
          select: { id: true, lastError: true },
        })
      ).toEqual([{ id: 'notice', lastError: null }])
      expect(
        await refusal('retry_emails', { messages: ['notice'] }, ADMIN)
      ).toContain('None of')
      expect(await refusal('retry_emails', {}, ADMIN)).toContain(
        'expired or was replaced'
      )
      await prisma.mailOutbox.deleteMany({ where: { status: 'failed' } })
      expect(await refusal('retry_emails', {}, ADMIN)).toBe(
        'No email has failed.'
      )
    })

    it('sends a test, or a notice to an address the account left, only when asked for it', async () => {
      await prisma.mailOutbox.deleteMany()
      await prisma.mailOutbox.createMany({
        data: [
          mail('wanted', { recipient: 'Quimby@Example.com' }),
          mail('left', { recipient: 'quimby@old.example' }),
          mail('trial', { purpose: 'test', userId: null }),
          // This one is for the address that was left.
          mail('moved', {
            purpose: 'email_changed',
            recipient: 'quimby@old.example',
          }),
        ],
      })
      const { answer } = await answered('retry_emails', {}, ADMIN)
      expect([...(answer.queued as string[])].sort()).toEqual([
        'moved',
        'wanted',
      ])
      expect(await refusal('retry_emails', {}, ADMIN)).toContain(
        'sent again only by its ID'
      )
      const messages = ['left', 'trial']
      expect(
        (await answered('retry_emails', { messages }, ADMIN)).answer
      ).toEqual({ queued: expect.arrayContaining(messages) })
    })

    it('takes _ and % in a name for themselves', async () => {
      const person = (id: string, name: string) => ({
        id,
        urlId: id,
        uploadToken: `legacy-${id}`,
        name,
        email: `${name}@example.com`,
      })
      await prisma.user.create({ data: person('dot', 'john.doe') })
      for (const user of ['john_doe@example.com', 'john_doe', 'john%', '%'])
        for (const name of ['get_user', 'delete_user'])
          expect(await refusal(name, { user }, ADMIN)).toContain(
            'No account has that user ID, name or email'
          )
      await prisma.user.create({ data: person('line', 'john_doe') })
      expect(
        (await answered('get_user', { user: 'JOHN_DOE@example.com' }, ADMIN))
          .answer.user
      ).toMatchObject({ id: 'line' })
      expect(
        (await answered('list_users', { query: 'n_d' }, ADMIN)).answer
      ).toMatchObject({ total: 1, users: [{ id: 'line' }] })

      const { createShortLink, listAccountShortLinks, searchOwnShortLinks } =
        await import('@/lib/links/service')
      const to = 'https://example.com/100'
      for (const code of ['axb', 'a_b'])
        expect(await createShortLink('alex', to, code)).toMatchObject({
          shortCode: code,
        })
      const found = await searchOwnShortLinks('alex', 'a_b', 5)
      expect(found.map(({ shortCode }) => shortCode)).toEqual(['a_b'])
      expect(
        await listAccountShortLinks('alex', {
          page: 1,
          limit: 10,
          search: '0%',
        })
      ).toMatchObject({ pagination: { total: 0 } })
    })

    it('reaches the failed emails behind any number that cannot be sent', async () => {
      const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute))
      await prisma.mailOutbox.deleteMany()
      await prisma.mailOutbox.createMany({
        data: [
          // The newest 1,100 are links that ended, as after a long outage.
          ...Array.from({ length: 1100 }, (_, index) =>
            mail(`ended-${index}`, {
              createdAt: at(5000 + index),
              expiresAt: new Date(Date.now() - 1000),
            })
          ),
          ...Array.from({ length: 103 }, (_, index) =>
            mail(`good-${index}`, { createdAt: at(index) })
          ),
        ],
      })
      const good = (from: number, to: number) =>
        Array.from(
          { length: from - to },
          (_, index) => `good-${from - 1 - index}`
        )
      const first = await answered('retry_emails', {}, ADMIN)
      expect(first.answer).toEqual({ queued: good(103, 3), more: true })
      const rest = await answered('retry_emails', {}, ADMIN)
      expect(rest.answer).toEqual({ queued: good(3, 0) })
      expect(
        await prisma.mailOutbox.count({ where: { status: 'pending' } })
      ).toBe(103)
    })

    it('queues no email once its role lost the permission while the call waited', async () => {
      const administrator = await prisma.role.findFirstOrThrow({
        where: { systemKey: 'administrator' },
      })
      const text = await whileWaiting(
        async (tx) => {
          await locks.lockRoleChanges(tx)
          await tx.role.update({
            where: { id: administrator.id },
            data: { systemKey: null, permissions: ['settings.read'] },
          })
        },
        () => refusal('retry_emails', {}, ADMIN)
      )
      expect(text).toContain('settings.email')
      expect(
        await prisma.mailOutbox.count({ where: { status: 'pending' } })
      ).toBe(0)
    })

    it('is told that email is off, not that its messages are gone', async () => {
      await configure({ mcp }, { email: { ...mailOn, enabled: false } })
      expect(
        await refusal('retry_emails', { messages: ['notice'] }, ADMIN)
      ).toContain('Email delivery is disabled')
    })

    it.each<[Record<string, unknown>, string[]]>([
      [{}, ['clip', 'photo', 'report']],
      [{ type: 'image' }, ['photo']],
      [{ type: 'application/pdf' }, ['report']],
      [{ visibility: 'private' }, ['report']],
      [{ query: '50%' }, ['clip']],
      [{ query: 'REPORT', visibility: 'private' }, ['report']],
    ])(
      "downloads what it finds in another account's files with %j",
      async (filters, expected) => {
        await prisma.file.createMany({
          data: [
            file('photo', { mimeType: 'image/png' }),
            file('report', {
              name: 'Report.pdf',
              mimeType: 'application/pdf',
              visibility: 'PRIVATE',
            }),
            file('clip', { name: 'cut 50%.mp4', mimeType: 'video/mp4' }),
          ].map((made) => ({ ...made, userId: 'sam' })),
        })
        await prisma.file.create({ data: file('own', { name: 'Report.pdf' }) })
        const account = 'quimby@example.com'
        const found = await answered(
          'search_files',
          { account, ...filters },
          ADMIN
        )
        const set = await answered(
          'create_download_url',
          { account, matching: filters },
          ADMIN
        )
        expect(set.answer.files).toBe(expected.length)
        const lines = await (await fetchUrl(set.answer.url as string)).text()
        const listed = lines
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).id)
        expect(listed.toSorted()).toEqual(expected)
        expect(
          (found.answer.files as { id: string }[])
            .map(({ id }) => id)
            .toSorted()
        ).toEqual(expected)
      }
    )
  })
})
