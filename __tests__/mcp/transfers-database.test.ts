import type { Prisma } from '@prisma/client'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { listLine } from '@/lib/mcp/download-command'

import {
  HAS_SHELL,
  ODD_NAMES,
  readTree,
  runCommand,
  told,
  toldOf,
  writeTree,
} from './run-command'

// Text is read from images elsewhere, and later than an upload is answered.
vi.mock('@/lib/ocr', () => ({ ocrQueue: { add: async () => {} } }))

const databaseUrl = process.env.FLARE_MCP_TRANSFERS_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip
const withShell = HAS_SHELL ? describe : describe.skip

// Real queries and files; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

const MiB = 1024 * 1024
const AGENT = 'flr_transfer-suite-agent-token-0123456789abcdefghij'
const MODERATOR = 'flr_transfer-suite-moderator-token-0123456789abcdef'

/** A one-pixel PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

type UploadUrl = {
  upload_url: string
  command: string
  curl: string
  files: number
  keeps_folders: boolean
}
type DownloadUrl = {
  url: string
  command: string
  files: number
  size_bytes: number
}

/**
 * Transfer URLs as they are used: made by a tool, then asked over HTTP, by
 * `curl` or by the commands an agent runs, of the whole app with a database
 * and a disk behind it.
 */
