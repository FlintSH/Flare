import type { Prisma } from '@prisma/client'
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

import type { ToolName } from '@/lib/mcp/catalog'

import { contextFor, toolNamed } from './harness'

// The MCP endpoint never asks for a browser session; this proves it.
const session = vi.hoisted(() => ({ read: vi.fn(async () => null) }))
vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: session.read,
}))
// A passkey is registered here without an authenticator: the one check a
// real device answers is stood in for, and everything else is the library.
const webauthn = vi.hoisted(() => ({ verify: vi.fn() }))
vi.mock('@simplewebauthn/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@simplewebauthn/server')>()),
  verifyRegistrationResponse: webauthn.verify,
}))

const databaseUrl = process.env.FLARE_MCP_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

const ORIGIN = 'https://files.example.com'
const TRANSFER_PREFIX = `${ORIGIN}/api/mcp/transfer/`

/** A transfer URL of this instance: the fixed address, then a 43-character secret. */
const isTransferUrl = (url: string) =>
  url.startsWith(TRANSFER_PREFIX) &&
  /^[A-Za-z0-9_-]{43}$/.test(url.slice(TRANSFER_PREFIX.length))
const TOKEN = 'flr_database-suite-agent-token-0123456789abcdefghij'
const OTHER_TOKEN = 'flr_database-suite-other-token-0123456789abcdefghij'
const SCRIPT_TOKEN = 'flr_database-suite-script-token-0123456789abcdefghi'

type Settings = typeof import('@/lib/config').DEFAULT_CONFIG.settings

suite.sequential('MCP against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let auth: typeof import('@/lib/mcp/auth')
  let transfer: typeof import('@/lib/mcp/transfer')
  let settings: typeof import('@/lib/mcp/settings')
  let route: typeof import('@/app/api/mcp/route')
  let tokens: typeof import('@/lib/integrations/tokens')
  let config: typeof import('@/lib/config')
  let audit: typeof import('@/lib/audit')
  let locks: typeof import('@/lib/database/locks')
  let storageModule: typeof import('@/lib/storage')
  let targetProvider: typeof import('@/lib/storage/target-provider')
  let codec: typeof import('@/lib/archives/codec')
  let webhooks: typeof import('@/lib/integrations/webhooks')
  let transferRoute: typeof import('@/app/api/mcp/transfer/[ticket]/route')
  const events: Prisma.AuditEventCreateManyInput[] = []

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    // The suite's own database, or a numbered copy of it for a second checkout.
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      // A worker sharing a checkout gets a lettered copy of its own.
      !/^\/flare_mcp\d*_test(_[a-z])?$/.test(url.pathname)
    )
      throw new Error('Use the disposable local flare_mcp_test database')
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv('NEXTAUTH_URL', ORIGIN)
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'database-suite-session-secret-of-at-least-32-characters'
    )
    vi.stubEnv('FLARE_CORS_ORIGINS', '')
    prisma = (await import('@/lib/database/prisma')).prisma
    audit = await import('@/lib/audit')
    config = await import('@/lib/config')
    tokens = await import('@/lib/integrations/tokens')
    auth = await import('@/lib/mcp/auth')
    transfer = await import('@/lib/mcp/transfer')
    settings = await import('@/lib/mcp/settings')
    route = await import('@/app/api/mcp/route')
    locks = await import('@/lib/database/locks')
    storageModule = await import('@/lib/storage')
    targetProvider = await import('@/lib/storage/target-provider')
    codec = await import('@/lib/archives/codec')
    webhooks = await import('@/lib/integrations/webhooks')
    transferRoute = await import('@/app/api/mcp/transfer/[ticket]/route')
    audit.configureAuditWriter(async (event) => {
      events.push(event)
    })
  })

  beforeEach(async () => {
    await audit.auditSettled()
    session.read.mockClear()
    // Users take their tokens, files, folders, tags and transfers with them,
    // and the agents they signed in. Registered clients belong to nobody.
    await prisma.user.deleteMany()
    await prisma.oAuthClient.deleteMany()
    await prisma.authRateLimit.deleteMany()
    await prisma.role.deleteMany()
    await prisma.config.deleteMany()
    await prisma.event.deleteMany()
    await prisma.role.create({
      data: {
        name: 'Everyone',
        description: 'Base permissions for every account.',
        color: '#64748b',
        position: 0,
        systemKey: 'everyone',
        permissions: ['files.read', 'links.read'],
      },
    })
    for (const id of ['mcp-alex', 'mcp-sam'])
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: `legacy-${id}` },
      })
    await prisma.apiToken.createMany({
      data: [
        {
          id: 'token-agent',
          userId: 'mcp-alex',
          name: 'Agent',
          hash: tokens.hashApiToken(TOKEN),
          scopes: ['files:read', 'files:content', 'mcp'],
        },
        {
          id: 'token-other',
          userId: 'mcp-alex',
          name: 'Second agent',
          hash: tokens.hashApiToken(OTHER_TOKEN),
          scopes: ['files:read', 'files:content', 'mcp'],
        },
        {
          id: 'token-script',
          userId: 'mcp-alex',
          name: 'Script',
          hash: tokens.hashApiToken(SCRIPT_TOKEN),
          scopes: ['files:read', 'files:upload'],
        },
      ],
    })
    events.length = 0
  })

  afterAll(async () => {
    await audit?.auditSettled()
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  const bearer = (token: string, cookie?: string) =>
    new Request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(cookie ? { cookie } : {}),
      },
    })
  async function principalOf(token = TOKEN) {
    const principal = await auth.authenticateAgent(bearer(token))
    if (!principal) throw new Error('The fixture token did not authenticate')
    return principal
  }
  const secretOf = (url: string) => url.slice(url.lastIndexOf('/') + 1)
  const rowOf = (url: string) =>
    prisma.agentTransfer.findUniqueOrThrow({
      where: { secretHash: tokens.hashApiToken(secretOf(url)) },
    })
  const expire = (where: Prisma.AgentTransferWhereInput) =>
    prisma.agentTransfer.updateMany({
      where,
      data: { expiresAt: new Date(Date.now() - 1000) },
    })

  // A test that fails part way must not leave anything held or running.
  const opens: Array<() => void> = []
  const running: Promise<unknown>[] = []
  afterEach(async () => {
    for (const open of opens.splice(0)) open()
    await Promise.allSettled(running.splice(0))
    vi.restoreAllMocks()
  })
  /** A door the test opens when it wants the other side to go on. */
  function door() {
    let open!: () => void
    const opened = new Promise<void>((resolve) => (open = resolve))
    opens.push(open)
    return { open, opened }
  }
  /** The promise, with a rejection nobody has looked at yet left alone. */
  const quiet = <T>(promise: Promise<T>) => {
    running.push(promise.catch(() => {}))
    return promise
  }
  /** Resolves once this many database sessions are waiting for a lock. */
  async function untilWaiting(count = 1) {
    for (let attempt = 0; attempt < 500; attempt++) {
      const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS "waiting" FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
      `
      if (waiting >= count) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('Nothing came to wait for a lock')
  }

  /** Saves the default settings with `change` made to them, past every check. */
  const saveSettings = (change: (settings: Settings) => void) => {
    const document = structuredClone(config.DEFAULT_CONFIG)
    change(document.settings)
    const value = document as Prisma.InputJsonValue
    return prisma.config.upsert({
      where: { key: 'flare_config' },
      create: { key: 'flare_config', value },
      update: { value },
    })
  }
  const enable = (enabled: boolean) =>
    saveSettings(({ general }) => {
      general.mcp.enabled = enabled
    })

  /** One tool call through the real route, as a 2026-07-28 client sends it. */
  async function callTool(
    name: string,
    args: Record<string, unknown>,
    token = TOKEN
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
    return {
      status: response.status,
      headers: response.headers,
      body: await response.json(),
    }
  }
  /** The tools as the agent with this token calls them. */
  const agentWith = (token: string) => {
    const call = async (name: string, args: Record<string, unknown>) => {
      const { status, body } = await callTool(name, args, token)
      expect(status).toBe(200)
      return body.result as {
        isError?: boolean
        content: { text: string }[]
        structuredContent?: Record<string, never>
      }
    }
    return {
      callTool: call,
      /** A refused call: its words, which must say the rule. */
      async refused(name: string, args: Record<string, unknown>) {
        const result = await call(name, args)
        expect(result.isError, result.content[0].text).toBe(true)
        return result.content[0].text
      },
    }
  }

  /**
   * Runs `call` while another transaction holds the role lock, as a role or
   * settings save in the browser does. Once the call waits for that lock, so
   * it has made every read before its own transaction, the other transaction
   * makes `edit` and commits; the call then judges the committed state.
   */
  async function whileEditing<T>(
    edit: (tx: Prisma.TransactionClient) => Promise<unknown>,
    call: () => Promise<T>
  ): Promise<T> {
    const locked = door()
    const release = door()
    const editor = prisma.$transaction(
      async (tx) => {
        await locks.lockRoleChanges(tx)
        locked.open()
        await release.opened
        await edit(tx)
      },
      { timeout: 20_000 }
    )
    await locked.opened
    const pending = quiet(call())
    await untilWaiting()
    release.open()
    await editor
    return pending
  }

  /**
   * Object storage kept in memory. `written` runs when a file has been
   * stored and before its upload is answered, `read` before one is read back.
   */
  function memoryStorage(
    hooks: {
      written?: () => unknown
      read?: (path: string) => unknown
    } = {}
  ) {
    const objects = new Map<string, Buffer>()
    const stored = (path: string) => {
      const bytes = objects.get(path)
      if (!bytes) throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return bytes
    }
    const storage = {
      kind: 's3',
      target: {
        provider: 's3',
        bucket: 'database-suite',
        region: 'us-east-1',
        endpoint: '',
        forcePathStyle: false,
      },
      async uploadStream(stream: AsyncIterable<Uint8Array>, path: string) {
        const chunks: Buffer[] = []
        for await (const chunk of stream) chunks.push(Buffer.from(chunk))
        objects.set(path, Buffer.concat(chunks))
        await hooks.written?.()
        return { size: stored(path).length }
      },
      async uploadFile(bytes: Buffer, path: string) {
        objects.set(path, bytes)
      },
      async getFileStream(
        path: string,
        range: { start?: number; end?: number } = {}
      ) {
        const { Readable } = await import('node:stream')
        await hooks.read?.(path)
        const { start = 0, end = Infinity } = range
        return Readable.from([stored(path).subarray(start, end + 1)])
      },
      getFileSize: async (path: string) => stored(path).length,
      getPublicUrl: async () => null,
      async deleteFile(path: string) {
        objects.delete(path)
      },
    } as never
    vi.spyOn(storageModule, 'getStorageProvider').mockResolvedValue(storage)
    vi.spyOn(targetProvider, 'getStorageProviderForTarget').mockResolvedValue(
      storage
    )
    return objects
  }
  /** A file of an account, with its bytes in that storage. */
  function storeFile(
    objects: Map<string, Buffer>,
    id: string,
    userId: string,
    bytes: Buffer,
    data: Partial<Prisma.FileUncheckedCreateInput> = {}
  ) {
    const name = data.name ?? `${id}.txt`
    const path = `uploads/${userId}/${id}/${name}`
    objects.set(path, bytes)
    return prisma.file.create({
      data: {
        id,
        userId,
        name,
        urlPath: `/${userId}/${name}`,
        mimeType: 'text/plain',
        size: bytes.length / 1024 ** 2,
        path,
        ...data,
      },
    })
  }

  /** A real ZIP of these entries, made by the codec the app extracts with. */
  async function zipOf(entries: { path: string; data: string | Buffer }[]) {
    const { mkdtemp, readFile, rm, writeFile } =
      await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const directory = await mkdtemp(join(tmpdir(), 'mcp-suite-'))
    try {
      const inputs = []
      for (const [index, entry] of entries.entries()) {
        const localPath = join(directory, `entry-${index}`)
        await writeFile(localPath, entry.data)
        inputs.push({
          path: entry.path,
          localPath,
          size: Buffer.byteLength(entry.data),
        })
      }
      const output = join(directory, 'made.zip')
      await codec.createArchive(output, 'zip', inputs)
      return await readFile(output)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  describe('authenticateAgent', () => {
    it('accepts a real token row that carries the marker, as its account and role', async () => {
      const principal = await principalOf()
      expect(principal.user).toMatchObject({
        id: 'mcp-alex',
        urlId: 'mcp-alex',
        credential: 'token',
        apiToken: {
          id: 'token-agent',
          scopes: ['files:read', 'files:content', 'mcp'],
          profileId: null,
        },
      })
      expect(principal.name).toBe('mcp-alex')
      expect(principal.scopes).toEqual(['files:read', 'files:content'])
      expect(principal.credentialKey).toBe('token:token-agent')
      // What the Everyone role in the database holds, and nothing more.
      expect(principal.can('files.read')).toBe(true)
      expect(principal.can('links.read')).toBe(true)
      expect(principal.can('files.delete')).toBe(false)
      expect(session.read).not.toHaveBeenCalled()
    })

    it('records the use on the token row', async () => {
      const before = new Date()
      await principalOf()
      const row = await prisma.apiToken.findUniqueOrThrow({
        where: { id: 'token-agent' },
      })
      expect(row.lastUsedAt!.getTime()).toBeGreaterThanOrEqual(
        before.getTime() - 1000
      )
    })

    it('follows a role the account was given', async () => {
      await prisma.role.create({
        data: {
          name: 'Editors',
          position: 10,
          permissions: ['files.update', 'folders.manage'],
          users: { connect: { id: 'mcp-alex' } },
        },
      })
      const principal = await principalOf()
      expect(principal.can('files.update')).toBe(true)
      expect(principal.can('folders.manage')).toBe(true)
      expect(principal.can('files.read')).toBe(true)
      expect(principal.can('tags.manage')).toBe(false)
    })

    it('refuses the token once it is revoked or expired, and the transfers made for it', async () => {
      const principal = await principalOf()
      expect(
        await auth.credentialPrincipal(principal.credentialKey)
      ).not.toBeNull()
      await prisma.apiToken.update({
        where: { id: 'token-agent' },
        data: { revokedAt: new Date() },
      })
      expect(await auth.authenticateAgent(bearer(TOKEN))).toBeNull()
      expect(await auth.credentialPrincipal(principal.credentialKey)).toBeNull()

      await prisma.apiToken.update({
        where: { id: 'token-agent' },
        data: { revokedAt: null, expiresAt: new Date(Date.now() - 1000) },
      })
      expect(await auth.authenticateAgent(bearer(TOKEN))).toBeNull()
      expect(await auth.credentialPrincipal(principal.credentialKey)).toBeNull()
    })

    it('stops serving a credential whose marker was removed', async () => {
      const principal = await principalOf()
      await prisma.apiToken.update({
        where: { id: 'token-agent' },
        data: { scopes: ['files:read', 'files:content'] },
      })
      expect(await auth.authenticateAgent(bearer(TOKEN))).toBeNull()
      expect(await auth.credentialPrincipal(principal.credentialKey)).toBeNull()
    })
  })

  describe('transfer URLs', () => {
    it('store a digest of the secret, never the secret', async () => {
      const principal = await principalOf()
      const made = await transfer.createDownloadUrl(principal, ORIGIN, 'file-1')
      expect(isTransferUrl(made.url)).toBe(true)
      const secret = secretOf(made.url)
      const rows = await prisma.agentTransfer.findMany()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        userId: 'mcp-alex',
        credential: 'token:token-agent',
        kind: 'download',
        fileId: 'file-1',
        claimedAt: null,
        secretHash: tokens.hashApiToken(secret),
      })
      expect(JSON.stringify(rows)).not.toContain(secret)
      // Ten minutes for a download.
      const lifetime = rows[0].expiresAt.getTime() - Date.now()
      expect(lifetime).toBeGreaterThan(9 * 60_000)
      expect(lifetime).toBeLessThanOrEqual(10 * 60_000)
      expect(made.expires_at).toBe(rows[0].expiresAt.toISOString())
    })

    it('find a transfer by its secret, only as the kind it was made for and until it expires', async () => {
      const principal = await principalOf()
      const download = await transfer.createDownloadUrl(
        principal,
        ORIGIN,
        'file-1'
      )
      const upload = await transfer.createUploadUrl(principal, ORIGIN, {
        filename: 'notes.txt',
        options: { visibility: 'PRIVATE' },
        passwordHash: null,
      })
      const found = await transfer.findTransfer(
        secretOf(download.url),
        'download'
      )
      expect(found).toMatchObject({ kind: 'download', fileId: 'file-1' })
      expect(
        await transfer.findTransfer(secretOf(download.url), 'upload')
      ).toBeNull()

      const uploadRow = await transfer.findTransfer(
        secretOf(upload.url),
        'upload'
      )
      expect(uploadRow).toMatchObject({ kind: 'upload', fileId: null })
      expect(transfer.uploadOf(uploadRow!)).toEqual({
        filename: 'notes.txt',
        options: { visibility: 'PRIVATE' },
        passwordHash: null,
      })
      expect(
        await transfer.findTransfer(secretOf(upload.url), 'download')
      ).toBeNull()
      // Fifteen minutes for an upload to start.
      const lifetime = uploadRow!.expiresAt.getTime() - Date.now()
      expect(lifetime).toBeGreaterThan(14 * 60_000)
      expect(lifetime).toBeLessThanOrEqual(15 * 60_000)

      for (const wrong of [
        '',
        'short',
        `${secretOf(download.url)}x`,
        'A'.repeat(43),
        tokens.hashApiToken(secretOf(download.url)),
      ])
        expect(await transfer.findTransfer(wrong, 'download')).toBeNull()

      await expire({ id: found!.id })
      expect(
        await transfer.findTransfer(secretOf(download.url), 'download')
      ).toBeNull()
    })

    it('give an upload URL to exactly one of several simultaneous claims', async () => {
      const principal = await principalOf()
      for (let round = 0; round < 10; round++) {
        const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
          options: {},
        })
        const { id } = await rowOf(url)
        const claims = await Promise.all(
          Array.from({ length: 8 }, () => transfer.claimUpload(id))
        )
        expect(
          claims.filter(Boolean),
          `round ${round}: ${claims.join(', ')}`
        ).toHaveLength(1)
        expect((await rowOf(url)).claimedAt).toBeInstanceOf(Date)
        // Later claims are refused too.
        expect(await transfer.claimUpload(id)).toBe(false)
      }
    })

    it('give exactly one of two simultaneous claims the URL', async () => {
      const principal = await principalOf()
      const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      const { id } = await rowOf(url)
      const claims = await Promise.all([
        transfer.claimUpload(id),
        transfer.claimUpload(id),
      ])
      expect(claims.sort()).toEqual([false, true])
    })

    it('let a released upload URL be claimed again, once', async () => {
      const principal = await principalOf()
      const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      const { id } = await rowOf(url)
      expect(await transfer.claimUpload(id)).toBe(true)
      await transfer.releaseUpload(id)
      expect((await rowOf(url)).claimedAt).toBeNull()
      const again = await Promise.all([
        transfer.claimUpload(id),
        transfer.claimUpload(id),
        transfer.claimUpload(id),
      ])
      expect(again.filter(Boolean)).toHaveLength(1)
    })

    it('refuse to claim an expired upload URL, or one that does not exist', async () => {
      const principal = await principalOf()
      const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      const { id } = await rowOf(url)
      await expire({ id })
      expect(await transfer.claimUpload(id)).toBe(false)
      expect(await transfer.claimUpload('no-such-transfer')).toBe(false)
      // Releasing or using up something that is gone is not an error.
      await transfer.releaseUpload('no-such-transfer')
      await prisma.$transaction((tx) =>
        transfer.consumeUpload(tx, 'no-such-transfer')
      )
    })

    it('remove an upload URL with the transaction that publishes its file, or not at all', async () => {
      const principal = await principalOf()
      const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      const { id } = await rowOf(url)
      await transfer.claimUpload(id)
      // A publication that rolls back leaves the URL to be released.
      await expect(
        prisma.$transaction(async (tx) => {
          await transfer.consumeUpload(tx, id)
          throw new Error('publication failed')
        })
      ).rejects.toThrow('publication failed')
      expect((await rowOf(url)).claimedAt).toBeInstanceOf(Date)
      await transfer.releaseUpload(id)
      expect(await transfer.claimUpload(id)).toBe(true)

      // Published: the URL is gone with the same commit, so it names nothing
      // and no later request can claim it and publish a second file.
      await prisma.$transaction((tx) => transfer.consumeUpload(tx, id))
      expect(await prisma.agentTransfer.count()).toBe(0)
      expect(await transfer.findTransfer(secretOf(url), 'upload')).toBeNull()
      expect(await transfer.claimUpload(id)).toBe(false)
      // Releasing it afterwards, as a late failure path might, brings nothing back.
      await transfer.releaseUpload(id)
      expect(await prisma.agentTransfer.count()).toBe(0)
      expect(await transfer.claimUpload(id)).toBe(false)
    })

    it('let only the request that claimed an upload URL publish with it', async () => {
      const principal = await principalOf()
      const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      const { id } = await rowOf(url)
      // Two uploads arrive together; one wins the claim and publishes.
      const [first, second] = await Promise.all([
        transfer.claimUpload(id),
        transfer.claimUpload(id),
      ])
      expect([first, second].filter(Boolean)).toHaveLength(1)
      await prisma.$transaction((tx) => transfer.consumeUpload(tx, id))
      // The loser, retrying after the winner is done, finds no URL at all.
      expect(await transfer.findTransfer(secretOf(url), 'upload')).toBeNull()
      expect(await transfer.claimUpload(id)).toBe(false)
    })

    const LINKS_FULL = (cap: number) =>
      `This connection already has ${cap} download links waiting. Wait a few minutes for them to expire.`
    const UPLOADS_FULL = (cap: number) =>
      `This connection already has ${cap} upload URLs waiting. Use them, or wait: one that was never used expires 15 minutes after it was made, and one whose upload never finished after 24 hours.`

    it('refuse another download link once a credential has the most it may have waiting, and still make upload URLs', async () => {
      const principal = await principalOf()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      // The number the design gives a credential.
      expect(cap).toBe(20)
      for (let made = 0; made < cap; made++)
        await transfer.createDownloadUrl(principal, ORIGIN, `file-${made}`)
      await expect(
        transfer.createDownloadUrl(principal, ORIGIN, 'one-too-many')
      ).rejects.toThrow(LINKS_FULL(cap))
      expect(await prisma.agentTransfer.count()).toBe(cap)

      // Uploads are counted apart: all twenty are still to be had.
      for (let made = 0; made < cap; made++)
        await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      await expect(
        transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      ).rejects.toThrow(UPLOADS_FULL(cap))
      await expect(
        transfer.createDownloadUrl(principal, ORIGIN, 'one-too-many')
      ).rejects.toThrow(LINKS_FULL(cap))
      expect(
        await prisma.agentTransfer.groupBy({
          by: ['kind'],
          _count: true,
          orderBy: { kind: 'asc' },
        })
      ).toEqual([
        { kind: 'download', _count: cap },
        { kind: 'upload', _count: cap },
      ])

      // The cap is each credential's own: the account's other token is free.
      const other = await principalOf(OTHER_TOKEN)
      expect(other.credentialKey).toBe('token:token-other')
      await transfer.createDownloadUrl(other, ORIGIN, 'file-1')
      await transfer.createUploadUrl(other, ORIGIN, { options: {} })
      expect(
        await prisma.agentTransfer.count({
          where: { credential: 'token:token-other' },
        })
      ).toBe(2)
    })

    it('refuse another upload URL at the cap, and still make download links', async () => {
      const principal = await principalOf()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      for (let made = 0; made < cap; made++)
        await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      await expect(
        transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      ).rejects.toThrow(UPLOADS_FULL(cap))
      // Reading files is not held up by upload URLs that wait.
      const link = await transfer.createDownloadUrl(principal, ORIGIN, 'file-1')
      expect(
        await transfer.findTransfer(secretOf(link.url), 'download')
      ).not.toBeNull()
      expect(await prisma.agentTransfer.count()).toBe(cap + 1)
    })

    it('make room again as URLs are used up or expire, clearing the expired rows', async () => {
      const principal = await principalOf()
      const other = await principalOf(OTHER_TOKEN)
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      const urls: string[] = []
      for (let made = 0; made < cap; made++)
        urls.push(
          (await transfer.createUploadUrl(principal, ORIGIN, { options: {} }))
            .url
        )
      await transfer.createUploadUrl(other, ORIGIN, { options: {} })
      await expect(
        transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      ).rejects.toThrow(UPLOADS_FULL(cap))

      // An upload URL that published its file frees one place.
      const used = await rowOf(urls[0])
      await transfer.claimUpload(used.id)
      await prisma.$transaction((tx) => transfer.consumeUpload(tx, used.id))
      await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      await expect(
        transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      ).rejects.toThrow(UPLOADS_FULL(cap))

      // Three expire, and so does the other credential's.
      const expired = await Promise.all(urls.slice(1, 4).map(rowOf))
      await expire({ id: { in: expired.map((row) => row.id) } })
      await expire({ credential: 'token:token-other' })
      await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      // Making one cleared this credential's expired rows, and only its own.
      expect(
        await prisma.agentTransfer.count({
          where: { id: { in: expired.map((row) => row.id) } },
        })
      ).toBe(0)
      expect(
        await prisma.agentTransfer.count({
          where: { credential: 'token:token-agent' },
        })
      ).toBe(cap - 2)
      expect(
        await prisma.agentTransfer.count({
          where: { credential: 'token:token-other' },
        })
      ).toBe(1)
    })

    it('clear expired URLs of both kinds when either kind is made', async () => {
      const principal = await principalOf()
      const link = await transfer.createDownloadUrl(principal, ORIGIN, 'old')
      const upload = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      await expire({ credential: 'token:token-agent' })
      await transfer.createDownloadUrl(principal, ORIGIN, 'new')
      expect(await prisma.agentTransfer.findMany()).toEqual([
        expect.objectContaining({ kind: 'download', fileId: 'new' }),
      ])
      expect(
        await transfer.findTransfer(secretOf(link.url), 'download')
      ).toBeNull()
      expect(
        await transfer.findTransfer(secretOf(upload.url), 'upload')
      ).toBeNull()
    })

    it('never go past the cap of either kind, however many are asked for at once', async () => {
      const principal = await principalOf()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      // Thirty of each kind, interleaved.
      const asked = await Promise.allSettled(
        Array.from({ length: cap * 3 }, (_, index) =>
          index % 2
            ? transfer.createDownloadUrl(principal, ORIGIN, `file-${index}`)
            : transfer.createUploadUrl(principal, ORIGIN, { options: {} })
        )
      )
      const made = asked.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      const refused = asked.flatMap((result) =>
        result.status === 'rejected' ? [String(result.reason?.message)] : []
      )
      expect(made).toHaveLength(cap * 2)
      for (const kind of ['download', 'upload'])
        expect(
          await prisma.agentTransfer.count({ where: { kind } }),
          kind
        ).toBe(cap)
      // Every other call was refused for its cap, not by a lock or a timeout.
      expect(refused).toHaveLength(cap)
      expect(new Set(refused)).toEqual(
        new Set([LINKS_FULL(cap), UPLOADS_FULL(cap)])
      )
      // Each URL that was handed out names a row of its own.
      const rows = await Promise.all(made.map(({ url }) => rowOf(url)))
      expect(new Set(rows.map((row) => row.id)).size).toBe(cap * 2)
    })

    it('never go past the cap when sixty download links are asked for at once', async () => {
      const principal = await principalOf()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      const asked = await Promise.allSettled(
        Array.from({ length: cap * 3 }, (_, index) =>
          transfer.createDownloadUrl(principal, ORIGIN, `file-${index}`)
        )
      )
      expect(
        asked.filter((result) => result.status === 'fulfilled')
      ).toHaveLength(cap)
      expect(await prisma.agentTransfer.count()).toBe(cap)
      const reasons = new Set(
        asked.flatMap((result) =>
          result.status === 'rejected' ? [String(result.reason?.message)] : []
        )
      )
      expect(reasons).toEqual(new Set([LINKS_FULL(cap)]))
    })

    it('count each credential on its own when two ask at once', async () => {
      const principal = await principalOf()
      const other = await principalOf(OTHER_TOKEN)
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      const asked = await Promise.allSettled(
        Array.from({ length: cap * 3 }, (_, index) =>
          transfer.createDownloadUrl(
            index % 2 ? principal : other,
            ORIGIN,
            `file-${index}`
          )
        )
      )
      // Thirty calls each: twenty succeed for each credential.
      expect(
        asked.filter((result) => result.status === 'fulfilled')
      ).toHaveLength(cap * 2)
      for (const credential of ['token:token-agent', 'token:token-other'])
        expect(
          await prisma.agentTransfer.count({ where: { credential } }),
          credential
        ).toBe(cap)
    })

    it('make room for exactly as many as expired when many are asked for at once', async () => {
      const principal = await principalOf()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      for (let made = 0; made < cap; made++)
        await transfer.createDownloadUrl(principal, ORIGIN, `file-${made}`)
      const some = await prisma.agentTransfer.findMany({ take: 5 })
      await expire({ id: { in: some.map((row) => row.id) } })
      const asked = await Promise.allSettled(
        Array.from({ length: 15 }, (_, index) =>
          transfer.createDownloadUrl(principal, ORIGIN, `again-${index}`)
        )
      )
      expect(
        asked.filter((result) => result.status === 'fulfilled')
      ).toHaveLength(5)
      expect(await prisma.agentTransfer.count()).toBe(cap)
      expect(
        await prisma.agentTransfer.count({
          where: { id: { in: some.map((row) => row.id) } },
        })
      ).toBe(0)
    })

    it('delete expired transfers in the sweep, and nothing else', async () => {
      const principal = await principalOf()
      const other = await principalOf(OTHER_TOKEN)
      const kept = await transfer.createDownloadUrl(principal, ORIGIN, 'kept')
      const gone = [
        await transfer.createDownloadUrl(principal, ORIGIN, 'gone-1'),
        await transfer.createUploadUrl(principal, ORIGIN, { options: {} }),
        await transfer.createDownloadUrl(other, ORIGIN, 'gone-2'),
      ]
      const rows = await Promise.all(gone.map(({ url }) => rowOf(url)))
      await expire({ id: { in: rows.map((row) => row.id) } })

      expect(await transfer.deleteExpiredTransfers()).toBe(3)
      expect(await prisma.agentTransfer.findMany()).toEqual([
        expect.objectContaining({ fileId: 'kept' }),
      ])
      expect(await transfer.deleteExpiredTransfers()).toBe(0)
      expect(
        await transfer.findTransfer(secretOf(kept.url), 'download')
      ).not.toBeNull()

      // `now` decides what has expired: a row ending at that instant has.
      const { expiresAt } = await rowOf(kept.url)
      expect(
        await transfer.deleteExpiredTransfers(new Date(expiresAt.getTime() - 1))
      ).toBe(0)
      expect(await transfer.deleteExpiredTransfers(expiresAt)).toBe(1)
      expect(await prisma.agentTransfer.count()).toBe(0)
    })

    describe('for an entry of an archive', () => {
      const LINKS_FULL = (cap: number) =>
        `This connection already has ${cap} download links waiting. Wait a few minutes for them to expire.`

      it('keep the archive and the entry, and are found only as an entry link', async () => {
        const principal = await principalOf()
        const byPath = await transfer.createEntryUrl(
          principal,
          ORIGIN,
          'file-1',
          { path: 'docs/readme.md' }
        )
        const byPosition = await transfer.createEntryUrl(
          principal,
          ORIGIN,
          'file-1',
          { position: 7 }
        )
        expect(isTransferUrl(byPath.url)).toBe(true)
        const row = await rowOf(byPath.url)
        expect(row).toMatchObject({
          userId: 'mcp-alex',
          credential: 'token:token-agent',
          kind: 'archive-entry',
          fileId: 'file-1',
          options: { entry: { path: 'docs/readme.md' } },
          claimedAt: null,
        })
        expect(transfer.entryOf(row)).toEqual({ path: 'docs/readme.md' })
        expect(transfer.entryOf(await rowOf(byPosition.url))).toEqual({
          position: 7,
        })
        // Ten minutes, as for the link to a file.
        const lifetime = row.expiresAt.getTime() - Date.now()
        expect(lifetime).toBeGreaterThan(9 * 60_000)
        expect(lifetime).toBeLessThanOrEqual(10 * 60_000)

        const secret = secretOf(byPath.url)
        expect(
          await transfer.findTransfer(secret, 'archive-entry')
        ).toMatchObject({ id: row.id })
        for (const kind of ['download', 'upload', 'export'] as const)
          expect(await transfer.findTransfer(secret, kind)).toBeNull()
        expect(
          await transfer.findTransfer(secret, [
            'download',
            'archive-entry',
            'export',
          ])
        ).toMatchObject({ id: row.id })
        await expire({ id: row.id })
        expect(await transfer.findTransfer(secret, 'archive-entry')).toBeNull()
      })

      it('make no row for an entry that is neither a path nor a position', async () => {
        const principal = await principalOf()
        for (const entry of [
          { path: '' },
          { position: -1 },
          { path: 'a.txt', position: 1 },
        ])
          await expect(
            transfer.createEntryUrl(principal, ORIGIN, 'file-1', entry as never)
          ).rejects.toThrow()
        expect(await prisma.agentTransfer.count()).toBe(0)
      })

      it('share the count of download links with links to files, and leave uploads and exports theirs', async () => {
        const principal = await principalOf()
        const cap = transfer.MAX_OUTSTANDING_TRANSFERS
        for (let made = 0; made < cap; made++)
          await (made % 2
            ? transfer.createDownloadUrl(principal, ORIGIN, `file-${made}`)
            : transfer.createEntryUrl(principal, ORIGIN, 'file-1', {
                position: made,
              }))
        // Twenty in all, ten of each: neither kind has another to give.
        await expect(
          transfer.createEntryUrl(principal, ORIGIN, 'file-1', { path: 'a' })
        ).rejects.toThrow(LINKS_FULL(cap))
        await expect(
          transfer.createDownloadUrl(principal, ORIGIN, 'one-too-many')
        ).rejects.toThrow(LINKS_FULL(cap))
        expect(
          await prisma.agentTransfer.groupBy({
            by: ['kind'],
            _count: true,
            orderBy: { kind: 'asc' },
          })
        ).toEqual([
          { kind: 'archive-entry', _count: cap / 2 },
          { kind: 'download', _count: cap / 2 },
        ])
        // Upload URLs and export URLs are counted apart from them.
        await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
        await transfer.createExportUrl(principal, ORIGIN)
        // And the account's other token has its own twenty.
        const other = await principalOf(OTHER_TOKEN)
        await transfer.createEntryUrl(other, ORIGIN, 'file-1', { path: 'a' })
        // An expired link of either kind makes room for one of either.
        const [first] = await prisma.agentTransfer.findMany({
          where: { kind: 'download', credential: 'token:token-agent' },
          take: 1,
        })
        await expire({ id: first.id })
        await transfer.createEntryUrl(principal, ORIGIN, 'file-1', {
          path: 'a',
        })
        await expect(
          transfer.createDownloadUrl(principal, ORIGIN, 'one-too-many')
        ).rejects.toThrow(LINKS_FULL(cap))
      })

      it('never go past the shared cap when links to files and to entries are asked for at once', async () => {
        const principal = await principalOf()
        const cap = transfer.MAX_OUTSTANDING_TRANSFERS
        const asked = await Promise.allSettled(
          Array.from({ length: cap * 3 }, (_, index) =>
            index % 2
              ? transfer.createDownloadUrl(principal, ORIGIN, `file-${index}`)
              : transfer.createEntryUrl(principal, ORIGIN, 'file-1', {
                  position: index,
                })
          )
        )
        expect(
          asked.filter((result) => result.status === 'fulfilled')
        ).toHaveLength(cap)
        expect(
          await prisma.agentTransfer.count({
            where: { kind: { in: ['download', 'archive-entry'] } },
          })
        ).toBe(cap)
        const reasons = new Set(
          asked.flatMap((result) =>
            result.status === 'rejected' ? [String(result.reason?.message)] : []
          )
        )
        expect(reasons).toEqual(new Set([LINKS_FULL(cap)]))
      })
    })

    describe('for the account export', () => {
      const EXPORTS_FULL = (cap: number) =>
        `This connection already has ${cap} export URLs waiting. Use one, or wait: one that was never used expires 15 minutes after it was made.`

      it('name nothing but the account, wait 15 minutes, and are found only as an export URL', async () => {
        const principal = await principalOf()
        const made = await transfer.createExportUrl(principal, ORIGIN)
        expect(isTransferUrl(made.url)).toBe(true)
        const row = await rowOf(made.url)
        expect(row).toMatchObject({
          userId: 'mcp-alex',
          credential: 'token:token-agent',
          kind: 'export',
          fileId: null,
          options: null,
          claimedAt: null,
        })
        const lifetime = row.expiresAt.getTime() - Date.now()
        expect(lifetime).toBeGreaterThan(14 * 60_000)
        expect(lifetime).toBeLessThanOrEqual(15 * 60_000)
        expect(made.expires_at).toBe(row.expiresAt.toISOString())
        expect(
          await transfer.findTransfer(secretOf(made.url), 'export')
        ).toMatchObject({ id: row.id })
        for (const kind of ['download', 'archive-entry', 'upload'] as const)
          expect(
            await transfer.findTransfer(secretOf(made.url), kind)
          ).toBeNull()
      })

      it('stop at twenty waiting, on a count of their own, however many are asked for at once', async () => {
        const principal = await principalOf()
        const cap = transfer.MAX_OUTSTANDING_TRANSFERS
        const asked = await Promise.allSettled(
          Array.from({ length: cap + 10 }, () =>
            transfer.createExportUrl(principal, ORIGIN)
          )
        )
        expect(
          asked.filter((result) => result.status === 'fulfilled')
        ).toHaveLength(cap)
        expect(
          new Set(
            asked.flatMap((result) =>
              result.status === 'rejected'
                ? [String(result.reason?.message)]
                : []
            )
          )
        ).toEqual(new Set([EXPORTS_FULL(cap)]))
        expect(
          await prisma.agentTransfer.count({ where: { kind: 'export' } })
        ).toBe(cap)
        // Reading and uploading are not held up by exports that wait.
        await transfer.createDownloadUrl(principal, ORIGIN, 'file-1')
        await transfer.createUploadUrl(principal, ORIGIN, { options: {} })
      })

      it('go to exactly one of several simultaneous claims, and stay taken while the export is sent', async () => {
        const principal = await principalOf()
        for (let round = 0; round < 5; round++) {
          const { url } = await transfer.createExportUrl(principal, ORIGIN)
          const { id } = await rowOf(url)
          const claims = await Promise.all(
            Array.from({ length: 8 }, () => transfer.claimExport(id))
          )
          expect(
            claims.filter(Boolean),
            `round ${round}: ${claims.join(', ')}`
          ).toHaveLength(1)
          const held = await rowOf(url)
          expect(held.claimedAt).toBeInstanceOf(Date)
          // Kept a day for the download that took it, and still counted.
          expect(held.expiresAt.getTime() - Date.now()).toBeGreaterThan(
            23 * 3_600_000
          )
          expect(await transfer.claimExport(id)).toBe(false)
          // The sweep an hour on leaves it to the download still running.
          expect(
            await transfer.deleteExpiredTransfers(
              new Date(Date.now() + 3_600_000)
            )
          ).toBe(0)
        }
        expect(
          await prisma.agentTransfer.count({ where: { kind: 'export' } })
        ).toBe(5)
      })

      it('are given back with the time they had when the export fails before it starts, and removed when its download ends', async () => {
        const principal = await principalOf()
        const { url } = await transfer.createExportUrl(principal, ORIGIN)
        const before = await rowOf(url)
        expect(await transfer.claimExport(before.id)).toBe(true)
        await transfer.releaseExport(before.id)
        const after = await rowOf(url)
        expect(after.claimedAt).toBeNull()
        // Fifteen minutes from when it was made, give or take the clocks.
        expect(
          Math.abs(after.expiresAt.getTime() - before.expiresAt.getTime())
        ).toBeLessThan(5_000)
        expect(await transfer.claimExport(before.id)).toBe(true)

        await transfer.endExport(before.id)
        expect(await prisma.agentTransfer.count()).toBe(0)
        expect(await transfer.findTransfer(secretOf(url), 'export')).toBeNull()
        expect(await transfer.claimExport(before.id)).toBe(false)
        // Ending or releasing something that is gone is not an error.
        await transfer.endExport(before.id)
        await transfer.releaseExport(before.id)
        expect(await prisma.agentTransfer.count()).toBe(0)
      })
    })

    it('go with their account when it is deleted', async () => {
      const principal = await principalOf()
      await transfer.createDownloadUrl(principal, ORIGIN, 'file-1')
      const upload = await transfer.createUploadUrl(principal, ORIGIN, {
        options: {},
      })
      await prisma.agentTransfer.create({
        data: {
          secretHash: 'sam-digest',
          userId: 'mcp-sam',
          credential: 'token:sam',
          kind: 'download',
          fileId: 'sam-file',
          expiresAt: new Date(Date.now() + 60_000),
        },
      })
      expect(await prisma.agentTransfer.count()).toBe(3)

      await prisma.user.delete({ where: { id: 'mcp-alex' } })

      expect(await prisma.agentTransfer.findMany()).toEqual([
        expect.objectContaining({ userId: 'mcp-sam' }),
      ])
      expect(
        await transfer.findTransfer(secretOf(upload.url), 'upload')
      ).toBeNull()
      expect(await auth.credentialPrincipal(principal.credentialKey)).toBeNull()
    })
  })

  describe('end to end', () => {
    async function seedLibrary() {
      const folder = await prisma.vaultFolder.create({
        data: {
          userId: 'mcp-alex',
          name: 'Reports',
          normalizedName: 'reports',
        },
      })
      const tag = await prisma.vaultTag.create({
        data: {
          userId: 'mcp-alex',
          name: 'Invoice',
          normalizedName: 'invoice',
        },
      })
      const file = (
        id: string,
        userId: string,
        data: Partial<Prisma.FileUncheckedCreateInput>
      ) =>
        prisma.file.create({
          data: {
            id,
            userId,
            name: `${id}.txt`,
            urlPath: `/${userId}/${id}.txt`,
            mimeType: 'text/plain',
            size: 0.5,
            path: `uploads/${userId}/${id}/${id}.txt`,
            ...data,
          },
        })
      await file('alex-report', 'mcp-alex', {
        name: 'quarterly report.pdf',
        urlPath: '/mcp-alex/quarterly report.pdf',
        mimeType: 'application/pdf',
        visibility: 'PRIVATE',
        folderId: folder.id,
        uploadedAt: new Date('2026-11-03T10:00:00.000Z'),
        tags: { create: { tagId: tag.id } },
      })
      await file('alex-scan', 'mcp-alex', {
        name: 'scan.png',
        urlPath: '/mcp-alex/scan.png',
        mimeType: 'image/png',
        ocrText: 'Quarterly totals',
        isOcrProcessed: true,
        uploadedAt: new Date('2026-11-02T10:00:00.000Z'),
      })
      await file('alex-notes', 'mcp-alex', {
        uploadedAt: new Date('2026-11-01T10:00:00.000Z'),
      })
      await file('sam-report', 'mcp-sam', {
        name: 'quarterly report.pdf',
        urlPath: '/mcp-sam/quarterly report.pdf',
        mimeType: 'application/pdf',
      })
    }

    const names = (answer: {
      body: { result: { structuredContent: { files: { name: string }[] } } }
    }) => answer.body.result.structuredContent.files.map((file) => file.name)

    it('answers 404 until the saved settings turn MCP on, whatever the token', async () => {
      await seedLibrary()
      expect((await callTool('search_files', {})).status).toBe(404)
      await enable(false)
      expect((await callTool('search_files', {})).status).toBe(404)
      await enable(true)
      expect((await callTool('search_files', {})).status).toBe(200)
      await enable(false)
      expect((await callTool('search_files', {})).status).toBe(404)
    })

    it('refuses a token without the marker and the legacy upload token with 401', async () => {
      await enable(true)
      for (const token of [SCRIPT_TOKEN, 'legacy-mcp-alex']) {
        const answer = await callTool('search_files', {}, token)
        expect(answer.status).toBe(401)
        expect(answer.headers.get('www-authenticate')).toBe(
          // Both came with a bearer value, and it was refused.
          `Bearer error="invalid_token", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp"`
        )
      }
      expect(session.read).not.toHaveBeenCalled()
    })

    it("searches the account's own files in the database, newest first", async () => {
      await enable(true)
      await seedLibrary()
      const all = await callTool('search_files', {})
      expect(all.status).toBe(200)
      expect(all.body.result.isError).toBeFalsy()
      expect(all.body.result.structuredContent.total).toBe(3)
      expect(names(all)).toEqual([
        'quarterly report.pdf',
        'scan.png',
        'alex-notes.txt',
      ])
      expect(all.body.result.structuredContent.files[0]).toEqual({
        id: 'alex-report',
        name: 'quarterly report.pdf',
        type: 'application/pdf',
        size_bytes: 524288,
        uploaded_at: '2026-11-03T10:00:00.000Z',
        visibility: 'private',
        url: `${ORIGIN}/mcp-alex/quarterly%20report.pdf`,
        folder: 'Reports',
        tags: ['Invoice'],
        views: 0,
        downloads: 0,
      })
    })

    it('filters by text, type, folder, tag, visibility and date against real rows', async () => {
      await enable(true)
      await seedLibrary()
      const search = async (args: Record<string, unknown>) =>
        names(await callTool('search_files', args))
      // The name, and the text read from an image.
      expect(await search({ query: 'quarterly' })).toEqual([
        'quarterly report.pdf',
        'scan.png',
      ])
      expect(await search({ type: 'image' })).toEqual(['scan.png'])
      expect(await search({ type: 'application/pdf' })).toEqual([
        'quarterly report.pdf',
      ])
      expect(await search({ type: 'video' })).toEqual([])
      expect(await search({ folder: 'Reports' })).toEqual([
        'quarterly report.pdf',
      ])
      expect(await search({ folder: 'none' })).toEqual([
        'scan.png',
        'alex-notes.txt',
      ])
      expect(await search({ tag: 'invoice' })).toEqual(['quarterly report.pdf'])
      expect(await search({ tag: 'none' })).toEqual([
        'scan.png',
        'alex-notes.txt',
      ])
      expect(await search({ visibility: 'private' })).toEqual([
        'quarterly report.pdf',
      ])
      expect(await search({ visibility: 'password' })).toEqual([])
      expect(
        await search({
          uploaded_after: '2026-11-02T00:00:00Z',
          uploaded_before: '2026-11-02T23:59:59Z',
        })
      ).toEqual(['scan.png'])
      expect(await search({ sort: 'oldest' })).toEqual([
        'alex-notes.txt',
        'scan.png',
        'quarterly report.pdf',
      ])
      expect(await search({ sort: 'name' })).toEqual([
        'alex-notes.txt',
        'quarterly report.pdf',
        'scan.png',
      ])
    })

    it('pages through real rows with a cursor', async () => {
      await enable(true)
      await seedLibrary()
      const first = await callTool('search_files', { limit: 2 })
      expect(names(first)).toEqual(['quarterly report.pdf', 'scan.png'])
      const { next_cursor } = first.body.result.structuredContent
      expect(next_cursor).toEqual(expect.any(String))
      const second = await callTool('search_files', {
        limit: 2,
        cursor: next_cursor,
      })
      expect(names(second)).toEqual(['alex-notes.txt'])
      expect(second.body.result.structuredContent).not.toHaveProperty(
        'next_cursor'
      )
    })

    it("gets one file by ID, share URL and path, and never another account's", async () => {
      await enable(true)
      await seedLibrary()
      for (const reference of [
        'alex-report',
        `${ORIGIN}/mcp-alex/quarterly%20report.pdf`,
        '/mcp-alex/quarterly report.pdf',
      ]) {
        const answer = await callTool('get_file', { file: reference })
        expect(answer.body.result.isError, reference).toBeFalsy()
        expect(answer.body.result.structuredContent.file).toMatchObject({
          id: 'alex-report',
          name: 'quarterly report.pdf',
          visibility: 'private',
          folder: 'Reports',
          tags: ['Invoice'],
          raw_url: `${ORIGIN}/mcp-alex/quarterly%20report.pdf/raw`,
          download_url: `${ORIGIN}/api/files/alex-report/download`,
        })
      }
      const scan = await callTool('get_file', { file: 'alex-scan' })
      expect(scan.body.result.structuredContent.file.image_text).toBe(
        'available'
      )
      expect(JSON.stringify(scan.body)).not.toContain('Quarterly totals')

      const theirs = await callTool('get_file', { file: 'sam-report' })
      const missing = await callTool('get_file', { file: 'no-such-file' })
      expect(theirs.body.result.isError).toBe(true)
      expect(theirs.body.result.content).toEqual([
        {
          type: 'text',
          text: 'No file of this account matches "sam-report". Use search_files to find it.',
        },
      ])
      expect(missing.body.result.content[0].text).toBe(
        theirs.body.result.content[0].text.replace('sam-report', 'no-such-file')
      )
      const byPath = await callTool('get_file', {
        file: '/mcp-sam/quarterly report.pdf',
      })
      expect(byPath.body.result.isError).toBe(true)
    })

    it('reads a file it cannot show as a download link the database holds', async () => {
      await enable(true)
      await seedLibrary()
      const answer = await callTool('read_file', { file: 'alex-report' })
      expect(answer.status).toBe(200)
      expect(answer.body.result.isError).toBeFalsy()
      // read_file answers in content blocks alone: its data is the first.
      expect(answer.body.result).not.toHaveProperty('structuredContent')
      expect(answer.body.result.content).toHaveLength(1)
      const data = JSON.parse(answer.body.result.content[0].text)
      expect(data).toMatchObject({
        id: 'alex-report',
        name: 'quarterly report.pdf',
        type: 'application/pdf',
        shown: 'nothing',
        note: 'Files of type application/pdf are not shown here. Use the download link.',
      })
      expect(isTransferUrl(data.download_url)).toBe(true)
      // The link is a row made for this token, and only its digest is stored.
      const row = await rowOf(data.download_url)
      expect(row).toMatchObject({
        userId: 'mcp-alex',
        credential: 'token:token-agent',
        kind: 'download',
        fileId: 'alex-report',
        claimedAt: null,
      })
      expect(data.download_url_expires_at).toBe(row.expiresAt.toISOString())
      expect(
        await transfer.findTransfer(secretOf(data.download_url), 'download')
      ).not.toBeNull()

      // Another account's file is refused, and no link is made for it.
      const theirs = await callTool('read_file', { file: 'sam-report' })
      expect(theirs.body.result.isError).toBe(true)
      expect(theirs.body.result.content[0].text).toBe(
        'No file of this account matches "sam-report". Use search_files to find it.'
      )
      expect(await prisma.agentTransfer.count()).toBe(1)
    })

    it('answers read_file without a link once twenty download links wait, and refuses one that is asked for', async () => {
      await enable(true)
      await seedLibrary()
      const cap = transfer.MAX_OUTSTANDING_TRANSFERS
      const principal = await principalOf()
      for (let made = 0; made < cap; made++)
        await transfer.createDownloadUrl(principal, ORIGIN, `file-${made}`)

      // A file that cannot be shown: the link is a courtesy, so it is skipped.
      const answer = await callTool('read_file', { file: 'alex-report' })
      expect(answer.body.result.isError).toBeFalsy()
      const data = JSON.parse(answer.body.result.content[0].text)
      expect(data).toMatchObject({
        id: 'alex-report',
        shown: 'nothing',
        note: `Files of type application/pdf are not shown here. This connection has ${cap} download links waiting, so none was made; call again with \`download_url: true\` in a few minutes.`,
      })
      expect(data).not.toHaveProperty('download_url')
      expect(await prisma.agentTransfer.count()).toBe(cap)

      // Asked for, the same link is a refusal the agent can read.
      events.length = 0
      const asked = await callTool('read_file', {
        file: 'alex-report',
        download_url: true,
      })
      expect(asked.body.result.isError).toBe(true)
      expect(asked.body.result.content).toEqual([
        {
          type: 'text',
          text: `This connection already has ${cap} download links waiting. Wait a few minutes for them to expire.`,
        },
      ])
      expect(await prisma.agentTransfer.count()).toBe(cap)
      await audit.auditSettled()
      expect(events.filter((event) => event.category === 'mcp')).toEqual([
        expect.objectContaining({
          action: 'mcp.read_file',
          outcome: 'failure',
          targetId: 'alex-report',
        }),
      ])

      // Once links expire, the courtesy link is back.
      await prisma.agentTransfer.updateMany({
        data: { expiresAt: new Date(Date.now() - 1000) },
      })
      const later = await callTool('read_file', { file: 'alex-report' })
      expect(
        JSON.parse(later.body.result.content[0].text).download_url.startsWith(
          TRANSFER_PREFIX
        )
      ).toBe(true)
      expect(await prisma.agentTransfer.count()).toBe(1)
    })

    it('shows a pending expiry from the job table', async () => {
      await enable(true)
      await seedLibrary()
      const { scheduleFileExpiration } = await import('@/lib/files/expiry')
      const expiresAt = new Date(Date.now() + 86_400_000)
      // As the expiry route schedules it for the file's owner.
      await scheduleFileExpiration(
        { id: 'mcp-alex', permissions: ['files.update', 'files.share'] },
        'alex-notes',
        { expiresAt: expiresAt.toISOString(), action: 'SET_PRIVATE' }
      )
      const answer = await callTool('get_file', { file: 'alex-notes' })
      expect(answer.body.result.structuredContent.file).toMatchObject({
        expires_at: expiresAt.toISOString(),
        expiry_action: 'make_private',
      })
    })

    it('records each call in the audit log under the token that made it', async () => {
      await enable(true)
      await seedLibrary()
      events.length = 0
      await callTool('search_files', { query: 'quarterly' })
      await callTool('get_file', { file: 'alex-report' })
      await audit.auditSettled()
      const calls = events.filter((event) => event.category === 'mcp')
      expect(calls).toEqual([
        expect.objectContaining({
          action: 'mcp.search_files',
          outcome: 'success',
          actorId: 'mcp-alex',
          route: '/api/mcp',
          details: expect.objectContaining({ tokenId: 'token-agent' }),
        }),
        expect.objectContaining({
          action: 'mcp.get_file',
          outcome: 'success',
          actorId: 'mcp-alex',
          targetType: 'file',
          targetId: 'alex-report',
          details: expect.objectContaining({ tokenId: 'token-agent' }),
        }),
      ])
    })

    describe('archives and the account export, through the real services', () => {
      let indexCache: typeof import('@/lib/archives/index-cache')

      beforeAll(async () => {
        indexCache = await import('@/lib/archives/index-cache')
      })
      beforeEach(async () => {
        indexCache.clearArchiveIndexCache()
        await prisma.storageDeletion.deleteMany()
        await enable(true)
        // What the archive tools and the export need of the role, on top of
        // reading files and links.
        await prisma.role.create({
          data: {
            name: 'Archivists',
            position: 10,
            permissions: [
              'files.upload',
              'files.share',
              'folders.manage',
              'profile.export',
            ],
            users: { connect: { id: 'mcp-alex' } },
          },
        })
        await prisma.apiToken.update({
          where: { id: 'token-agent' },
          data: {
            scopes: [
              'mcp',
              'files:read',
              'files:content',
              'files:upload',
              'urls:read',
            ],
          },
        })
      })

      /** The paths in a ZIP, read by the same codec. */
      async function entriesOf(bytes: Buffer) {
        const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
        const { tmpdir } = await import('node:os')
        const { join } = await import('node:path')
        const directory = await mkdtemp(join(tmpdir(), 'mcp-suite-'))
        try {
          const path = join(directory, 'read.zip')
          await writeFile(path, bytes)
          const manifest = await codec.readArchive(path, 'read.zip')
          return manifest.entries.map((entry) => entry.path).sort()
        } finally {
          await rm(directory, { recursive: true, force: true })
        }
      }

      const get = (url: string, init?: RequestInit) =>
        transferRoute.GET(new Request(url, init), {
          params: Promise.resolve({ ticket: secretOf(url) }),
        })
      /** What read_file answered: its data, and the blocks after it. */
      async function read(args: Record<string, unknown>) {
        const answer = await callTool('read_file', args)
        expect(
          answer.body.result.isError,
          JSON.stringify(answer.body)
        ).toBeFalsy()
        const [first, ...blocks] = answer.body.result.content as {
          type: string
          text: string
        }[]
        return { data: JSON.parse(first.text), blocks }
      }
      /** A tool's structured answer, which must not be an error. */
      async function structured(name: string, args: Record<string, unknown>) {
        const answer = await callTool(name, args)
        expect(
          answer.body.result.isError,
          JSON.stringify(answer.body)
        ).toBeFalsy()
        return answer.body.result.structuredContent
      }
      /** Uploads bytes as curl would, through an upload URL the agent asked for. */
      async function upload(name: string, bytes: Buffer, type: string) {
        const { upload_url } = await structured('create_upload_url', {
          filename: name,
        })
        const form = new FormData()
        form.set('file', new Blob([new Uint8Array(bytes)], { type }), name)
        const encoded = new Response(form)
        const response = await transferRoute.POST(
          new Request(upload_url, {
            method: 'POST',
            headers: { 'content-type': encoded.headers.get('content-type')! },
            body: new Uint8Array(await encoded.arrayBuffer()),
          }),
          { params: Promise.resolve({ ticket: secretOf(upload_url) }) }
        )
        expect(response.status).toBe(200)
        return (await response.json()).data.id as string
      }

      const README = '# Read me\n\nHéllo wörld ✓\n'
      const NOTES = 'Plain notes, line one.\nLine two.\n'
      const BLOB = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0xff, 0])

      it('lists a real ZIP, reads its entries, extracts it, packs files and exports the account', async () => {
        const objects = memoryStorage()
        const zip = await zipOf([
          { path: 'docs/readme.md', data: README },
          { path: 'notes.txt', data: NOTES },
          { path: 'data/blob.bin', data: BLOB },
        ])
        const archiveId = await upload('bundle.zip', zip, 'application/zip')
        events.length = 0

        // The listing: every entry with its position, and whether it extracts.
        const listing = await read({ file: archiveId })
        expect(listing.blocks).toEqual([])
        expect(listing.data).toMatchObject({
          id: archiveId,
          name: 'bundle.zip',
          type: 'application/zip',
          shown: 'entries',
          total: 3,
          can_extract: true,
        })
        expect(listing.data.entries).toEqual([
          {
            position: 0,
            path: 'docs/readme.md',
            size_bytes: Buffer.byteLength(README),
          },
          { position: 1, path: 'notes.txt', size_bytes: NOTES.length },
          { position: 2, path: 'data/blob.bin', size_bytes: BLOB.length },
        ])
        expect(listing.data).not.toHaveProperty('download_url')

        // A text entry, by path: its text in an untrusted block.
        const readme = await read({ file: archiveId, entry: 'docs/readme.md' })
        expect(readme.data).toMatchObject({
          shown: 'text',
          entry: 'docs/readme.md',
          entry_size_bytes: Buffer.byteLength(README),
          offset: 0,
        })
        expect(readme.blocks).toHaveLength(1)
        expect(readme.blocks[0].text).toContain(
          `Below is the contents of the archive entry (bytes 0 to ${Buffer.byteLength(README)} of ${Buffer.byteLength(README)}).`
        )
        expect(readme.blocks[0].text).toContain(
          `\n${README}\n</untrusted-data-`
        )
        // By position, in windows that fall inside its two-byte characters.
        let offset: number | undefined = 0
        let text = ''
        while (offset !== undefined) {
          const part = await read({
            file: archiveId,
            entry: 0,
            offset,
            max_bytes: 64,
          })
          const block = part.blocks[0].text
          text += block.slice(
            block.indexOf('>\n') + 2,
            block.lastIndexOf('\n</untrusted-data-')
          )
          offset = part.data.next_offset
        }
        expect(text).toBe(README)

        // A binary entry: not shown, and a link to that entry in its place.
        const blob = await read({ file: archiveId, entry: 'data/blob.bin' })
        expect(blob.blocks).toEqual([])
        expect(blob.data).toMatchObject({
          shown: 'nothing',
          entry: 'data/blob.bin',
          entry_size_bytes: BLOB.length,
          note: 'This entry holds binary data, so it is not shown. Use the download link.',
        })
        expect(isTransferUrl(blob.data.download_url)).toBe(true)
        expect(await rowOf(blob.data.download_url)).toMatchObject({
          kind: 'archive-entry',
          fileId: archiveId,
          options: { entry: { path: 'data/blob.bin' } },
          credential: 'token:token-agent',
          claimedAt: null,
        })
        // The link sends the entry, whole or in ranges, again and again.
        for (let attempt = 0; attempt < 2; attempt++) {
          const sent = await get(blob.data.download_url)
          expect(sent.status).toBe(200)
          expect(sent.headers.get('cache-control')).toBe('no-store')
          expect(sent.headers.get('referrer-policy')).toBe('no-referrer')
          expect(sent.headers.get('content-disposition')).toMatch(
            /^attachment; filename="blob\.bin"/
          )
          expect(Buffer.from(await sent.arrayBuffer())).toEqual(BLOB)
        }
        const part = await get(blob.data.download_url, {
          headers: { Range: 'bytes=1-3' },
        })
        expect(part.status).toBe(206)
        expect(part.headers.get('content-range')).toBe(
          `bytes 1-3/${BLOB.length}`
        )
        expect(Buffer.from(await part.arrayBuffer())).toEqual(
          BLOB.subarray(1, 4)
        )
        // An entry the archive does not have is a refusal that says how to ask.
        const missing = await callTool('read_file', {
          file: archiveId,
          entry: 'nope.txt',
        })
        expect(missing.body.result.isError).toBe(true)
        expect(missing.body.result.content[0].text).toMatch(
          /^No file in this archive matches `entry`\./
        )

        // Extraction, into a new folder that follows the archive's own.
        const extracted = await structured('extract_archive', {
          file: archiveId,
          folder_name: 'Unpacked',
        })
        expect(extracted).toEqual({
          folder: { id: expect.any(String), path: 'Unpacked' },
          files_created: 3,
        })
        const folders = await prisma.vaultFolder.findMany({
          where: { userId: 'mcp-alex' },
          select: { id: true, name: true, parentId: true },
        })
        const unpacked = folders.find(({ name }) => name === 'Unpacked')!
        expect(unpacked.id).toBe(extracted.folder.id)
        expect(
          folders
            .map(({ name, parentId }) => [name, parentId])
            .sort(([left], [right]) =>
              String(left).localeCompare(String(right))
            )
        ).toEqual([
          ['data', unpacked.id],
          ['docs', unpacked.id],
          ['Unpacked', null],
        ])
        const made = await prisma.file.findMany({
          where: { userId: 'mcp-alex', id: { not: archiveId } },
          orderBy: { name: 'asc' },
        })
        expect(made.map(({ name }) => name)).toEqual([
          'blob.bin',
          'notes.txt',
          'readme.md',
        ])
        // Private, as the app extracts without an upload profile.
        expect(new Set(made.map(({ visibility }) => visibility))).toEqual(
          new Set(['PRIVATE'])
        )
        const [blobFile, notesFile, readmeFile] = made
        expect(notesFile.folderId).toBe(unpacked.id)
        expect(readmeFile.folderId).toBe(
          folders.find(({ name }) => name === 'docs')!.id
        )
        // The files exist: their bytes are what the archive held.
        expect(objects.get(blobFile.path)).toEqual(BLOB)
        expect(objects.get(notesFile.path)!.toString()).toBe(NOTES)
        expect(objects.get(readmeFile.path)!.toString()).toBe(README)
        // And an agent finds them where it would look.
        const found = await structured('search_files', {
          folder: 'Unpacked/docs',
        })
        expect(found.files.map((file: { name: string }) => file.name)).toEqual([
          'readme.md',
        ])

        // A tar.gz of two of them, answered as an upload is.
        const packed = await structured('create_archive', {
          files: [notesFile.id, readmeFile.id],
          name: 'pair',
          format: 'tar.gz',
          folder: 'Unpacked',
        })
        const pair = await prisma.file.findUniqueOrThrow({
          where: { id: packed.file.id },
        })
        expect(packed).toEqual({
          file: {
            id: pair.id,
            name: 'pair.tar.gz',
            type: 'application/gzip',
            size_bytes: objects.get(pair.path)!.length,
            // Under the address the library gave it.
            url: `${ORIGIN}${pair.urlPath}`,
            raw_url: `${ORIGIN}/api/files${pair.urlPath}`,
            download_url: `${ORIGIN}/api/files/${pair.id}/download`,
          },
        })
        expect(pair).toMatchObject({
          visibility: 'PRIVATE',
          folderId: unpacked.id,
          mimeType: 'application/gzip',
        })
        // The new archive can be looked inside like any other. A tar.gz is
        // read through before it lists, so the first answer may say to wait.
        let inside = await read({ file: pair.id })
        for (let attempt = 0; inside.data.indexing && attempt < 50; attempt++) {
          expect(inside.data.note).toMatch(
            /^Flare is still reading this archive/
          )
          inside = await read({ file: pair.id })
        }
        expect(
          inside.data.entries
            .map((entry: { path: string }) => entry.path)
            .sort()
        ).toEqual(['notes.txt', 'readme.md'])
        expect(
          (await read({ file: pair.id, entry: 'notes.txt' })).blocks[0].text
        ).toContain(NOTES)

        // The export: a URL for one download of everything.
        const exported = await structured('export_account', {})
        expect(Object.keys(exported).sort()).toEqual([
          'curl',
          'download_url',
          'expires_at',
        ])
        expect(isTransferUrl(exported.download_url)).toBe(true)
        expect(exported.curl).toBe(
          `curl -fsS -o flare-export.zip "${exported.download_url}"`
        )
        const exportRow = await rowOf(exported.download_url)
        expect(exportRow).toMatchObject({
          kind: 'export',
          fileId: null,
          options: null,
          claimedAt: null,
        })
        expect(exported.expires_at).toBe(exportRow.expiresAt.toISOString())
        const download = await get(exported.download_url)
        expect(download.status).toBe(200)
        expect(download.headers.get('content-type')).toBe('application/zip')
        expect(download.headers.get('content-disposition')).toMatch(
          /^attachment; filename="flare-data-export-\d+\.zip"$/
        )
        expect(download.headers.get('cache-control')).toBe('no-store')
        // Taken while it is sent.
        expect((await rowOf(exported.download_url)).claimedAt).toBeInstanceOf(
          Date
        )
        const taken = await get(exported.download_url)
        expect(taken.status).toBe(409)
        const exportBytes = Buffer.from(await download.arrayBuffer())
        const date = new Date().toISOString().split('T')[0]
        expect(await entriesOf(exportBytes)).toEqual(
          [
            `files/${date}/blob.bin`,
            `files/${date}/bundle.zip`,
            `files/${date}/notes.txt`,
            `files/${date}/pair.tar.gz`,
            `files/${date}/readme.md`,
            'user-data.json',
          ].sort()
        )
        // Used up once it has been sent: the same command finds nothing.
        expect(
          await prisma.agentTransfer.count({ where: { kind: 'export' } })
        ).toBe(0)
        const again = await get(exported.download_url)
        expect(again.status).toBe(404)
        expect(await again.json()).toEqual({ error: 'Not found' })

        // Nothing here was a visit.
        expect(
          await prisma.file.count({
            where: {
              userId: 'mcp-alex',
              OR: [{ views: { gt: 0 } }, { downloads: { gt: 0 } }],
            },
          })
        ).toBe(0)

        // What the audit log holds: each call and transfer under the token,
        // and the archive services' own events beside them.
        await audit.auditSettled()
        const actions = (category: string) =>
          events
            .filter((event) => event.category === category)
            .map((event) => event.action)
        const called = actions('mcp')
        for (const action of [
          'mcp.read_file',
          'mcp.transfer.archive-entry',
          'mcp.extract_archive',
          'mcp.create_archive',
          'mcp.export_account',
          'mcp.transfer.export',
        ])
          expect(called, action).toContain(action)
        expect(
          events.find((event) => event.action === 'mcp.extract_archive')
        ).toMatchObject({
          outcome: 'success',
          actorId: 'mcp-alex',
          targetType: 'file',
          targetId: archiveId,
          targetName: 'bundle.zip',
          details: expect.objectContaining({ tokenId: 'token-agent' }),
        })
        expect(
          events.find((event) => event.action === 'mcp.create_archive')
        ).toMatchObject({
          outcome: 'success',
          targetType: 'file',
          targetId: pair.id,
          targetName: 'pair.tar.gz',
        })
        expect(
          events.filter((event) => event.action === 'mcp.transfer.export')
        ).toEqual([
          expect.objectContaining({
            outcome: 'success',
            status: 200,
            actorId: 'mcp-alex',
            targetType: 'user',
            targetId: 'mcp-alex',
          }),
          // The second request, while the first held the URL.
          expect.objectContaining({ outcome: 'failure', status: 409 }),
        ])
        // The request after the URL was used up found no row to say what it
        // had been, so it is a plain download that failed.
        expect(
          events.filter((event) => event.action === 'mcp.transfer.download')
        ).toEqual([
          expect.objectContaining({ outcome: 'failure', status: 404 }),
        ])
        expect(
          events.find((event) => event.action === 'mcp.export_account')
        ).toMatchObject({
          outcome: 'success',
          targetType: 'user',
          targetId: 'mcp-alex',
        })
        const archived = actions('archives')
        // Reading entries, staging sources, and one event per extracted file.
        expect(archived).toContain('archive.member.read')
        expect(archived).toContain('archive.source.read')
        expect(
          archived.filter((action) => action === 'archive.member.extract')
        ).toHaveLength(3)
        expect(
          events
            .filter((event) => event.action === 'archive.member.extract')
            .map((event) => event.targetName)
            .sort()
        ).toEqual(['blob.bin', 'notes.txt', 'readme.md'])
        for (const event of events.filter(
          (event) => event.category === 'archives'
        ))
          expect(event).toMatchObject({
            actorId: 'mcp-alex',
            route: expect.stringMatching(/^\/api\/mcp/),
            details: expect.objectContaining({ tokenId: 'token-agent' }),
          })
        // No secret of a transfer URL is recorded anywhere.
        for (const url of [blob.data.download_url, exported.download_url])
          expect(JSON.stringify(events)).not.toContain(secretOf(url))
      })

      it('ends an entry link and an export URL with the credential they were made for', async () => {
        memoryStorage()
        const zip = await zipOf([{ path: 'blob.bin', data: BLOB }])
        const archiveId = await upload('one.zip', zip, 'application/zip')
        const { data } = await read({ file: archiveId, entry: 'blob.bin' })
        const entryUrl: string = data.download_url
        const { download_url: exportUrl } = await structured(
          'export_account',
          {}
        )
        const works = async () => {
          const sent = await get(entryUrl)
          expect(sent.status).toBe(200)
          expect(Buffer.from(await sent.arrayBuffer())).toEqual(BLOB)
        }
        /** Both URLs answer what a URL nobody was given answers. */
        const dead = async () => {
          const unknown = await get(`${TRANSFER_PREFIX}${'A'.repeat(43)}`)
          for (const url of [entryUrl, exportUrl]) {
            const refused = await get(url)
            expect(refused.status).toBe(404)
            expect(Object.fromEntries(refused.headers)).toEqual(
              Object.fromEntries(unknown.headers)
            )
            expect(await refused.json()).toEqual({ error: 'Not found' })
          }
          // The export URL was not taken by the request that was refused.
          expect((await rowOf(exportUrl)).claimedAt).toBeNull()
        }
        const token = (data: Prisma.ApiTokenUpdateInput) =>
          prisma.apiToken.update({ where: { id: 'token-agent' }, data })
        const scopes = [
          'mcp',
          'files:read',
          'files:content',
          'files:upload',
          'urls:read',
        ]
        await works()

        // Each way the credential or the server stops allowing it, in turn.
        await token({
          scopes: scopes.filter((scope) => scope !== 'files:content'),
        })
        await dead()
        await token({ scopes })
        await works()

        await token({ scopes: scopes.filter((scope) => scope !== 'mcp') })
        await dead()
        await token({ scopes })

        await prisma.role.update({
          where: { systemKey: 'everyone' },
          data: { permissions: ['links.read'] },
        })
        await dead()
        await prisma.role.update({
          where: { systemKey: 'everyone' },
          data: { permissions: ['files.read', 'links.read'] },
        })

        await enable(false)
        await dead()
        await enable(true)
        await works()

        await token({ revokedAt: new Date() })
        await dead()
        // Nothing was ever counted as a view or a download.
        expect(
          await prisma.file.findUniqueOrThrow({
            where: { id: archiveId },
            select: { views: true, downloads: true },
          })
        ).toEqual({ views: 0, downloads: 0 })
        await audit.auditSettled()
        // Each refusal of a row that was found is recorded as one, under the
        // action of its kind, and still answers 404.
        for (const action of [
          'mcp.transfer.archive-entry',
          'mcp.transfer.export',
        ]) {
          const refusals = events.filter(
            (event) => event.action === action && event.outcome === 'denied'
          )
          expect(refusals.length, action).toBeGreaterThanOrEqual(4)
          for (const event of refusals) expect(event.status).toBe(404)
        }
      })

      it('publishes with the upload profile a token is bound to, and refuses it any other', async () => {
        const objects = memoryStorage()
        const profile = await prisma.uploadProfile.create({
          data: {
            userId: 'mcp-alex',
            name: 'Shared',
            options: { visibility: 'PUBLIC', shareStyle: 'minimal' },
          },
        })
        const other = await prisma.uploadProfile.create({
          data: { userId: 'mcp-alex', name: 'Other', options: {} },
        })
        for (const [id, data] of [
          ['src-a', 'alpha'],
          ['src-b', 'beta'],
        ]) {
          const path = `uploads/mcp-alex/${id}/${id}.txt`
          objects.set(path, Buffer.from(data))
          await prisma.file.create({
            data: {
              id,
              userId: 'mcp-alex',
              name: `${id}.txt`,
              urlPath: `/mcp-alex/${id}.txt`,
              mimeType: 'text/plain',
              size: data.length / 1024 ** 2,
              path,
            },
          })
        }
        await prisma.apiToken.update({
          where: { id: 'token-agent' },
          data: { profileId: profile.id },
        })
        const args = { files: ['src-a', 'src-b'], name: 'bound', format: 'zip' }

        // Named or not, the bound profile is the one that publishes.
        for (const named of [
          {},
          { profile: 'Shared' },
          { profile: profile.id },
        ]) {
          const packed = await structured('create_archive', {
            ...args,
            ...named,
          })
          const file = await prisma.file.findUniqueOrThrow({
            where: { id: packed.file.id },
          })
          expect(file.visibility).toBe('PUBLIC')
          expect(file.uploadOptions).toMatchObject({
            profileId: profile.id,
            visibility: 'PUBLIC',
            shareStyle: 'minimal',
          })
        }
        // Any other, and none at all, is refused before anything is made.
        const before = await prisma.file.count()
        for (const named of ['Other', other.id, 'none']) {
          const refused = await callTool('create_archive', {
            ...args,
            profile: named,
          })
          expect(refused.body.result.isError).toBe(true)
          expect(refused.body.result.content[0].text).toBe(
            'This token is bound to an upload profile and publishes only with it. Leave `profile` out.'
          )
        }
        expect(await prisma.file.count()).toBe(before)

        // Extraction follows the same rule.
        const zip = await zipOf([{ path: 'inner.txt', data: 'inside' }])
        objects.set('uploads/mcp-alex/src-zip/in.zip', zip)
        await prisma.file.create({
          data: {
            id: 'src-zip',
            userId: 'mcp-alex',
            name: 'in.zip',
            urlPath: '/mcp-alex/in.zip',
            mimeType: 'application/zip',
            size: zip.length / 1024 ** 2,
            path: 'uploads/mcp-alex/src-zip/in.zip',
          },
        })
        await structured('extract_archive', {
          file: 'src-zip',
          folder_name: 'Bound',
        })
        const inner = await prisma.file.findFirstOrThrow({
          where: { name: 'inner.txt' },
        })
        expect(inner.visibility).toBe('PUBLIC')
        expect(inner.uploadOptions).toMatchObject({ profileId: profile.id })

        // Once the profile is deleted the token publishes nothing, as its
        // uploads do not.
        await prisma.uploadProfile.delete({ where: { id: profile.id } })
        const gone = await callTool('create_archive', args)
        expect(gone.body.result.isError).toBe(true)
        expect(await prisma.file.count({ where: { name: 'bound.zip' } })).toBe(
          3
        )
      })

      it('holds a token to the upload settings it carries or is bound to, the folder included', async () => {
        const objects = memoryStorage()
        const newFolder = (name: string) =>
          prisma.vaultFolder.create({
            data: {
              userId: 'mcp-alex',
              name,
              normalizedName: name.toLowerCase(),
            },
          })
        const [captures, other] = [
          await newFolder('Captures'),
          await newFolder('Other'),
        ]
        objects.set('uploads/mcp-alex/src-a/src-a.txt', Buffer.from('alpha'))
        await prisma.file.create({
          data: {
            id: 'src-a',
            userId: 'mcp-alex',
            name: 'src-a.txt',
            urlPath: '/mcp-alex/src-a.txt',
            mimeType: 'text/plain',
            size: 5 / 1024 ** 2,
            path: 'uploads/mcp-alex/src-a/src-a.txt',
          },
        })
        const zip = await zipOf([{ path: 'inner.txt', data: 'inside' }])
        objects.set('uploads/mcp-alex/src-zip/in.zip', zip)
        await prisma.file.create({
          data: {
            id: 'src-zip',
            userId: 'mcp-alex',
            name: 'in.zip',
            urlPath: '/mcp-alex/in.zip',
            mimeType: 'application/zip',
            size: zip.length / 1024 ** 2,
            path: 'uploads/mcp-alex/src-zip/in.zip',
          },
        })
        const made = (id: string) =>
          prisma.file.findUniqueOrThrow({ where: { id } })
        const refusedIn = async (
          name: string,
          args: Record<string, unknown>
        ) => {
          const before = await prisma.file.count()
          const answer = await callTool(name, args)
          expect(answer.body.result.isError, JSON.stringify(answer.body)).toBe(
            true
          )
          expect(await prisma.file.count()).toBe(before)
          return answer.body.result.content[0].text as string
        }
        const pack = { files: ['src-a'], format: 'zip' }
        const unpack = { file: 'src-zip' }

        const saved = {
          visibility: 'PUBLIC',
          shareStyle: 'minimal',
          expiration: 'DAY',
          expiryAction: 'SET_PRIVATE',
          folderId: captures.id,
        }
        const filed = await prisma.uploadProfile.create({
          data: { userId: 'mcp-alex', name: 'Filed', options: saved },
        })
        for (const [held, bind, words] of [
          [
            'bound',
            { profileId: filed.id },
            'This token cannot override its upload profile.',
          ],
          [
            'own',
            { profileId: null, uploadOptions: saved },
            'This token cannot override its upload settings.',
          ],
        ] as const) {
          await prisma.apiToken.update({
            where: { id: 'token-agent' },
            data: bind,
          })
          // What it packs gets its settings, and goes where its uploads go.
          const packed = await structured('create_archive', {
            ...pack,
            name: `${held}-held`,
          })
          const archive = await made(packed.file.id)
          expect(archive, held).toMatchObject({
            visibility: 'PUBLIC',
            folderId: captures.id,
            uploadOptions: {
              visibility: 'PUBLIC',
              shareStyle: 'minimal',
              expiration: 'DAY',
              expiryAction: 'SET_PRIVATE',
            },
          })
          expect(
            (archive.uploadOptions as { expiresAt?: string }).expiresAt,
            held
          ).toEqual(expect.any(String))
          // Naming that folder changes nothing; naming another is refused.
          await structured('create_archive', {
            ...pack,
            name: `${held}-named`,
            folder: 'Captures',
          })
          expect(
            await refusedIn('create_archive', {
              ...pack,
              name: `${held}-elsewhere`,
              folder: 'Other',
            }),
            held
          ).toBe(words)

          // What it unpacks lands inside that folder, held the same way.
          const unpacked = await structured('extract_archive', {
            ...unpack,
            folder_name: `${held} unpacked`,
          })
          expect(unpacked.folder.path).toBe(`Captures/${held} unpacked`)
          expect(
            await prisma.file.findFirstOrThrow({
              where: { name: 'inner.txt', folderId: unpacked.folder.id },
            }),
            held
          ).toMatchObject({
            visibility: 'PUBLIC',
            uploadOptions: { shareStyle: 'minimal', expiration: 'DAY' },
          })
          expect(
            await refusedIn('extract_archive', {
              ...unpack,
              folder_name: `${held} elsewhere`,
              parent_folder: 'Other',
            }),
            held
          ).toBe(words)
          expect(
            await prisma.vaultFolder.count({ where: { parentId: other.id } })
          ).toBe(0)
        }

        // Settings of its own that name no folder leave the folder to the call.
        await prisma.apiToken.update({
          where: { id: 'token-agent' },
          data: { profileId: null, uploadOptions: { visibility: 'PRIVATE' } },
        })
        const top = await structured('create_archive', {
          ...pack,
          name: 'unfiled',
        })
        expect(await made(top.file.id)).toMatchObject({
          visibility: 'PRIVATE',
          folderId: null,
        })
        const chosen = await structured('create_archive', {
          ...pack,
          name: 'chosen',
          folder: 'Other',
        })
        expect(await made(chosen.file.id)).toMatchObject({
          visibility: 'PRIVATE',
          folderId: other.id,
        })
        // It follows the default profile and no other, as its uploads do.
        await prisma.uploadProfile.create({
          data: { userId: 'mcp-alex', name: 'Loose', options: {} },
        })
        expect(
          await refusedIn('create_archive', {
            ...pack,
            name: 'loose',
            profile: 'Loose',
          })
        ).toBe('This token cannot override its upload settings.')
      })

      it('says a second archive operation of the account has to wait, and lets it through afterwards', async () => {
        const objects = memoryStorage()
        const zip = await zipOf([{ path: 'a.txt', data: 'alpha' }])
        const archiveId = await upload('one.zip', zip, 'application/zip')
        // The first extraction is held while its file is being stored.
        let stored!: () => void
        const storing = new Promise<void>((resolve) => (stored = resolve))
        let go!: () => void
        const held = new Promise<void>((resolve) => (go = resolve))
        const storage = await storageModule.getStorageProvider()
        const uploadStream = storage.uploadStream.bind(storage)
        storage.uploadStream = async (...parameters) => {
          const result = await uploadStream(...parameters)
          stored()
          await held
          return result
        }
        const first = callTool('extract_archive', {
          file: archiveId,
          folder_name: 'First',
        })
        await storing
        const second = await callTool('extract_archive', {
          file: archiveId,
          folder_name: 'Second',
        })
        expect(second.body.result.isError).toBe(true)
        expect(second.body.result.content[0].text).toBe(
          'Another archive operation is running. Try again shortly.'
        )
        go()
        expect((await first).body.result.isError).toBeFalsy()
        storage.uploadStream = uploadStream
        const third = await structured('extract_archive', {
          file: archiveId,
          folder_name: 'Second',
        })
        expect(third.files_created).toBe(1)
        expect(
          (await prisma.vaultFolder.findMany({ select: { name: true } }))
            .map(({ name }) => name)
            .sort()
        ).toEqual(['First', 'Second'])
        expect(objects.size).toBe(3)
      })

      it('creates nothing when a folder of that name is already there, and says to choose another', async () => {
        memoryStorage()
        const zip = await zipOf([{ path: 'a.txt', data: 'alpha' }])
        const archiveId = await upload('one.zip', zip, 'application/zip')
        await structured('extract_archive', {
          file: archiveId,
          folder_name: 'Taken',
        })
        const again = await callTool('extract_archive', {
          file: archiveId,
          folder_name: 'taken',
        })
        expect(again.body.result.isError).toBe(true)
        expect(again.body.result.content[0].text).toBe(
          'A folder with that name already exists here. Choose another name.'
        )
        expect(await prisma.vaultFolder.count()).toBe(1)
        expect(await prisma.file.count({ where: { name: 'a.txt' } })).toBe(1)
        // What it had stored for the second attempt is queued to be removed.
        expect(await prisma.storageDeletion.count()).toBe(1)
      })
    })

    describe("moderator mode on another account's content, through the real services", () => {
      const MODERATOR_TOKEN =
        'flr_database-suite-moderator-token-0123456789abcdefg'
      let passwords: typeof import('@/lib/files/password-hash')
      let objects: Map<string, Buffer>
      /** Runs once, the next time the archive is read from storage. */
      let onArchiveRead: (() => Promise<unknown>) | undefined

      /** The saved settings with MCP and administration through it as given. */
      const administration = (on: boolean) =>
        prisma.$transaction((tx) =>
          config.applyConfigUpdate(tx, {
            settings: {
              general: { mcp: { enabled: true, administration: on } },
            },
          })
        )

      beforeAll(async () => {
        passwords = await import('@/lib/files/password-hash')
      })
      beforeEach(async () => {
        await enable(true)
        await administration(true)
        await prisma.role.create({
          data: {
            name: 'Moderators',
            position: 10,
            permissions: ['content.read', 'content.update', 'content.delete'],
            users: { connect: { id: 'mcp-alex' } },
          },
        })
        await prisma.apiToken.create({
          data: {
            id: 'token-moderator',
            userId: 'mcp-alex',
            name: 'Moderator',
            hash: tokens.hashApiToken(MODERATOR_TOKEN),
            scopes: ['mcp', 'admin:content'],
            expiresAt: new Date(Date.now() + 30 * 86_400_000),
          },
        })
        await prisma.user.create({
          data: {
            id: 'mcp-tess',
            name: 'Tess',
            urlId: 'mcp-tess',
            uploadToken: 'legacy-mcp-tess',
          },
        })
        objects = memoryStorage({
          read: async (path) => {
            if (!path.endsWith('.zip')) return
            const change = onArchiveRead
            onArchiveRead = undefined
            await change?.()
          },
        })
        const store = (
          id: string,
          userId: string,
          text: string,
          data?: Partial<Prisma.FileUncheckedCreateInput>
        ) => storeFile(objects, id, userId, Buffer.from(text), data)
        await store('sam-private', 'mcp-sam', 'only Sam may see this', {
          visibility: 'PRIVATE',
        })
        await store('sam-locked', 'mcp-sam', 'behind a password', {
          password: await passwords.hashFilePassword('correct horse battery'),
        })
        await store('tess-note', 'mcp-tess', 'Tess wrote this')
        await prisma.user.update({
          where: { id: 'mcp-sam' },
          data: { storageUsed: 1 },
        })
        await audit.auditSettled()
        events.length = 0
      })

      const moderate = (name: string, args: Record<string, unknown>) =>
        callTool(name, { ...args, account: 'mcp-sam' }, MODERATOR_TOKEN)
      const textOf = (answer: Awaited<ReturnType<typeof callTool>>) =>
        (answer.body.result.content as { text: string }[])
          .map((block) => block.text)
          .join('\n')

      it('reads a private and a password-protected file of another account, with no password', async () => {
        for (const [id, words] of [
          ['sam-private', 'only Sam may see this'],
          ['sam-locked', 'behind a password'],
        ]) {
          const answer = await moderate('read_file', { file: id })
          expect(answer.body.result.isError, textOf(answer)).toBeFalsy()
          expect(textOf(answer)).toContain(words)
        }
        // A third account's file answers as one that does not exist.
        const theirs = await moderate('read_file', { file: 'tess-note' })
        const none = await moderate('read_file', { file: 'no-such-file' })
        expect(theirs.body.result.isError).toBe(true)
        expect(textOf(theirs)).toBe(textOf(none))
        // The moderator's own token, without `account`, may read nothing.
        const own = await callTool(
          'read_file',
          { file: 'sam-private' },
          MODERATOR_TOKEN
        )
        expect(own.body.result.isError).toBe(true)
        await audit.auditSettled()
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: 'mcp.read_file',
              outcome: 'success',
              actorId: 'mcp-alex',
              targetType: 'file',
              targetId: 'sam-locked',
              details: expect.objectContaining({ tokenId: 'token-moderator' }),
            }),
          ])
        )
      })

      it('finds files by search, with the moderation listing, and only the named account', async () => {
        const answer = await moderate('search_files', {})
        expect(answer.body.result.isError, textOf(answer)).toBeFalsy()
        expect(
          answer.body.result.structuredContent.files
            .map((file: { id: string }) => file.id)
            .sort()
        ).toEqual(['sam-locked', 'sam-private'])
        expect(answer.body.result.structuredContent.files).toContainEqual(
          expect.objectContaining({ id: 'sam-locked', has_password: true })
        )
      })

      it('deletes a file of another account and records who did it, to whom', async () => {
        const answer = await moderate('delete_files', {
          files: ['sam-private', 'tess-note'],
        })
        expect(answer.body.result.isError, textOf(answer)).toBeFalsy()
        expect(answer.body.result.structuredContent.results).toEqual([
          { id: 'sam-private', name: 'sam-private.txt', ok: true },
          {
            id: 'tess-note',
            ok: false,
            error:
              'No file of that account has this ID. Use search_files with the same `account` to find it.',
          },
        ])
        expect(
          await prisma.file.findUnique({ where: { id: 'sam-private' } })
        ).toBeNull()
        expect(objects.has('uploads/mcp-sam/sam-private/sam-private.txt')).toBe(
          false
        )
        // Nothing of the third account changed.
        expect(
          await prisma.file.findUnique({ where: { id: 'tess-note' } })
        ).not.toBeNull()
        await audit.auditSettled()
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              action: 'mcp.delete_files',
              actorId: 'mcp-alex',
              targetType: 'file',
              details: expect.objectContaining({ tokenId: 'token-moderator' }),
            }),
            // The deleted row, as the moderation route records it, names
            // the account it belonged to.
            expect.objectContaining({
              action: 'file.delete',
              targetId: 'sam-private',
              actorId: 'mcp-alex',
            }),
          ])
        )
        const deleted = events.find(
          (event) =>
            event.action === 'file.delete' && event.targetId === 'sam-private'
        )
        expect(JSON.stringify(deleted)).toContain('mcp-sam')
      })

      it('serves a download link made in moderator mode until administration is turned off', async () => {
        const answer = await moderate('read_file', {
          file: 'sam-private',
          download_url: true,
        })
        const { download_url: url } = JSON.parse(
          answer.body.result.content[0].text
        )
        expect(isTransferUrl(url)).toBe(true)
        const row = await prisma.agentTransfer.findFirstOrThrow()
        expect(row).toMatchObject({
          userId: 'mcp-alex',
          credential: 'token:token-moderator',
          options: { moderating: 'mcp-sam' },
        })
        const get = () =>
          transferRoute.GET(new Request(url), {
            params: Promise.resolve({
              ticket: url.slice(url.lastIndexOf('/') + 1),
            }),
          })
        const served = await get()
        expect(served.status).toBe(200)
        expect(await served.text()).toBe('only Sam may see this')
        const counts = await prisma.file.findUniqueOrThrow({
          where: { id: 'sam-private' },
          select: { views: true, downloads: true },
        })
        expect(counts).toEqual({ views: 0, downloads: 0 })
        await administration(false)
        const after = await get()
        expect(after.status).toBe(404)
        expect(await after.json()).toEqual({ error: 'Not found' })
        // Turning it on again revives nothing: the token lost the scope.
        await administration(true)
        expect((await get()).status).toBe(404)
      })

      describe('a slow archive read, rechecked as a moderator', () => {
        let indexCache: typeof import('@/lib/archives/index-cache')
        beforeAll(async () => {
          indexCache = await import('@/lib/archives/index-cache')
        })
        beforeEach(async () => {
          indexCache.clearArchiveIndexCache()
          onArchiveRead = undefined
          await storeFile(
            objects,
            'sam-zip',
            'mcp-sam',
            await zipOf([{ path: 'a.txt', data: 'inside the archive' }]),
            {
              name: 'bundle.zip',
              mimeType: 'application/zip',
              visibility: 'PRIVATE',
            }
          )
        })

        it('lists the archive while the moderator still holds what it needs', async () => {
          const answer = await moderate('read_file', { file: 'sam-zip' })
          expect(answer.body.result.isError, textOf(answer)).toBeFalsy()
          expect(textOf(answer)).toContain('a.txt')
        })

        it('records a listing that is still being read under the token that asked', async () => {
          // The archive takes longer to read than a listing waits for it,
          // so the answer is the progress so far. That path confirms the
          // moderator without a transaction, in the request itself.
          let finish = () => {}
          onArchiveRead = () =>
            new Promise<void>((resolve) => {
              finish = resolve
              setTimeout(resolve, 5000)
            })
          events.length = 0
          const answer = await moderate('read_file', { file: 'sam-zip' })
          finish()
          expect(answer.body.result.isError, textOf(answer)).toBeFalsy()
          expect(textOf(answer)).toContain('still reading this archive')
          await audit.auditSettled()
          expect(
            events.filter((event) => event.action === 'mcp.read_file')
          ).toEqual([
            expect.objectContaining({
              outcome: 'success',
              actorId: 'mcp-alex',
              details: expect.objectContaining({
                tokenId: 'token-moderator',
              }),
            }),
          ])
        })

        const ENDED =
          "This connection was disconnected, lost the access to other accounts' content this call needs, or administration through MCP was turned off while the call was running."
        it.each<[string, () => Promise<unknown>]>([
          [
            'the token is revoked',
            () =>
              prisma.apiToken.update({
                where: { id: 'token-moderator' },
                data: { revokedAt: new Date() },
              }),
          ],
          [
            'the moderation scope is taken off the token',
            () =>
              prisma.apiToken.update({
                where: { id: 'token-moderator' },
                data: { scopes: ['mcp'] },
              }),
          ],
          [
            'administration through MCP is turned off',
            () => administration(false),
          ],
        ])(
          'refuses a listing when %s while the archive is being read',
          async (_what, change) => {
            onArchiveRead = change
            const answer = await moderate('read_file', { file: 'sam-zip' })
            expect(answer.body.result.isError).toBe(true)
            expect(textOf(answer)).toBe(ENDED)
          }
        )

        it('refuses an entry read when the token is revoked while the entry is being read', async () => {
          onArchiveRead = () =>
            prisma.apiToken.update({
              where: { id: 'token-moderator' },
              data: { revokedAt: new Date() },
            })
          const answer = await moderate('read_file', {
            file: 'sam-zip',
            entry: 'a.txt',
          })
          expect(answer.body.result.isError).toBe(true)
          expect(textOf(answer)).toBe(ENDED)
        })
      })
    })
  })

  describe('agent sign-in', () => {
    const REDIRECT = 'http://127.0.0.1:8976/callback'
    const RESOURCE = `${ORIGIN}/api/mcp`
    const MINUTE = 60_000
    const DAY = 24 * 60 * MINUTE
    const READ = ['files:read', 'files:content', 'urls:read']
    const administrator = (id: string) => ({
      id,
      permissions: ['administrator'],
    })

    let registerRoute: typeof import('@/app/api/oauth/register/route')
    let tokenRoute: typeof import('@/app/api/oauth/token/route')
    let revokeRoute: typeof import('@/app/api/oauth/revoke/route')
    let filesRoute: typeof import('@/app/api/files/route')
    let authorize: typeof import('@/lib/oauth/authorize')
    let cleanup: typeof import('@/lib/oauth/cleanup')
    let connections: typeof import('@/lib/oauth/connections')
    let security: typeof import('@/lib/auth/security/service')
    let integrations: typeof import('@/lib/integrations/service')
    let locks: typeof import('@/lib/database/locks')
    let context: typeof import('@/lib/audit/context')

    beforeAll(async () => {
      registerRoute = await import('@/app/api/oauth/register/route')
      tokenRoute = await import('@/app/api/oauth/token/route')
      revokeRoute = await import('@/app/api/oauth/revoke/route')
      filesRoute = await import('@/app/api/files/route')
      authorize = await import('@/lib/oauth/authorize')
      cleanup = await import('@/lib/oauth/cleanup')
      connections = await import('@/lib/oauth/connections')
      security = await import('@/lib/auth/security/service')
      integrations = await import('@/lib/integrations/service')
      locks = await import('@/lib/database/locks')
      context = await import('@/lib/audit/context')
    })

    beforeEach(async () => {
      await enable(true)
      events.length = 0
    })

    type Pair = {
      access_token: string
      token_type: string
      expires_in: number
      refresh_token: string
      scope: string
    }

    async function register(
      body: Record<string, unknown> = {},
      address = '203.0.113.9'
    ) {
      const response = await registerRoute.POST(
        new Request(`${ORIGIN}/api/oauth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-real-ip': address },
          body: JSON.stringify({
            client_name: 'Database suite client',
            redirect_uris: [REDIRECT],
            ...body,
          }),
        })
      )
      return { response, body: await response.json() }
    }
    const registered = async () => (await register()).body.client_id as string

    /** The person approves on the consent screen; the code comes back. */
    async function approve(
      clientId: string,
      {
        userId = 'mcp-alex',
        scopes = READ,
        verifier = 'v'.repeat(64),
      }: { userId?: string; scopes?: string[]; verifier?: string } = {}
    ) {
      const { createHash } = await import('node:crypto')
      const request = new Request(`${ORIGIN}/api/oauth/authorize`)
      const checked = await authorize.validateAuthorize(
        new URLSearchParams({
          response_type: 'code',
          client_id: clientId,
          redirect_uri: REDIRECT,
          code_challenge: createHash('sha256')
            .update(verifier)
            .digest('base64url'),
          code_challenge_method: 'S256',
          state: 'state-1',
          resource: RESOURCE,
        }),
        request
      )
      if (!('client' in checked))
        throw new Error('The authorize request was refused')
      // As a session of the version the account is on now.
      const { sessionVersion } = await prisma.user.findUniqueOrThrow({
        where: { id: userId },
      })
      const { redirect } = await authorize.decideConsent(
        { ...administrator(userId), sessionVersion },
        {
          request: authorize.signConsentRequest(checked, userId),
          decision: 'approve',
          scopes,
        },
        request
      )
      return new URL(redirect).searchParams.get('code')!
    }

    const form = (path: string, fields: Record<string, string>) =>
      new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields).toString(),
      })
    const redeem = (
      clientId: string,
      code: string,
      verifier = 'v'.repeat(64)
    ) =>
      tokenRoute.POST(
        form('/api/oauth/token', {
          grant_type: 'authorization_code',
          client_id: clientId,
          code,
          redirect_uri: REDIRECT,
          code_verifier: verifier,
          resource: RESOURCE,
        })
      )
    const refresh = (
      clientId: string,
      refreshToken: string,
      extra: Record<string, string> = {}
    ) =>
      tokenRoute.POST(
        form('/api/oauth/token', {
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken,
          ...extra,
        })
      )
    const revoke = (value: string) =>
      revokeRoute.POST(form('/api/oauth/revoke', { token: value }))

    /** A whole sign-in: register, approve, redeem. */
    async function connect(
      options: { userId?: string; scopes?: string[] } = {}
    ) {
      const clientId = await registered()
      const response = await redeem(clientId, await approve(clientId, options))
      expect(response.status).toBe(200)
      const pair: Pair = await response.json()
      const connection = await prisma.agentConnection.findFirstOrThrow({
        where: { clientId },
      })
      return { clientId, pair, connectionId: connection.id }
    }
    const refreshed = async (clientId: string, pair: Pair, extra = {}) => {
      const response = await refresh(clientId, pair.refresh_token, extra)
      expect(response.status).toBe(200)
      return (await response.json()) as Pair
    }
    const principalFor = (accessToken: string) =>
      auth.authenticateAgent(bearer(accessToken))
    const connectionRow = (id: string) =>
      prisma.agentConnection.findUniqueOrThrow({
        where: { id },
        include: { tokens: true },
      })
    const rotated = (pair: Pair, secondsAgo: number) =>
      prisma.agentToken.update({
        where: { refreshHash: tokens.hashApiToken(pair.refresh_token) },
        data: { rotatedAt: new Date(Date.now() - secondsAgo * 1000) },
      })
    const liveCount = (userId = 'mcp-alex') =>
      connections.countLiveConnections(prisma, userId)

    describe('registration', () => {
      it('never lets simultaneous registrations pass the limit together', async () => {
        const answers = await Promise.all(
          Array.from({ length: 25 }, () => register())
        )
        expect(
          answers.filter(({ response }) => response.status === 201)
        ).toHaveLength(10)
        expect(await prisma.oAuthClient.count()).toBe(10)
        // The table holds digests of the keys, never an address.
        const keys = await prisma.authRateLimit.findMany()
        expect(JSON.stringify(keys)).not.toContain('203.0.113.9')
      })
    })

    describe('from consent to a working connection', () => {
      it('redeems the code for a connection whose access token works on /api/mcp', async () => {
        const { pair, connectionId, clientId } = await connect()
        expect(pair).toEqual({
          access_token: expect.stringMatching(/^fla_[A-Za-z0-9_-]{43}$/),
          token_type: 'Bearer',
          expires_in: 3600,
          refresh_token: expect.stringMatching(/^flf_[A-Za-z0-9_-]{43}$/),
          scope: 'files:read files:content urls:read',
        })
        const row = await connectionRow(connectionId)
        expect(row).toMatchObject({
          userId: 'mcp-alex',
          clientId,
          clientName: 'Database suite client',
          redirectUri: REDIRECT,
          scopes: READ,
          revokedAt: null,
        })
        expect(row.tokens).toHaveLength(1)
        expect(row.tokens[0]).toMatchObject({
          accessHash: tokens.hashApiToken(pair.access_token),
          refreshHash: tokens.hashApiToken(pair.refresh_token),
          narrowed: false,
          rotatedAt: null,
          parentId: null,
        })
        // Nothing stored holds a secret.
        const stored = JSON.stringify([row, await prisma.oAuthCode.findMany()])
        expect(stored).not.toContain(pair.access_token)
        expect(stored).not.toContain(pair.refresh_token)

        const principal = await principalFor(pair.access_token)
        expect(principal).toMatchObject({
          name: 'mcp-alex',
          scopes: READ,
          credentialKey: `connection:${connectionId}`,
          user: {
            id: 'mcp-alex',
            credential: 'agent',
            agentConnection: { id: connectionId, scopes: READ },
          },
        })
        expect(session.read).not.toHaveBeenCalled()
        expect((await connectionRow(connectionId)).lastUsedAt).toBeInstanceOf(
          Date
        )
      })

      it('is refused by the REST API: an access token works on the MCP endpoint only', async () => {
        const { pair } = await connect({
          scopes: ['files:read', 'files:upload', 'urls:read'],
        })
        for (const value of [pair.access_token, pair.refresh_token]) {
          const response = await filesRoute.GET(
            new Request(`${ORIGIN}/api/files`, {
              headers: { authorization: `Bearer ${value}` },
            })
          )
          expect(response.status).toBe(401)
          expect(await response.json()).toEqual({ error: 'Unauthorized' })
        }
        // The named token with the same reach is still served there.
        await prisma.apiToken.update({
          where: { id: 'token-script' },
          data: { scopes: ['files:read'] },
        })
        expect(
          (
            await filesRoute.GET(
              new Request(`${ORIGIN}/api/files`, {
                headers: { authorization: `Bearer ${SCRIPT_TOKEN}` },
              })
            )
          ).status
        ).toBe(200)
      })

      it('records the connection in the audit log with the account as actor and the client as its name', async () => {
        const { pair, connectionId } = await connect()
        await audit.auditSettled()
        const created = events.filter(
          (event) => event.action === 'agent_connection.create'
        )
        expect(created).toEqual([
          expect.objectContaining({
            category: 'authentication',
            outcome: 'success',
            actorId: 'mcp-alex',
            actorName: 'mcp-alex',
            targetType: 'agent_connection',
            targetId: connectionId,
            targetName: 'Database suite client',
            route: '/api/oauth/token',
          }),
        ])
        expect(events).toContainEqual(
          expect.objectContaining({
            action: 'oauth.token',
            outcome: 'success',
            actorId: 'mcp-alex',
            targetType: 'agent_connection',
            targetId: connectionId,
          })
        )
        // No token, code or digest of one is anywhere in the log.
        const logged = JSON.stringify(events)
        for (const secret of [
          pair.access_token,
          pair.refresh_token,
          tokens.hashApiToken(pair.access_token),
          tokens.hashApiToken(pair.refresh_token),
        ])
          expect(logged).not.toContain(secret)
        expect(logged).not.toMatch(/accessHash|refreshHash|codeChallenge/)
      })
    })

    describe('authorization codes', () => {
      it('gives exactly one of two simultaneous redemptions a connection, which the other then ends', async () => {
        const clientId = await registered()
        const code = await approve(clientId)
        const answers = await Promise.all([
          redeem(clientId, code),
          redeem(clientId, code),
        ])
        expect(answers.map(({ status }) => status).sort()).toEqual([200, 400])
        const loser = answers.find(({ status }) => status === 400)!
        expect((await loser.json()).error).toBe('invalid_grant')
        // One connection was made, not two, and the second presentation of
        // the code ended it: nobody can tell which request was the client's.
        const rows = await prisma.agentConnection.findMany({
          include: { tokens: true },
        })
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          revokedReason: 'code-reuse',
          tokens: [],
        })
        const winner: Pair = await answers
          .find(({ status }) => status === 200)!
          .json()
        expect(await principalFor(winner.access_token)).toBeNull()
      })

      it('holds an account to fifty live connections, however many codes were approved', async () => {
        const clientId = await registered()
        await prisma.oAuthClient.update({
          where: { id: clientId },
          data: { usedAt: new Date() },
        })
        for (let index = 0; index < 49; index++)
          await prisma.agentConnection.create({
            data: {
              userId: 'mcp-alex',
              clientId,
              clientName: 'Seeded',
              redirectUri: REDIRECT,
              scopes: ['files:read'],
              tokens: {
                create: {
                  accessHash: `access-${index}`,
                  accessExpiresAt: new Date(Date.now() + MINUTE),
                  refreshHash: `refresh-${index}`,
                  refreshExpiresAt: new Date(Date.now() + DAY),
                },
              },
            },
          })
        // Three codes approved while one place was left.
        const codes = [
          await approve(clientId),
          await approve(clientId),
          await approve(clientId),
        ]
        const answers = await Promise.all(
          codes.map((code) => redeem(clientId, code))
        )
        expect(answers.map(({ status }) => status).sort()).toEqual([
          200, 400, 400,
        ])
        expect(await liveCount()).toBe(50)
        // At the limit, the consent screen says so before making a code.
        await expect(approve(clientId)).rejects.toMatchObject({
          status: 400,
          message: expect.stringMatching(/already has 50 connected agents/),
        })
        // Another account is not held back by this one.
        expect(
          (
            await redeem(
              clientId,
              await approve(clientId, { userId: 'mcp-sam' })
            )
          ).status
        ).toBe(200)
      })
    })

    describe('refresh tokens', () => {
      it('gives simultaneous refreshes of one token five successors between them, never more', async () => {
        const { clientId, pair, connectionId } = await connect()
        const answers = await Promise.all(
          Array.from({ length: 12 }, () =>
            refresh(clientId, pair.refresh_token)
          )
        )
        expect(answers.filter(({ status }) => status === 200)).toHaveLength(5)
        expect(answers.filter(({ status }) => status === 400)).toHaveLength(7)
        const row = await connectionRow(connectionId)
        expect(row.revokedAt).toBeNull()
        // The first pair and its five successors, each with its own secrets.
        expect(row.tokens).toHaveLength(6)
        const issued = await Promise.all(
          answers
            .filter(({ status }) => status === 200)
            .map((answer) => answer.json() as Promise<Pair>)
        )
        expect(new Set(issued.map((one) => one.refresh_token)).size).toBe(5)
        expect(new Set(issued.map((one) => one.access_token)).size).toBe(5)
        for (const one of issued)
          expect(await principalFor(one.access_token)).not.toBeNull()
      })

      it('never passes thirty pairs an hour when tokens are used for the first time together', async () => {
        const { clientId, pair, connectionId } = await connect()
        // Five tokens nobody used yet: the successors the leeway gives one.
        const unused: Pair[] = []
        for (let index = 0; index < 5; index++)
          unused.push(await refreshed(clientId, pair))
        // One of them is refreshed on, down its chain, until two are left.
        for (let index = 6; index < 28; index++)
          unused[0] = await refreshed(clientId, unused[0])
        expect((await connectionRow(connectionId)).tokens).toHaveLength(28)
        const answers = await Promise.all(
          unused.map((one) => refresh(clientId, one.refresh_token))
        )
        expect(answers.filter(({ status }) => status === 200)).toHaveLength(2)
        expect(answers.filter(({ status }) => status === 429)).toHaveLength(3)
        const row = await connectionRow(connectionId)
        expect(row.revokedAt).toBeNull()
        expect(row.tokens).toHaveLength(30)
      })

      it('answers a retry at the limit whose first answer was lost, and never tells it to wait', async () => {
        const { clientId, pair, connectionId } = await connect()
        let held = pair
        for (let index = 2; index < 30; index++)
          held = await refreshed(clientId, held)
        // The hour's last pair is issued, and its answer never arrives.
        await refreshed(clientId, held)
        expect((await connectionRow(connectionId)).tokens).toHaveLength(30)
        // The client asks again with the token it still holds.
        const again = await refreshed(clientId, held)
        expect(await principalFor(again.access_token)).not.toBeNull()
        // What it got is held to the limit like any unused token.
        expect((await refresh(clientId, again.refresh_token)).status).toBe(429)
        // Simultaneous retries get what the leeway allows between them: five
        // successors in all, of which two exist. The rest are the leeway's
        // refusal, not a wait.
        const answers = await Promise.all(
          Array.from({ length: 6 }, () => refresh(clientId, held.refresh_token))
        )
        expect(answers.filter(({ status }) => status === 200)).toHaveLength(3)
        expect(answers.filter(({ status }) => status === 400)).toHaveLength(3)
        const row = await connectionRow(connectionId)
        expect(row.revokedAt).toBeNull()
        expect(row.tokens).toHaveLength(34)
      })

      it('ends the connection once however many replays arrive together', async () => {
        const { clientId, pair, connectionId } = await connect()
        await refreshed(clientId, pair)
        await rotated(pair, 600)
        const answers = await Promise.all(
          Array.from({ length: 6 }, () => refresh(clientId, pair.refresh_token))
        )
        expect(answers.every(({ status }) => status === 400)).toBe(true)
        expect(await connectionRow(connectionId)).toMatchObject({
          revokedReason: 'replay',
          tokens: [],
        })
      })

      it('applies an edit of the connection to the access tokens it already issued, at once', async () => {
        await prisma.role.create({
          data: {
            name: 'Token Managers',
            position: 10,
            permissions: ['tokens.manage'],
            users: { connect: { id: 'mcp-alex' } },
          },
        })
        const { pair, connectionId } = await connect()
        expect((await principalFor(pair.access_token))!.scopes).toEqual(READ)
        await integrations.runIntegrationCommand(administrator('mcp-alex'), {
          action: 'update-agent',
          id: connectionId,
          scopes: ['files:read'],
        })
        const principal = await principalFor(pair.access_token)
        expect(principal!.scopes).toEqual(['files:read'])
        expect(principal!.user.agentConnection!.scopes).toEqual(['files:read'])
      })
    })

    describe('disconnecting', () => {
      it('lists the connection on the integrations screen until it is disconnected', async () => {
        const { connectionId, pair } = await connect()
        await connect({ userId: 'mcp-sam' })
        const screen = await integrations.listIntegrations(
          administrator('mcp-alex')
        )
        expect(screen.connections).toEqual([
          {
            id: connectionId,
            clientName: 'Database suite client',
            returnsTo: REDIRECT,
            scopes: READ,
            createdAt: expect.any(Date),
            lastUsedAt: null,
          },
        ])
        events.length = 0
        await context.auditContext.run(
          { requestId: 'r', actorId: 'mcp-alex', actorName: 'mcp-alex' },
          () =>
            integrations.runIntegrationCommand(administrator('mcp-alex'), {
              action: 'disconnect-agent',
              id: connectionId,
            })
        )
        expect(await principalFor(pair.access_token)).toBeNull()
        expect(
          (await integrations.listIntegrations(administrator('mcp-alex')))
            .connections
        ).toEqual([])
        expect(await connectionRow(connectionId)).toMatchObject({
          revokedReason: 'disconnected',
          tokens: [],
        })
        // Sam's own connection is still there.
        expect(
          (await integrations.listIntegrations(administrator('mcp-sam')))
            .connections
        ).toHaveLength(1)
        expect(events).toEqual([
          expect.objectContaining({
            action: 'agent_connection.updateMany',
            category: 'authentication',
            actorId: 'mcp-alex',
            targetType: 'agent_connection',
            targetId: connectionId,
            targetName: 'Database suite client',
            details: expect.objectContaining({
              before: expect.objectContaining({ revokedAt: null }),
              after: expect.objectContaining({ revokedReason: 'disconnected' }),
            }),
          }),
        ])
      })

      it("refuses to disconnect or edit another account's connection", async () => {
        await prisma.role.create({
          data: {
            name: 'Token Managers',
            position: 10,
            permissions: ['tokens.manage'],
            users: { connect: { id: 'mcp-sam' } },
          },
        })
        const { connectionId, pair } = await connect()
        for (const command of [
          { action: 'disconnect-agent', id: connectionId },
          { action: 'update-agent', id: connectionId, scopes: ['files:read'] },
        ])
          await expect(
            integrations.runIntegrationCommand(
              administrator('mcp-sam'),
              command
            )
          ).rejects.toMatchObject({
            status: 400,
            message: 'Agent not found or already disconnected.',
          })
        expect((await principalFor(pair.access_token))!.scopes).toEqual(READ)
      })

      it('takes the transfer URLs of a connection with it, and leaves the rest', async () => {
        const { connectionId, pair } = await connect()
        const principal = (await principalFor(pair.access_token))!
        const file = await prisma.file.create({
          data: {
            id: 'transfer-file',
            userId: 'mcp-alex',
            name: 'notes.txt',
            urlPath: '/mcp-alex/notes.txt',
            mimeType: 'text/plain',
            size: 0.1,
            path: 'uploads/mcp-alex/notes/notes.txt',
          },
        })
        const mine = await transfer.createDownloadUrl(
          principal,
          ORIGIN,
          file.id
        )
        const tokens_ = await transfer.createDownloadUrl(
          await principalOf(),
          ORIGIN,
          file.id
        )
        expect((await rowOf(mine.url)).credential).toBe(
          `connection:${connectionId}`
        )
        expect(
          await auth.credentialPrincipal(`connection:${connectionId}`)
        ).toMatchObject({ scopes: READ, user: { id: 'mcp-alex' } })
        await integrations.runIntegrationCommand(administrator('mcp-alex'), {
          action: 'disconnect-agent',
          id: connectionId,
        })
        expect(
          await auth.credentialPrincipal(`connection:${connectionId}`)
        ).toBeNull()
        expect(
          await prisma.agentTransfer.count({
            where: { credential: `connection:${connectionId}` },
          })
        ).toBe(0)
        // The named token's link is untouched.
        expect(await rowOf(tokens_.url)).toBeTruthy()
      })
    })

    describe('signing out everywhere and credential changes', () => {
      const signOutEverywhere = (userId: string) =>
        prisma.$transaction((tx) => security.revokeSecuritySessions(tx, userId))

      it('records nothing about agents for an account that had none', async () => {
        await signOutEverywhere('mcp-alex')
        await audit.auditSettled()
        expect(
          events.filter((event) => event.action.startsWith('agent_connection'))
        ).toEqual([])
      })

      it('ends them in the same transaction: one that rolls back ends nothing', async () => {
        const { pair, connectionId, clientId } = await connect()
        const pending = await approve(clientId)
        events.length = 0
        await expect(
          prisma.$transaction(async (tx) => {
            await security.revokeSecuritySessions(tx, 'mcp-alex')
            // Inside, both are already gone.
            expect(
              await tx.agentConnection.count({
                where: { userId: 'mcp-alex', revokedAt: null },
              })
            ).toBe(0)
            expect(await tx.oAuthCode.count()).toBe(0)
            throw new Error('the sign-out failed after all')
          })
        ).rejects.toThrow('the sign-out failed after all')
        expect(await connectionRow(connectionId)).toMatchObject({
          revokedAt: null,
          revokedReason: null,
        })
        expect(await principalFor(pair.access_token)).not.toBeNull()
        expect((await redeem(clientId, pending)).status).toBe(200)
        // And no event claims a revocation that did not happen.
        await audit.auditSettled()
        expect(
          events.filter(
            (event) => event.action === 'agent_connection.revokeAll'
          )
        ).toEqual([])
      })

      it('leaves no live connection behind when a sign-in finishes at the same moment', async () => {
        // Whichever goes first, the other sees it: the code is gone before
        // it is redeemed, or the connection it made is ended.
        for (let round = 0; round < 6; round++) {
          const clientId = await registered()
          const code = await approve(clientId)
          const [redeemed] = await Promise.all(
            round % 2
              ? [redeem(clientId, code), signOutEverywhere('mcp-alex')]
              : [
                  new Promise<Response>((resolve) =>
                    setImmediate(() => resolve(redeem(clientId, code)))
                  ),
                  signOutEverywhere('mcp-alex'),
                ]
          )
          expect([200, 400]).toContain(redeemed.status)
          expect(await liveCount(), `round ${round}`).toBe(0)
          if (redeemed.status === 200) {
            const pair: Pair = await redeemed.json()
            expect(await principalFor(pair.access_token)).toBeNull()
          }
          await prisma.authRateLimit.deleteMany()
        }
      })

      it('goes with the account when it is deleted', async () => {
        const { pair, clientId } = await connect()
        await approve(clientId)
        await prisma.user.delete({ where: { id: 'mcp-alex' } })
        expect(await prisma.agentConnection.count()).toBe(0)
        expect(await prisma.agentToken.count()).toBe(0)
        expect(await prisma.oAuthCode.count()).toBe(0)
        expect(await principalFor(pair.access_token)).toBeNull()
        // The registration stays: it belongs to the client, not the account.
        expect(await prisma.oAuthClient.count()).toBe(1)
      })
    })

    describe("what ends an account's agents", () => {
      const PASSWORD = 'correct test password'
      const ADDRESS = 'alex@example.test'
      let sessions: typeof import('@/lib/auth/sessions')
      let totp: typeof import('@/lib/auth/security/crypto')
      let passkeys: typeof import('@/lib/auth/security/passkeys')
      let requiredPasskeys: typeof import('@/lib/auth/security/required-passkeys')
      let accounts: typeof import('@/lib/users/update-account')
      let emailAccount: typeof import('@/lib/email/account')
      let emailTokens: typeof import('@/lib/email/tokens')
      let emailConfig: typeof import('@/lib/email/config')
      let emailSettings: import('@/lib/email/schema').EmailConfig
      let signOutRoute: typeof import('@/app/api/users/[id]/sessions/route')
      let passwordHash: string

      beforeAll(async () => {
        sessions = await import('@/lib/auth/sessions')
        totp = await import('@/lib/auth/security/crypto')
        passkeys = await import('@/lib/auth/security/passkeys')
        requiredPasskeys = await import('@/lib/auth/security/required-passkeys')
        accounts = await import('@/lib/users/update-account')
        emailAccount = await import('@/lib/email/account')
        emailTokens = await import('@/lib/email/tokens')
        emailConfig = await import('@/lib/email/config')
        signOutRoute = await import('@/app/api/users/[id]/sessions/route')
        const { DEFAULT_EMAIL_CONFIG } = await import('@/lib/email/schema')
        emailSettings = {
          ...structuredClone(DEFAULT_EMAIL_CONFIG),
          enabled: true,
          publicUrl: ORIGIN,
          fromAddress: 'flare@example.test',
        }
        emailSettings.recovery.enabled = true
        emailSettings.changes.enabled = true
        passwordHash = await (await import('bcryptjs')).hash(PASSWORD, 4)
      })

      beforeEach(async () => {
        // Accounts that sign in with a password and a confirmed address, and
        // an administrator beside them.
        const verified = (address: string) => ({
          email: address,
          password: passwordHash,
          emailVerified: new Date(),
          emailVerifiedFor: address,
          emailVerificationSource: 'email',
        })
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: verified(ADDRESS),
        })
        await prisma.user.update({
          where: { id: 'mcp-sam' },
          data: verified('sam@example.test'),
        })
        await prisma.role.create({
          data: {
            name: 'Administrators',
            position: 100,
            permissions: ['administrator'],
            users: { connect: { id: 'mcp-sam' } },
          },
        })
      })

      /** A session of the account as it stands, signed in a moment ago. */
      async function sessionOf(
        method = 'passkey'
      ): Promise<import('@/lib/auth/server').Session> {
        const user = await prisma.user.findUniqueOrThrow({
          where: { id: 'mcp-alex' },
        })
        return {
          expires: new Date(Date.now() + 3_600_000).toISOString(),
          user: {
            id: user.id,
            name: user.name ?? '',
            email: user.email ?? '',
            image: null,
            roles: [],
            permissions: [],
            sessionVersion: user.sessionVersion,
            authMethod: method,
            authTime: Date.now(),
          },
        }
      }
      /** The same, with a browser session behind it, as the sessions list needs. */
      async function trackedSession() {
        const session = await sessionOf('credentials')
        const record = await sessions.createBrowserSession(
          'mcp-alex',
          session.user.sessionVersion!,
          'credentials',
          { ipAddress: '192.0.2.10', userAgent: 'Suite browser' }
        )
        session.user.sessionId = record.id
        return session
      }
      const addPasskey = (id = 'a-passkey') =>
        prisma.passkey.create({
          data: {
            id,
            userId: 'mcp-alex',
            name: id,
            publicKey: new Uint8Array([1]),
            counter: 0,
            transports: [],
          },
        })
      async function turnAuthenticatorOn() {
        const setup = await security.setupTotp(await sessionOf(), {})
        await security.enableTotp(
          await sessionOf(),
          totp.createTotp(setup.secret).generate(),
          setup.challengeId
        )
      }
      async function requirePasskeys() {
        await addPasskey()
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: { passkeyRequired: true },
        })
      }
      /** Runs an emailed-link action with account email turned on. */
      async function withEmail<T>(run: () => Promise<T>): Promise<T> {
        const spies = [
          vi
            .spyOn(emailConfig, 'getEmailConfig')
            .mockResolvedValue(emailSettings),
          vi
            .spyOn(emailConfig, 'getEmailConfigForUpdate')
            .mockResolvedValue(emailSettings),
        ]
        try {
          return await run()
        } finally {
          for (const spy of spies) spy.mockRestore()
        }
      }
      const emailedLink = async (purpose: 'reset' | 'change', email: string) =>
        (
          await prisma.$transaction((tx) =>
            emailTokens.issueEmailToken(tx, {
              userId: 'mcp-alex',
              email,
              purpose,
              expiresAt: new Date(Date.now() + 10 * MINUTE),
            })
          )
        ).token
      const editAccount = async (
        edit: import('@/lib/users/update-account').AccountEdit,
        kind: 'self' | 'administrator'
      ) => {
        const seen = await prisma.user.findUniqueOrThrow({
          where: { id: 'mcp-alex' },
        })
        return prisma.$transaction((tx) =>
          accounts.updateAccount(
            tx,
            seen,
            edit,
            { kind, emailEnabled: false },
            { id: true }
          )
        )
      }

      type Action = {
        name: string
        /** What has to be so before the agents sign in. */
        arrange?: () => Promise<unknown>
        act: () => Promise<unknown>
      }

      // Each caller of the one place that moves an account's session version
      // on, driven as the app drives it.
      const ending: Action[] = [
        {
          name: 'signing out everywhere',
          act: async () =>
            sessions.revokeBrowserSessions(await trackedSession()),
        },
        {
          name: 'an administrator signing the account out',
          act: async () => {
            session.read.mockResolvedValueOnce({
              user: { id: 'mcp-sam', permissions: ['administrator'] },
            } as never)
            const response = await signOutRoute.DELETE(
              new Request(`${ORIGIN}/api/users/mcp-alex/sessions`, {
                method: 'DELETE',
              }),
              { params: Promise.resolve({ id: 'mcp-alex' }) }
            )
            expect(response.status).toBe(204)
          },
        },
        {
          name: 'changing the password in the profile',
          act: () => editAccount({ password: 'a-new-bcrypt-hash' }, 'self'),
        },
        {
          name: 'an administrator setting a new password',
          act: () =>
            editAccount({ password: 'another-bcrypt-hash' }, 'administrator'),
        },
        {
          name: 'resetting the password from an emailed link',
          act: async () => {
            const token = await emailedLink('reset', ADDRESS)
            await withEmail(() =>
              emailAccount.resetPassword(
                token,
                'a new password for alex',
                emailSettings
              )
            )
          },
        },
        {
          name: 'an administrator setting a new sign-in address',
          act: () =>
            editAccount({ email: 'alex-moved@example.test' }, 'administrator'),
        },
        {
          name: 'confirming a new sign-in address from an emailed link',
          arrange: () =>
            prisma.user.update({
              where: { id: 'mcp-alex' },
              data: { pendingEmail: 'alex-new@example.test' },
            }),
          act: async () => {
            const token = await emailedLink('change', 'alex-new@example.test')
            await withEmail(() =>
              emailAccount.confirmEmailToken(token, emailSettings)
            )
            expect(
              (
                await prisma.user.findUniqueOrThrow({
                  where: { id: 'mcp-alex' },
                })
              ).email
            ).toBe('alex-new@example.test')
          },
        },
        { name: 'turning the authenticator on', act: turnAuthenticatorOn },
        {
          name: 'replacing the authenticator recovery codes',
          arrange: turnAuthenticatorOn,
          act: async () => security.changeTotp(await sessionOf(), {}, false),
        },
        {
          name: 'turning the authenticator off',
          arrange: turnAuthenticatorOn,
          act: async () => security.changeTotp(await sessionOf(), {}, true),
        },
        {
          name: 'adding a passkey',
          act: async () => {
            const { challengeId } = await passkeys.registrationOptions(
              await sessionOf(),
              {},
              'Laptop'
            )
            webauthn.verify.mockResolvedValueOnce({
              verified: true,
              registrationInfo: {
                credential: {
                  id: 'new-passkey',
                  publicKey: new Uint8Array([1, 2, 3]),
                  counter: 0,
                  transports: ['internal'],
                },
              },
            })
            await passkeys.registerPasskey(
              await sessionOf(),
              challengeId,
              {} as never
            )
            expect(await prisma.passkey.count()).toBe(1)
          },
        },
        {
          name: 'removing a passkey',
          arrange: addPasskey,
          act: async () =>
            passkeys.changePasskey(await sessionOf(), 'a-passkey', {}),
        },
        {
          name: 'requiring passkeys to sign in',
          arrange: addPasskey,
          act: async () =>
            requiredPasskeys.setPasskeyRequired(await sessionOf(), true),
        },
        {
          name: 'no longer requiring passkeys',
          arrange: requirePasskeys,
          act: async () =>
            requiredPasskeys.setPasskeyRequired(await sessionOf(), false),
        },
        {
          name: 'replacing passkey recovery codes',
          arrange: requirePasskeys,
          act: async () =>
            requiredPasskeys.rotatePasskeyRecoveryCodes(await sessionOf()),
        },
      ]

      it.each(ending)(
        '$name ends them, and the sign-ins in progress',
        async ({ arrange, act }) => {
          await arrange?.()
          const mine = await connect()
          const second = await connect({ scopes: ['files:read'] })
          const sams = await connect({ userId: 'mcp-sam' })
          const pending = await approve(mine.clientId)
          const before = await prisma.user.findUniqueOrThrow({
            where: { id: 'mcp-alex' },
          })
          events.length = 0

          await act()

          for (const agent of [mine, second]) {
            expect(await principalFor(agent.pair.access_token)).toBeNull()
            expect(await connectionRow(agent.connectionId)).toMatchObject({
              revokedReason: 'sessions-revoked',
              tokens: [],
            })
            expect(
              (await refresh(agent.clientId, agent.pair.refresh_token)).status
            ).toBe(400)
          }
          expect((await redeem(mine.clientId, pending)).status).toBe(400)
          expect(
            await prisma.oAuthCode.count({ where: { userId: 'mcp-alex' } })
          ).toBe(0)
          // Named tokens are not sessions: theirs still works.
          expect(await auth.authenticateAgent(bearer(TOKEN))).not.toBeNull()
          // With the sessions: the same change moved the session version on.
          expect(
            (
              await prisma.user.findUniqueOrThrow({
                where: { id: 'mcp-alex' },
              })
            ).sessionVersion
          ).toBe(before.sessionVersion + 1)
          // Another account's agent is no business of this one's.
          expect(await principalFor(sams.pair.access_token)).not.toBeNull()
          // And the log says how many ended, and why.
          await audit.auditSettled()
          expect(events).toContainEqual(
            expect.objectContaining({
              action: 'agent_connection.revokeAll',
              category: 'authentication',
              targetType: 'user',
              targetId: 'mcp-alex',
              details: expect.objectContaining({
                count: 2,
                reason: 'sessions-revoked',
              }),
            })
          )
        }
      )

      const keeping: Action[] = [
        {
          name: 'signing out one session',
          act: async () => {
            const session = await trackedSession()
            const other = await sessions.createBrowserSession(
              'mcp-alex',
              session.user.sessionVersion!,
              'credentials',
              { ipAddress: '192.0.2.11', userAgent: 'Another browser' }
            )
            await sessions.revokeBrowserSessions(session, other.id)
          },
        },
        {
          name: 'renaming a passkey',
          arrange: addPasskey,
          act: async () =>
            passkeys.changePasskey(await sessionOf(), 'a-passkey', {}, 'Phone'),
        },
        {
          name: 'changing the display name',
          act: () => editAccount({ name: 'Alex the Second' }, 'self'),
        },
        {
          name: 'revoking a named API token',
          act: () =>
            integrations.runIntegrationCommand(administrator('mcp-alex'), {
              action: 'revoke-token',
              id: 'token-other',
            }),
        },
        {
          name: 'confirming the address the account already has',
          arrange: () =>
            prisma.user.update({
              where: { id: 'mcp-alex' },
              data: { emailVerified: null, emailVerifiedFor: null },
            }),
          act: async () => {
            const { token } = await prisma.$transaction((tx) =>
              emailTokens.issueEmailToken(tx, {
                userId: 'mcp-alex',
                email: ADDRESS,
                purpose: 'verify',
                expiresAt: new Date(Date.now() + 10 * MINUTE),
              })
            )
            await withEmail(() =>
              emailAccount.confirmEmailToken(token, emailSettings)
            )
          },
        },
      ]

      it.each(keeping)('$name ends none', async ({ arrange, act }) => {
        await arrange?.()
        const mine = await connect()
        const pending = await approve(mine.clientId)
        const before = await prisma.user.findUniqueOrThrow({
          where: { id: 'mcp-alex' },
        })
        events.length = 0

        await act()

        expect(await principalFor(mine.pair.access_token)).not.toBeNull()
        expect((await connectionRow(mine.connectionId)).revokedAt).toBeNull()
        expect((await redeem(mine.clientId, pending)).status).toBe(200)
        expect(
          (await prisma.user.findUniqueOrThrow({ where: { id: 'mcp-alex' } }))
            .sessionVersion
        ).toBe(before.sessionVersion)
        await audit.auditSettled()
        expect(
          events.filter(
            (event) => event.action === 'agent_connection.revokeAll'
          )
        ).toEqual([])
      })
    })
    /** The order two promises settled in. */
    function settling() {
      const order: string[] = []
      const track = <T>(name: string, promise: Promise<T>) => {
        const tracked = promise.then(
          (value) => {
            order.push(name)
            return value
          },
          (error: unknown) => {
            order.push(name)
            throw error
          }
        )
        // Looked at later; never an unhandled rejection meanwhile.
        tracked.catch(() => {})
        return tracked
      }
      return { order, track }
    }

    /** The answer, or a failure when it has not come within three seconds. */
    const promptly = <T>(work: Promise<T>) =>
      Promise.race([
        work,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('It waited for a row')), 3000)
        ),
      ])
    /**
     * Takes rows in a transaction that stays open, as another request in
     * the middle of its work would. The answer lets go of them.
     */
    async function holding(
      take: (tx: Prisma.TransactionClient) => Promise<unknown>
    ) {
      const release = door()
      const held = door()
      const done = prisma.$transaction(
        async (tx) => {
          await take(tx)
          held.open()
          await release.opened
        },
        { timeout: 10_000 }
      )
      await held.opened
      const letGo = async () => {
        release.open()
        await done
      }
      holders.push(letGo)
      return letGo
    }
    // A test that fails part way must not leave its rows held.
    const holders: Array<() => Promise<void>> = []
    afterEach(async () => {
      for (const letGo of holders.splice(0)) await letGo().catch(() => {})
    })
    /** One row, held in the mode a statement names. */
    const row =
      (table: string, key: string, value: string, mode = 'FOR UPDATE') =>
      (tx: Prisma.TransactionClient) =>
        tx.$queryRawUnsafe(
          `SELECT 1 FROM "${table}" WHERE "${key}" = $1 ${mode}`,
          value
        )

    describe('two things at once, in a set order', () => {
      let authorizeRoute: typeof import('@/app/api/oauth/authorize/route')
      let uploads: typeof import('@/lib/mcp/tools/uploads')

      beforeAll(async () => {
        authorizeRoute = await import('@/app/api/oauth/authorize/route')
        uploads = await import('@/lib/mcp/tools/uploads')
      })

      beforeEach(async () => {
        // Both accounts may upload and manage their own tokens/agents.
        await prisma.role.create({
          data: {
            name: 'Uploaders',
            position: 10,
            permissions: ['files.upload', 'pastes.create', 'tokens.manage'],
            users: { connect: [{ id: 'mcp-alex' }, { id: 'mcp-sam' }] },
          },
        })
      })

      describe('a consent decision and a sign-out everywhere', () => {
        const signOutEverywhere = () =>
          prisma.$transaction((tx) =>
            security.revokeSecuritySessions(tx, 'mcp-alex')
          )
        /** The request as the consent screen holds it, for a registered client. */
        async function consentRequest(clientId: string) {
          const { createHash } = await import('node:crypto')
          const checked = await authorize.validateAuthorize(
            new URLSearchParams({
              response_type: 'code',
              client_id: clientId,
              redirect_uri: REDIRECT,
              code_challenge: createHash('sha256')
                .update('v'.repeat(64))
                .digest('base64url'),
              code_challenge_method: 'S256',
              state: 'state-1',
            }),
            new Request(`${ORIGIN}/api/oauth/authorize`)
          )
          if (!('client' in checked)) throw new Error('refused')
          return authorize.signConsentRequest(checked, 'mcp-alex')
        }
        /** A browser session of the account, as it is on its current version. */
        async function signIn() {
          const { sessionVersion } = await prisma.user.findUniqueOrThrow({
            where: { id: 'mcp-alex' },
          })
          session.read.mockResolvedValue({
            user: {
              id: 'mcp-alex',
              permissions: ['administrator'],
              sessionVersion,
            },
          } as never)
        }
        afterEach(() => session.read.mockResolvedValue(null))

        /**
         * The decision as the consent screen posts it. With `held`, its body
         * does not arrive until the door opens, and `reading` resolves once
         * the route has authenticated and is waiting for it.
         */
        function decide(request: string, held?: Promise<void>) {
          const body = JSON.stringify({
            request,
            decision: 'approve',
            scopes: ['files:read'],
          })
          const asked = door()
          const answer = authorizeRoute.POST(
            new Request(`${ORIGIN}/api/oauth/authorize`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', origin: ORIGIN },
              body: held
                ? new ReadableStream(
                    {
                      async pull(controller) {
                        asked.open()
                        await held
                        controller.enqueue(new TextEncoder().encode(body))
                        controller.close()
                      },
                    },
                    // Nothing is fetched ahead: the first pull is the route
                    // asking for its body, which it does after signing in.
                    { highWaterMark: 0 }
                  )
                : body,
              // @ts-expect-error Node needs this to send a stream.
              duplex: 'half',
            })
          )
          return { answer, reading: asked.opened }
        }

        it('creates nothing when the sign-out commits after the decision was authenticated and before it is written', async () => {
          const clientId = await registered()
          const request = await consentRequest(clientId)
          await signIn()
          const body = door()
          const { answer, reading } = decide(request, body.opened)
          // Authenticated against version 1, and now waiting for its body.
          await reading
          expect(session.read).toHaveBeenCalled()
          await signOutEverywhere()
          body.open()

          const response = await answer
          expect(response.status).toBe(401)
          expect(await response.json()).toEqual({
            error: 'Sign in again to continue.',
          })
          // No code exists, so there is nothing a client could redeem.
          expect(await prisma.oAuthCode.count()).toBe(0)
          expect(await prisma.agentConnection.count()).toBe(0)
          // The registration was not even marked as used.
          expect(
            (
              await prisma.oAuthClient.findUniqueOrThrow({
                where: { id: clientId },
              })
            ).usedAt
          ).toBeNull()
        })

        it('waits for a sign-out that holds the account, then creates nothing', async () => {
          const clientId = await registered()
          const request = await consentRequest(clientId)
          await signIn()
          // The sign-out has done its work and not yet committed.
          const commit = door()
          const done = door()
          const signingOut = prisma.$transaction(async (tx) => {
            await security.revokeSecuritySessions(tx, 'mcp-alex')
            done.open()
            await commit.opened
          })
          await done.opened
          const { answer } = decide(request)
          // The decision is at the account's row lock, behind the sign-out.
          await untilWaiting()
          expect(await prisma.oAuthCode.count()).toBe(0)
          commit.open()
          await signingOut

          const response = await answer
          // Locking alone would have let it through: the version decides.
          expect(response.status).toBe(401)
          expect(await prisma.oAuthCode.count()).toBe(0)
        })

        it('makes a sign-out wait for a decision that holds the account, and then take its code', async () => {
          const clientId = await registered()
          const { sessionVersion } = await prisma.user.findUniqueOrThrow({
            where: { id: 'mcp-alex' },
          })
          // A decision that has written its code and not yet committed: the
          // same statements, in a transaction the test holds open.
          const commit = door()
          const written = door()
          const { order, track } = settling()
          const deciding = track(
            'decision',
            prisma.$transaction(async (tx) => {
              await locks.lockUserRow(tx, 'mcp-alex')
              await tx.oAuthClient.update({
                where: { id: clientId },
                data: { usedAt: new Date() },
              })
              await tx.oAuthCode.create({
                data: {
                  hash: tokens.hashApiToken('a-code-written-under-the-lock'),
                  clientId,
                  userId: 'mcp-alex',
                  redirectUri: REDIRECT,
                  codeChallenge: 'c'.repeat(43),
                  resource: RESOURCE,
                  scopes: ['files:read'],
                  sessionVersion,
                  expiresAt: new Date(Date.now() + MINUTE),
                },
              })
              written.open()
              await commit.opened
            })
          )
          await written.opened
          const signingOut = track('sign-out', signOutEverywhere())
          await untilWaiting()
          commit.open()
          await Promise.all([deciding, signingOut])
          expect(order).toEqual(['decision', 'sign-out'])
          // The sign-out saw the code the decision committed, and took it.
          expect(await prisma.oAuthCode.count()).toBe(0)
        })

        it('refuses a code whose session version the account has left, should one ever outlive a sign-out', async () => {
          const clientId = await registered()
          const code = await approve(clientId)
          // The version moves on without the code being deleted, which no
          // path in the app does: redemption does not rely on that.
          await prisma.user.update({
            where: { id: 'mcp-alex' },
            data: { sessionVersion: { increment: 1 } },
          })
          expect(await prisma.oAuthCode.count()).toBe(1)
          const response = await redeem(clientId, code)
          expect(response.status).toBe(400)
          expect((await response.json()).error).toBe('invalid_grant')
          expect(await prisma.agentConnection.count()).toBe(0)
          expect(
            (await prisma.oAuthCode.findFirstOrThrow()).usedAt
          ).toBeInstanceOf(Date)
        })
      })

      describe('what is publishing and the end of its credential', () => {
        let archives: typeof import('@/lib/mcp/tools/archives')
        /** A real ZIP of two small files, made once. */
        let zip: Buffer

        beforeAll(async () => {
          archives = await import('@/lib/mcp/tools/archives')
          zip = await zipOf([
            { path: 'one.txt', data: 'first' },
            { path: 'inner/two.txt', data: 'second' },
          ])
        })
        beforeEach(async () => {
          await prisma.storageDeletion.deleteMany()
          // Extraction makes folders, on top of what uploading needs.
          await prisma.role.create({
            data: {
              name: 'Folder makers',
              position: 11,
              permissions: ['folders.manage'],
              users: { connect: { id: 'mcp-alex' } },
            },
          })
        })

        /** Storage with an archive and two files, which can hold back what is stored next. */
        async function storageWithSources(arriving?: Promise<void>) {
          const started = door()
          const objects = memoryStorage({
            written: () => {
              started.open()
              return arriving
            },
          })
          for (const [id, name, mimeType, bytes] of [
            ['src-zip', 'bundle.zip', 'application/zip', zip],
            ['src-a', 'a.txt', 'text/plain', Buffer.from('alpha')],
            ['src-b', 'b.txt', 'text/plain', Buffer.from('beta')],
          ] as const)
            await storeFile(objects, id, 'mcp-alex', bytes, { name, mimeType })
          const sources = new Set(objects.keys())
          return {
            started: started.opened,
            /** What was stored since, and is still there. */
            left: () =>
              [...objects.keys()].filter((path) => !sources.has(path)).sort(),
          }
        }
        /**
         * Holds a publication at the very end of its first file: every
         * authorization read is done and the row is written, and nothing is
         * committed until the door opens.
         */
        function pausePublication() {
          const hold = door()
          const reached = door()
          const real = webhooks.enqueueFileReady
          vi.spyOn(webhooks, 'enqueueFileReady').mockImplementation(
            async (...parameters: Parameters<typeof real>) => {
              await real(...parameters)
              reached.open()
              await hold.opened
            }
          )
          return { reached: reached.opened, release: hold.open }
        }

        /** A tool, as the MCP server calls it for this credential. */
        const running =
          (name: ToolName, args: object) => async (accessToken: string) => {
            const principal = (await auth.authenticateAgent(
              bearer(accessToken)
            ))!
            const tool = toolNamed(
              [...uploads.uploadsTools, ...archives.archivesTools],
              name
            )
            return () =>
              tool.run(
                tool.input.parse(args),
                contextFor(name, principal, { origin: ORIGIN })
              )
          }
        /** An upload URL of this credential, and the request curl makes to it. */
        async function uploadUrl(accessToken: string) {
          const principal = (await auth.authenticateAgent(bearer(accessToken)))!
          const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
            options: {},
          })
          const send = async () => {
            const form = new FormData()
            form.set(
              'file',
              new Blob(['hello'], { type: 'text/plain' }),
              'notes.txt'
            )
            const encoded = new Response(form)
            return transferRoute.POST(
              new Request(url, {
                method: 'POST',
                headers: {
                  'content-type': encoded.headers.get('content-type')!,
                },
                body: new Uint8Array(await encoded.arrayBuffer()),
              }),
              { params: Promise.resolve({ ticket: secretOf(url) }) }
            )
          }
          return { url, send, row: () => rowOf(url).catch(() => null) }
        }
        const URL_REFUSED =
          'This upload URL may no longer be used: its connection lost upload access, or the MCP server was turned off.'
        const CALL_REFUSED =
          'This connection was disconnected, or lost upload access, while the file was being uploaded. Nothing was published.'
        const TOKEN_REFUSED = 'Upload token has expired or been revoked.'
        const ENDED =
          'This connection was disconnected, lost the access this call needs, or the MCP server was turned off while the call was running. Nothing was created.'
        /** An upload URL answering that it may no longer be used. */
        async function expectUrlRefused(
          answer: Promise<Response>,
          error = URL_REFUSED
        ) {
          const response = await answer
          expect(response.status).toBe(403)
          expect(await response.json()).toEqual({ error })
        }

        type Why = 'ended' | 'signed out' | 'token revoked'
        type Publisher = {
          name: string
          scopes: string[]
          /** What it makes: files and folders. */
          result: { files: number; folders: number }
          /** Readies the work; calling the answer starts it. */
          prepare: (accessToken: string) => Promise<() => Promise<unknown>>
          refused: (work: Promise<unknown>, why: Why) => Promise<unknown>
          archive?: true
        }
        const publishers: Publisher[] = [
          {
            name: 'upload_file',
            scopes: ['files:read', 'files:upload'],
            result: { files: 1, folders: 0 },
            prepare: running('upload_file', {
              filename: 'notes.txt',
              text: 'hello',
            }),
            refused: (work, why) =>
              expect(work).rejects.toThrow(
                why === 'token revoked' ? TOKEN_REFUSED : CALL_REFUSED
              ),
          },
          {
            name: 'an upload URL',
            scopes: ['files:read', 'files:upload'],
            result: { files: 1, folders: 0 },
            prepare: async (accessToken) => (await uploadUrl(accessToken)).send,
            refused: (work, why) =>
              expectUrlRefused(
                work as Promise<Response>,
                why === 'token revoked' ? TOKEN_REFUSED : URL_REFUSED
              ),
          },
          ...(
            [
              [
                'extract_archive',
                { file: 'src-zip', folder_name: 'Unpacked' },
                // Two files, in the new folder and the one inside it.
                { files: 2, folders: 2 },
              ],
              [
                'create_archive',
                { files: ['src-a', 'src-b'], name: 'pair', format: 'zip' },
                { files: 1, folders: 0 },
              ],
            ] as const
          ).map(([name, args, result]): Publisher => ({
            name,
            scopes: ['files:read', 'files:content', 'files:upload'],
            result,
            prepare: running(name, args),
            // The services notice the session version first, as for a browser.
            refused: (work, why) =>
              expect(work).rejects.toThrow(
                why === 'signed out'
                  ? 'Sign in again before creating files.'
                  : ENDED
              ),
            archive: true,
          })),
        ]

        const alex = () => administrator('mcp-alex')
        type Agent = Awaited<ReturnType<typeof connect>>
        const expectRevoked =
          (revokedReason: string) =>
          async ({ connectionId }: Agent) =>
            expect(await connectionRow(connectionId)).toMatchObject({
              revokedReason,
            })
        /** Each way a connection ends or loses uploading, and what it leaves. */
        const endings: Array<{
          name: string
          end: (agent: Agent) => Promise<unknown>
          after: (agent: Agent) => Promise<void>
          why: Why
        }> = [
          {
            name: 'disconnecting it',
            end: ({ connectionId }) =>
              integrations.runIntegrationCommand(alex(), {
                action: 'disconnect-agent',
                id: connectionId,
              }),
            after: expectRevoked('disconnected'),
            why: 'ended',
          },
          {
            name: 'its client revoking a token',
            end: ({ pair }) => revoke(pair.refresh_token),
            after: expectRevoked('revoked'),
            why: 'ended',
          },
          {
            name: 'taking files:upload away from it',
            end: ({ connectionId }) =>
              integrations.runIntegrationCommand(alex(), {
                action: 'update-agent',
                id: connectionId,
                scopes: ['files:read'],
              }),
            after: async ({ connectionId }) =>
              expect((await connectionRow(connectionId)).scopes).toEqual([
                'files:read',
              ]),
            why: 'ended',
          },
          {
            name: 'signing the account out everywhere',
            end: () =>
              prisma.$transaction((tx) =>
                security.revokeSecuritySessions(tx, 'mcp-alex')
              ),
            after: expectRevoked('sessions-revoked'),
            why: 'signed out',
          },
        ]

        describe.each(publishers)(
          'through $name',
          ({ scopes, result, prepare, refused, archive }) => {
            /** What is there beyond the sources. */
            const made = async () => ({
              files: await prisma.file.count({
                where: {
                  userId: 'mcp-alex',
                  id: { not: { startsWith: 'src-' } },
                },
              }),
              folders: await prisma.vaultFolder.count({
                where: { userId: 'mcp-alex' },
              }),
            })
            const NOTHING = { files: 0, folders: 0 }
            /** Nothing was published, and nothing that was stored is kept. */
            async function expectNothing({
              left,
            }: Awaited<ReturnType<typeof storageWithSources>>) {
              expect(await made()).toEqual(NOTHING)
              // An upload removes its bytes at once; an archive queues them.
              const queued = await prisma.storageDeletion.findMany({
                select: { path: true },
              })
              expect(queued.map(({ path }) => path).sort()).toEqual(left())
              expect(left()).toHaveLength(archive ? result.files : 0)
            }

            /** Lets the work be checked first, and then `change` come. */
            async function expectChangeWaits(
              accessToken: string,
              change: () => Promise<unknown>,
              unchanged: () => Promise<void>
            ) {
              const start = await prepare(accessToken)
              await storageWithSources()
              const publication = pausePublication()
              const working = quiet(start())
              // Checked, written, and holding its locks; not yet committed.
              await publication.reached
              expect(await made()).toEqual(NOTHING)
              // What the library held at the moment the change went through.
              const changing = quiet(change().then(made))
              // The change is behind a row the publication holds.
              await untilWaiting()
              await unchanged()
              publication.release()
              const answer = await working
              if (answer instanceof Response) expect(answer.status).toBe(200)
              // The result first, then the change: never the other way round.
              expect(await changing).toEqual(result)
              expect(await prisma.storageDeletion.count()).toBe(0)
            }

            /** Starts the work, and lets `change` happen while its bytes arrive. */
            async function expectRefusedAfter(
              accessToken: string,
              change: () => Promise<unknown>,
              why: Why
            ) {
              const start = await prepare(accessToken)
              const arriving = door()
              const storage = await storageWithSources(arriving.opened)
              const working = quiet(start())
              await storage.started
              await change()
              arriving.open()
              await refused(working, why)
              await expectNothing(storage)
            }

            /** The same, with a change that is written and not yet committed. */
            async function expectRefusedBehind(
              accessToken: string,
              change: (tx: Prisma.TransactionClient) => Promise<unknown>,
              why: Why
            ) {
              const start = await prepare(accessToken)
              const arriving = door()
              const storage = await storageWithSources(arriving.opened)
              const working = quiet(start())
              await storage.started
              const commit = await holding(change)
              arriving.open()
              // The last check is behind the lock the change holds.
              await untilWaiting()
              expect(await made()).toEqual(NOTHING)
              await commit()
              await refused(working, why)
              await expectNothing(storage)
            }

            it.each(endings)(
              'makes $name wait until it is published, when it was checked first',
              async ({ end, after }) => {
                const agent = await connect({ scopes })
                await expectChangeWaits(
                  agent.pair.access_token,
                  () => end(agent),
                  async () =>
                    expect(
                      await connectionRow(agent.connectionId)
                    ).toMatchObject({
                      revokedAt: null,
                      scopes: expect.arrayContaining(scopes),
                    })
                )
                await after(agent)
              }
            )

            it.each(endings)(
              'publishes nothing after $name has committed, though it had started',
              async ({ end, after, why }) => {
                const agent = await connect({ scopes })
                await expectRefusedAfter(
                  agent.pair.access_token,
                  async () => {
                    await end(agent)
                    await after(agent)
                  },
                  why
                )
              }
            )

            it.each<{
              name: string
              end: (
                tx: Prisma.TransactionClient,
                id: string
              ) => Promise<unknown>
              why: Why
            }>([
              {
                name: 'a disconnect',
                // Holds the connection's row.
                end: (tx, id) =>
                  connections.revokeConnection(tx, { id }, 'disconnected'),
                why: 'ended',
              },
              {
                name: 'a sign-out everywhere',
                // Holds the account's row, and its connections' rows.
                end: (tx) => security.revokeSecuritySessions(tx, 'mcp-alex'),
                why: 'signed out',
              },
            ])(
              'waits for $name that has not committed yet, then publishes nothing',
              async ({ end, why }) => {
                const { pair, connectionId } = await connect({ scopes })
                await expectRefusedBehind(
                  pair.access_token,
                  (tx) => end(tx, connectionId),
                  why
                )
              }
            )

            it.runIf(archive)(
              'publishes nothing once the MCP server is turned off, though it had started',
              async () => {
                const { pair } = await connect({ scopes })
                await expectRefusedAfter(
                  pair.access_token,
                  () => enable(false),
                  'ended'
                )
              }
            )

            describe('by a named token', () => {
              const update = (data: Prisma.ApiTokenUpdateInput) =>
                prisma.apiToken.update({ where: { id: 'token-agent' }, data })
              const tokenRow = () =>
                prisma.apiToken.findUniqueOrThrow({
                  where: { id: 'token-agent' },
                })
              const revokeToken = () =>
                integrations.runIntegrationCommand(alex(), {
                  action: 'revoke-token',
                  id: 'token-agent',
                })
              beforeEach(() => update({ scopes: ['mcp', ...scopes] }))

              it('makes revoking it wait until it is published, when it was checked first', async () => {
                await expectChangeWaits(TOKEN, revokeToken, async () =>
                  expect((await tokenRow()).revokedAt).toBeNull()
                )
                expect((await tokenRow()).revokedAt).toBeInstanceOf(Date)
              })

              it('publishes nothing after it was revoked, though it had started', () =>
                expectRefusedAfter(TOKEN, revokeToken, 'token revoked'))

              it('waits for a revocation that has not committed yet, then publishes nothing', () =>
                expectRefusedBehind(
                  TOKEN,
                  (tx) =>
                    tx.apiToken.update({
                      where: { id: 'token-agent' },
                      data: { revokedAt: new Date() },
                    }),
                  'token revoked'
                ))

              it.runIf(archive)(
                'publishes nothing after files:upload was taken away from it',
                () =>
                  expectRefusedAfter(
                    TOKEN,
                    () =>
                      update({
                        scopes: ['mcp', 'files:read', 'files:content'],
                      }),
                    'ended'
                  )
              )
            })
          }
        )

        it('an archive takes its rows in the order uploads do: the role lock, the account, then the credential', async () => {
          const agent = await connect({
            scopes: ['files:read', 'files:content', 'files:upload'],
          })
          await storageWithSources()
          const publication = pausePublication()
          const start = await publishers
            .find(({ name }) => name === 'create_archive')!
            .prepare(agent.pair.access_token)
          const operating = quiet(start())
          await publication.reached
          // While the publication holds its locks, each is taken: a role
          // change, the account's row and the connection's row all wait.
          const waits = async (
            take: (tx: Prisma.TransactionClient) => Promise<unknown>
          ) => {
            const taking = quiet(
              prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '300ms'`)
                await take(tx)
              })
            )
            await expect(taking).rejects.toThrow()
          }
          await waits((tx) => locks.lockRoleChanges(tx))
          await waits((tx) => locks.lockUserRow(tx, 'mcp-alex'))
          await waits((tx) =>
            connections.lockConnection(tx, agent.connectionId)
          )
          // Held as it is, not for a change: another reader shares it.
          await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '300ms'`)
            await connections.holdConnection(tx, agent.connectionId)
          })
          publication.release()
          await operating
        })

        describe('an upload URL', () => {
          const uploader = () =>
            connect({ scopes: ['files:read', 'files:upload'] })
          const files = () =>
            prisma.file.count({
              where: { id: { not: { startsWith: 'src-' } } },
            })

          it('publishes nothing once it is gone, even while its connection is live', async () => {
            const agent = await uploader()
            const { send, row } = await uploadUrl(agent.pair.access_token)
            const arriving = door()
            const storage = await storageWithSources(arriving.opened)
            const uploading = quiet(send())
            await storage.started
            await prisma.agentTransfer.deleteMany()
            arriving.open()
            await expectUrlRefused(uploading)
            expect(await files()).toBe(0)
            expect(await row()).toBeNull()
            // The connection itself was never ended.
            expect(
              (await connectionRow(agent.connectionId)).revokedAt
            ).toBeNull()
          })

          it('is kept for the upload using it past its own time, so a slow file still publishes', async () => {
            const agent = await uploader()
            const { send, row } = await uploadUrl(agent.pair.access_token)
            const arriving = door()
            const storage = await storageWithSources(arriving.opened)
            const uploading = quiet(send())
            await storage.started
            // An hour on: long past the fifteen minutes the URL had to start.
            const later = new Date(Date.now() + 60 * MINUTE)
            expect(await transfer.deleteExpiredTransfers(later)).toBe(0)
            expect(await row()).not.toBeNull()
            arriving.open()
            expect((await uploading).status).toBe(200)
            expect(await files()).toBe(1)
            expect(await row()).toBeNull()
          })

          it('sweeps a URL whose upload never finished, a day on', async () => {
            const agent = await uploader()
            const { url, row } = await uploadUrl(agent.pair.access_token)
            const { id } = await rowOf(url)
            expect(await transfer.claimUpload(id)).toBe(true)
            const day = 24 * 60 * MINUTE
            expect(
              await transfer.deleteExpiredTransfers(
                new Date(Date.now() + day - MINUTE)
              )
            ).toBe(0)
            expect(
              await transfer.deleteExpiredTransfers(
                new Date(Date.now() + day + MINUTE)
              )
            ).toBe(1)
            expect(await row()).toBeNull()
          })

          it('gives a failed upload its URL back with the time it had', async () => {
            const agent = await uploader()
            const { url } = await uploadUrl(agent.pair.access_token)
            const before = await rowOf(url)
            await transfer.claimUpload(before.id)
            const held = await rowOf(url)
            expect(held.expiresAt.getTime() - Date.now()).toBeGreaterThan(
              23 * 60 * MINUTE
            )
            await transfer.releaseUpload(before.id)
            const after = await rowOf(url)
            expect(after.claimedAt).toBeNull()
            // Fifteen minutes from when it was made, give or take the clocks.
            expect(
              Math.abs(after.expiresAt.getTime() - before.expiresAt.getTime())
            ).toBeLessThan(5_000)
            expect(await transfer.claimUpload(before.id)).toBe(true)
          })
        })
      })
    })

    describe('a change to later uploads beside other changes to the same account', () => {
      const SETTINGS_TOKEN =
        'flr_database-suite-setts-token-0123456789abcdefghij'
      /** The same agent, allowed to delete files too. */
      const DELETING_TOKEN =
        'flr_database-suite-delet-token-0123456789abcdefghij'
      /** An agent that may change settings and nothing about sharing. */
      const PLAIN_TOKEN = 'flr_database-suite-plain-token-0123456789abcdefghij'
      let profileTools: typeof import('@/lib/mcp/tools/profile')
      let uploadProfileTools: typeof import('@/lib/mcp/tools/upload-profiles')
      let uploadProfiles: typeof import('@/lib/uploads/profiles')
      let userProfile: typeof import('@/lib/users/profile')

      beforeAll(async () => {
        profileTools = await import('@/lib/mcp/tools/profile')
        uploadProfileTools = await import('@/lib/mcp/tools/upload-profiles')
        uploadProfiles = await import('@/lib/uploads/profiles')
        userProfile = await import('@/lib/users/profile')
      })

      beforeEach(async () => {
        // The account may do everything; the token may change sharing and
        // may not delete files.
        await prisma.role.create({
          data: {
            name: 'Settings',
            position: 12,
            permissions: [
              'profile.update',
              'uploadProfiles.manage',
              'files.share',
              'files.delete',
            ],
            users: { connect: { id: 'mcp-alex' } },
          },
        })
        await prisma.apiToken.create({
          data: {
            id: 'token-settings',
            userId: 'mcp-alex',
            name: 'Settings agent',
            hash: tokens.hashApiToken(SETTINGS_TOKEN),
            scopes: ['mcp', 'account:write', 'files:share'],
          },
        })
        await prisma.apiToken.create({
          data: {
            id: 'token-deleting',
            userId: 'mcp-alex',
            name: 'Deleting agent',
            hash: tokens.hashApiToken(DELETING_TOKEN),
            scopes: ['mcp', 'account:write', 'files:share', 'files:delete'],
          },
        })
        await prisma.apiToken.create({
          data: {
            id: 'token-plain',
            userId: 'mcp-alex',
            name: 'Plain agent',
            hash: tokens.hashApiToken(PLAIN_TOKEN),
            scopes: ['mcp', 'account:write'],
          },
        })
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: {
            defaultFileExpiration: 'DISABLED',
            defaultFileExpirationAction: 'SET_PRIVATE',
          },
        })
      })
      /** One of the profile tools, as the MCP server calls it for the token. */
      async function run(
        name: string,
        args: Record<string, unknown>,
        token = SETTINGS_TOKEN
      ) {
        const principal = await principalOf(token)
        const tool = [
          ...profileTools.profileTools,
          ...uploadProfileTools.uploadProfileTools,
        ].find((candidate) => candidate.name === name)!
        return tool.run(
          tool.input.parse(args) as never,
          contextFor(tool.name, principal, { origin: ORIGIN })
        )
      }
      const held = (options: Prisma.InputJsonValue) =>
        prisma.uploadProfile.create({
          data: { id: 'p-held', userId: 'mcp-alex', name: 'Held', options },
        })
      const state = async () => {
        const account = await prisma.user.findUniqueOrThrow({
          where: { id: 'mcp-alex' },
          select: { defaultFileExpiration: true },
        })
        const profile = await prisma.uploadProfile.findUniqueOrThrow({
          where: { id: 'p-held' },
          select: { options: true },
        })
        return { length: account.defaultFileExpiration, held: profile.options }
      }

      /**
       * Holds a service of a tool: before it starts, until `start` opens,
       * and, once its expiry check has passed with the account's row
       * locked, until `commit` opens. `reached` opens when the tool calls
       * it, with everything the tool reads first read, and `checked` once
       * the check has passed.
       */
      function hold(
        service: 'updateProfileSettings' | 'saveProfileAndDefault',
        start: Promise<void>
      ) {
        const reached = door()
        const checked = door()
        const commit = door()
        const owner = (service === 'updateProfileSettings'
          ? userProfile
          : uploadProfiles) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >
        const real = owner[service]
        vi.spyOn(owner, service).mockImplementation((async (
          ...args: unknown[]
        ) => {
          reached.open()
          await start
          const check = args.at(-1) as (...inner: unknown[]) => Promise<void>
          return real(...args.slice(0, -1), async (...inner: unknown[]) => {
            await check(...inner)
            checked.open()
            await commit.opened
          })
        }) as never)
        return {
          reached: reached.opened,
          checked: checked.opened,
          commit: commit.open,
        }
      }

      // Each call alone is allowed: the profile's own length holds its
      // delete action off, and taking that length out leaves it on the
      // account's, which is off. Together, its uploads would be deleted
      // after an hour, which this token may not ask for.
      const LENGTH = { default_expiry: 'hour' }
      const UNHOLD = { profile: 'Held', expiry: null }
      const REFUSED =
        'Uploads with the profile "Held" would be deleted when they expire. Not allowed: '

      it('lets either call alone through', async () => {
        await held({ expiration: 'DISABLED', expiryAction: 'DELETE' })
        // A new length needs what either action needs, so the agent that
        // may delete sets it; alone, the other agent could not.
        await expect(run('update_profile', LENGTH)).rejects.toThrow(
          'Uploads that name no profile or `none` that ask to be deleted when they expire would be deleted after the new time. Not allowed: default_expiry_delete.'
        )
        await run('update_profile', LENGTH, DELETING_TOKEN)
        expect((await state()).length).toBe('HOUR')
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: { defaultFileExpiration: 'DISABLED' },
        })
        await run('save_upload_profile', UNHOLD)
        expect(await state()).toEqual({
          length: 'DISABLED',
          held: { expiryAction: 'DELETE' },
        })
      })

      it.each([
        {
          first: 'the account default',
          // Set by the agent that may delete; the other then takes the
          // profile's own length out from under it.
          one: [
            'updateProfileSettings',
            'update_profile',
            LENGTH,
            DELETING_TOKEN,
          ] as const,
          two: [
            'saveProfileAndDefault',
            'save_upload_profile',
            UNHOLD,
          ] as const,
          effect: 'expiry_delete',
          after: {
            length: 'HOUR',
            held: { expiration: 'DISABLED', expiryAction: 'DELETE' },
          },
        },
        {
          first: 'the profile',
          one: [
            'saveProfileAndDefault',
            'save_upload_profile',
            UNHOLD,
          ] as const,
          two: ['updateProfileSettings', 'update_profile', LENGTH] as const,
          effect: 'default_expiry_delete',
          after: { length: 'DISABLED', held: { expiryAction: 'DELETE' } },
        },
      ])(
        'refuses the second of two calls that each read the account before either saved, with $first first',
        async ({ one, two, effect, after }) => {
          await held({ expiration: 'DISABLED', expiryAction: 'DELETE' })
          const startOne = door()
          const startTwo = door()
          const first = hold(one[0], startOne.opened)
          const second = hold(two[0], startTwo.opened)
          const calls = [
            quiet(run(one[1], one[2], one[3])),
            quiet(run(two[1], two[2])),
          ]
          // Both calls have read everything they read outside the lock.
          await Promise.all([first.reached, second.reached])
          startOne.open()
          await first.checked
          // The second waits for the first's lock, then judges what it
          // committed, not what it read.
          startTwo.open()
          await untilWaiting()
          first.commit()
          await calls[0]
          await expect(calls[1]).rejects.toThrow(`${REFUSED}${effect}`)
          expect(await state()).toEqual(after)
        }
      )

      it("judges a profile edit the owner committed after the tool's first read", async () => {
        await held({})
        const start = door()
        const service = hold('updateProfileSettings', start.opened)
        const calling = quiet(run('update_profile', LENGTH))
        // The tool has read the account and found no profile that deletes.
        await service.reached
        const { updatedAt } = await prisma.uploadProfile.findUniqueOrThrow({
          where: { id: 'p-held' },
        })
        // The browser's edit, through the service the profile route calls.
        await uploadProfiles.updateProfile(
          'mcp-alex',
          'p-held',
          updatedAt.toISOString(),
          { name: 'Held', options: { expiryAction: 'DELETE' } }
        )
        start.open()
        await expect(calling).rejects.toThrow(
          `${REFUSED}default_expiry_delete.`
        )
        expect(await state()).toEqual({
          length: 'DISABLED',
          held: { expiryAction: 'DELETE' },
        })
      })

      it('keeps a private default profile unless the call may change sharing', async () => {
        await prisma.uploadProfile.create({
          data: {
            id: 'p-private',
            userId: 'mcp-alex',
            name: 'Private',
            options: { visibility: 'PRIVATE' },
          },
        })
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: { defaultUploadProfileId: 'p-private' },
        })
        // Without it, uploads that name no profile would be public.
        await expect(
          run('delete_upload_profile', { profile: 'Private' }, PLAIN_TOKEN)
        ).rejects.toThrow(
          'Uploads that name no profile would be public. Not allowed: visibility_public'
        )
        expect(
          await prisma.user.findUniqueOrThrow({
            where: { id: 'mcp-alex' },
            select: { defaultUploadProfileId: true },
          })
        ).toEqual({ defaultUploadProfileId: 'p-private' })
        expect(await prisma.uploadProfile.count()).toBe(1)
        await run('delete_upload_profile', { profile: 'Private' })
        expect(await prisma.uploadProfile.count()).toBe(0)
      })

      it('deletes a private profile tokens are bound to without Change sharing: they keep its settings', async () => {
        await prisma.uploadProfile.createMany({
          data: [
            {
              id: 'p-private',
              userId: 'mcp-alex',
              name: 'Private',
              options: { visibility: 'PRIVATE' },
            },
            // Unbound, a token would follow this: public, deleted in a day.
            {
              id: 'p-default',
              userId: 'mcp-alex',
              name: 'Default',
              options: {
                visibility: 'PUBLIC',
                expiration: 'DAY',
                expiryAction: 'DELETE',
              },
            },
          ],
        })
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: { defaultUploadProfileId: 'p-default' },
        })
        await prisma.apiToken.update({
          where: { id: 'token-script' },
          data: { profileId: 'p-private' },
        })
        await audit.auditSettled()
        events.length = 0

        // Nothing its uploads become changes, so the call needs no effect.
        await run('delete_upload_profile', { profile: 'Private' }, PLAIN_TOKEN)
        expect(
          await prisma.apiToken.findUniqueOrThrow({
            where: { id: 'token-script' },
            select: { profileId: true, uploadOptions: true },
          })
        ).toEqual({
          profileId: null,
          uploadOptions: {
            visibility: 'PRIVATE',
            expiration: 'DISABLED',
            expiryAction: 'SET_PRIVATE',
          },
        })
        // The default stays, and the log says what was written.
        expect(
          await prisma.user.findUniqueOrThrow({
            where: { id: 'mcp-alex' },
            select: { defaultUploadProfileId: true },
          })
        ).toEqual({ defaultUploadProfileId: 'p-default' })
        await audit.auditSettled()
        expect(
          events
            .filter(({ action }) => /^(token|upload_profile)\./.test(action))
            .map(({ action, targetId, targetName, details }) => ({
              action,
              targetId,
              targetName,
              changedFields: (details as { changedFields?: string[] })
                ?.changedFields,
            }))
        ).toEqual([
          {
            action: 'upload_profile.deleteMany',
            targetId: 'p-private',
            targetName: 'Private',
            changedFields: [],
          },
          {
            action: 'token.update',
            targetId: 'token-script',
            targetName: 'Script',
            changedFields: ['profileId', 'uploadOptions'],
          },
        ])
      })

      describe('a profile saved and made the default, or no longer, in one call', () => {
        /** The profile "Safe" holds off the account's day-long deleting. */
        async function safeDefault() {
          await prisma.uploadProfile.create({
            data: {
              id: 'p-safe',
              userId: 'mcp-alex',
              name: 'Safe',
              options: { expiration: 'DISABLED' },
            },
          })
          await prisma.user.update({
            where: { id: 'mcp-alex' },
            data: {
              defaultFileExpiration: 'DAY',
              defaultFileExpirationAction: 'DELETE',
              defaultUploadProfileId: 'p-safe',
            },
          })
          return prisma.uploadProfile.findUniqueOrThrow({
            where: { id: 'p-safe' },
          })
        }
        const now = async () => ({
          profile: await prisma.uploadProfile.findUniqueOrThrow({
            where: { id: 'p-safe' },
          }),
          defaultId: (
            await prisma.user.findUniqueOrThrow({
              where: { id: 'mcp-alex' },
              select: { defaultUploadProfileId: true },
            })
          ).defaultUploadProfileId,
        })
        const RENAME = { profile: 'Safe', name: 'Renamed', make_default: false }

        it('changes nothing, the name included, when stopping the default is refused', async () => {
          const before = await safeDefault()
          await expect(run('save_upload_profile', RENAME)).rejects.toThrow(
            'Uploads that name no profile would be deleted when they expire. Not allowed: expiry_delete'
          )
          expect(await now()).toEqual({ profile: before, defaultId: 'p-safe' })
        })

        it('applies both with a connection that may delete files', async () => {
          await safeDefault()
          await run('save_upload_profile', RENAME, DELETING_TOKEN)
          const { profile, defaultId } = await now()
          expect(profile).toMatchObject({
            name: 'Renamed',
            options: { expiration: 'DISABLED' },
          })
          expect(defaultId).toBeNull()
        })

        it('refuses to make a profile the default at a revision it has left', async () => {
          await prisma.uploadProfile.create({
            data: {
              id: 'p-safe',
              userId: 'mcp-alex',
              name: 'Safe',
              options: {},
            },
          })
          const read = await prisma.uploadProfile.findUniqueOrThrow({
            where: { id: 'p-safe' },
          })
          // The owner makes it delete after an hour once the agent read it.
          const { updatedAt } = await uploadProfiles.updateProfile(
            'mcp-alex',
            'p-safe',
            read.updatedAt.toISOString(),
            {
              name: 'Safe',
              options: { expiration: 'HOUR', expiryAction: 'DELETE' },
            }
          )
          await expect(
            run(
              'save_upload_profile',
              {
                profile: 'Safe',
                revision: read.updatedAt.toISOString(),
                make_default: true,
              },
              DELETING_TOKEN
            )
          ).rejects.toThrow(
            `Nothing was saved: the upload profile "Safe" changed after revision ${read.updatedAt.toISOString()}. It is now at revision ${updatedAt}.`
          )
          expect((await now()).defaultId).toBeNull()
          // At the revision it now has, it becomes the default.
          await run(
            'save_upload_profile',
            { profile: 'Safe', revision: updatedAt, make_default: true },
            DELETING_TOKEN
          )
          expect((await now()).defaultId).toBe('p-safe')
        })

        it('makes a profile the default without a revision, as it stands', async () => {
          await prisma.uploadProfile.create({
            data: {
              id: 'p-safe',
              userId: 'mcp-alex',
              name: 'Safe',
              options: {},
            },
          })
          await run('save_upload_profile', {
            profile: 'Safe',
            make_default: true,
          })
          expect((await now()).defaultId).toBe('p-safe')
        })
      })

      it('copies an image of the account as its avatar', async () => {
        await prisma.apiToken.update({
          where: { id: 'token-settings' },
          data: { scopes: { push: 'files:content' } },
        })
        const image = Buffer.concat([
          Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
          Buffer.alloc(64, 1),
        ])
        const objects = memoryStorage()
        await storeFile(objects, 'pic', 'mcp-alex', image, {
          name: 'pic.png',
          mimeType: 'image/png',
        })
        await run('update_profile', { avatar_file: 'pic' })
        expect(
          (await prisma.user.findUniqueOrThrow({ where: { id: 'mcp-alex' } }))
            .image
        ).toMatch(/^\/api\/avatars\/mcp-alex-/)
        expect([...objects.values()]).toEqual([image, image])
      })
    })

    describe('ending one connection beside others that hold its transfer URLs', () => {
      const disconnect = (id: string) =>
        integrations.runIntegrationCommand(administrator('mcp-alex'), {
          action: 'disconnect-agent',
          id,
        })
      /** An agent that may upload, and two upload URLs made for it. */
      async function agentWithUrls() {
        await prisma.role.create({
          data: {
            name: 'Uploaders',
            position: 10,
            permissions: ['files.upload'],
            users: { connect: [{ id: 'mcp-alex' }] },
          },
        })
        const agent = await connect({ scopes: ['files:read', 'files:upload'] })
        const principal = (await auth.authenticateAgent(
          bearer(agent.pair.access_token)
        ))!
        const urls = [
          await transfer.createUploadUrl(principal, ORIGIN, { options: {} }),
          await transfer.createUploadUrl(principal, ORIGIN, { options: {} }),
        ]
        return {
          agent,
          rows: await Promise.all(urls.map(({ url }) => rowOf(url))),
          urls,
        }
      }

      it('passes over a URL that somebody holds instead of waiting, and that URL opens nothing', async () => {
        const { agent, rows, urls } = await agentWithUrls()
        const release = await holding(row('AgentTransfer', 'id', rows[0].id))
        expect(await promptly(disconnect(agent.connectionId))).toEqual({
          ok: true,
        })
        expect(await connectionRow(agent.connectionId)).toMatchObject({
          revokedReason: 'disconnected',
          tokens: [],
        })
        // The one nobody held went with the connection; the other is left.
        expect(
          (await prisma.agentTransfer.findMany()).map(({ id }) => id)
        ).toEqual([rows[0].id])
        await release()

        // It is still there and not expired, and it takes no upload.
        const { POST } = await import('@/app/api/mcp/transfer/[ticket]/route')
        const form = new FormData()
        form.set('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
        const response = await POST(
          new Request(urls[0].url, { method: 'POST', body: form }),
          { params: Promise.resolve({ ticket: secretOf(urls[0].url) }) }
        )
        expect(response.status).toBe(404)
        expect(await prisma.file.count()).toBe(0)
        expect((await rowOf(urls[0].url)).claimedAt).toBeNull()
        // The sweep takes it when its time is up.
        expect(
          await transfer.deleteExpiredTransfers(
            new Date(Date.now() + 16 * MINUTE)
          )
        ).toBe(1)
      })

      it('does not stop the deletion of its account, which holds those URLs while it waits for the connection', async () => {
        const users = await import('@/lib/users/delete-account')
        // An administrator who can sign in, to delete the other account.
        await prisma.user.update({
          where: { id: 'mcp-sam' },
          data: { email: 'sam@mcp.example.test', password: 'a-password-hash' },
        })
        await prisma.role.create({
          data: {
            name: 'Owners',
            position: 100,
            permissions: ['administrator'],
            users: { connect: [{ id: 'mcp-sam' }] },
          },
        })
        const { agent } = await agentWithUrls()
        const { order, track } = settling()
        // The ending has the connection's row, as every ending takes it
        // first, and has not gone further yet.
        const taken = door()
        const further = door()
        const ending = track(
          'ending',
          prisma.$transaction(async (tx) => {
            await connections.lockConnection(tx, agent.connectionId)
            taken.open()
            await further.opened
            return connections.revokeConnection(
              tx,
              { id: agent.connectionId },
              'revoked'
            )
          })
        )
        await taken.opened
        const deleting = track(
          'deletion',
          users.deleteAccount('mcp-sam', 'mcp-alex', 'users.delete')
        )
        // The deletion is at the connection's row, behind the ending.
        await untilWaiting()
        further.open()

        // Waiting for a URL the deletion holds would have stopped them both.
        expect(await promptly(ending)).toBe(true)
        await deleting
        expect(order).toEqual(['ending', 'deletion'])
        expect(
          await prisma.user.findUnique({ where: { id: 'mcp-alex' } })
        ).toBeNull()
        expect(await prisma.agentConnection.count()).toBe(0)
        expect(await prisma.agentTransfer.count()).toBe(0)
      })
    })

    describe('the account must verify its email', () => {
      it('refuses the access token while it must, and serves it again once it need not', async () => {
        const { pair } = await connect()
        const emailConfig = await import('@/lib/email/config')
        const schema = await import('@/lib/email/schema')
        await prisma.user.update({
          where: { id: 'mcp-alex' },
          data: { email: 'alex@example.test', password: 'hash' },
        })
        const required = structuredClone(schema.DEFAULT_EMAIL_CONFIG)
        required.enabled = true
        required.verification.mode = 'all_users'
        required.verification.appliedMode = 'all_users'
        required.verification.requiredSince = new Date(0).toISOString()
        required.verification.graceEndsAt = null
        const spy = vi
          .spyOn(emailConfig, 'getEmailConfig')
          .mockResolvedValue(required)
        try {
          expect(await principalFor(pair.access_token)).toBeNull()
        } finally {
          spy.mockRestore()
        }
        expect(await principalFor(pair.access_token)).not.toBeNull()
      })
    })

    describe('cleanup', () => {
      const client = (
        id: string,
        data: Partial<Prisma.OAuthClientCreateManyInput> = {}
      ) => ({ id, name: id, redirectUris: [REDIRECT], ...data })

      it('removes expired codes, used or not, and keeps the ones still waiting', async () => {
        const clientId = await registered()
        const waiting = await approve(clientId)
        await approve(clientId)
        await approve(clientId)
        const rows = await prisma.oAuthCode.findMany({
          orderBy: { createdAt: 'asc' },
        })
        await prisma.oAuthCode.update({
          where: { hash: rows[1].hash },
          data: { expiresAt: new Date(Date.now() - 1000) },
        })
        await prisma.oAuthCode.update({
          where: { hash: rows[2].hash },
          data: {
            expiresAt: new Date(Date.now() - 1000),
            usedAt: new Date(Date.now() - 2000),
          },
        })
        expect((await cleanup.cleanUpSignIn()).codes).toBe(2)
        expect(await prisma.oAuthCode.findMany()).toEqual([
          expect.objectContaining({ hash: tokens.hashApiToken(waiting) }),
        ])
      })

      it('removes registrations nobody approved within a day, and keeps approved ones however old', async () => {
        const old = new Date(Date.now() - 25 * 60 * MINUTE)
        const ancient = new Date(Date.now() - 400 * DAY)
        await prisma.oAuthClient.createMany({
          data: [
            client('flc_fresh-unused'),
            client('flc_old-unused', { createdAt: old }),
            client('flc_old-used', { createdAt: ancient, usedAt: ancient }),
            client('flc_almost-a-day', {
              createdAt: new Date(Date.now() - 23 * 60 * MINUTE),
            }),
          ],
        })
        expect((await cleanup.cleanUpSignIn()).clients).toBe(1)
        expect(
          (await prisma.oAuthClient.findMany({ orderBy: { id: 'asc' } })).map(
            (row) => row.id
          )
        ).toEqual(['flc_almost-a-day', 'flc_fresh-unused', 'flc_old-used'])
      })

      it('keeps five hundred unapproved registrations and removes the oldest beyond that', async () => {
        const base = Date.now() - 60 * MINUTE
        await prisma.oAuthClient.createMany({
          data: [
            ...Array.from({ length: 507 }, (_, index) =>
              client(`flc_unused-${String(index).padStart(3, '0')}`, {
                // The lowest numbers are the oldest.
                createdAt: new Date(base + index * 1000),
              })
            ),
            // Approved registrations do not count, old as they are.
            ...Array.from({ length: 20 }, (_, index) =>
              client(`flc_used-${index}`, {
                createdAt: new Date(base - DAY),
                usedAt: new Date(base),
              })
            ),
          ],
        })
        expect((await cleanup.cleanUpSignIn()).clients).toBe(7)
        const unused = await prisma.oAuthClient.findMany({
          where: { usedAt: null },
          orderBy: { id: 'asc' },
          select: { id: true },
        })
        expect(unused).toHaveLength(500)
        expect(unused[0].id).toBe('flc_unused-007')
        expect(unused.at(-1)!.id).toBe('flc_unused-506')
        expect(
          await prisma.oAuthClient.count({ where: { usedAt: { not: null } } })
        ).toBe(20)
        // A second run finds nothing more to do.
        expect((await cleanup.cleanUpSignIn()).clients).toBe(0)
      })

      it('removes token pairs whose refresh token expired, and connections left without one', async () => {
        const kept = await connect()
        const idle = await connect({ scopes: ['files:read'] })
        const rotatedOnce = await connect({ scopes: ['urls:read'] })
        const next = await refreshed(rotatedOnce.clientId, rotatedOnce.pair)
        // Ninety days without a refresh.
        await prisma.agentToken.updateMany({
          where: { connectionId: idle.connectionId },
          data: { refreshExpiresAt: new Date(Date.now() - 1000) },
        })
        // The old pair of a connection still in use.
        await prisma.agentToken.update({
          where: {
            refreshHash: tokens.hashApiToken(rotatedOnce.pair.refresh_token),
          },
          data: { refreshExpiresAt: new Date(Date.now() - 1000) },
        })
        events.length = 0
        const removed = await context.auditContext.run(
          { actorId: null, actorName: 'System' },
          () => cleanup.cleanUpSignIn()
        )
        expect(removed).toMatchObject({ pairs: 2, connections: 1 })
        expect(
          (
            await prisma.agentConnection.findMany({
              orderBy: { createdAt: 'asc' },
            })
          ).map((row) => row.id)
        ).toEqual([kept.connectionId, rotatedOnce.connectionId])
        expect(await principalFor(kept.pair.access_token)).not.toBeNull()
        expect(await principalFor(next.access_token)).not.toBeNull()
        expect(await principalFor(idle.pair.access_token)).toBeNull()
        // The log says which connection maintenance removed.
        expect(events).toEqual([
          expect.objectContaining({
            action: 'agent_connection.deleteMany',
            actorName: 'System',
            targetId: idle.connectionId,
          }),
        ])
      })

      it('removes connections that ended, and nothing of a live one', async () => {
        const live = await connect()
        const gone = await connect()
        await integrations.runIntegrationCommand(administrator('mcp-alex'), {
          action: 'disconnect-agent',
          id: gone.connectionId,
        })
        expect(await prisma.agentConnection.count()).toBe(2)
        expect((await cleanup.cleanUpSignIn()).connections).toBe(1)
        expect(
          (await prisma.agentConnection.findMany()).map((row) => row.id)
        ).toEqual([live.connectionId])
        expect(await principalFor(live.pair.access_token)).not.toBeNull()
        // A registration that was approved outlives its connections.
        expect(
          await prisma.oAuthClient.findUnique({ where: { id: gone.clientId } })
        ).not.toBeNull()
      })

      it('measures against the time it is given', async () => {
        const { connectionId } = await connect()
        const soon = new Date(Date.now() + 89 * DAY)
        expect(await cleanup.cleanUpSignIn(soon)).toMatchObject({
          pairs: 0,
          connections: 0,
        })
        const later = new Date(Date.now() + 91 * DAY)
        expect(await cleanup.cleanUpSignIn(later)).toMatchObject({
          pairs: 1,
          connections: 1,
        })
        expect(
          await prisma.agentConnection.findUnique({
            where: { id: connectionId },
          })
        ).toBeNull()
      })

      describe('beside transactions that hold rows', () => {
        const signOutEverywhere = () =>
          prisma.$transaction((tx) =>
            security.revokeSecuritySessions(tx, 'mcp-alex')
          )
        const disconnect = (id: string) =>
          integrations.runIntegrationCommand(administrator('mcp-alex'), {
            action: 'disconnect-agent',
            id,
          })
        const past = () => new Date(Date.now() - MINUTE)
        const connectionIds = async () =>
          (
            await prisma.agentConnection.findMany({ orderBy: { id: 'asc' } })
          ).map(({ id }) => id)

        it('passes over an ended connection that somebody holds, removes the others without waiting, and takes it on its next run', async () => {
          const agents = [await connect(), await connect(), await connect()]
          for (const { connectionId } of agents) await disconnect(connectionId)
          const [, held] = agents
          const release = await holding((tx) =>
            connections.lockConnection(tx, held.connectionId)
          )
          expect(await promptly(cleanup.cleanUpSignIn())).toMatchObject({
            connections: 2,
          })
          expect(await connectionIds()).toEqual([held.connectionId])
          // Still nothing to wait for the second time.
          expect(await promptly(cleanup.cleanUpSignIn())).toMatchObject({
            connections: 0,
          })
          await release()
          expect(await cleanup.cleanUpSignIn()).toMatchObject({
            connections: 1,
          })
          expect(await connectionIds()).toEqual([])
        })

        it('passes over a connection held the way an upload that is publishing holds it', async () => {
          const { connectionId } = await connect()
          await prisma.agentToken.deleteMany({ where: { connectionId } })
          const release = await holding((tx) =>
            connections.holdConnection(tx, connectionId)
          )
          expect(await promptly(cleanup.cleanUpSignIn())).toMatchObject({
            connections: 0,
          })
          await release()
          expect(await cleanup.cleanUpSignIn()).toMatchObject({
            connections: 1,
          })
        })

        it('passes over an expired code that somebody holds', async () => {
          const clientId = await registered()
          await approve(clientId)
          await approve(clientId)
          await prisma.oAuthCode.updateMany({ data: { expiresAt: past() } })
          const [held, free] = await prisma.oAuthCode.findMany({
            orderBy: { hash: 'asc' },
          })
          const release = await holding(row('OAuthCode', 'hash', held.hash))
          expect((await promptly(cleanup.cleanUpSignIn())).codes).toBe(1)
          expect(await prisma.oAuthCode.findMany()).toEqual([
            expect.objectContaining({ hash: held.hash }),
          ])
          expect(free.hash).not.toBe(held.hash)
          await release()
          expect((await cleanup.cleanUpSignIn()).codes).toBe(1)
        })

        it('passes over an expired token pair that somebody holds, and keeps its connection for now', async () => {
          const held = await connect()
          const free = await connect()
          await prisma.agentToken.updateMany({
            data: { refreshExpiresAt: past() },
          })
          const pair = await prisma.agentToken.findFirstOrThrow({
            where: { connectionId: held.connectionId },
          })
          const release = await holding(row('AgentToken', 'id', pair.id))
          expect(await promptly(cleanup.cleanUpSignIn())).toMatchObject({
            pairs: 1,
            // Only the one whose last pair went.
            connections: 1,
          })
          expect(await connectionIds()).toEqual([held.connectionId])
          expect(
            await prisma.agentConnection.findUnique({
              where: { id: free.connectionId },
            })
          ).toBeNull()
          await release()
          expect(await cleanup.cleanUpSignIn()).toMatchObject({
            pairs: 1,
            connections: 1,
          })
        })

        it.each([
          ['held for a change', 'FOR UPDATE'],
          // As a row is held while something that points at it is written.
          ['held against deletion only', 'FOR KEY SHARE'],
        ])(
          'passes over an old unapproved registration that is %s',
          async (_how, mode) => {
            const old = new Date(Date.now() - 25 * 60 * MINUTE)
            await prisma.oAuthClient.createMany({
              data: [
                client('flc_old-free', { createdAt: old }),
                client('flc_old-held', { createdAt: old }),
              ],
            })
            const release = await holding(
              row('OAuthClient', 'id', 'flc_old-held', mode)
            )
            expect((await promptly(cleanup.cleanUpSignIn())).clients).toBe(1)
            expect(await prisma.oAuthClient.findMany()).toEqual([
              expect.objectContaining({ id: 'flc_old-held' }),
            ])
            await release()
            expect((await cleanup.cleanUpSignIn()).clients).toBe(1)
          }
        )

        it('keeps a registration that is approved while the sweep passes it over', async () => {
          const old = new Date(Date.now() - 25 * 60 * MINUTE)
          await prisma.oAuthClient.create({
            data: client('flc_old-approved-now', { createdAt: old }),
          })
          // The approval has written, and not yet committed.
          const release = await holding((tx) =>
            tx.oAuthClient.updateMany({
              where: { id: 'flc_old-approved-now', usedAt: null },
              data: { usedAt: new Date() },
            })
          )
          expect((await promptly(cleanup.cleanUpSignIn())).clients).toBe(0)
          await release()
          // Approved now: no later run takes it either.
          expect((await cleanup.cleanUpSignIn()).clients).toBe(0)
          expect(await prisma.oAuthClient.count()).toBe(1)
        })

        it('passes over a registration beyond the five hundred that somebody holds, and holds none of the five hundred', async () => {
          const base = Date.now() - 60 * MINUTE
          await prisma.oAuthClient.createMany({
            data: Array.from({ length: 503 }, (_, index) =>
              client(`flc_unused-${String(index).padStart(3, '0')}`, {
                createdAt: new Date(base + index * 1000),
              })
            ),
          })
          // One of the three oldest, and one of the five hundred that stay.
          const release = await holding(async (tx) => {
            await row('OAuthClient', 'id', 'flc_unused-001')(tx)
            await row('OAuthClient', 'id', 'flc_unused-300')(tx)
          })
          expect((await promptly(cleanup.cleanUpSignIn())).clients).toBe(2)
          const left = (
            await prisma.oAuthClient.findMany({ orderBy: { id: 'asc' } })
          ).map(({ id }) => id)
          expect(left).toHaveLength(501)
          expect(left.slice(0, 2)).toEqual(['flc_unused-001', 'flc_unused-003'])
          await release()
          expect((await cleanup.cleanUpSignIn()).clients).toBe(1)
          expect(await prisma.oAuthClient.count()).toBe(500)
        })

        it('passes over an expired transfer URL that somebody holds', async () => {
          const principal = (await auth.authenticateAgent(bearer(TOKEN)))!
          const urls = [
            await transfer.createUploadUrl(principal, ORIGIN, { options: {} }),
            await transfer.createUploadUrl(principal, ORIGIN, { options: {} }),
          ]
          await prisma.agentTransfer.updateMany({ data: { expiresAt: past() } })
          const held = await rowOf(urls[0].url)
          const release = await holding(row('AgentTransfer', 'id', held.id))
          expect(await promptly(transfer.deleteExpiredTransfers())).toBe(1)
          expect(await prisma.agentTransfer.findMany()).toEqual([
            expect.objectContaining({ id: held.id }),
          ])
          await release()
          expect(await transfer.deleteExpiredTransfers()).toBe(1)
        })

        it('does not wait for a sign-out everywhere that is waiting itself, and neither fails', async () => {
          const agents = [
            await connect(),
            await connect(),
            await connect(),
            await connect(),
          ]
          for (const { connectionId } of agents.slice(0, 3))
            await disconnect(connectionId)
          const ids = await connectionIds()
          // Somebody holds the last of the account's connections, so the
          // sign-out takes the ones before it and then waits.
          const release = await holding((tx) =>
            connections.lockConnection(tx, ids.at(-1)!)
          )
          const { order, track } = settling()
          const signingOut = track('sign-out', signOutEverywhere())
          await untilWaiting()
          // The sweep finds every ended connection held, and waits for none.
          const swept = await promptly(track('sweep', cleanup.cleanUpSignIn()))
          expect(swept.connections).toBe(0)
          expect(order).toEqual(['sweep'])
          await release()
          await signingOut
          expect(await liveCount()).toBe(0)
          expect((await cleanup.cleanUpSignIn()).connections).toBe(4)
        })

        it('never fails beside a sign-out everywhere, however the two fall together', async () => {
          const clientId = await registered()
          await prisma.oAuthClient.update({
            where: { id: clientId },
            data: { usedAt: new Date() },
          })
          const principal = (await auth.authenticateAgent(bearer(TOKEN)))!
          const hour = 60 * MINUTE
          for (let round = 0; round < 100; round++) {
            const name = (kind: string, index: number) =>
              `sweep-${round}-${kind}-${index}`
            // Six ended connections and six live ones, each live one with an
            // expired pair and a current one.
            await prisma.agentConnection.createMany({
              data: Array.from({ length: 12 }, (_, index) => ({
                id: name('c', index),
                userId: 'mcp-alex',
                clientId,
                clientName: 'Sweep test',
                redirectUri: REDIRECT,
                scopes: ['files:read'],
                ...(index % 2 === 0 && {
                  revokedAt: past(),
                  revokedReason: 'disconnected',
                }),
              })),
            })
            await prisma.agentToken.createMany({
              data: Array.from({ length: 12 }, (_, index) => index)
                .filter((index) => index % 2 === 1)
                .flatMap((index) =>
                  [past(), new Date(Date.now() + hour)].map(
                    (refreshExpiresAt, pair) => ({
                      connectionId: name('c', index),
                      accessHash: name(`a${pair}`, index),
                      accessExpiresAt: refreshExpiresAt,
                      refreshHash: name(`r${pair}`, index),
                      refreshExpiresAt,
                      scopes: ['files:read'],
                    })
                  )
                ),
            })
            // Transfer URLs of every connection and of a named token, half
            // of them expired, and codes that were never redeemed.
            await prisma.agentTransfer.createMany({
              data: Array.from({ length: 26 }, (_, index) => ({
                secretHash: name('t', index),
                userId: 'mcp-alex',
                credential:
                  index < 24
                    ? connections.connectionKey(name('c', index % 12))
                    : principal.credentialKey,
                kind: 'download',
                expiresAt:
                  index % 2 === 0 ? past() : new Date(Date.now() + hour),
              })),
            })
            await prisma.oAuthCode.createMany({
              data: Array.from({ length: 4 }, (_, index) => ({
                hash: name('code', index),
                clientId,
                userId: 'mcp-alex',
                redirectUri: REDIRECT,
                codeChallenge: 'c'.repeat(43),
                resource: RESOURCE,
                scopes: ['files:read'],
                sessionVersion: 1,
                expiresAt:
                  index % 2 === 0 ? past() : new Date(Date.now() + MINUTE),
              })),
            })

            // Two sweeps, as two processes run them, beside the sign-out.
            const outcomes = await Promise.allSettled([
              signOutEverywhere(),
              cleanup.cleanUpSignIn(),
              transfer.deleteExpiredTransfers(),
              cleanup.cleanUpSignIn(),
              transfer.deleteExpiredTransfers(),
            ])
            expect(
              outcomes.map((outcome) =>
                outcome.status === 'rejected' ? String(outcome.reason) : 'done'
              ),
              `round ${round}`
            ).toEqual(['done', 'done', 'done', 'done', 'done'])

            // Whatever order they fell in, the sign-out ended everything.
            expect(await liveCount()).toBe(0)
            expect(await prisma.agentToken.count()).toBe(0)
            expect(await prisma.oAuthCode.count()).toBe(0)
            expect(
              await prisma.agentTransfer.count({
                where: { credential: { startsWith: 'connection:' } },
              })
            ).toBe(0)
            // And one more run leaves nothing of it behind.
            await cleanup.cleanUpSignIn()
            await transfer.deleteExpiredTransfers()
            expect(await prisma.agentConnection.count()).toBe(0)
            expect(
              await prisma.agentTransfer.findMany({
                where: { expiresAt: { lte: new Date() } },
              })
            ).toEqual([])
            await prisma.agentTransfer.deleteMany()
          }
        }, 120_000)
      })

      describe('measured in UTC, whatever time zone the database session is in', () => {
        const setZone = async (zone: string | null) => {
          // The suite's own database, whose name was checked when it started.
          const [{ name }] = await prisma.$queryRaw<{ name: string }[]>`
            SELECT current_database() AS "name"
          `
          await prisma.$executeRawUnsafe(
            zone
              ? `ALTER DATABASE "${name}" SET timezone TO '${zone}'`
              : `ALTER DATABASE "${name}" RESET timezone`
          )
          // New sessions take the setting; the open ones are let go.
          await prisma.$disconnect()
        }
        afterEach(() => setZone(null))

        it.each(['Asia/Tokyo', 'America/Los_Angeles'])(
          'keeps what has not expired and removes what has, in %s',
          async (zone) => {
            await setZone(zone)
            expect(
              await prisma.$queryRaw`SELECT current_setting('TimeZone') AS "zone"`
            ).toEqual([{ zone }])

            const clientId = await registered()
            const live = await connect()
            const waiting = await approve(clientId)
            const principal = (await auth.authenticateAgent(bearer(TOKEN)))!
            const { url } = await transfer.createUploadUrl(principal, ORIGIN, {
              options: {},
            })
            await prisma.oAuthClient.create({
              data: client('flc_registered-an-hour-ago', {
                createdAt: new Date(Date.now() - 60 * MINUTE),
              }),
            })
            // Hours either side of now, further than any zone is from UTC.
            expect(await cleanup.cleanUpSignIn()).toEqual({
              codes: 0,
              clients: 0,
              pairs: 0,
              connections: 0,
            })
            expect(await transfer.deleteExpiredTransfers()).toBe(0)
            expect(await principalFor(live.pair.access_token)).not.toBeNull()
            expect((await redeem(clientId, waiting)).status).toBe(200)
            expect(await rowOf(url)).toBeTruthy()

            // A minute past each one's time, which is hours away from it in
            // the session's own clock.
            await prisma.oAuthCode.updateMany({
              data: { expiresAt: new Date(Date.now() - MINUTE) },
            })
            await prisma.agentToken.updateMany({
              where: { connectionId: live.connectionId },
              data: { refreshExpiresAt: new Date(Date.now() - MINUTE) },
            })
            await prisma.agentTransfer.updateMany({
              data: { expiresAt: new Date(Date.now() - MINUTE) },
            })
            await prisma.oAuthClient.update({
              where: { id: 'flc_registered-an-hour-ago' },
              data: { createdAt: new Date(Date.now() - DAY - MINUTE) },
            })
            expect(await cleanup.cleanUpSignIn()).toEqual({
              // The one that connected the agent, and the one redeemed above.
              codes: 2,
              clients: 1,
              pairs: 1,
              connections: 1,
            })
            expect(await transfer.deleteExpiredTransfers()).toBe(1)
          }
        )

        it('writes the time a sign-out everywhere ended a connection as Prisma reads it', async () => {
          await setZone('Asia/Tokyo')
          const { connectionId } = await connect()
          const started = Date.now()
          await prisma.$transaction((tx) =>
            security.revokeSecuritySessions(tx, 'mcp-alex')
          )
          const { revokedAt } = await connectionRow(connectionId)
          expect(Math.abs(revokedAt!.getTime() - started)).toBeLessThan(30_000)
        })
      })
    })

    describe('while the MCP server is off', () => {
      it('answers 404 at every endpoint, and a connection stops working until it is on again', async () => {
        const { clientId, pair } = await connect()
        await enable(false)
        expect((await register()).response.status).toBe(404)
        expect((await refresh(clientId, pair.refresh_token)).status).toBe(404)
        expect((await revoke(pair.access_token)).status).toBe(404)
        expect(
          (
            await route.POST(
              new Request(`${ORIGIN}/api/mcp`, {
                method: 'POST',
                headers: { authorization: `Bearer ${pair.access_token}` },
                body: '{}',
              })
            )
          ).status
        ).toBe(404)
        expect(
          (await integrations.listIntegrations(administrator('mcp-alex')))
            .connections
        ).toEqual([])
        // Nothing was deleted: turning it on again brings the connection back.
        await enable(true)
        expect(await principalFor(pair.access_token)).not.toBeNull()
        await refreshed(clientId, pair)
      })
    })

    describe('administration through MCP', () => {
      const ADMIN_READ = ['files:read', 'admin:read']
      /** The settings as saved, written straight to the row: nothing else runs. */
      const saveRaw = (administration: boolean) =>
        saveSettings(({ general }) => {
          general.mcp = { enabled: true, administration }
        })
      /** Turns it on or off the way every settings write does. */
      const turn = (administration: boolean) =>
        prisma.$transaction((tx) =>
          config.applyConfigUpdate(tx, {
            settings: { general: { mcp: { enabled: true, administration } } },
          })
        )
      const ADMIN_TOKEN = 'flr_database-suite-admin-token-0123456789abcdefghijk'
      const adminToken = () =>
        prisma.apiToken.create({
          data: {
            id: 'token-admin',
            userId: 'mcp-alex',
            name: 'Administration',
            hash: tokens.hashApiToken(ADMIN_TOKEN),
            scopes: ['mcp', 'files:read', 'admin:read', 'admin:users'],
            expiresAt: new Date(Date.now() + 7 * DAY),
          },
        })
      /** A token, a connection, and a pair of that connection narrowed to an administration scope. */
      async function credentials() {
        await saveRaw(true)
        await adminToken()
        const { clientId, pair, connectionId } = await connect({
          scopes: ['files:read', 'admin:read', 'admin:content'],
        })
        const narrowed = await refreshed(clientId, pair, {
          scope: 'files:read admin:read',
        })
        return { clientId, pair: narrowed, connectionId }
      }
      const scopesNow = async (connectionId: string, pair: Pair) => ({
        token: (
          await prisma.apiToken.findUniqueOrThrow({
            where: { id: 'token-admin' },
          })
        ).scopes,
        connection: (await connectionRow(connectionId)).scopes,
        pair: (
          await prisma.agentToken.findUniqueOrThrow({
            where: { accessHash: tokens.hashApiToken(pair.access_token) },
          })
        ).scopes,
      })

      it('drops the scopes from what a credential may use while off, even one that kept them', async () => {
        const { pair, connectionId } = await credentials()
        expect((await principalOf(ADMIN_TOKEN)).scopes).toEqual([
          'files:read',
          'admin:read',
          'admin:users',
        ])
        expect((await principalFor(pair.access_token))!.scopes).toEqual(
          ADMIN_READ
        )
        // Off, written past the settings code: the rows still hold them.
        await saveRaw(false)
        expect((await principalOf(ADMIN_TOKEN)).scopes).toEqual(['files:read'])
        expect((await principalFor(pair.access_token))!.scopes).toEqual([
          'files:read',
        ])
        expect(
          (await auth.credentialPrincipal(`connection:${connectionId}`))!.scopes
        ).toEqual(['files:read'])
        expect((await scopesNow(connectionId, pair)).token).toContain(
          'admin:read'
        )
      })

      it('takes them from every token, connection and narrowed pair in the transaction that turns it off', async () => {
        const { pair, connectionId } = await credentials()
        let inside: Awaited<ReturnType<typeof scopesNow>> | undefined
        let outside: Awaited<ReturnType<typeof scopesNow>> | undefined
        await prisma.$transaction(async (tx) => {
          await config.applyConfigUpdate(tx, {
            settings: {
              general: { mcp: { enabled: true, administration: false } },
            },
          })
          inside = {
            token: (
              await tx.apiToken.findUniqueOrThrow({
                where: { id: 'token-admin' },
              })
            ).scopes,
            connection: (
              await tx.agentConnection.findUniqueOrThrow({
                where: { id: connectionId },
              })
            ).scopes,
            pair: (
              await tx.agentToken.findUniqueOrThrow({
                where: { accessHash: tokens.hashApiToken(pair.access_token) },
              })
            ).scopes,
          }
          // Nobody else sees it before the settings are saved.
          outside = await scopesNow(connectionId, pair)
        })
        expect(inside).toEqual({
          token: ['mcp', 'files:read'],
          connection: ['files:read'],
          pair: ['files:read'],
        })
        expect(outside).toEqual({
          token: ['mcp', 'files:read', 'admin:read', 'admin:users'],
          connection: ['files:read', 'admin:read', 'admin:content'],
          pair: ADMIN_READ,
        })
        expect(await scopesNow(connectionId, pair)).toEqual(inside)
        await audit.auditSettled()
        expect(events).toContainEqual(
          expect.objectContaining({
            action: 'mcp.administration.scopesRemoved',
            // A token, a connection and a pair.
            details: { count: 3, reason: 'administration-off' },
          })
        )
        // Turning it on again revives nothing.
        await turn(true)
        expect(await scopesNow(connectionId, pair)).toEqual(inside)
        expect((await principalOf(ADMIN_TOKEN)).scopes).toEqual(['files:read'])
        // What is left still works: fewer tools, nothing else.
        expect((await principalFor(pair.access_token))!.scopes).toEqual([
          'files:read',
        ])
      })

      it('records no strip when the settings patch rolls back after saving', async () => {
        const { pair, connectionId } = await credentials()
        const patch = await import('@/lib/config/patch')
        // An administrator who cannot sign in: the last check of the patch
        // refuses after the settings, and the strip, were written.
        await prisma.role.create({
          data: {
            name: 'Administrator',
            position: 100,
            permissions: ['administrator'],
            users: { connect: { id: 'mcp-sam' } },
          },
        })
        await expect(
          patch.patchSettings(administrator('mcp-sam'), {
            general: { mcp: { administration: false } },
          })
        ).rejects.toThrow('Keep at least one administrator who can sign in')
        await audit.auditSettled()
        expect(
          events.filter(
            ({ action }) => action === 'mcp.administration.scopesRemoved'
          )
        ).toEqual([])
        expect((await scopesNow(connectionId, pair)).token).toContain(
          'admin:read'
        )
      })

      it('takes a scope planted while it was off away when it is turned on, and says why', async () => {
        await saveRaw(false)
        // Written past every check, as nothing in Flare can while it is off.
        await adminToken()
        await turn(true)
        expect(
          (
            await prisma.apiToken.findUniqueOrThrow({
              where: { id: 'token-admin' },
            })
          ).scopes
        ).toEqual(['mcp', 'files:read'])
        await audit.auditSettled()
        expect(events).toContainEqual(
          expect.objectContaining({
            action: 'mcp.administration.scopesRemoved',
            details: { count: 1, reason: 'administration-on' },
          })
        )
      })

      it('takes them through the legacy whole-document settings write too', async () => {
        const { pair, connectionId } = await credentials()
        const settingsRoute = await import('@/app/api/settings/route')
        // An administrator who can sign in, as the route checks at the end.
        await prisma.role.create({
          data: {
            id: 'role-admin',
            name: 'Administrator',
            position: 100,
            permissions: ['administrator'],
            users: { connect: { id: 'mcp-sam' } },
          },
        })
        await prisma.user.update({
          where: { id: 'mcp-sam' },
          data: { email: 'sam@example.com', password: 'hash' },
        })
        session.read.mockResolvedValueOnce({
          user: { id: 'mcp-sam', permissions: ['administrator'] },
        } as never)
        const document = await config.readConfig(prisma)
        document.settings.general.mcp.administration = false
        const response = await settingsRoute.POST(
          new Request(`${ORIGIN}/api/settings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify(document),
          })
        )
        expect(response.status).toBe(200)
        expect(await scopesNow(connectionId, pair)).toEqual({
          token: ['mcp', 'files:read'],
          connection: ['files:read'],
          pair: ['files:read'],
        })
      })

      it('leaves every credential alone while it stays on, or for a save of something else', async () => {
        const { pair, connectionId } = await credentials()
        const before = await scopesNow(connectionId, pair)
        await turn(true)
        await prisma.$transaction((tx) =>
          config.applyConfigUpdate(tx, {
            settings: { general: { ocr: { enabled: false } } },
          })
        )
        expect(await scopesNow(connectionId, pair)).toEqual(before)
      })

      describe('a connection that holds one', () => {
        async function aged(scopes: string[], days: number) {
          const signedIn = await connect({ scopes })
          await prisma.agentConnection.update({
            where: { id: signedIn.connectionId },
            data: {
              createdAt: new Date(Date.now() - days * DAY),
              lastUsedAt: new Date(),
            },
          })
          return signedIn
        }
        const holds = (connectionId: string, scopes: string[]) =>
          prisma.$transaction((tx) =>
            connections.connectionHolds(tx, connectionId, scopes)
          )

        beforeEach(() => saveRaw(true))

        async function expectEnded(signedIn: Awaited<ReturnType<typeof aged>>) {
          const row = await connectionRow(signedIn.connectionId)
          expect(row.revokedAt).toBeInstanceOf(Date)
          expect(row.revokedReason).toBe('expired')
          // Its pairs went with it, as a disconnect takes them.
          expect(row.tokens).toEqual([])
          expect(await principalFor(signedIn.pair.access_token)).toBeNull()
          expect(
            await auth.credentialPrincipal(
              `connection:${signedIn.connectionId}`
            )
          ).toBeNull()
          const refused = await refresh(
            signedIn.clientId,
            signedIn.pair.refresh_token
          )
          expect(refused.status).toBe(400)
          expect((await refused.json()).error).toBe('invalid_grant')
          expect(
            (await connections.listConnections('mcp-alex')).map(({ id }) => id)
          ).not.toContain(signedIn.connectionId)
        }
        async function expectStripped(
          signedIn: Awaited<ReturnType<typeof aged>>
        ) {
          expect((await connectionRow(signedIn.connectionId)).scopes).toEqual([
            'files:read',
          ])
          expect(
            (await principalFor(signedIn.pair.access_token))!.scopes
          ).toEqual(['files:read'])
          const next = await refreshed(signedIn.clientId, signedIn.pair)
          expect(next.scope).toBe('files:read')
          expect(
            (await connections.listConnections('mcp-alex')).map(({ id }) => id)
          ).toEqual([signedIn.connectionId])
          expect(await liveCount()).toBe(1)
        }

        it('is ended when administration is turned off, and not brought back when it is on again; one within its days is stripped', async () => {
          const old = await aged(ADMIN_READ, 31)
          const young = await aged(ADMIN_READ, 10)
          await turn(false)
          await expectEnded(old)
          await turn(true)
          await expectEnded(old)
          await expectStripped(young)
        })

        it('cannot be edited: Edit permissions answers as for one that is gone and changes nothing', async () => {
          await prisma.role.create({
            data: {
              name: 'Administrators',
              position: 100,
              permissions: ['administrator'],
              users: { connect: { id: 'mcp-alex' } },
            },
          })
          const old = await aged(ADMIN_READ, 31)
          const before = await connectionRow(old.connectionId)
          for (const scopes of [['files:read'], ADMIN_READ])
            await expect(
              integrations.runIntegrationCommand(administrator('mcp-alex'), {
                action: 'update-agent',
                id: old.connectionId,
                scopes,
              })
            ).rejects.toThrow('Agent not found or already disconnected.')
          const after = await connectionRow(old.connectionId)
          expect(after.scopes).toEqual(before.scopes)
          expect(after.revokedAt).toBeNull()
          expect(await principalFor(old.pair.access_token)).toBeNull()
        })

        it('works for 30 days, at every place a connection is accepted', async () => {
          const young = await aged(ADMIN_READ, 29)
          expect(await principalFor(young.pair.access_token)).not.toBeNull()
          expect(
            await auth.credentialPrincipal(`connection:${young.connectionId}`)
          ).not.toBeNull()
          expect(await holds(young.connectionId, ['files:read'])).toBe(true)
          await refreshed(young.clientId, young.pair)
        })

        it('is refused 30 days after it was authorized, used or not, while one without such a scope still works', async () => {
          const admin = await aged(ADMIN_READ, 31)
          const plain = await aged(READ, 31)
          // The MCP endpoint.
          expect(await principalFor(admin.pair.access_token)).toBeNull()
          expect(await principalFor(plain.pair.access_token)).not.toBeNull()
          // Transfer URLs.
          expect(
            await auth.credentialPrincipal(`connection:${admin.connectionId}`)
          ).toBeNull()
          expect(
            await auth.credentialPrincipal(`connection:${plain.connectionId}`)
          ).not.toBeNull()
          // The check that publishes what an agent made.
          expect(await holds(admin.connectionId, ['files:read'])).toBe(false)
          expect(await holds(plain.connectionId, ['files:read'])).toBe(true)
          // The refresh grant.
          const refused = await refresh(
            admin.clientId,
            admin.pair.refresh_token
          )
          expect(refused.status).toBe(400)
          expect((await refused.json()).error).toBe('invalid_grant')
          await refreshed(plain.clientId, plain.pair)
          // Nor is it listed, or counted toward the limit of 50.
          expect(
            (await connections.listConnections('mcp-alex')).map(({ id }) => id)
          ).toEqual([plain.connectionId])
          expect(await liveCount()).toBe(1)
          // And the sweep removes it, and only it.
          expect((await cleanup.cleanUpSignIn()).connections).toBe(1)
          expect(
            await prisma.agentConnection.findUnique({
              where: { id: admin.connectionId },
            })
          ).toBeNull()
          expect(
            await prisma.agentConnection.findUnique({
              where: { id: plain.connectionId },
            })
          ).not.toBeNull()
        })
      })

      describe('resolveAccount', () => {
        let moderation: typeof import('@/lib/mcp/moderation')
        beforeAll(async () => {
          moderation = await import('@/lib/mcp/moderation')
        })

        it('finds one account by user ID, email in any case, or a name only one account has', async () => {
          await prisma.user.update({
            where: { id: 'mcp-sam' },
            data: { name: 'Sam', email: 'Sam@Example.com' },
          })
          expect((await moderation.resolveAccount('mcp-sam')).id).toBe(
            'mcp-sam'
          )
          expect((await moderation.resolveAccount('sam@example.com')).id).toBe(
            'mcp-sam'
          )
          expect((await moderation.resolveAccount('SAM')).id).toBe('mcp-sam')
          // A second account that takes the same name makes it ambiguous,
          // and one named after the other's ID or address changes nothing.
          await prisma.user.update({
            where: { id: 'mcp-alex' },
            data: { name: 'sam' },
          })
          await expect(moderation.resolveAccount('Sam')).rejects.toThrow(
            'More than one account matches'
          )
          await prisma.user.update({
            where: { id: 'mcp-alex' },
            data: { name: 'mcp-sam' },
          })
          expect((await moderation.resolveAccount('mcp-sam')).id).toBe(
            'mcp-sam'
          )
          await expect(moderation.resolveAccount('nobody')).rejects.toThrow(
            'No account has that user ID, name or email'
          )
        })
      })

      describe('a grant in flight while the switch turns off', () => {
        const ADMIN = [
          'admin:read',
          'admin:users',
          'admin:content',
          'admin:settings',
        ]
        const pause = (ms: number) =>
          new Promise((resolve) => setTimeout(resolve, ms))
        const holdRow = (table: 'User' | 'OAuthClient', id: string) =>
          holding(row(table, 'id', id))
        /** The switch turned off and saved, but not committed until let go. */
        const turningOff = () =>
          holding((tx) =>
            config.applyConfigUpdate(tx, {
              settings: {
                general: { mcp: { enabled: true, administration: false } },
              },
            })
          )
        /** Turning the switch off, as it happens, while something else is in flight. */
        const switchOff = () => turn(false)
        /** What must hold whenever the switch is off: no credential has a scope. */
        async function expectNoneHeld() {
          expect(await settings.administrationOn()).toBe(false)
          const where = { scopes: { hasSome: ADMIN } }
          expect({
            tokens: await prisma.apiToken.count({ where }),
            connections: await prisma.agentConnection.count({ where }),
            pairs: await prisma.agentToken.count({ where }),
            codes: await prisma.oAuthCode.count({ where }),
          }).toEqual({ tokens: 0, connections: 0, pairs: 0, codes: 0 })
          // Turning it on again revives nothing.
          await saveRaw(true)
          const tokensNow = await prisma.apiToken.findMany({
            where: { userId: 'mcp-alex' },
          })
          for (const token of tokensNow)
            expect(
              token.scopes.filter((scope) => ADMIN.includes(scope))
            ).toEqual([])
        }
        const createToken = () =>
          integrations.runIntegrationCommand(administrator('mcp-alex'), {
            action: 'create-token',
            name: 'In flight',
            scopes: ['mcp', 'files:read', 'admin:read'],
            expiresAt: new Date(Date.now() + 7 * DAY).toISOString(),
          })

        beforeEach(async () => {
          await saveRaw(true)
          await prisma.role.create({
            data: {
              name: 'Administrators',
              position: 100,
              permissions: ['administrator'],
              users: { connect: { id: 'mcp-alex' } },
            },
          })
        })

        it('creating a token: a token that commits first is stripped by the switch', async () => {
          // The token's insert waits for the account's row after it read the
          // switch as on.
          const letGo = await holdRow('User', 'mcp-alex')
          const creating = createToken()
          await untilWaiting(1)
          const off = switchOff()
          // The switch waits for the grant, or (without that) commits now.
          await Promise.race([off, pause(300)])
          await letGo()
          await creating
          await off
          await expectNoneHeld()
        })

        it('creating a token: one that comes after the switch is refused', async () => {
          const letGo = await turningOff()
          const creating = createToken().then(
            () => null,
            (error: Error) => error
          )
          await Promise.race([creating, pause(300)])
          await letGo()
          expect((await creating)?.message).toMatch(
            /^Administration through MCP is turned off on this instance/
          )
          await expectNoneHeld()
        })

        it('the consent decision: a code made first is stripped by the switch', async () => {
          const clientId = await registered()
          const letGo = await holdRow('User', 'mcp-alex')
          const approving = approve(clientId, {
            scopes: ['files:read', 'admin:read'],
          })
          await untilWaiting(1)
          const off = switchOff()
          await Promise.race([off, pause(300)])
          await letGo()
          const code = await approving
          await off
          await expectNoneHeld()
          // What it grants now is what is left.
          const response = await redeem(clientId, code)
          expect(response.status).toBe(200)
          expect((await response.json()).scope).toBe('files:read')
        })

        it('the consent decision: one that comes after the switch is refused', async () => {
          const clientId = await registered()
          const letGo = await turningOff()
          const approving = approve(clientId, {
            scopes: ['files:read', 'admin:read'],
          }).then(
            () => null,
            (error: Error) => error
          )
          await Promise.race([approving, pause(300)])
          await letGo()
          expect((await approving)?.message).toMatch(
            /^Administration through MCP is turned off on this instance/
          )
          await expectNoneHeld()
        })

        it('redeeming a code: a connection made first is stripped by the switch', async () => {
          const clientId = await registered()
          const code = await approve(clientId, {
            scopes: ['files:read', 'admin:read'],
          })
          // The new connection waits for its registration's row, after the
          // code was claimed.
          const letGo = await holdRow('OAuthClient', clientId)
          const redeeming = redeem(clientId, code)
          await untilWaiting(1)
          const off = switchOff()
          // Two wait now: the redemption, and the switch.
          await untilWaiting(2)
          await letGo()
          const response = await redeeming
          await off
          expect(response.status).toBe(200)
          await expectNoneHeld()
          const connection = await prisma.agentConnection.findFirstOrThrow({
            where: { clientId },
          })
          expect(connection.scopes).toEqual(['files:read'])
        })

        it('redeeming a code: one redeemed after the switch makes the connection without the scope', async () => {
          const clientId = await registered()
          const code = await approve(clientId, {
            scopes: ['files:read', 'admin:read'],
          })
          const letGo = await turningOff()
          const redeeming = redeem(clientId, code)
          await Promise.race([redeeming, pause(300)])
          await letGo()
          const response = await redeeming
          expect(response.status).toBe(200)
          expect((await response.json()).scope).toBe('files:read')
          await expectNoneHeld()
        })
      })
    })
  })

  describe('invites, users and roles through the real services', () => {
    const USERS_TOKEN = 'flr_database-suite-users-token-0123456789abcdefghijk'
    let inviteTokens: typeof import('@/lib/invites/tokens')
    let roles: { admin: string; mail: string; members: string }

    beforeAll(async () => {
      inviteTokens = await import('@/lib/invites/tokens')
    })

    beforeEach(async () => {
      // Email limits are counted in the database, per acting account.
      await prisma.emailRateLimit.deleteMany()
      await saveSettings((settings) => {
        settings.general.mcp = { enabled: true, administration: true }
        // Email on, so the verification actions run; nothing is ever sent.
        Object.assign(settings, {
          email: {
            enabled: true,
            smtp: { host: 'smtp.invalid', authentication: false },
            fromAddress: 'flare@example.com',
            publicUrl: ORIGIN,
          },
        })
      })
      const [admin, mail, members] = await Promise.all([
        prisma.role.create({
          data: {
            name: 'Admin',
            position: 100,
            systemKey: 'administrator',
            permissions: ['administrator'],
          },
        }),
        prisma.role.create({
          data: {
            name: 'Mail',
            position: 20,
            permissions: ['settings.email', 'users.read'],
          },
        }),
        prisma.role.create({
          data: {
            name: 'Members',
            position: 10,
            permissions: ['files.upload'],
          },
        }),
      ])
      roles = { admin: admin.id, mail: mail.id, members: members.id }
      // An administrator who can sign in, so the last-administrator rule holds.
      await prisma.user.update({
        where: { id: 'mcp-alex' },
        data: {
          email: 'alex@example.com',
          password: 'not-a-real-hash',
          roles: { connect: { id: admin.id } },
        },
      })
      await prisma.user.update({
        where: { id: 'mcp-sam' },
        data: {
          email: 'sam@example.com',
          roles: { connect: { id: members.id } },
        },
      })
      await prisma.apiToken.create({
        data: {
          id: 'token-users',
          userId: 'mcp-alex',
          name: 'Users',
          hash: tokens.hashApiToken(USERS_TOKEN),
          scopes: ['mcp', 'invites:write', 'admin:read', 'admin:users'],
          expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000),
        },
      })
    })

    const { callTool, refused } = agentWith(USERS_TOKEN)
    const rolesOf = async (id: string) =>
      (
        await prisma.user.findUniqueOrThrow({
          where: { id },
          select: { roles: { select: { id: true }, orderBy: { id: 'asc' } } },
        })
      ).roles.map((role) => role.id)
    const permissionsOf = async (id: string) =>
      (await prisma.role.findUniqueOrThrow({ where: { id } })).permissions
    const giveEveryone = (
      client: Pick<Prisma.TransactionClient, 'role'>,
      permission: string
    ) =>
      client.role.update({
        where: { systemKey: 'everyone' },
        data: { permissions: { push: permission } },
      })

    it('grants no key permission through any tool, and keeps what a role or account already has', async () => {
      const users = await prisma.user.count()
      expect(
        await refused('create_user', {
          name: 'Robin',
          email: 'robin@example.com',
          roles: ['Mail'],
        })
      ).toContain('holds a key permission')
      expect(await prisma.user.count()).toBe(users)

      expect(
        await refused('create_invite', { roles: ['Members', 'Mail'] })
      ).toContain('holds a key permission')
      expect(await prisma.invite.count()).toBe(0)

      expect(
        await refused('update_user', {
          user: 'mcp-sam',
          roles: ['Members', 'Mail'],
        })
      ).toContain('holds a key permission')
      expect(await rolesOf('mcp-sam')).toEqual([roles.members])

      for (const [role, permissions] of [
        ['Members', ['files.upload', 'settings.security']],
        ['Everyone', ['files.read', 'links.read', 'settings.email']],
      ] as const)
        expect(
          await refused('save_role', { role, permissions: [...permissions] })
        ).toContain('this would give the role')
      expect(
        await refused('save_role', {
          name: 'Keys',
          permissions: ['administrator'],
        })
      ).toContain('this would give the role administrator')
      expect(await permissionsOf(roles.members)).toEqual(['files.upload'])
      expect(
        (
          await prisma.role.findUniqueOrThrow({
            where: { systemKey: 'everyone' },
          })
        ).permissions
      ).toEqual(['files.read', 'links.read'])
      expect(await prisma.role.count()).toBe(4)

      // Keeping a key a role holds, and assigning ordinary roles, go through.
      const kept = await callTool('save_role', {
        role: 'Mail',
        permissions: ['settings.email', 'users.read', 'audit.read'],
      })
      expect(kept.isError).toBeFalsy()
      expect(await permissionsOf(roles.mail)).toEqual([
        'settings.email',
        'users.read',
        'audit.read',
      ])
      await prisma.user.update({
        where: { id: 'mcp-sam' },
        data: { roles: { connect: { id: roles.mail } } },
      })
      // Sam keeps Mail and loses Members; then loses Mail too.
      expect(
        (await callTool('update_user', { user: 'mcp-sam', roles: ['Mail'] }))
          .isError
      ).toBeFalsy()
      expect(await rolesOf('mcp-sam')).toEqual([roles.mail])
      expect(
        (await callTool('update_user', { user: 'mcp-sam', roles: [] })).isError
      ).toBeFalsy()
      expect(await rolesOf('mcp-sam')).toEqual([])
      const invite = await callTool('create_invite', { roles: ['Members'] })
      expect(invite.structuredContent!.invite).toMatchObject({
        roles: [{ id: roles.members }],
        url: expect.stringMatching(
          /^https:\/\/files\.example\.com\/auth\/register\?invite=/
        ),
      })
    })

    describe('a role edited in the browser while the call waits for the role lock', () => {
      it('save_role judges the role as committed: a key taken off cannot come back', async () => {
        const text = await whileEditing(
          (tx) =>
            tx.role.update({
              where: { id: roles.mail },
              data: { permissions: ['users.read'] },
            }),
          () =>
            refused('save_role', {
              role: 'Mail',
              permissions: ['settings.email', 'users.read'],
            })
        )
        expect(text).toContain('this would give the role settings.email')
        expect(await permissionsOf(roles.mail)).toEqual(['users.read'])
      })

      it('update_user judges whether the account holds a key as committed before exempting it', async () => {
        const text = await whileEditing(
          (tx) =>
            tx.user.update({
              where: { id: 'mcp-sam' },
              data: { roles: { connect: { id: roles.mail } } },
            }),
          () =>
            refused('update_user', {
              user: 'mcp-sam',
              email_verification: 'exempt',
            })
        )
        expect(text).toContain('exempting it from email verification')
        expect(
          (await prisma.user.findUniqueOrThrow({ where: { id: 'mcp-sam' } }))
            .emailExempt
        ).toBe(false)
      })

      it('update_user judges the roles the account holds as committed', async () => {
        await prisma.user.update({
          where: { id: 'mcp-sam' },
          data: { roles: { connect: { id: roles.mail } } },
        })
        // The agent read Sam with Mail and keeps it; meanwhile it was taken away.
        const text = await whileEditing(
          (tx) =>
            tx.user.update({
              where: { id: 'mcp-sam' },
              data: { roles: { disconnect: { id: roles.mail } } },
            }),
          () =>
            refused('update_user', {
              user: 'mcp-sam',
              roles: ['Members', 'Mail'],
            })
        )
        expect(text).toContain('holds a key permission')
        expect(await rolesOf('mcp-sam')).toEqual([roles.members])
      })

      it('create_invite and create_user judge the roles as committed', async () => {
        const invite = await whileEditing(
          (tx) =>
            tx.role.update({
              where: { id: roles.members },
              data: { permissions: ['settings.security'] },
            }),
          () => refused('create_invite', { roles: ['Members'] })
        )
        expect(invite).toContain('holds a key permission')
        expect(await prisma.invite.count()).toBe(0)
        const user = await whileEditing(
          (tx) => giveEveryone(tx, 'settings.email'),
          () =>
            refused('create_user', {
              name: 'Robin',
              email: 'robin@example.com',
            })
        )
        expect(user).toContain('the Everyone role holds a key permission')
        expect(
          await prisma.user.count({ where: { email: 'robin@example.com' } })
        ).toBe(0)
      })
    })

    describe('list_invites', () => {
      /** An invite of Alex's with a link, made past the tools. */
      async function inviteWith(roleIds: string[]) {
        const generated = inviteTokens.createInviteToken()
        await prisma.invite.create({
          data: {
            creatorId: 'mcp-alex',
            tokenHash: generated.hash,
            token: generated.encrypted,
            note: 'Made in the browser',
            roles: { connect: roleIds.map((id) => ({ id })) },
          },
        })
        return generated.token
      }

      it('never returns the link or token of an invite whose role holds a key permission', async () => {
        const plain = await inviteWith([roles.members])
        const keyed = await inviteWith([roles.mail])
        const result = await callTool('list_invites', {})
        expect(result.isError).toBeFalsy()
        const text = JSON.stringify(result)
        expect(text).toContain(plain)
        expect(text).not.toContain(keyed)
        expect(result.structuredContent).toMatchObject({
          links_withheld: 1,
          total: 2,
        })
      })

      it('returns no link at all once Everyone gets a key permission in a role edit that commits while it waits', async () => {
        const token = await inviteWith([])
        expect(JSON.stringify(await callTool('list_invites', {}))).toContain(
          token
        )
        const result = await whileEditing(
          (tx) => giveEveryone(tx, 'settings.email'),
          () => callTool('list_invites', {})
        )
        expect(result.isError).toBeFalsy()
        expect(JSON.stringify(result)).not.toContain(token)
        expect(result.structuredContent).toMatchObject({ links_withheld: 1 })
      })
    })
  })

  describe('instance settings, email and the studio through the real services', () => {
    const SETTINGS_TOKEN =
      'flr_database-suite-settings-token-0123456789abcdefgh'
    const SAVED_KEYS = {
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    }
    let secretBox: typeof import('@/lib/security/secret-box')
    let emailSchema: typeof import('@/lib/email/schema')
    let actors = 0
    let actor = ''

    beforeAll(async () => {
      secretBox = await import('@/lib/security/secret-box')
      emailSchema = await import('@/lib/email/schema')
    })

    beforeEach(async () => {
      await saveSettings((settings) => {
        settings.general.mcp = { enabled: true, administration: true }
        Object.assign(settings.general.registrations, {
          enabled: false,
          disabledMessage: 'Closed',
        })
        Object.assign(settings.general.storage, {
          provider: 's3',
          s3: {
            bucket: 'flare-files',
            region: 'eu-west-1',
            endpoint: 'https://s3.example.com',
            forcePathStyle: false,
            ...SAVED_KEYS,
          },
          quotas: { enabled: false, default: { value: 10, unit: 'GB' } },
          maxUploadSize: { value: 100, unit: 'MB' },
        })
        // Email on, with a saved password; nothing is ever sent. Saved as
        // every save leaves it, so a comparison can be byte for byte.
        settings.email = emailSchema.emailConfigSchema.parse({
          enabled: true,
          smtp: {
            host: 'smtp.invalid',
            port: 2525,
            security: 'starttls',
            authentication: true,
            username: 'mailer',
            password: secretBox.encryptSecret('smtp-password', 'smtp'),
          },
          fromAddress: 'flare@example.com',
          publicUrl: ORIGIN,
          verification: { trustOidc: true },
        })
      })
      const admin = await prisma.role.create({
        data: {
          name: 'Admin',
          position: 100,
          systemKey: 'administrator',
          permissions: ['administrator'],
        },
      })
      // An administrator who can sign in, so the last-administrator rule
      // holds. A new account for each test: the administration write limit
      // counts per account for the whole run.
      actor = `mcp-settings-${++actors}`
      await prisma.user.create({
        data: {
          id: actor,
          name: 'Settings agent',
          urlId: actor,
          uploadToken: `legacy-${actor}`,
          email: `${actor}@example.com`,
          password: 'not-a-real-hash',
          roles: { connect: { id: admin.id } },
        },
      })
      await prisma.apiToken.create({
        data: {
          id: 'token-settings',
          userId: actor,
          name: 'Settings',
          hash: tokens.hashApiToken(SETTINGS_TOKEN),
          scopes: ['mcp', 'admin:read', 'admin:settings'],
          expiresAt: new Date(Date.now() + 7 * 24 * 3_600_000),
        },
      })
    })

    const { callTool, refused } = agentWith(SETTINGS_TOKEN)
    async function succeeded(name: string, args: Record<string, unknown>) {
      const result = await callTool(name, args)
      expect(result.isError, result.content[0].text).toBeFalsy()
      return result.structuredContent!
    }
    /** The settings document as saved, read past every cache. */
    const saved = async () =>
      (
        (await config.readSavedConfigValue(
          prisma
        )) as (typeof config)['DEFAULT_CONFIG']
      ).settings
    const everyone = async () =>
      (
        await prisma.role.findUniqueOrThrow({
          where: { systemKey: 'everyone' },
        })
      ).permissions
    const setEveryone = (
      client: Pick<Prisma.TransactionClient, 'role'>,
      permissions: string[]
    ) =>
      client.role.update({
        where: { systemKey: 'everyone' },
        data: { permissions },
      })

    it('refuses to open registration once a browser edit gives Everyone a key permission', async () => {
      const text = await whileEditing(
        (tx) => setEveryone(tx, ['files.read', 'settings.security']),
        () =>
          refused('update_instance_settings', {
            registrations: { enabled: true },
            credits: { show_footer: false },
          })
      )
      expect(text).toContain('Everyone role')
      const settings = await saved()
      expect(settings.general.registrations.enabled).toBe(false)
      expect(settings.general.credits.showFooter).toBe(true)
      // Taken away again in the browser while the next call waits, it opens.
      await whileEditing(
        (tx) => setEveryone(tx, ['files.read']),
        () =>
          succeeded('update_instance_settings', {
            registrations: { enabled: true },
          })
      )
      expect((await saved()).general.registrations.enabled).toBe(true)
    })

    it('refuses to let everyone invite in the same state, deciding under the lock', async () => {
      expect(
        await whileEditing(
          (tx) => setEveryone(tx, ['files.read', 'settings.security']),
          () =>
            refused('update_instance_settings', { everyone_can_invite: true })
        )
      ).toContain('Everyone role')
      expect(await everyone()).toEqual(['files.read', 'settings.security'])
      await setEveryone(prisma, ['files.read'])
      const answer = await succeeded('update_instance_settings', {
        everyone_can_invite: true,
      })
      expect(answer).toMatchObject({
        changed: ['everyone_can_invite'],
        settings: { registrations: { everyone_can_invite: true } },
      })
      expect(await everyone()).toEqual(['files.read', 'invites.create'])
    })

    it('never sends a saved S3 key to a new destination, comparing with what is saved', async () => {
      for (const s3 of [
        { bucket: 'other-bucket' },
        { region: 'us-east-1' },
        { endpoint: 'https://attacker.test' },
        { force_path_style: true },
      ]) {
        expect(
          await refused('update_instance_settings', { storage: { s3 } })
        ).toContain('saved keys are never sent')
        expect((await saved()).general.storage.s3).toMatchObject({
          bucket: 'flare-files',
          ...SAVED_KEYS,
        })
      }
      // A destination changed in the browser while the call waits is what
      // the call is compared with: the bucket it names is then new.
      const browserBucket = await whileEditing(
        (tx) =>
          config.applyConfigUpdate(tx, {
            settings: {
              general: {
                storage: { s3: { bucket: 'browser-bucket' } },
              } as never,
            },
          }),
        () =>
          refused('update_instance_settings', {
            storage: { s3: { region: 'eu-west-1', bucket: 'flare-files' } },
          })
      )
      expect(browserBucket).toContain('bucket')
      // The same destination keeps the saved keys untouched.
      await succeeded('update_instance_settings', {
        storage: {
          s3: { bucket: 'browser-bucket' },
          max_upload_size: { value: 2, unit: 'GB' },
        },
      })
      expect((await saved()).general.storage).toMatchObject({
        s3: { bucket: 'browser-bucket', ...SAVED_KEYS },
        maxUploadSize: { value: 2, unit: 'GB' },
      })
      // A new destination with both keys saves both.
      const moved = await succeeded('update_instance_settings', {
        storage: {
          s3: {
            bucket: 'new-bucket',
            access_key_id: 'AKIANEWKEY',
            secret_access_key: 'new-secret-key',
          },
        },
      })
      expect((await saved()).general.storage.s3).toMatchObject({
        bucket: 'new-bucket',
        accessKeyId: 'AKIANEWKEY',
        secretAccessKey: 'new-secret-key',
      })
      expect(JSON.stringify(moved)).not.toContain('new-secret-key')
      expect(moved).toMatchObject({
        storage_change: { s3_changed: ['bucket'], keys_replaced: true },
      })
    })

    it('merges an email change onto a save that landed while it waited, and keeps where mail goes', async () => {
      const before = (await saved()).email
      const answer = await whileEditing(
        (tx) =>
          config.replaceSavedConfigSection(tx, 'email', {
            ...before,
            fromName: 'Saved in the browser',
          }),
        () =>
          succeeded('update_email_settings', {
            limits: { daily_limit: 77 },
            branding: { accent_color: '#112233' },
            verification: { mode: 'optional', token_hours: 6 },
            recovery: { enabled: true },
          })
      )
      const after = (await saved()).email
      expect(after.fromName).toBe('Saved in the browser')
      expect(after.limits.dailyLimit).toBe(77)
      expect(after.branding.accentColor).toBe('#112233')
      // Byte for byte: the connection, its saved password, the link address
      // and the single sign-on rule.
      expect(JSON.stringify(after.smtp)).toBe(JSON.stringify(before.smtp))
      expect(after.publicUrl).toBe(before.publicUrl)
      expect(after.verification.trustOidc).toBe(true)
      expect(JSON.stringify(answer)).not.toContain(before.smtp.password)
      expect(JSON.stringify(answer)).not.toContain('smtp-password')
      expect(answer).toMatchObject({
        email: {
          connection: { host: 'smtp.invalid', password_saved: true },
          limits: { daily_limit: 77 },
        },
      })
    })

    it('finds what it did in the audit log, page by page', async () => {
      await audit.auditSettled()
      await prisma.auditEvent.deleteMany()
      await prisma.auditEvent.createMany({
        data: Array.from({ length: 5 }, (_, index) => ({
          action: 'settings.update',
          category: 'settings',
          outcome: 'success',
          actorId: actor,
          createdAt: new Date(Date.UTC(2026, 10, 1, 10, index)),
        })),
      })
      const first = await succeeded('search_audit_log', {
        category: 'settings',
        limit: 2,
      })
      expect(first).toMatchObject({ total: 5 })
      const ids = [first.events]
      let cursor = (first as { next_cursor?: string }).next_cursor
      while (cursor) {
        const page = await succeeded('search_audit_log', {
          category: 'settings',
          limit: 2,
          cursor,
        })
        ids.push(page.events)
        cursor = (page as { next_cursor?: string }).next_cursor
      }
      const seen = ids.flat().map((event: { id: string }) => event.id)
      expect(new Set(seen).size).toBe(5)
      await prisma.auditEvent.deleteMany()
    })
  })
})