suite.sequential('transfer URLs against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let audit: typeof import('@/lib/audit')
  let config: typeof import('@/lib/config')
  let tokens: typeof import('@/lib/integrations/tokens')
  let server: { port: number; stop: (now?: boolean) => Promise<void> }
  let origin: string
  /** Where Flare runs, and so where it keeps its files. */
  let home: string
  const checkout = process.cwd()
  /** Another computer's disk, new for each test. */
  let disk: string
  /** Every request to a transfer URL since the test began, without its secret. */
  const asked: string[] = []
  /** Answers a request in Flare's place, as a proxy in front of it could. */
  let front: ((asked: string) => Response | undefined) | undefined
  const events: Prisma.AuditEventCreateManyInput[] = []

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/flare_mcp_transfers_test'
    )
      throw new Error(
        'Use the disposable local flare_mcp_transfers_test database'
      )
    home = await mkdtemp(join(tmpdir(), 'transfers-flare-'))
    // Before the modules that keep files there are loaded.
    process.chdir(home)
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'transfer-suite-session-secret-of-at-least-32-characters'
    )
    vi.stubEnv('FLARE_UPLOAD_RATE_LIMIT', '')
    let app: { fetch: (request: Request) => Response | Promise<Response> }
    const { startNodeFallbackServer } = await import('@/server/node-fallback')
    server = await startNodeFallbackServer(
      async (request) => {
        const { pathname } = new URL(request.url)
        const path = /^\/api\/mcp\/transfer\/[^/]+(.*)$/.exec(pathname)?.[1]
        if (path === undefined) return app.fetch(request)
        const range = request.headers.get('range')
        const what = `${request.method} ${path}${range ? ` ${range}` : ''}`
        asked.push(what)
        return front?.(what) ?? app.fetch(request)
      },
      0,
      '127.0.0.1'
    )
    origin = `http://127.0.0.1:${server.port}`
    vi.stubEnv('NEXTAUTH_URL', origin)
    app = (await import('@/server/app')).createApp()
    prisma = (await import('@/lib/database/prisma')).prisma
    audit = await import('@/lib/audit')
    config = await import('@/lib/config')
    tokens = await import('@/lib/integrations/tokens')
    audit.configureAuditWriter(async (event) => {
      events.push(event)
    })
  }, 60_000)

  beforeEach(async () => {
    await audit.auditSettled()
    front = undefined
    disk = await mkdtemp(join(tmpdir(), 'transfers-disk-'))
    // Accounts take their tokens, files, folders and transfer URLs with them.
    await prisma.user.deleteMany()
    await prisma.role.deleteMany()
    await prisma.config.deleteMany()
    await rm(join(home, 'uploads'), { recursive: true, force: true })
    await rm(join(home, 'tmp'), { recursive: true, force: true })
    for (const id of ['alex', 'sam'])
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: `legacy-${id}` },
      })
    await prisma.role.createMany({
      data: [
        {
          id: 'everyone',
          name: 'Everyone',
          position: 0,
          systemKey: 'everyone',
          permissions: ['files.read'],
        },
        {
          id: 'uploaders',
          name: 'Uploaders',
          position: 10,
          permissions: [
            'files.upload',
            'files.share',
            'files.delete',
            'folders.manage',
            'tags.manage',
          ],
        },
        {
          id: 'moderators',
          name: 'Moderators',
          position: 20,
          permissions: ['content.read'],
        },
      ],
    })
    await prisma.user.update({
      where: { id: 'alex' },
      data: { roles: { connect: { id: 'uploaders' } } },
    })
    await prisma.user.update({
      where: { id: 'sam' },
      data: { roles: { connect: { id: 'moderators' } } },
    })
    await prisma.apiToken.createMany({
      data: [
        {
          id: 'agent',
          userId: 'alex',
          name: 'Agent',
          hash: tokens.hashApiToken(AGENT),
          scopes: [
            'mcp',
            'files:read',
            'files:content',
            'files:upload',
            'files:organize',
          ],
        },
        {
          id: 'moderator',
          userId: 'sam',
          name: 'Moderator',
          hash: tokens.hashApiToken(MODERATOR),
          scopes: ['mcp', 'files:read', 'files:content', 'admin:content'],
        },
      ],
    })
    await settings()
    asked.length = 0
    events.length = 0
    return () => rm(disk, { recursive: true, force: true })
  })

  afterAll(async () => {
    await audit?.auditSettled()
    await server?.stop(true)
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
    process.chdir(checkout)
    if (home) await rm(home, { recursive: true, force: true })
  })

  /** Turns the MCP server on, and says what else the instance is set to. */
  async function settings({
    administration = false,
    quotaMB = 0,
  }: { administration?: boolean; quotaMB?: number } = {}) {
    const value = structuredClone(config.DEFAULT_CONFIG)
    const { mcp, storage } = value.settings.general
    mcp.enabled = true
    mcp.administration = administration
    storage.maxUploadSize = { value: 1, unit: 'GB' }
    storage.quotas = {
      enabled: quotaMB > 0,
      default: { value: quotaMB || 1, unit: 'MB' },
    }
    const saved = { value: value as unknown as Prisma.InputJsonValue }
    await prisma.config.upsert({
      where: { key: 'flare_config' },
      create: { key: 'flare_config', ...saved },
      update: saved,
    })
  }

  /** One tool call, as a client makes it, and its structured answer. */
  async function call<Answer>(
    name: string,
    args: Record<string, unknown> = {},
    token = AGENT
  ): Promise<Answer> {
    const response = await fetch(`${origin}/api/mcp`, {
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
    const { result } = await response.json()
    expect(result.isError, JSON.stringify(result)).toBeFalsy()
    return result.structuredContent
  }
  const uploadUrl = (args: Record<string, unknown> = {}) =>
    call<UploadUrl>('create_upload_url', args)
  const downloadUrl = (args: Record<string, unknown>, token?: string) =>
    call<DownloadUrl>('create_download_url', args, token)

  const secretOf = (url: string) => url.slice(url.lastIndexOf('/') + 1)
  const rowOf = (url: string) =>
    prisma.agentTransfer.findUniqueOrThrow({
      where: { secretHash: tokens.hashApiToken(secretOf(url)) },
    })
  const filesLeft = async (url: string) => (await rowOf(url)).filesLeft

  /** An account's files by their folder and name, each with its bytes. */
  async function library(userId = 'alex') {
    const folders = await prisma.vaultFolder.findMany({ where: { userId } })
    const above = (id: string | null): string => {
      const folder = folders.find((folder) => folder.id === id)
      return folder ? `${above(folder.parentId)}${folder.name}/` : ''
    }
    const files = await prisma.file.findMany({ where: { userId } })
    return new Map(
      await Promise.all(
        files.map(
          async (file) =>
            [
              `${above(file.folderId)}${file.name}`,
              { ...file, bytes: await readFile(join(home, file.path)) },
            ] as const
        )
      )
    )
  }
  /** Everything Flare keeps of files: an upload that failed must leave nothing. */
  const stored = async () =>
    Object.keys(await readTree(join(home, 'uploads')).catch(() => ({})))

  /** One file sent whole, with the fields before it that name it. */
  const send = (
    url: string,
    content: string | Buffer,
    fields: Record<string, string> = {}
  ) => {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    form.set(
      'file',
      new Blob([
        typeof content === 'string' ? content : new Uint8Array(content),
      ]),
      'file.txt'
    )
    return fetch(url, { method: 'POST', body: form })
  }
  const errorOf = async (response: Response) => ({
    status: response.status,
    error: (await response.json()).error,
  })
  const BIG = 12 * MiB
  /** The form that names a file, the same each time it is asked about. */
  const NAMED = { path: 'big.bin', key: 'checksum', size: String(BIG) }
  const partOf = (bytes: Buffer, part: string) => {
    const start = (Number(part.split('/')[1]) - 1) * 5 * MiB
    return bytes.subarray(start, start + 5 * MiB)
  }

  function step(
    url: string,
    fields: Record<string, string> = NAMED,
    headers: Record<string, string> = {}
  ) {
    const form = new FormData()
    for (const [name, value] of Object.entries(fields)) form.set(name, value)
    return fetch(`${url}/parts`, { method: 'POST', body: form, headers })
  }
  type Step =
    | {
        done: false
        receivedBytes: number
        partBytes: number
        parts: string[]
      }
    | { done: true; file: { id: string; name: string; size: number } }
  /** What is to be done next for a file: send these parts, or nothing. */
  async function next(url: string, fields?: Record<string, string>) {
    const response = await step(url, fields)
    expect(response.status, await response.clone().text()).toBe(200)
    return (await response.json()).data as Step
  }
  /** The parts that are asked for, which there must be. */
  async function missing(url: string, fields?: Record<string, string>) {
    const answer = await next(url, fields)
    if (answer.done) throw new Error('Nothing was missing')
    return answer
  }
  const sendPart = (url: string, part: string, bytes: Buffer | string) =>
    fetch(`${url}/parts/${part}`, {
      method: 'PUT',
      body: typeof bytes === 'string' ? bytes : new Uint8Array(bytes),
    })
  /** Opens a file and sends every part of it, but for the last step. */
  async function sendAll(
    url: string,
    bytes: Buffer,
    fields: Record<string, string> = NAMED
  ) {
    const { parts } = await missing(url, fields)
    for (const part of parts)
      expect((await sendPart(url, part, partOf(bytes, part))).status).toBe(204)
    return parts
  }

  /** A file in the library, without going through an upload. */
  async function put(
    id: string,
    {
      content = id,
      userId = 'alex',
      name = `${id}.txt`,
      ...data
    }: {
      content?: string | Buffer
    } & Partial<Prisma.FileUncheckedCreateInput> = {}
  ) {
    const path = `uploads/${userId}/${id}/file`
    await mkdir(dirname(join(home, path)), { recursive: true })
    await writeFile(join(home, path), content)
    return prisma.file.create({
      data: {
        id,
        userId,
        name,
        path,
        urlPath: `/${userId}/${id}`,
        mimeType: 'text/plain',
        size: Buffer.byteLength(content) / MiB,
        ...data,
      },
    })
  }

  const folder = (id: string, name: string) =>
    prisma.vaultFolder.create({
      data: { id, userId: 'alex', name, normalizedName: name.toLowerCase() },
    })

  withShell('the command of create_upload_url', () => {
    const run = (command: string, ...paths: string[]) =>
      runCommand(command, paths, disk)

    it('sends a folder as it is: its folders, its names, its bytes and what kind of file each is', async () => {
      const tree: Record<string, string | Buffer> = {
        ...Object.fromEntries(
          ODD_NAMES.map((name) => [`trip & $1/${name}`, `in ${name}`])
        ),
        'trip & $1/deep/er/notes.md': '# Notes\n',
        'trip & $1/deep/empty.txt': '',
        'trip & $1/deep/photo': PNG,
        'trip & $1/deep/really a photo.txt': PNG,
        'trip & $1/deep/logo.svg':
          '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
      }
      await writeTree(disk, tree)
      const files = Object.keys(tree).length
      const { command, keeps_folders, upload_url } = await uploadUrl({ files })
      expect(keeps_folders).toBe(true)
      const ran = await run(command, 'trip & $1')
      expect(ran).toMatchObject({
        code: 0,
        errors: '',
        summary: `${files} uploaded, 0 skipped, 0 failed`,
      })

      const held = await library()
      expect(
        Object.fromEntries(
          [...held].map(([path, { bytes }]) => [path, told(bytes)])
        )
      ).toEqual(toldOf(tree))
      const typeOf = (name: string) => held.get(`trip & $1/${name}`)?.mimeType
      expect({
        notes: typeOf('deep/er/notes.md'),
        empty: typeOf('deep/empty.txt'),
        photo: typeOf('deep/photo'),
        renamed: typeOf('deep/really a photo.txt'),
        logo: typeOf('deep/logo.svg'),
        unnamed: typeOf('-rf'),
      }).toEqual({
        notes: 'text/markdown',
        empty: 'text/plain',
        photo: 'image/png',
        renamed: 'image/png',
        logo: 'image/svg+xml',
        unnamed: 'application/octet-stream',
      })
      for (const { uploadedByAgent } of held.values())
        expect(uploadedByAgent).toBe(true)
      expect(await filesLeft(upload_url)).toBe(0)

      // Each line names the share page, the ID and the path of one file.
      const lines = [...held].map(
        ([path, { id, urlPath }]) =>
          `uploaded ${origin}${encodeURI(urlPath)} ${id} ${path}`
      )
      expect(ran.files).toEqual(lines.sort())
    })

    it('stores nothing twice when it is run again, and stores what changed', async () => {
      await writeTree(disk, { 'a/one.txt': '1', 'a/two.txt': '2' })
      const { command, upload_url } = await uploadUrl({ files: 5 })
      const first = await run(command, 'a')
      const rows = await prisma.file.findMany({ orderBy: { id: 'asc' } })
      expect(await run(command, 'a')).toEqual(first)
      expect(await prisma.file.findMany({ orderBy: { id: 'asc' } })).toEqual(
        rows
      )
      expect(await filesLeft(upload_url)).toBe(3)
      // Both times the log names the file each was answered with.
      await audit.auditSettled()
      const ids = rows.map(({ id }) => id)
      expect(
        events
          .filter(({ action }) => action === 'mcp.transfer.upload')
          .map(({ targetId }) => targetId)
          .sort()
      ).toEqual([...ids, ...ids].sort())

      await writeTree(disk, { 'a/one.txt': 'changed' })
      expect(await run(command, 'a')).toMatchObject({
        summary: '2 uploaded, 0 skipped, 0 failed',
      })
      expect(await prisma.file.count()).toBe(3)
      expect(await filesLeft(upload_url)).toBe(2)
    })

    it('finds what is stored already though the account has no room left', async () => {
      await settings({ quotaMB: 20 })
      await writeTree(disk, {
        'a/small.txt': 'small',
        'a/large.bin': randomBytes(BIG),
      })
      const { command, upload_url } = await uploadUrl({ files: 5 })
      const first = await run(command, 'a')
      expect(first.summary).toBe('2 uploaded, 0 skipped, 0 failed')
      await prisma.user.update({
        where: { id: 'alex' },
        data: { storageUsed: 21 },
      })
      // The same files, and nothing on its way that it could say how far it is.
      expect(await run(command, 'a')).toEqual({ ...first, errors: '' })

      await writeTree(disk, {
        'b/small.txt': 'another',
        'b/large.bin': randomBytes(BIG),
      })
      expect(await run(command, 'b')).toMatchObject({
        code: 1,
        files: [
          'failed (This would exceed your storage quota.) b/large.bin',
          'failed (This would exceed your storage quota.) b/small.txt',
        ],
      })
      expect(await stored()).toHaveLength(2)
      expect(await filesLeft(upload_url)).toBe(3)
    })

    it('sends a large file in parts, and carries on where it was cut off', async () => {
      const big = randomBytes(12 * MiB)
      await writeTree(disk, { 'big file.bin': big })
      const { command, upload_url } = await uploadUrl()
      // The third part never gets through.
      front = (asked) =>
        asked.endsWith('/3') ? new Response(null, { status: 400 }) : undefined
      expect(await run(command, 'big file.bin')).toMatchObject({
        code: 1,
        files: [
          'failed (it did not get through: try the same command again) big file.bin',
        ],
        summary: '0 uploaded, 0 skipped, 1 failed',
      })
      expect(await prisma.file.count()).toBe(0)
      expect(await filesLeft(upload_url)).toBe(1)

      front = undefined
      asked.length = 0
      expect(await run(command, 'big file.bin')).toMatchObject({
        code: 0,
        errors: 'big file.bin: 83%\n',
        summary: '1 uploaded, 0 skipped, 0 failed',
      })
      // Only the part that was missing went over the wire again.
      expect(asked).toEqual([
        'POST /parts',
        expect.stringMatching(/^PUT \/parts\/\w+\/3$/),
        'POST /parts',
      ])
      const file = (await library()).get('big file.bin')
      expect(file?.bytes.equals(big)).toBe(true)
      expect(file?.size).toBe(12)
      expect(await filesLeft(upload_url)).toBe(0)
      // Neither its parts nor its session are left behind.
      expect(await readTree(join(home, 'tmp'))).toEqual({})
    })

    it('stores as many files as the URL was made for, and fails for the rest', async () => {
      await writeTree(
        disk,
        Object.fromEntries(['1', '2', '3', '4'].map((n) => [`a/${n}.txt`, n]))
      )
      const { command } = await uploadUrl({ files: 2 })
      const ran = await run(command, 'a')
      expect(ran).toMatchObject({
        code: 1,
        summary: '2 uploaded, 0 skipped, 2 failed',
      })
      expect(
        ran.files.filter((line) =>
          line.startsWith(
            'failed (This upload URL has already taken all 2 files it was made for. For more, call create_upload_url for a new one, with `files` set to how many are left.) a/'
          )
        )
      ).toHaveLength(2)
      expect(await prisma.file.count()).toBe(2)
      expect(await stored()).toHaveLength(2)
    })

    it('says so once the URL has ended with its token', async () => {
      await writeTree(disk, { 'a.txt': 'a' })
      const { command } = await uploadUrl()
      await prisma.apiToken.update({
        where: { id: 'agent' },
        data: { revokedAt: new Date() },
      })
      expect(await run(command, 'a.txt')).toMatchObject({
        code: 1,
        files: [
          'failed (This upload URL has expired or its connection ended: call create_upload_url for a new one.) a.txt',
        ],
      })
    })

    it('has a shorter one beside it for one file, which answers JSON', async () => {
      await writeTree(disk, { 'photo.png': PNG })
      const { curl } = await uploadUrl()
      const { code, summary } = await run(
        curl.replace('/path/to/file', 'photo.png')
      )
      expect(code).toBe(0)
      const [file] = (await library()).values()
      expect(JSON.parse(summary!).data).toMatchObject({
        id: file.id,
        name: 'photo.png',
        type: 'image/png',
        pageUrl: `${origin}/alex/photo.png`,
      })
    })
  })

  describe('a file that arrives in parts', () => {
    it('is asked for part by part until all are in, and is then stored once', async () => {
      const bytes = randomBytes(BIG)
      const { upload_url } = await uploadUrl()
      const first = await missing(upload_url)
      expect(first).toEqual({
        done: false,
        receivedBytes: 0,
        partBytes: 5 * MiB,
        parts: [1, 2, 3].map((part) =>
          first.parts[0].replace('/1', `/${part}`)
        ),
      })
      const [one, two, three] = first.parts
      for (const part of [three, one]) {
        const response = await sendPart(upload_url, part, partOf(bytes, part))
        expect(response.status).toBe(204)
        expect(response.headers.get('cache-control')).toBe('no-store')
      }
      expect(await missing(upload_url)).toMatchObject({
        receivedBytes: 7 * MiB,
        parts: [two],
      })
      expect(await prisma.file.count()).toBe(0)
      expect(await filesLeft(upload_url)).toBe(1)

      await sendPart(upload_url, two, partOf(bytes, two))
      const answer = await next(upload_url)
      const file = (await library()).get('big.bin')!
      expect(file.bytes.equals(bytes)).toBe(true)
      expect(file).toMatchObject({
        size: 12,
        mimeType: 'application/octet-stream',
        uploadedByAgent: true,
      })
      expect(answer).toMatchObject({
        done: true,
        file: { id: file.id, name: 'big.bin', size: BIG },
      })
      expect(await filesLeft(upload_url)).toBe(0)

      // Asked again it answers that file, though the URL is used up.
      expect(await next(upload_url)).toEqual(answer)
      expect(await errorOf(await sendPart(upload_url, one, 'late'))).toEqual({
        status: 404,
        error: 'Upload not found.',
      })
      expect(await prisma.file.count()).toBe(1)
      await audit.auditSettled()
      // Its parts are not events: each answer that names the file is.
      expect(
        events.filter(
          ({ action, outcome }) =>
            action === 'mcp.transfer.upload' && outcome === 'success'
        )
      ).toMatchObject([{ targetId: file.id }, { targetId: file.id }])
    })

    it('answers the command in lines of text', async () => {
      const { upload_url } = await uploadUrl()
      const lines = { Accept: 'text/plain' }
      const opened = await step(upload_url, NAMED, lines)
      expect(opened.headers.get('content-type')).toBe(
        'text/plain; charset=utf-8'
      )
      expect(await opened.text()).toMatch(
        /^\nparts 0 5242880 (\w+)\/1 \1\/2 \1\/3\n$/
      )
      await sendAll(upload_url, randomBytes(BIG))
      const done = await step(upload_url, NAMED, lines)
      const [file] = await prisma.file.findMany()
      expect(await done.text()).toBe(
        `\nuploaded ${origin}/alex/big.bin ${file.id}\n`
      )
      const refused = await step(upload_url, { ...NAMED, key: 'other' }, lines)
      expect(refused.status).toBe(409)
      expect(await refused.text()).toBe(
        '\nfailed (This upload URL has already taken its one file. For more, call create_upload_url for a new one, with `files` set to how many are left.)\n'
      )
    })

    it('asks again for a part of the wrong size, and takes none it did not ask for', async () => {
      const bytes = randomBytes(BIG)
      const { upload_url } = await uploadUrl()
      const { parts } = await missing(upload_url)
      const [one, , three] = parts
      const session = one.split('/')[0]
      // Cut short on its way, as far as anyone can tell a part like any other.
      expect((await sendPart(upload_url, one, 'short')).status).toBe(204)
      expect((await sendPart(upload_url, three, 'short')).status).toBe(204)
      expect(await missing(upload_url)).toMatchObject({
        receivedBytes: 0,
        parts,
      })

      for (const [part, body, status, error] of [
        [
          one,
          Buffer.alloc(5 * MiB + 1),
          413,
          'Upload parts must be at most 5242880 bytes.',
        ],
        [`${session}/4`, 'x', 400, 'Invalid part number.'],
        [`${session}/0`, 'x', 400, 'Invalid part number.'],
        [`${session}/one`, 'x', 400, 'Invalid part number.'],
      ] as const)
        expect(await errorOf(await sendPart(upload_url, part, body))).toEqual({
          status,
          error,
        })

      await sendAll(upload_url, bytes)
      expect(await next(upload_url)).toMatchObject({ done: true })
      expect((await library()).get('big.bin')?.bytes.equals(bytes)).toBe(true)
    })

    it('keeps each session to the URL that opened it', async () => {
      const mine = (await uploadUrl()).upload_url
      const other = (await uploadUrl()).upload_url
      const { parts } = await missing(mine)
      const notFound = { status: 404, error: 'Upload not found.' }
      expect(await errorOf(await sendPart(other, parts[0], 'x'))).toEqual(
        notFound
      )
      // The same file through the other URL is another upload.
      expect((await missing(other)).parts[0]).not.toBe(parts[0])
      expect(
        await errorOf(await sendPart(mine, `${'a'.repeat(64)}/1`, 'x'))
      ).toEqual(notFound)

      // The account's own clients cannot finish it past the URL's checks, nor
      // look at it or end it, and the URL cannot touch what they are sending.
      const client = (path: string, init: RequestInit = {}) =>
        fetch(`${origin}/api/files/chunks${path}`, {
          ...init,
          headers: {
            authorization: 'Bearer legacy-alex',
            'content-type': 'application/json',
          },
        })
      const [session] = parts[0].split('/')
      for (const answer of [
        client(`/${session}`),
        client(`/${session}`, { method: 'DELETE' }),
        client(`/${session}/part/1`, { method: 'PUT', body: 'x' }),
        client(`/${session}/complete`, {
          method: 'POST',
          body: JSON.stringify({ parts: [{ ETag: 'x', PartNumber: 1 }] }),
        }),
      ])
        expect(await errorOf(await answer)).toEqual(notFound)
      const opened = await client('', {
        method: 'POST',
        body: JSON.stringify({
          filename: 'a',
          mimeType: 'text/plain',
          size: 1,
        }),
      })
      const { uploadId } = (await opened.json()).data
      expect(await errorOf(await sendPart(mine, `${uploadId}/1`, 'x'))).toEqual(
        notFound
      )
      expect((await missing(mine)).parts).toEqual(parts)
    })

    it.each([
      ['no key', { key: '' }],
      ['no path', { path: '' }],
      ['no size', { size: '' }],
      ['an empty file, which is sent whole', { size: '0' }],
      ['a size that is no whole number', { size: '1.5' }],
      ['another word for small', { small: 'yes' }],
    ])('opens nothing for a form with %s', async (_what, wrong) => {
      const { upload_url } = await uploadUrl()
      expect(
        await errorOf(await step(upload_url, { ...NAMED, ...wrong }))
      ).toEqual({ status: 400, error: 'Invalid upload options.' })
      expect(await prisma.agentUpload.count()).toBe(0)
    })

    it('starts over with the smallest parts once those it asked for do not get through', async () => {
      const large = { ...NAMED, size: String(200 * MiB) }
      const { upload_url } = await uploadUrl()
      const usual = await missing(upload_url, large)
      expect(usual).toMatchObject({ partBytes: 8 * MiB })
      const small = await missing(upload_url, { ...large, small: '1' })
      expect(small).toMatchObject({ receivedBytes: 0, partBytes: 5 * MiB })
      expect(small.parts[0].split('/')[0]).not.toBe(
        usual.parts[0].split('/')[0]
      )
      // Until one has arrived it asks for a few, to find out whether they can.
      expect(small.parts).toHaveLength(4)
      await sendPart(upload_url, small.parts[0], Buffer.alloc(5 * MiB))
      // A sender that comes back later does not know of them, and need not.
      const later = await missing(upload_url, large)
      expect(later).toMatchObject({
        receivedBytes: 5 * MiB,
        partBytes: 5 * MiB,
      })
      expect(later.parts).toEqual(
        Array.from({ length: 39 }, (_, index) =>
          small.parts[0].replace('/1', `/${index + 2}`)
        )
      )
    })

    it('stays with the parts it asked for when one of them did get through', async () => {
      const large = { ...NAMED, size: String(200 * MiB) }
      const { upload_url } = await uploadUrl()
      const { parts } = await missing(upload_url, large)
      await sendPart(upload_url, parts[0], Buffer.alloc(8 * MiB))
      expect(await missing(upload_url, { ...large, small: '1' })).toMatchObject(
        { receivedBytes: 8 * MiB, partBytes: 8 * MiB }
      )
    })

    it('goes into the folders of its path, for as long as the connection may create them', async () => {
      const { upload_url } = await uploadUrl({ files: 3 })
      const named = { ...NAMED, path: 'work/2026/big.bin' }
      await sendAll(upload_url, randomBytes(BIG), named)
      // They are there once the file is.
      expect(await prisma.vaultFolder.count()).toBe(0)
      await next(upload_url, named)
      expect([...(await library()).keys()]).toEqual(['work/2026/big.bin'])

      expect(
        await errorOf(
          await step(upload_url, {
            ...NAMED,
            path: `${'a/'.repeat(33)}big.bin`,
          })
        )
      ).toEqual({ status: 400, error: 'Folders can be at most 32 deep.' })
      await prisma.role.update({
        where: { id: 'uploaders' },
        data: { permissions: ['files.upload'] },
      })
      expect(
        await errorOf(
          await step(upload_url, { ...NAMED, path: 'home/big.bin' })
        )
      ).toEqual({
        status: 403,
        error:
          'This connection may no longer create folders, so the folder structure cannot be kept.',
      })
      expect(await prisma.vaultFolder.count()).toBe(2)
    })

    it('leaves no folder behind for a file that is refused at last', async () => {
      await settings({ quotaMB: 20 })
      const { upload_url } = await uploadUrl({ files: 3 })
      const named = { ...NAMED, path: 'work/2026/big.bin' }
      const refused = async (status: number, error: unknown) => {
        await sendAll(upload_url, randomBytes(BIG), named)
        await change()
        expect(await errorOf(await step(upload_url, named))).toEqual({
          status,
          error,
        })
        expect(await prisma.vaultFolder.count()).toBe(0)
        expect(await prisma.file.count()).toBe(0)
        expect(await stored()).toEqual([])
        expect(await filesLeft(upload_url)).toBe(3)
      }
      // Something else took the room while it arrived.
      let change = async () => {
        await prisma.user.update({
          where: { id: 'alex' },
          data: { storageUsed: 15 },
        })
      }
      await refused(413, expect.stringContaining('quota'))
      await prisma.user.update({
        where: { id: 'alex' },
        data: { storageUsed: 0 },
      })
      // The connection may no longer organize files, though it may still upload.
      const { scopes } = await prisma.apiToken.findUniqueOrThrow({
        where: { id: 'agent' },
      })
      change = async () => {
        await prisma.apiToken.update({
          where: { id: 'agent' },
          data: {
            scopes: scopes.filter((scope) => scope !== 'files:organize'),
          },
        })
      }
      const noFolders =
        'This connection may no longer create folders, so the folder structure cannot be kept.'
      await refused(403, noFolders)
      await prisma.apiToken.update({ where: { id: 'agent' }, data: { scopes } })
      // Nor may an account whose role stopped allowing it.
      change = async () => {
        await prisma.role.update({
          where: { id: 'uploaders' },
          data: { permissions: ['files.upload'] },
        })
      }
      await refused(403, noFolders)
    })

    it('takes one size under one key', async () => {
      const { upload_url } = await uploadUrl({ files: 3 })
      const { parts } = await missing(upload_url)
      expect(
        await errorOf(await step(upload_url, { ...NAMED, size: '7' }))
      ).toEqual({
        status: 409,
        error: `This \`key\` already names a file of ${BIG} bytes. Give every file a key of its own, such as a checksum of its contents.`,
      })
      // Neither in small parts, and the first is still there to go on with.
      expect(
        (await step(upload_url, { ...NAMED, size: '7', small: '1' })).status
      ).toBe(409)
      expect(await missing(upload_url)).toMatchObject({ parts })
      expect(await prisma.agentUpload.count()).toBe(1)
    })

    it('expires as long after it was complete as was asked for', async () => {
      const { upload_url } = await uploadUrl({ expires_in: 'day' })
      await sendAll(upload_url, randomBytes(BIG))
      const complete = Date.now()
      await next(upload_url)
      const [{ uploadOptions }] = await prisma.file.findMany()
      const { expiresAt } = uploadOptions as { expiresAt: string }
      const day = 24 * 60 * 60 * 1000
      expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(complete + day)
      expect(Date.parse(expiresAt)).toBeLessThanOrEqual(Date.now() + day)
    })

    it('leaves no more files unfinished than the URL has left, and twenty', async () => {
      const { upload_url } = await uploadUrl({ files: 2 })
      const statuses = []
      for (let file = 0; file < 23; file++)
        statuses.push(
          (await step(upload_url, { ...NAMED, key: `file-${file}` })).status
        )
      expect(statuses).toEqual([...Array(22).fill(200), 409])
      expect(
        await errorOf(await step(upload_url, { ...NAMED, key: 'one more' }))
      ).toEqual({
        status: 409,
        error:
          'This upload URL has too many unfinished uploads. Finish them, or call create_upload_url for a new one.',
      })
      // One that is open already goes on.
      expect(
        await missing(upload_url, { ...NAMED, key: 'file-0' })
      ).toMatchObject({ receivedBytes: 0 })

      // Those that were given up make room, as after the day they are kept.
      const sessions = join(home, 'tmp')
      const files = Object.keys(await readTree(sessions)).filter((path) =>
        /(^|\/)meta-[^/]+$/.test(path)
      )
      expect(files).toHaveLength(22)
      for (const file of files.slice(0, 5)) await rm(join(sessions, file))
      const again = []
      for (let file = 0; file < 6; file++)
        again.push(
          (await step(upload_url, { ...NAMED, key: `again-${file}` })).status
        )
      expect(again).toEqual([200, 200, 200, 200, 200, 409])
      expect(await prisma.agentUpload.count()).toBe(22)
    })

    it('is refused before a byte of it is sent when the account has no room for it', async () => {
      await settings({ quotaMB: 10 })
      const { upload_url } = await uploadUrl()
      expect((await step(upload_url)).status).toBe(413)
      expect(await prisma.agentUpload.count()).toBe(0)
    })

    it('starts from nothing after it could not be published, instead of never finishing', async () => {
      await settings({ quotaMB: 20 })
      const bytes = randomBytes(BIG)
      const { upload_url } = await uploadUrl()
      const { parts } = await missing(upload_url)
      await sendAll(upload_url, bytes)
      // Something else took the room while it arrived.
      await prisma.user.update({
        where: { id: 'alex' },
        data: { storageUsed: 15 },
      })
      expect((await step(upload_url)).status).toBe(413)
      expect(await stored()).toEqual([])
      expect(await filesLeft(upload_url)).toBe(1)

      await prisma.user.update({
        where: { id: 'alex' },
        data: { storageUsed: 0 },
      })
      // Its parts went into the file that was not published.
      expect(await missing(upload_url)).toMatchObject({
        receivedBytes: 0,
        parts,
      })
      await sendAll(upload_url, bytes)
      expect(await next(upload_url)).toMatchObject({ done: true })
      expect((await library()).get('big.bin')?.bytes.equals(bytes)).toBe(true)
    })

    it('starts from nothing when its parts are gone from storage', async () => {
      const file = { path: 'a.txt', key: 'a', size: '5' }
      const { upload_url } = await uploadUrl()
      const { parts } = await missing(upload_url, file)
      await sendPart(upload_url, parts[0], 'hello')
      // As after a server that stopped once it had joined them.
      await rm(join(home, 'tmp/local-multipart'), { recursive: true })
      expect((await step(upload_url, file)).status).toBe(500)
      expect(await missing(upload_url, file)).toMatchObject({ parts })
      await sendPart(upload_url, parts[0], 'hello')
      expect(await next(upload_url, file)).toMatchObject({ done: true })
      expect(await stored()).toHaveLength(1)
    })

    describe('whose session has expired', () => {
      const ways = {
        'it is gone on with': async (url: string) => {
          expect(await missing(url)).toMatchObject({ receivedBytes: 0 })
        },
        'unfinished uploads are cleaned up': async () => {
          const { runMaintenanceAction } =
            await import('@/lib/maintenance/actions')
          await runMaintenanceAction({ action: 'clean_temp_uploads' }, 'Sam', {
            canRun: true,
            accounts: true,
            files: true,
          })
        },
      }
      it.each(Object.entries(ways))(
        'leaves nothing behind when %s, but the file if there is one',
        async (_when, end) => {
          const bytes = randomBytes(BIG)
          for (const published of [false, true]) {
            const { upload_url } = await uploadUrl()
            const [part] = await sendAll(upload_url, bytes)
            const note = join(home, `tmp/uploads/meta-${part.split('/')[0]}`)
            const session = JSON.parse(await readFile(note, 'utf8'))
            await writeFile(
              note,
              JSON.stringify({ ...session, lastActivity: 1 })
            )
            // A request joined the parts, and then had no database to record the
            // file in or to look whether another had.
            await writeTree(home, { [session.fileKey]: bytes })
            if (published)
              await prisma.file.create({
                data: {
                  userId: 'alex',
                  name: 'big.bin',
                  path: session.fileKey,
                  urlPath: '/alex/big.bin',
                  mimeType: 'application/octet-stream',
                  size: 12,
                },
              })
            await end(upload_url)
            expect(await stored()).toHaveLength(published ? 1 : 0)
          }
        }
      )
    })

    it('waits for another process that is at the same upload, but not for good', async () => {
      const { lockUploadSession } = await import('@/lib/database/locks')
      const { withUploadLock } = await import('@/lib/uploads/chunks')
      const reached = vi.fn(async () => 'done')
      const waited = await prisma.$transaction(async (held) => {
        await lockUploadSession(held, 'busy', 5000)
        const began = Date.now()
        await expect(
          withUploadLock('busy', reached, 300)
        ).rejects.toMatchObject({
          status: 503,
          headers: { 'Retry-After': '60' },
        })
        return Date.now() - began
      })
      expect(waited).toBeGreaterThanOrEqual(300)
      expect(waited).toBeLessThan(2000)
      expect(reached).not.toHaveBeenCalled()
      expect(await withUploadLock('busy', reached, 300)).toBe('done')
      // The limit was that transaction's, not the connection's.
      expect(
        await prisma.$queryRaw`SELECT current_setting('lock_timeout') AS "limit"`
      ).toEqual([{ limit: '0' }])
    })

    it('can be sent again once the file it became was deleted, by either size of parts', async () => {
      const bytes = randomBytes(BIG)
      const { upload_url } = await uploadUrl({ files: 3 })
      // Two senders of one file, one of whom was told to send small parts.
      await missing(upload_url)
      await missing(upload_url, { ...NAMED, small: '1' })
      await sendAll(upload_url, bytes)
      const first = await next(upload_url)
      expect(first).toMatchObject({ done: true })
      await prisma.file.deleteMany()

      await sendAll(upload_url, bytes)
      const second = await next(upload_url)
      expect(second).toMatchObject({ done: true })
      expect(second).not.toEqual(first)
      expect(await prisma.file.count()).toBe(1)
      expect(await filesLeft(upload_url)).toBe(1)
    })
  })

  describe('files that arrive at once', () => {
    const MORE =
      'This upload URL has already taken all 3 files it was made for. For more, call create_upload_url for a new one, with `files` set to how many are left.'

    it.each([
      ['each under a key of its own', (n: number) => ({ key: `key ${n}` })],
      ['none of them under a key', () => ({})],
    ])(
      'are stored up to as many as the URL was made for, %s',
      async (_how, fields) => {
        const { upload_url } = await uploadUrl({ files: 3 })
        const answers = await Promise.all(
          Array.from({ length: 8 }, (_, n) =>
            send(upload_url, `file ${n}`, fields(n))
          )
        )
        const refused = answers.filter(({ ok }) => !ok)
        expect(refused).toHaveLength(5)
        for (const answer of refused) expect(answer.status).toBe(409)
        expect(await filesLeft(upload_url)).toBe(0)

        // The bytes of the others are gone, and the account pays for three.
        expect(await prisma.file.count()).toBe(3)
        expect(await stored()).toHaveLength(3)
        const { storageUsed } = await prisma.user.findUniqueOrThrow({
          where: { id: 'alex' },
        })
        expect(storageUsed * MiB).toBeCloseTo(3 * 'file 0'.length)

        expect(
          await errorOf(await send(upload_url, 'late', { key: 'late' }))
        ).toEqual({ status: 409, error: MORE })
        expect(await stored()).toHaveLength(3)
      }
    )

    it('are one file under one key, whole and in parts alike', async () => {
      const { upload_url } = await uploadUrl({ files: 5 })
      const same = { path: 'a.txt', key: 'same', size: '5' }
      const { parts } = await missing(upload_url, same)
      expect((await sendPart(upload_url, parts[0], 'hello')).status).toBe(204)
      const answers = await Promise.all(
        Array.from({ length: 8 }, (_, n) =>
          n % 2
            ? step(upload_url, same)
            : send(upload_url, 'hello', { path: 'a.txt', key: 'same' })
        )
      )
      const files = await Promise.all(
        answers.map(async (answer) => {
          expect(answer.status).toBe(200)
          const { data } = await answer.json()
          return (data.file ?? data).id
        })
      )
      const [file] = await prisma.file.findMany()
      expect(files).toEqual(Array(8).fill(file.id))
      expect(await prisma.file.count()).toBe(1)
      expect(await stored()).toHaveLength(1)
      expect(await filesLeft(upload_url)).toBe(4)
    })

    it('open one session for each, and no more than the URL may leave unfinished', async () => {
      const { upload_url } = await uploadUrl()
      const starts = await Promise.all(
        Array.from({ length: 6 }, () => next(upload_url))
      )
      for (const start of starts) expect(start).toEqual(starts[0])
      expect(await prisma.agentUpload.count()).toBe(1)

      const others = await Promise.all(
        Array.from({ length: 25 }, (_, n) =>
          step(upload_url, { ...NAMED, key: `key ${n}` })
        )
      )
      expect(others.filter(({ ok }) => ok)).toHaveLength(20)
      expect(await prisma.agentUpload.count()).toBe(21)
    })

    it('in parts take one last place once', async () => {
      const { upload_url } = await uploadUrl()
      const files = ['a', 'b', 'c'].map((key) => ({
        path: `${key}.txt`,
        key,
        size: '1',
      }))
      for (const file of files) {
        const { parts } = await missing(upload_url, file)
        await sendPart(upload_url, parts[0], file.key)
      }
      const answers = await Promise.all(
        files.map((file) => step(upload_url, file))
      )
      expect(answers.map(({ status }) => status).sort()).toEqual([
        200, 409, 409,
      ])
      expect(await prisma.file.count()).toBe(1)
      expect(await stored()).toHaveLength(1)
    })
  })

  it('stores a file in parts as it does one sent whole, with all that its URL fixed', async () => {
    await folder('work', 'Work')
    await prisma.vaultTag.create({
      data: {
        id: 'invoices',
        userId: 'alex',
        name: 'Invoices',
        normalizedName: 'invoices',
      },
    })
    const { upload_url } = await uploadUrl({
      files: 2,
      keep_folders: false,
      folder: 'Work',
      tags: ['Invoices'],
      visibility: 'private',
      password: 'correct horse battery',
      expires_in: 'week',
      share_style: 'minimal',
    })
    const text = '{"total": 12}'
    await send(upload_url, text, { path: 'in/bill.json', key: 'whole' })
    const inParts = {
      path: 'in/bill.json',
      key: 'parts',
      size: String(text.length),
    }
    const { parts } = await missing(upload_url, inParts)
    await sendPart(upload_url, parts[0], text)
    await next(upload_url, inParts)

    const files = await prisma.file.findMany({
      include: { tags: { select: { tagId: true } } },
      orderBy: { uploadedAt: 'asc' },
    })
    expect(files).toHaveLength(2)
    const [whole, cut] = files.map(
      ({ id: _id, path: _path, urlPath: _url, ...file }) => file
    )
    expect(whole).toMatchObject({
      name: 'bill.json',
      mimeType: 'application/json',
      visibility: 'PRIVATE',
      folderId: 'work',
      tags: [{ tagId: 'invoices' }],
      uploadedByAgent: true,
      uploadOptions: { shareStyle: 'minimal', expiration: 'WEEK' },
    })
    const { verifyPassword } = await import('@/lib/security/password-hash')
    expect(await verifyPassword('correct horse battery', whole.password!)).toBe(
      true
    )
    // The week is counted from each upload, and not from the URL.
    const moments = {
      uploadedAt: expect.any(Date),
      uploadOptions: {
        ...(whole.uploadOptions as object),
        expiresAt: expect.any(String),
      },
    }
    expect(cut).toEqual({ ...whole, ...moments })
    expect(await prisma.vaultFolder.count()).toBe(1)
  })

  describe('the files of a download URL', () => {
    type Line = {
      id: string
      path: string
      size_bytes: number
      uploaded_at: string
      download_url: string
    }
    /** Its list as JSON Lines, one file each. */
    async function list<Extra>(url: string) {
      const response = await fetch(url)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe(
        'application/x-ndjson; charset=utf-8'
      )
      const text = await response.text()
      return text
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Line & Extra)
    }
    const statusOf = async (url: string, id: string) =>
      (await fetch(`${url}/files/${id}`)).status

    it('are those it was made for, and nobody else sees or opens another through it', async () => {
      await put('photo', { content: PNG, visibility: 'PRIVATE' })
      await put('other')
      await put('foreign', { userId: 'sam' })
      const { url, files, size_bytes } = await downloadUrl({
        files: ['photo', 'foreign'],
      })
      expect({ files, size_bytes }).toEqual({
        files: 1,
        size_bytes: PNG.length,
      })
      const [line, ...more] = await list(url)
      expect(more).toEqual([])
      expect(line).toMatchObject({
        id: 'photo',
        path: 'photo.txt',
        visibility: 'private',
        download_url: `${url}/files/photo`,
      })
      const sent = await fetch(line.download_url)
      expect(sent.status).toBe(200)
      expect(sent.headers.get('content-disposition')).toMatch(/^attachment;/)
      expect(sent.headers.get('cache-control')).toBe('no-store')
      expect(Buffer.from(await sent.arrayBuffer())).toEqual(PNG)
      // It is no visit and no download of a visitor.
      expect(
        await prisma.file.findUniqueOrThrow({ where: { id: 'photo' } })
      ).toMatchObject({ views: 0, downloads: 0 })
      for (const id of ['other', 'foreign', 'nothing'])
        expect(await statusOf(url, id)).toBe(404)

      await prisma.file.delete({ where: { id: 'photo' } })
      expect(await list(url)).toEqual([])
      expect(await statusOf(url, 'photo')).toBe(404)
    })

    it('are those its filters match when it is asked', async () => {
      await folder('work', 'Work')
      await put('first', { folderId: 'work' })
      await put('second')
      const { url, files } = await downloadUrl({ matching: { folder: 'Work' } })
      expect(files).toBe(1)
      expect(await list(url)).toMatchObject([
        { id: 'first', path: 'Work/first.txt' },
      ])
      await prisma.file.update({
        where: { id: 'first' },
        data: { folderId: null },
      })
      await prisma.file.update({
        where: { id: 'second' },
        data: { folderId: 'work' },
      })
      expect(await list(url)).toMatchObject([
        { id: 'second', path: 'Work/second.txt' },
      ])
      expect(await statusOf(url, 'first')).toBe(404)
      expect(await statusOf(url, 'second')).toBe(200)
    })

    it('carry the text read from images when that is asked for', async () => {
      await put('scan', {
        mimeType: 'image/png',
        ocrText: 'Total: 12',
        isOcrProcessed: true,
      })
      const { url } = await downloadUrl({ files: ['scan'] })
      const [plain] = await list(url)
      expect(plain).toMatchObject({ image_text: 'available' })
      expect(plain).not.toHaveProperty('ocr_text')
      expect(await list(`${url}?ocr_text=1`)).toMatchObject([
        { ocr_text: 'Total: 12' },
      ])
    })

    it('are all listed however many there are, each under a path of its own', async () => {
      await prisma.file.createMany({
        data: Array.from({ length: 1201 }, (_, index) => ({
          id: `file-${String(index).padStart(4, '0')}`,
          userId: 'alex',
          name: 'same.txt',
          path: `uploads/alex/${index}`,
          urlPath: `/alex/${index}`,
          mimeType: 'text/plain',
          size: 1,
        })),
      })
      const { url, files } = await downloadUrl({ matching: {} })
      expect(files).toBe(1201)
      const rows = await list(url)
      expect(rows.slice(0, 2)).toMatchObject([
        { id: 'file-0000', path: 'same.txt' },
        { id: 'file-0001', path: 'same (2).txt' },
      ])
      expect(new Set(rows.map(({ path }) => path)).size).toBe(1201)

      // The command is told the same, and that nothing is missing.
      const answer = await fetch(url, { headers: { Accept: 'text/plain' } })
      const lines = rows.map(({ id, path, size_bytes, uploaded_at }) =>
        listLine({
          id,
          path,
          bytes: size_bytes,
          uploadedAt: new Date(uploaded_at),
        })
      )
      expect(await answer.text()).toBe(`\n${lines.join('')}end\n`)
    })

    it('are another account’s for a moderator, for as long as they are one', async () => {
      await settings({ administration: true })
      await folder('home', 'Home')
      await put('letter', {
        content: 'theirs',
        visibility: 'PRIVATE',
        folderId: 'home',
      })
      await put('own', { userId: 'sam' })
      const { url } = await downloadUrl(
        { account: 'alex', matching: {} },
        MODERATOR
      )
      // The owner's folders stay the owner's.
      expect(await list(url)).toMatchObject([
        { id: 'letter', path: 'letter.txt' },
      ])
      const sent = await fetch(`${url}/files/letter`)
      expect(await sent.text()).toBe('theirs')
      expect(await statusOf(url, 'own')).toBe(404)

      const ended = async () => {
        expect((await fetch(url)).status).toBe(404)
        expect(await statusOf(url, 'letter')).toBe(404)
      }
      await settings({ administration: false })
      await ended()
      await settings({ administration: true })
      expect(await statusOf(url, 'letter')).toBe(200)
      await prisma.role.update({
        where: { id: 'moderators' },
        data: { permissions: [] },
      })
      await ended()
    })
  })

  withShell('the command of create_download_url', () => {
    const run = (command: string) => runCommand(command, ['back'], disk)

    it('brings back a folder that was uploaded, and only what is missing the next time', async () => {
      const tree: Record<string, string | Buffer> = {
        ...Object.fromEntries(
          ODD_NAMES.map((name) => [`trip/${name}`, `in ${name}`])
        ),
        'trip/deep/er/notes.md': '# Notes\n',
        'trip/deep/empty.txt': '',
        'photo.png': PNG,
      }
      await writeTree(join(disk, 'out'), tree)
      const files = Object.keys(tree).length
      const upload = await uploadUrl({ files })
      await runCommand(upload.command, ['out/trip', 'out/photo.png'], disk)
      expect(await prisma.file.count()).toBe(files)

      const { command, url } = await downloadUrl({ matching: {} })
      expect(await run(command)).toMatchObject({
        code: 0,
        errors: '',
        summary: `${files} saved, 0 already there, 0 failed`,
      })
      // Every file is where its line says, with the bytes it went up with.
      const lines = (await (await fetch(url)).text())
        .split('\n')
        .filter(Boolean)
      const held = new Map(
        [...(await library()).values()].map(({ id, bytes }) => [
          id,
          told(bytes),
        ])
      )
      const back = await readTree(join(disk, 'back'))
      expect(back).toEqual(
        Object.fromEntries(
          lines.map((line) => {
            const { id, path } = JSON.parse(line)
            return [path, held.get(id)]
          })
        )
      )
      expect(back).toMatchObject(
        toldOf({
          'trip/two  spaces.txt': 'in two  spaces.txt',
          'trip/cost $HOME $(id) `id`.txt': 'in cost $HOME $(id) `id`.txt',
          'trip/-rf': 'in -rf',
          'trip/日本語 ünï.txt': 'in 日本語 ünï.txt',
          'trip/deep/er/notes.md': '# Notes\n',
          'trip/deep/empty.txt': '',
          'photo.png': PNG,
        })
      )

      await rm(join(disk, 'back/trip/deep'), { recursive: true })
      asked.length = 0
      expect(await run(command)).toMatchObject({
        code: 0,
        summary: `2 saved, ${files - 2} already there, 0 failed`,
      })
      // One of the two is empty, and takes no request.
      expect(asked).toEqual(['GET ', expect.stringMatching(/^GET \/files\//)])
      expect(await readTree(join(disk, 'back'))).toEqual(back)
    })

    it.each([
      ['in the middle', MiB, [`GET /files/big bytes=${MiB}-`]],
      ['after its last byte', 3 * MiB, []],
    ])(
      'carries on with a file that was cut off %s',
      async (_where, arrived, more) => {
        const big = randomBytes(3 * MiB)
        await put('big', { content: big, name: 'big.bin' })
        // Left by a run on this computer that is over.
        await writeTree(disk, {
          [`back/.flare..part/big.${hostname()}.99999990`]: big.subarray(
            0,
            arrived
          ),
        })
        const { command } = await downloadUrl({ files: ['big'] })
        asked.length = 0
        expect(await run(command)).toMatchObject({
          code: 0,
          summary: '1 saved, 0 already there, 0 failed',
        })
        expect(asked).toEqual(['GET ', ...more])
        expect(await readTree(join(disk, 'back'))).toEqual(
          toldOf({ 'big.bin': big })
        )
      }
    )

    it('fails when a file is gone from storage, or its URL has ended', async () => {
      await put('kept')
      await put('lost')
      const { command } = await downloadUrl({ matching: {} })
      await rm(join(home, 'uploads/alex/lost'), { recursive: true })
      expect(await run(command)).toMatchObject({
        code: 1,
        files: ['failed lost.txt', 'saved kept.txt'],
        summary: '1 saved, 0 already there, 1 failed',
      })
      await prisma.apiToken.update({
        where: { id: 'agent' },
        data: { revokedAt: new Date() },
      })
      expect(await run(command)).toMatchObject({
        code: 1,
        files: [],
        summary:
          'failed: the list of files did not arrive whole; the URL may have expired',
      })
    })

    it('saves files named like a folder, or like nothing a folder can hold', async () => {
      await folder('trip', 'Trip')
      await prisma.vaultFolder.create({
        data: {
          id: 'empty',
          userId: 'alex',
          name: 'Notes.txt',
          normalizedName: 'notes.txt',
          parentId: 'trip',
        },
      })
      await put('a', { name: 'inside.txt', folderId: 'trip' })
      await put('b', { name: 'trip' })
      await put('c', { name: 'notes.txt', folderId: 'trip' })
      await put('d', { name: '.' })
      await put('e', { name: '...' })
      const { command } = await downloadUrl({ matching: {} })
      expect(await run(command)).toMatchObject({
        code: 0,
        errors: '',
        summary: '5 saved, 0 already there, 0 failed',
      })
      expect(await readTree(join(disk, 'back'))).toEqual(
        toldOf({
          'Trip/inside.txt': 'a',
          'trip (2)': 'b',
          'Trip/notes (2).txt': 'c',
          download: 'd',
          'download (2)': 'e',
        })
      )
      expect(await run(command)).toMatchObject({
        code: 0,
        summary: '0 saved, 5 already there, 0 failed',
      })
    })

    it('saves files and folders whose names are too long for a disk', async () => {
      // Flare counts characters, and a disk bytes: three for each of these.
      const long = (characters: number) => '日'.repeat(characters)
      await folder('long', long(100))
      await put('a', { name: `${long(250)}1.txt`, folderId: 'long' })
      await put('b', { name: `${long(250)}2.txt`, folderId: 'long' })
      const { command } = await downloadUrl({ matching: {} })
      expect(await run(command)).toMatchObject({
        code: 0,
        errors: '',
        summary: '2 saved, 0 already there, 0 failed',
      })
      expect(await readTree(join(disk, 'back'))).toEqual(
        toldOf({
          [`${long(66)}/${long(65)}.txt`]: 'a',
          [`${long(66)}/${long(65)} (2).txt`]: 'b',
        })
      )
      expect(await run(command)).toMatchObject({
        summary: '0 saved, 2 already there, 0 failed',
      })
    })

    it('never takes one file for another whose name it has since got', async () => {
      const day = (date: number) => new Date(Date.UTC(2026, 11, date))
      for (const [index, id] of ['one', 'two', 'six'].entries())
        await put(id, { name: 'same.txt', uploadedAt: day(index + 1) })
      const { command } = await downloadUrl({ matching: {} })
      await run(command)
      const first = await readTree(join(disk, 'back'))
      // In the order of their IDs. All have three bytes.
      expect(first).toEqual(
        toldOf({
          'same.txt': 'one',
          'same (2).txt': 'six',
          'same (3).txt': 'two',
        })
      )
      await prisma.file.delete({ where: { id: 'one' } })
      expect(await run(command)).toMatchObject({
        code: 0,
        files: ['saved six same.txt', 'saved two same (2).txt'],
        summary: '2 saved, 0 already there, 0 failed',
      })
      expect(await readTree(join(disk, 'back'))).toEqual({
        ...first,
        ...toldOf({ 'six same.txt': 'six', 'two same (2).txt': 'two' }),
      })
      expect(await run(command)).toMatchObject({
        summary: '0 saved, 2 already there, 0 failed',
      })
    })
  })

  it('gives a new secret to one of several that fetch it at once', async () => {
    await prisma.role.update({
      where: { id: 'uploaders' },
      data: { permissions: ['files.upload', 'tokens.manage'] },
    })
    await prisma.apiToken.update({
      where: { id: 'agent' },
      data: { scopes: { push: 'integrations:write' } },
    })
    const made = await call<{ secret_url: string; token: { id: string } }>(
      'save_api_token',
      { name: 'Laptop' }
    )
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => fetch(made.secret_url))
    )
    expect(answers.map(({ status }) => status).sort()).toEqual([
      200, 404, 404, 404, 404,
    ])
    const secret = (await answers.find(({ ok }) => ok)!.text()).trim()
    // Neither the call that made it nor the log holds it.
    await audit.auditSettled()
    expect(JSON.stringify([made, events])).not.toContain(secret)
    expect(
      await prisma.apiToken.findUniqueOrThrow({ where: { id: made.token.id } })
    ).toMatchObject({ name: 'Laptop', hash: tokens.hashApiToken(secret) })
  })
})
