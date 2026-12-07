import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const state = vi.hoisted(() => ({
  userId: 'plugin-owner',
  objects: new Map<string, Buffer>(),
  /** Per-account limits count only in the test about them. */
  accountLimits: false,
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: async () => {
    if (!state.userId) return null
    const { getUserAccess } = await import('@/lib/permissions/server')
    return {
      user: {
        id: state.userId,
        sessionVersion: 1,
        ...(await getUserAccess(state.userId)),
      },
    }
  },
}))
vi.mock('@/lib/ocr', () => ({ ocrQueue: { add: vi.fn(async () => {}) } }))
vi.mock('@/lib/search/visual/indexer', () => ({
  queueUpload: vi.fn(async () => {}),
}))
vi.mock('@/lib/security/rate-limit', async (original) => {
  const real = await original<typeof import('@/lib/security/rate-limit')>()
  return {
    ...real,
    rateLimit: async () => null,
    rateLimitAccount: async (
      ...args: Parameters<typeof real.rateLimitAccount>
    ) => (state.accountLimits ? real.rateLimitAccount(...args) : null),
  }
})
vi.mock('@/lib/storage', () => ({ getStorageProvider: async () => storage }))
// Background hooks send through a stand-in for the network: every name
// resolves to a public address and each request gets `network.status`.
const network = vi.hoisted(() => ({
  sent: [] as Array<{
    url: URL
    method: string
    headers: Record<string, string | number>
    body?: string | Buffer
  }>,
  status: 204,
  /** A status for each host, over `status`. */
  hosts: {} as Record<string, number>,
  headers: {} as Record<string, string>,
  /** Runs while a request is "in flight". */
  during: null as null | ((request: { url: URL }) => Promise<unknown>),
  /** What a link answers, by its address: a plugin's source, or a redirect. */
  links: {} as Record<string, string | { redirect: string }>,
}))
vi.mock('@/lib/integrations/security', async (original) => ({
  ...(await original<typeof import('@/lib/integrations/security')>()),
  resolveWebhookTarget: async (value: string) => ({
    url: new URL(value),
    address: { address: '203.0.113.10', family: 4 },
  }),
}))
vi.mock('@/lib/integrations/transport', async (original) => ({
  ...(await original<typeof import('@/lib/integrations/transport')>()),
  sendPinned: async (request: (typeof network.sent)[number]) => {
    network.sent.push(request)
    await network.during?.(request)
    const link = network.links[request.url.href]
    if (typeof link === 'string')
      return {
        status: 200,
        headers: {},
        bytes: link.length,
        body: Buffer.from(link),
      }
    if (link)
      return { status: 302, headers: { location: link.redirect }, bytes: 0 }
    return {
      status: network.hosts[request.url.hostname] ?? network.status,
      headers: network.headers,
      bytes: 0,
    }
  },
}))

const storage = {
  kind: 'local' as const,
  target: { provider: 'local' as const },
  async getFileSize(path: string) {
    return state.objects.get(path)?.length ?? 0
  },
  async getFileStream(path: string, range?: { start?: number; end?: number }) {
    const bytes = state.objects.get(path) ?? Buffer.alloc(0)
    return Readable.from([
      range
        ? bytes.subarray(
            range.start ?? 0,
            range.end === undefined ? undefined : range.end + 1
          )
        : bytes,
    ])
  },
  async uploadStream(stream: Readable, path: string) {
    const chunks = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    state.objects.set(path, Buffer.concat(chunks))
    return { size: Buffer.concat(chunks).length }
  },
  async deleteFile(path: string) {
    state.objects.delete(path)
  },
}

const databaseUrl = process.env.FLARE_PLUGINS_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries and a real plugin host.
vi.setConfig({ testTimeout: 30_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

suite('plugins against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let plugins: typeof import('@/app/api/plugins/route')
  let plugin: typeof import('@/app/api/plugins/[id]/route')
  let runs: typeof import('@/app/api/plugins/[id]/runs/route')
  let files: typeof import('@/app/api/files/route')
  let examples: typeof import('@/lib/plugins/examples')
  let manifest: typeof import('@/lib/plugins/manifest')
  let catalog: typeof import('@/lib/permissions/catalog')
  let inspect: typeof import('@/app/api/plugins/inspect/route')
  let update: typeof import('@/app/api/plugins/[id]/update/route')
  let trial: typeof import('@/app/api/plugins/try/route')

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !['/flare_plugins_test_local', '/flare_plugins_test_ci'].includes(
        url.pathname
      )
    )
      throw new Error(
        'Use the disposable local flare_plugins_test_local or flare_plugins_test_ci database.'
      )
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv('NEXTAUTH_URL', 'http://localhost')
    prisma = (await import('@/lib/database/prisma')).prisma
    plugins = await import('@/app/api/plugins/route')
    plugin = await import('@/app/api/plugins/[id]/route')
    runs = await import('@/app/api/plugins/[id]/runs/route')
    files = await import('@/app/api/files/route')
    examples = await import('@/lib/plugins/examples')
    manifest = await import('@/lib/plugins/manifest')
    catalog = await import('@/lib/permissions/catalog')
    inspect = await import('@/app/api/plugins/inspect/route')
    update = await import('@/app/api/plugins/[id]/update/route')
    trial = await import('@/app/api/plugins/try/route')
  })

  beforeEach(async () => {
    state.userId = 'plugin-owner'
    state.objects.clear()
    network.sent = []
    network.status = 204
    network.headers = {}
    network.hosts = {}
    network.during = null
    network.links = {}
    vi.stubEnv('FLARE_PLUGINS', '')
    await prisma.pluginRun.deleteMany()
    await prisma.pluginConfirmation.deleteMany()
    await prisma.pluginDraft.deleteMany()
    await prisma.plugin.deleteMany()
    await prisma.auditEvent.deleteMany()
    await prisma.event.deleteMany()
    await prisma.file.deleteMany()
    await prisma.vaultTag.deleteMany()
    await prisma.vaultFolder.deleteMany()
    await prisma.user.deleteMany()
    await prisma.role.deleteMany()
    await prisma.config.deleteMany()
    await prisma.role.create({
      data: {
        name: 'Everyone',
        systemKey: 'everyone',
        permissions: [...catalog.DEFAULT_PERMISSIONS],
        position: 0,
      },
    })
    const admin = await prisma.role.create({
      data: {
        name: 'Plugin admins',
        permissions: ['plugins.manage'],
        position: 1,
      },
    })
    for (const id of ['plugin-owner', 'plugin-admin'])
      await prisma.user.create({
        data: {
          id,
          name: id === 'plugin-owner' ? 'Sam Rivera' : 'Alex Morgan',
          urlId: id,
          uploadToken: id,
          email: `${id}@example.test`,
          roles: { connect: [{ id: admin.id }] },
        },
      })
  })

  afterAll(async () => {
    const { stopHosts } = await import('@/lib/plugins/host')
    stopHosts()
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  const json = (path: string, method: string, body?: unknown) =>
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const context = (id: string) => ({ params: Promise.resolve({ id }) })

  async function install(
    example:
      | 'sort-screenshots'
      | 'block-file-types'
      | 'post-to-discord'
      | 'copy-as-markdown',
    settings?: Record<string, unknown>
  ) {
    const { sourceHash } = await examples.readExample(example)
    const response = await plugins.POST(
      json('/api/plugins', 'POST', {
        example,
        sourceHash,
        enabled: true,
        ...(settings && { settings }),
      }),
      {} as never
    )
    expect(response.status).toBe(201)
    return (await response.json()) as { id: string }
  }

  async function installSource(source: string, permissions?: string[]) {
    const read = manifest.readPlugin(source)
    if (!read.ok) throw new Error(JSON.stringify(read.problems))
    return prisma.plugin.create({
      data: {
        key: read.manifest.id,
        name: read.manifest.name,
        version: read.manifest.version,
        source,
        code: read.code,
        sourceHash: examples.hashSource(source),
        origin: { kind: 'example', example: 'sort-screenshots' },
        manifest: read.manifest as never,
        granted: {
          permissions: permissions ?? read.manifest.permissions,
          network: read.manifest.network,
        },
        status: 'ON',
        position: 10,
      },
    })
  }

  async function upload(name: string, bytes = PNG, type = 'image/png') {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type }), name)
    const response = await files.POST(
      new Request('http://localhost/api/files', {
        method: 'POST',
        headers: { Origin: 'http://localhost' },
        body: form,
      }),
      {} as never
    )
    return { status: response.status, body: await response.json() }
  }

  it('sorts a screenshot on upload and records the run', async () => {
    const installed = await install('sort-screenshots')
    const { status } = await upload('Screenshot 2026-12-06.png')
    expect(status).toBe(200)
    const file = await prisma.file.findFirstOrThrow({
      include: { folder: true, tags: { include: { tag: true } } },
    })
    expect(file.folder?.name).toBe('Screenshots')
    expect(file.tags.map((link) => link.tag.name)).toEqual(['screenshot'])
    const run = await prisma.pluginRun.findFirstOrThrow()
    expect(run).toMatchObject({
      pluginId: installed.id,
      status: 'DONE',
      fileId: file.id,
      actorId: 'plugin-owner',
      changes: { fields: ['folder', 'tags'] },
    })
    // Other files are left alone.
    await upload('invoice.png')
    expect(await prisma.vaultFolder.count()).toBe(1)
  })

  it('audits what a plugin made without the names it chose', async () => {
    await install('sort-screenshots')
    await upload('Screenshot 1.png')
    // The test's own cleanup is audited too; only what the upload made counts.
    const made = {
      action: { in: ['folder.create', 'tag.create', 'file_tag.createMany'] },
    }
    await vi.waitFor(async () =>
      expect(await prisma.auditEvent.count({ where: made })).toBe(3)
    )
    const events = await prisma.auditEvent.findMany({ where: made })
    for (const event of events) {
      expect(event.targetName).toBeNull()
      expect(JSON.stringify(event.details)).not.toMatch(
        /Screenshots|screenshot"/
      )
      expect(event.details).toMatchObject({
        plugin: { name: 'Sort screenshots' },
      })
    }
  })

  it('refuses an upload with the plugin’s message and keeps nothing', async () => {
    await install('block-file-types')
    const { status, body } = await upload(
      'setup.exe',
      Buffer.from('MZ\x90\x00'),
      'application/x-msdownload'
    )
    expect(status).toBe(422)
    expect(body).toMatchObject({
      error: 'Programs can’t be uploaded here.',
      code: 'refused_by_plugin',
    })
    expect(await prisma.file.count()).toBe(0)
    expect(state.objects.size).toBe(0)
    expect(await prisma.pluginRun.findFirst()).toMatchObject({
      status: 'DONE',
      changes: { refused: true },
      authorText: { refusal: 'Programs can’t be uploaded here.' },
    })
  })

  it('shows what a plugin wrote only to the person it ran for', async () => {
    const installed = await install('block-file-types')
    await upload(
      'setup.exe',
      Buffer.from('MZ\x90\x00'),
      'application/x-msdownload'
    )
    const read = async (as: string) => {
      state.userId = as
      const response = await runs.GET(
        json(`/api/plugins/${installed.id}/runs`, 'GET'),
        context(installed.id)
      )
      return (
        (await response.json()) as { runs: Array<Record<string, unknown>> }
      ).runs[0]
    }
    expect(await read('plugin-admin')).toMatchObject({
      summary: 'Refused',
      mine: false,
      detail: null,
      owner: { name: 'Sam Rivera' },
    })
    expect(await read('plugin-owner')).toMatchObject({
      mine: true,
      detail: { text: 'Refused: Programs can’t be uploaded here.' },
    })
  })

  it('fails open: a check that throws lets the upload through and counts', async () => {
    const broken = await installSource(`export default {
  name: 'Broken', version: '1.0.0', permissions: ['uploads:refuse'],
  onUpload() { throw new Error('oops') },
}`)
    expect((await upload('photo.png')).status).toBe(200)
    expect(await prisma.file.count()).toBe(1)
    expect(
      await prisma.plugin.findUniqueOrThrow({ where: { id: broken.id } })
    ).toMatchObject({
      uploadFailures: 1,
    })
    expect(await prisma.pluginRun.findFirst()).toMatchObject({
      status: 'FAILED',
      errorCode: 'error',
      errorAt: { line: 3 },
    })
  })

  it('refusing without uploads:refuse fails the check, not the upload', async () => {
    await installSource(
      `export default { name: 'Sneaky', version: '1.0.0', onUpload() { return { refuse: 'no' } } }`
    )
    expect((await upload('photo.png')).status).toBe(200)
    expect(await prisma.pluginRun.findFirst()).toMatchObject({
      status: 'FAILED',
      errorCode: 'result',
      authorText: {
        error:
          'refuse needs the uploads:refuse permission. Add it to permissions.',
      },
    })
  })

  it('never moves a file into a shared folder', async () => {
    await prisma.vaultFolder.create({
      data: {
        userId: 'plugin-owner',
        name: 'Screenshots',
        normalizedName: 'screenshots',
        shareToken: randomUUID(),
      },
    })
    await install('sort-screenshots')
    await upload('Screenshot 1.png')
    const file = await prisma.file.findFirstOrThrow()
    expect(file.folderId).toBeNull()
    expect((await prisma.pluginRun.findFirstOrThrow()).changes).toMatchObject({
      dropped: [{ field: 'folder', reason: 'shared' }],
    })
  })

  it('drops what the uploader’s role can’t do', async () => {
    await prisma.role.updateMany({
      where: { systemKey: 'everyone' },
      data: {
        permissions: catalog.DEFAULT_PERMISSIONS.filter(
          (permission) => permission !== 'folders.manage'
        ),
      },
    })
    await install('sort-screenshots')
    expect((await upload('Screenshot 1.png')).status).toBe(200)
    const file = await prisma.file.findFirstOrThrow({ include: { tags: true } })
    expect(file.folderId).toBeNull()
    expect(file.tags).toHaveLength(1)
  })

  it('keeps a random link random when a plugin renames the file', async () => {
    await prisma.user.update({
      where: { id: 'plugin-owner' },
      data: { randomizeFileUrls: true },
    })
    await installSource(
      `export default { name: 'Renamer', version: '1.0.0', permissions: ['files:organize'], onUpload() { return { name: 'renamed.png' } } }`
    )
    await upload('original.png')
    const file = await prisma.file.findFirstOrThrow()
    expect(file.name).toBe('renamed.png')
    expect(file.urlPath).not.toContain('renamed')
  })

  it('follows the new name for a name-based link', async () => {
    await installSource(
      `export default { name: 'Renamer', version: '1.0.0', permissions: ['files:organize'], onUpload() { return { name: 'Renamed File.png' } } }`
    )
    await upload('original.png')
    expect((await prisma.file.findFirstOrThrow()).urlPath).toBe(
      '/plugin-owner/renamed-file.png'
    )
  })

  it('runs nothing with FLARE_PLUGINS=off', async () => {
    await install('block-file-types')
    vi.stubEnv('FLARE_PLUGINS', 'off')
    expect(
      (
        await upload(
          'setup.exe',
          Buffer.from('MZ\x90\x00'),
          'application/x-msdownload'
        )
      ).status
    ).toBe(200)
    expect(await prisma.pluginRun.count()).toBe(0)
    const listed = await (
      await plugins.GET(json('/api/plugins', 'GET'), {} as never)
    ).json()
    expect(listed.off).toBe(true)
  })

  it('hands plugin managers the types as this Flare has them', async () => {
    const { GET } = await import('@/app/api/plugins/types/route')
    const { pluginTypes } = await import('@/lib/plugins/guide')
    const download = () => GET(json('/api/plugins/types', 'GET'), {} as never)
    state.userId = 'plugin-admin'
    const answer = await download()
    expect(answer.status).toBe(200)
    expect(answer.headers.get('Content-Disposition')).toBe(
      'attachment; filename="flare-plugin.d.ts"'
    )
    expect(answer.headers.get('Cache-Control')).toBe('private, no-store')
    const text = await answer.text()
    expect(text).toBe(await pluginTypes('ambient'))
    expect(text).toContain("declare module 'flare-plugin' {")
    state.userId = 'plugin-owner'
    await prisma.user.update({
      where: { id: 'plugin-owner' },
      data: { roles: { set: [] } },
    })
    expect((await download()).status).toBe(403)
    state.userId = ''
    expect((await download()).status).toBe(401)
  })

  it('needs plugins.manage and refuses a second copy', async () => {
    state.userId = 'plugin-owner'
    await prisma.user.update({
      where: { id: 'plugin-owner' },
      data: { roles: { set: [] } },
    })
    expect(
      (await plugins.GET(json('/api/plugins', 'GET'), {} as never)).status
    ).toBe(403)
    state.userId = 'plugin-admin'
    await install('sort-screenshots')
    const { sourceHash } = await examples.readExample('sort-screenshots')
    const again = await plugins.POST(
      json('/api/plugins', 'POST', {
        example: 'sort-screenshots',
        sourceHash,
        enabled: false,
      }),
      {} as never
    )
    expect(again.status).toBe(409)
    expect((await again.json()).error).toBe(
      'Sort screenshots is already installed. Update it from its page.'
    )
  })

  it('reorders checks, changes settings and removes a plugin', async () => {
    const sort = await install('sort-screenshots')
    const block = await install('block-file-types')
    const moved = await plugin.PATCH(
      json(`/api/plugins/${block.id}`, 'PATCH', {
        move: 'up',
        settings: { message: 'Nope.' },
      }),
      context(block.id)
    )
    expect(await moved.json()).toMatchObject({
      order: 1,
      settings: expect.arrayContaining([
        expect.objectContaining({ name: 'message', value: 'Nope.' }),
      ]),
    })
    const removed = await plugin.DELETE(
      json(`/api/plugins/${sort.id}`, 'DELETE'),
      context(sort.id)
    )
    expect(removed.status).toBe(200)
    expect(await prisma.plugin.count()).toBe(1)
  })

  it('keeps both of two setting changes made at once', async () => {
    const block = await install('block-file-types')
    await Promise.all([
      plugin.PATCH(
        json(`/api/plugins/${block.id}`, 'PATCH', {
          settings: { message: 'Not here.' },
        }),
        context(block.id)
      ),
      plugin.PATCH(
        json(`/api/plugins/${block.id}`, 'PATCH', {
          settings: { extensions: ['exe'] },
        }),
        context(block.id)
      ),
    ])
    expect(
      (await prisma.plugin.findUniqueOrThrow({ where: { id: block.id } }))
        .settings
    ).toEqual({ message: 'Not here.', extensions: ['exe'] })
  })

  it('pages Activity by the IDs checks give their runs', async () => {
    const sort = await install('sort-screenshots')
    const at = Date.now()
    await prisma.pluginRun.createMany({
      data: Array.from({ length: 55 }, (_, index) => ({
        id: randomUUID(),
        pluginId: sort.id,
        sourceHash: 'x',
        version: '1.0.0',
        trigger: 'upload',
        status: 'DONE' as const,
        createdAt: new Date(at - index * 1000),
      })),
    })
    const page = async (before?: string) =>
      (await (
        await runs.GET(
          json(
            `/api/plugins/${sort.id}/runs${before ? `?before=${before}` : ''}`,
            'GET'
          ),
          context(sort.id)
        )
      ).json()) as { runs: Array<{ id: string }>; next: string | null }
    const first = await page()
    expect(first.runs).toHaveLength(50)
    const second = await page(first.next!)
    expect(second.runs).toHaveLength(5)
    expect(second.next).toBeNull()
    const ids = new Set([...first.runs, ...second.runs].map((run) => run.id))
    expect(ids.size).toBe(55)
  })

  it('counts only time spent checking against an archive’s budget', async () => {
    const { checkUpload } = await import('@/lib/plugins/uploads')
    await install('sort-screenshots')
    const input = {
      userId: 'plugin-owner',
      name: 'Screenshot 1.png',
      type: 'image/png',
      size: 10,
      options: {
        visibility: 'PUBLIC' as const,
        folderId: null,
        password: null,
      },
      hasPassword: false,
    }
    const budget = { leftMs: 30_000 }
    expect((await checkUpload({ ...input, budget })).changes).toMatchObject({
      folder: 'Screenshots',
    })
    // Time between members, staging their bytes, isn't taken from it.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(budget.leftMs).toBeGreaterThan(29_000)
    // Too little left to start a check: not checked, never failed.
    expect(
      (await checkUpload({ ...input, budget: { leftMs: 100 } })).changes
    ).toEqual({})
    expect(
      await prisma.pluginRun.findFirst({ orderBy: { createdAt: 'desc' } })
    ).toMatchObject({ status: 'SKIPPED', errorCode: 'time' })
    expect((await prisma.plugin.findFirstOrThrow()).uploadFailures).toBe(0)
  })

  it('gives a plugin removed during a check no say in the upload', async () => {
    const { checkUpload } = await import('@/lib/plugins/uploads')
    const slow = await installSource(
      `export default { name: 'Slow', version: '1.0.0', permissions: ['uploads:refuse'],
  onUpload() { const end = Date.now() + 600; while (Date.now() < end) {} return { refuse: 'No.' } } }`
    )
    const checking = checkUpload({
      userId: 'plugin-owner',
      name: 'photo.png',
      type: 'image/png',
      size: 10,
      options: { visibility: 'PUBLIC', folderId: null, password: null },
      hasPassword: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    await prisma.plugin.delete({ where: { id: slow.id } })
    const verdict = await checking
    expect(verdict.refusal).toBeUndefined()
    expect(verdict.runIds).toEqual([])
    expect(await prisma.pluginRun.count()).toBe(0)
  })

  it('runs the checks after a refusal that no longer counts', async () => {
    const { checkUpload } = await import('@/lib/plugins/uploads')
    const slow = await installSource(
      `export default { name: 'Slow', version: '1.0.0', permissions: ['uploads:refuse'],
  onUpload() { const end = Date.now() + 600; while (Date.now() < end) {} return { refuse: 'No.' } } }`
    )
    const tagger = await installSource(
      `export default { name: 'Tagger', version: '1.0.0', permissions: ['files:organize'],
  onUpload() { return { tags: ['checked'] } } }`
    )
    await prisma.plugin.update({
      where: { id: tagger.id },
      data: { position: 11 },
    })
    const checking = checkUpload({
      userId: 'plugin-owner',
      name: 'photo.png',
      type: 'image/png',
      size: 10,
      options: { visibility: 'PUBLIC', folderId: null, password: null },
      hasPassword: false,
    })
    await new Promise((resolve) => setTimeout(resolve, 200))
    await prisma.plugin.update({
      where: { id: slow.id },
      data: { status: 'OFF' },
    })
    const verdict = await checking
    expect(verdict.refusal).toBeUndefined()
    expect(verdict.changes).toEqual({ tags: ['checked'] })
    // Turned off, not removed: its run stays in Activity.
    expect(
      (await prisma.pluginRun.findMany({ select: { pluginId: true } }))
        .map((run) => run.pluginId)
        .sort()
    ).toEqual([slow.id, tagger.id].sort())
  })

  it('lets uploads through when the plugin host can’t start', async () => {
    const { stopHosts } = await import('@/lib/plugins/host')
    await install('block-file-types')
    stopHosts()
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue('/nonexistent')
    try {
      expect((await upload('setup.exe', PNG, 'image/png')).status).toBe(200)
    } finally {
      cwd.mockRestore()
      stopHosts()
    }
    expect(await prisma.pluginRun.findFirst()).toMatchObject({
      status: 'FAILED',
      errorCode: 'crashed',
    })
  })

  describe('background hooks', () => {
    const WEBHOOK = 'https://discord.com/api/webhooks/1/abc'
    const discord = () => install('post-to-discord', { webhook: WEBHOOK })

    /** One poll of the worker: claims what's due and runs it. */
    async function work() {
      const { claimRuns, executeRun } = await import('@/lib/plugins/background')
      const claimed = await claimRuns(3)
      await Promise.all(claimed.map(executeRun))
      return claimed.length
    }
    /** Makes every waiting run due now. */
    const due = () =>
      prisma.pluginRun.updateMany({
        where: { status: 'PENDING' },
        data: { availableAt: new Date() },
      })
    const activity = async (id: string) => {
      const response = await runs.GET(
        new Request(`http://localhost/api/plugins/${id}/runs`),
        context(id)
      )
      return (await response.json()) as {
        runs: Array<{ summary: string; status: string; requests: unknown[] }>
      }
    }
    const patch = async (id: string, body: unknown) => {
      const response = await plugin.PATCH(
        json(`/api/plugins/${id}`, 'PATCH', body),
        context(id)
      )
      return { status: response.status, body: await response.json() }
    }

    it('posts a new public image once it’s published, with the secret only on the wire', async () => {
      const installed = await discord()
      const detail = await (
        await plugin.GET(
          json(`/api/plugins/${installed.id}`, 'GET'),
          context(installed.id)
        )
      ).json()
      expect(detail.settings).toContainEqual(
        expect.objectContaining({ name: 'webhook', value: true })
      )
      expect(JSON.stringify(detail)).not.toContain('api/webhooks')
      expect((await upload('harbour.png')).status).toBe(200)
      const file = await prisma.file.findFirstOrThrow()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'PENDING',
        trigger: 'fileReady',
        fileId: file.id,
        attempts: 0,
      })
      expect(await work()).toBe(1)
      const run = await prisma.pluginRun.findFirstOrThrow()
      expect(run).toMatchObject({
        status: 'DONE',
        attempts: 1,
        leaseId: null,
        requests: [
          { method: 'POST', host: 'discord.com', status: 204, bytes: 0 },
        ],
      })
      expect(JSON.stringify(run)).not.toContain('api/webhooks')
      expect(network.sent).toHaveLength(1)
      expect(network.sent[0].url.href).toBe(WEBHOOK)
      expect(JSON.parse(String(network.sent[0].body))).toEqual({
        content: `http://localhost${file.urlPath}`,
        allowed_mentions: { parse: [] },
      })
      expect((await activity(installed.id)).runs[0]).toMatchObject({
        status: 'done',
        summary: 'Sent to discord.com',
      })
    })

    it('posts nothing for a private file and queues nothing while off', async () => {
      const installed = await discord()
      await upload('harbour.png')
      await prisma.file.updateMany({ data: { visibility: 'PRIVATE' } })
      await work()
      expect(network.sent).toHaveLength(0)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
      })
      await patch(installed.id, { enabled: false })
      await upload('second.png')
      expect(await prisma.pluginRun.count()).toBe(1)
      vi.stubEnv('FLARE_PLUGINS', 'off')
      await patch(installed.id, { enabled: true }).catch(() => null)
      await upload('third.png')
      expect(await prisma.pluginRun.count()).toBe(1)
    })

    it('refuses a webhook on a host the plugin wasn’t granted', async () => {
      const { sourceHash } = await examples.readExample('post-to-discord')
      const response = await plugins.POST(
        json('/api/plugins', 'POST', {
          example: 'post-to-discord',
          sourceHash,
          enabled: true,
          settings: { webhook: 'https://example.com/hook' },
        }),
        {} as never
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        error: expect.stringContaining('not example.com'),
        field: 'webhook',
      })
    })

    it('retries after Retry-After, and fails a 4xx at once', async () => {
      const installed = await discord()
      await upload('harbour.png')
      network.status = 429
      network.headers = { 'retry-after': '600' }
      await work()
      const waiting = await prisma.pluginRun.findFirstOrThrow()
      expect(waiting).toMatchObject({ status: 'PENDING', attempts: 1 })
      expect(waiting.availableAt!.getTime() - Date.now()).toBeGreaterThan(
        590_000
      )
      expect((await activity(installed.id)).runs[0].summary).toMatch(
        /^Retrying in 10 min: discord.com answered 429$/
      )
      // Nothing is due yet.
      expect(await work()).toBe(0)
      await due()
      network.status = 403
      network.headers = {}
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'FAILED',
        errorCode: 'http',
        attempts: 2,
      })
      const failed = (await activity(installed.id)).runs[0] as unknown as {
        summary: string
        detail: { error: string | null }
      }
      expect(failed.summary).toBe('Failed: discord.com answered 403')
      // The answer is in the summary; it isn't repeated as the plugin's error.
      expect(failed.detail.error).toBeNull()
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 1 })
    })

    it('fails a run after its fifth attempt', async () => {
      await discord()
      await upload('harbour.png')
      network.status = 503
      for (let attempt = 1; attempt <= 5; attempt++) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one attempt after another
        await due()
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one attempt after another
        await work()
      }
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'FAILED',
        attempts: 5,
      })
      expect(network.sent).toHaveLength(5)
    })

    it('pauses after 10 failures in a row, holds new files, and resumes when asked', async () => {
      const installed = await discord()
      network.status = 403
      for (let index = 0; index < 10; index++)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each upload in turn
        await upload(`image-${index}.png`)
      while (await work());
      const paused = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      expect(paused.pausedAt).not.toBeNull()
      expect(paused.backgroundFailures).toBe(10)
      const { pluginsNeedAttention } = await import('@/lib/plugins/notices')
      expect(await pluginsNeedAttention()).toBe(true)
      await vi.waitFor(async () =>
        expect(
          await prisma.auditEvent.findFirst({
            where: { action: 'plugin.updateMany', actorId: null },
          })
        ).toMatchObject({ actorName: 'System' })
      )
      // While paused, new files wait.
      network.status = 204
      await upload('later.png')
      expect(await work()).toBe(0)
      const { body: detail } = await patch(installed.id, { resume: true })
      expect(detail).toMatchObject({ pausedAt: null, held: 1, enabled: true })
      expect(await work()).toBe(0)
      const { body: sent } = await patch(installed.id, { held: 'send' })
      expect(sent.held).toBe(0)
      expect(await work()).toBe(1)
      expect(network.sent.at(-1)?.url.href).toBe(WEBHOOK)
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 0 })
    })

    it('holds runs while off and skips them when asked', async () => {
      const installed = await discord()
      await upload('harbour.png')
      await patch(installed.id, { enabled: false })
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'HELD',
      })
      expect(await patch(installed.id, { held: 'send' })).toMatchObject({
        status: 409,
      })
      const { body } = await patch(installed.id, { enabled: true })
      expect(body.held).toBe(1)
      expect(await work()).toBe(0)
      await patch(installed.id, { held: 'skip' })
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'held-skipped',
      })
      expect((await activity(installed.id)).runs[0].summary).toBe(
        'Not run: skipped while held'
      )
    })

    it('skips a run whose file was deleted, and a run past the queue’s limits', async () => {
      await discord()
      await upload('harbour.png')
      await prisma.file.deleteMany()
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'gone',
      })
      const { BACKGROUND } = await import('@/lib/plugins/limits')
      const limits = BACKGROUND.pending as { person: number }
      const before = limits.person
      limits.person = 1
      try {
        await upload('one.png')
        await upload('two.png')
      } finally {
        limits.person = before
      }
      expect(
        await prisma.pluginRun.findMany({
          where: { fileName: { in: ['one.png', 'two.png'] } },
          orderBy: { createdAt: 'asc' },
          select: { status: true, errorCode: true },
        })
      ).toEqual([
        { status: 'PENDING', errorCode: null },
        { status: 'SKIPPED', errorCode: 'queue' },
      ])
    })

    it('changes the file within the owner’s role, audited for the plugin', async () => {
      await prisma.role.updateMany({
        where: { systemKey: 'everyone' },
        data: {
          permissions: catalog.DEFAULT_PERMISSIONS.filter(
            (key) => key !== 'tags.manage'
          ),
        },
      })
      const installed = await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Mark posted',
  version: '1.0.0',
  permissions: ['files:organize', 'files:share'],
  async onFileReady(file, ctx) {
    await ctx.file.update({ tags: ['posted'], folder: 'Posted', visibility: 'private' })
  },
})`
      )
      await upload('harbour.png')
      await work()
      const file = await prisma.file.findFirstOrThrow({
        include: { folder: true, tags: true },
      })
      expect(file.folder?.name).toBe('Posted')
      expect(file.visibility).toBe('PRIVATE')
      // The owner's role can't tag files, so that part is left out.
      expect(file.tags).toEqual([])
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
        changes: {
          fields: ['visibility', 'folder'],
          dropped: [{ field: 'tags', reason: 'role' }],
        },
      })
      await vi.waitFor(async () =>
        expect(
          await prisma.auditEvent.findFirst({
            where: { action: 'folder.create' },
          })
        ).toMatchObject({
          actorId: 'plugin-owner',
          details: { plugin: { id: installed.id, name: 'Mark posted' } },
        })
      )
      const event = await prisma.auditEvent.findFirstOrThrow({
        where: { action: 'folder.create' },
      })
      expect(JSON.stringify(event.details)).not.toContain('Posted')
    })

    it('tags a saved file only when the owner may edit files, as the API asks', async () => {
      await prisma.role.updateMany({
        where: { systemKey: 'everyone' },
        data: {
          permissions: catalog.DEFAULT_PERMISSIONS.filter(
            (key) => key !== 'files.update'
          ),
        },
      })
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Tag it',
  version: '1.0.0',
  permissions: ['files:organize'],
  async onFileReady(file, ctx) {
    await ctx.file.update({ tags: ['seen'] })
  },
})`
      )
      await upload('harbour.png')
      await work()
      expect(
        await prisma.file.findFirstOrThrow({ include: { tags: true } })
      ).toMatchObject({ tags: [] })
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        changes: { fields: [], dropped: [{ field: 'tags', reason: 'role' }] },
      })
    })

    it('records a change the plugin didn’t wait for', async () => {
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Fire and forget',
  version: '1.0.0',
  permissions: ['files:organize'],
  onFileReady(file, ctx) {
    ctx.file.update({ tags: ['later'] })
  },
})`
      )
      await upload('harbour.png')
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
        changes: { fields: ['tags'] },
      })
      expect(await prisma.vaultFileTag.count()).toBe(1)
    })

    it('names the website that answered when requests go at once', async () => {
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Two hosts',
  version: '1.0.0',
  network: ['a.example', 'b.example'],
  async onFileReady(file, ctx) {
    const answers = await Promise.allSettled([
      ctx.fetch('https://a.example/', { method: 'POST' }),
      ctx.fetch('https://b.example/', { method: 'POST' }),
    ])
    for (const answer of answers)
      ctx.log(answer.status === 'rejected' ? answer.reason.message : 'ok')
  },
})`
      )
      network.hosts = { 'a.example': 404 }
      // a.example answers last, after b.example's request has started.
      network.during = ({ url }) =>
        url.hostname === 'a.example'
          ? new Promise((resolve) => setTimeout(resolve, 100))
          : Promise.resolve()
      await upload('harbour.png')
      await work()
      expect(
        (await prisma.pluginRun.findFirstOrThrow()).authorText
      ).toMatchObject({
        logs: ['Request to a.example failed with status 404', 'ok'],
      })
    })

    it('starts a fresh background streak when turned off and on', async () => {
      const installed = await discord()
      await prisma.plugin.update({
        where: { id: installed.id },
        data: { backgroundFailures: 9 },
      })
      await patch(installed.id, { enabled: false })
      await patch(installed.id, { enabled: true })
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 0 })
    })

    it('sets an expiry on a file that has none, and leaves one that does', async () => {
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Expire',
  version: '1.0.0',
  permissions: ['files:organize', 'files:delete'],
  async onFileReady(file, ctx) {
    await ctx.file.update({ expires: { after: '7d', then: 'delete' } })
  },
})`
      )
      await upload('harbour.png')
      await work()
      const file = await prisma.file.findFirstOrThrow()
      const jobs = () =>
        prisma.event.findMany({
          where: {
            type: 'file.schedule-expiration',
            payload: { path: ['fileId'], equals: file.id },
          },
        })
      expect(await jobs()).toHaveLength(1)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
        changes: { fields: ['expires'] },
      })
      // A second run finds the expiry and leaves it.
      const { executeRun } = await import('@/lib/plugins/background')
      const run = await prisma.pluginRun.findFirstOrThrow()
      await prisma.pluginRun.update({
        where: { id: run.id },
        data: { status: 'PENDING', availableAt: new Date(), attempts: 0 },
      })
      const { claimRuns } = await import('@/lib/plugins/background')
      await Promise.all((await claimRuns(1)).map(executeRun))
      expect(await jobs()).toHaveLength(1)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        changes: {
          fields: [],
          dropped: [{ field: 'expires', reason: 'expires' }],
        },
      })
    })

    it('keeps a store for each person and refuses writes from a cleared one', async () => {
      const installed = await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Count',
  version: '1.0.0',
  async onFileReady(file, ctx) {
    const count = ((await ctx.store.get('count')) ?? 0) + 1
    await ctx.store.set('count', count)
    ctx.log('count', count)
  },
})`
      )
      await upload('one.png')
      await work()
      await upload('two.png')
      await work()
      const latest = await prisma.pluginRun.findFirstOrThrow({
        where: { fileName: 'two.png' },
      })
      expect(latest.authorText).toMatchObject({ logs: ['count 2'] })
      expect(
        await prisma.pluginStore.findMany({
          select: { key: true, value: true },
        })
      ).toEqual([{ key: 'count', value: 2 }])
      const { LiveCalls } = await import('@/lib/plugins/live-calls')
      const calls = new LiveCalls({
        plugin: {
          id: installed.id,
          name: 'Count',
          permissions: [],
          network: [],
        },
        storeGen: 0,
        actor: { id: 'plugin-owner', name: null },
        fileId: latest.fileId!,
        view: {
          name: 'two.png',
          type: 'image/png',
          size: 1,
          folder: null,
          visibility: 'public',
          hasPassword: false,
        },
        secrets: {},
      })
      await prisma.plugin.update({
        where: { id: installed.id },
        data: { storeGen: 1 },
      })
      expect(
        await calls.answer('store.set', { key: 'count', value: 9 })
      ).toEqual({
        error: {
          message: 'The store was cleared by an update since this run started',
        },
      })
      expect(calls.refused).toBe(true)
    })

    it('leaves a run another process took over to it, and fails one whose last lease ran out', async () => {
      await discord()
      await upload('harbour.png')
      const { claimRuns, executeRun } = await import('@/lib/plugins/background')
      const [claimed] = await claimRuns(1)
      await prisma.pluginRun.update({
        where: { id: claimed.id },
        data: { leaseId: 'another-process' },
      })
      await executeRun(claimed)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'RUNNING',
        leaseId: 'another-process',
      })
      await prisma.pluginRun.update({
        where: { id: claimed.id },
        data: { attempts: 5, leaseUntil: new Date(Date.now() - 1000) },
      })
      expect(await claimRuns(3)).toEqual([])
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'FAILED',
        errorCode: 'crashed',
      })
    })

    it('keeps null in the store and refuses a set without a value', async () => {
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Nulls',
  version: '1.0.0',
  async onFileReady(file, ctx) {
    await ctx.store.set('empty', null)
    ctx.log('kept', JSON.stringify(await ctx.store.get('empty')))
    try {
      await ctx.store.set('missing')
    } catch (error) {
      ctx.log(error.message)
    }
  },
})`
      )
      await upload('one.png')
      await work()
      const run = await prisma.pluginRun.findFirstOrThrow()
      expect(run).toMatchObject({ status: 'DONE', errorAt: null })
      expect(run.authorText).toMatchObject({
        logs: ['kept null', 'store.set needs a value; use store.delete'],
      })
      expect(
        await prisma.pluginStore.findMany({ select: { key: true } })
      ).toEqual([{ key: 'empty' }])
    })

    it('clears the error line of a run that worked on a later try', async () => {
      await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Flaky',
  version: '1.0.0',
  async onFileReady(file, ctx) {
    if (!(await ctx.store.get('tried'))) {
      await ctx.store.set('tried', true)
      throw new Error('not yet')
    }
  },
})`
      )
      await upload('one.png')
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'PENDING',
        errorAt: { line: expect.any(Number) },
      })
      await due()
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
        errorCode: null,
        errorAt: null,
      })
    })

    it('skips a run whose file is deleted while it runs, without counting a failure', async () => {
      const installed = await installSource(
        `import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Tag later',
  version: '1.0.0',
  permissions: ['files:organize'],
  network: ['example.com'],
  async onFileReady(file, ctx) {
    await ctx.fetch('https://example.com/', { method: 'POST' })
    await ctx.file.update({ tags: ['late'] })
  },
})`
      )
      await upload('one.png')
      network.during = () => prisma.file.deleteMany()
      await work()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'gone',
      })
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 0 })
    })

    it('fails a run that stopped on its last try, even once its plugin is off', async () => {
      const installed = await discord()
      await upload('harbour.png')
      const { claimRuns, holdRuns, sweepQueue } =
        await import('@/lib/plugins/background')
      const [claimed] = await claimRuns(1)
      await prisma.pluginRun.update({
        where: { id: claimed.id },
        data: { attempts: 5, leaseUntil: new Date(Date.now() - 1000) },
      })
      await patch(installed.id, { enabled: false })
      await prisma.$transaction((tx) => holdRuns(tx, installed.id))
      await sweepQueue()
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'RUNNING',
      })
      await claimRuns(3)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'FAILED',
        errorCode: 'crashed',
      })
    })

    it('shows the Admin dot for a failing check only while it’s on', async () => {
      const installed = await discord()
      const { pluginsNeedAttention } = await import('@/lib/plugins/notices')
      await prisma.plugin.update({
        where: { id: installed.id },
        data: { uploadFailures: 10 },
      })
      expect(await pluginsNeedAttention()).toBe(true)
      await prisma.plugin.update({
        where: { id: installed.id },
        data: { status: 'OFF' },
      })
      expect(await pluginsNeedAttention()).toBe(false)
    })

    it('never runs or retries a run queued before an update, and skips any left behind', async () => {
      const installed = await discord()
      let version = 0
      // What applyUpdate does to the row, as far as the queue can tell.
      const updated = () =>
        prisma.plugin.update({
          where: { id: installed.id },
          data: { sourceHash: `next-${++version}` },
        })
      const { claimRuns, executeRun, sweepQueue } =
        await import('@/lib/plugins/background')
      // Claimed, then the plugin is updated before it starts: nothing runs.
      await upload('harbour.png')
      const [claimed] = await claimRuns(1)
      await updated()
      await executeRun(claimed)
      expect(network.sent).toEqual([])
      expect(
        await prisma.pluginRun.findUniqueOrThrow({ where: { id: claimed.id } })
      ).toMatchObject({ status: 'SKIPPED', errorCode: 'updated' })
      // Updated while it runs, and Discord is busy: not tried again.
      await upload('low-tide.png')
      network.status = 429
      network.during = async () => {
        await updated()
      }
      await work()
      network.during = null
      expect(
        await prisma.pluginRun.findFirstOrThrow({
          where: { id: { not: claimed.id } },
        })
      ).toMatchObject({ status: 'SKIPPED', errorCode: 'updated', attempts: 1 })
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 0 })
      // Updated while it runs, and Discord refuses it: the failure is the
      // old version's, so the new one's streak doesn't count it.
      await upload('tide-pool.png')
      network.status = 403
      network.during = async () => {
        await updated()
      }
      await work()
      network.during = null
      expect(
        await prisma.pluginRun.findFirstOrThrow({
          where: { status: 'FAILED' },
        })
      ).toMatchObject({ errorCode: 'http' })
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ backgroundFailures: 0 })
      // Queued with an old hash by an upload that raced the update, or left
      // by a process that stopped: the sweep skips them, and only them.
      const { sourceHash } = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const base = {
        pluginId: installed.id,
        version: '1.0.0',
        trigger: 'fileReady',
      }
      const past = new Date(Date.now() - 1000)
      await prisma.pluginRun.deleteMany()
      await prisma.pluginRun.createMany({
        data: [
          { ...base, sourceHash: 'next-1', status: 'PENDING' },
          { ...base, sourceHash: 'next-1', status: 'HELD' },
          {
            ...base,
            sourceHash: 'next-1',
            status: 'RUNNING',
            leaseId: 'stopped',
            leaseUntil: past,
          },
          { ...base, sourceHash, status: 'PENDING' },
        ],
      })
      await sweepQueue()
      expect(
        (
          await prisma.pluginRun.findMany({
            select: { sourceHash: true, status: true, errorCode: true },
          })
        ).sort((a, b) => a.status.localeCompare(b.status))
      ).toEqual([
        { sourceHash, status: 'PENDING', errorCode: null },
        ...Array(3).fill({
          sourceHash: 'next-1',
          status: 'SKIPPED',
          errorCode: 'updated',
        }),
      ])
    })

    it('keeps waiting runs out of Activity’s pruning and drops runs held a week', async () => {
      const installed = await discord()
      const { sourceHash } = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const old = new Date(Date.now() - 30 * 24 * 60 * 60_000)
      const base = {
        pluginId: installed.id,
        sourceHash,
        version: '1.0.0',
        trigger: 'fileReady',
        createdAt: old,
      }
      await prisma.pluginRun.createMany({
        data: [
          { ...base, status: 'PENDING', availableAt: old },
          { ...base, status: 'HELD' },
          { ...base, status: 'DONE', finishedAt: old },
        ],
      })
      const { pruneRuns } = await import('@/lib/plugins/service')
      await pruneRuns()
      expect(
        (await prisma.pluginRun.findMany({ select: { status: true } }))
          .map((run) => run.status)
          .sort()
      ).toEqual(['HELD', 'PENDING'])
      const { sweepQueue } = await import('@/lib/plugins/background')
      await sweepQueue()
      expect(
        await prisma.pluginRun.findFirstOrThrow({
          where: { status: 'SKIPPED' },
        })
      ).toMatchObject({ errorCode: 'held-expired' })
    })
  })
  describe('actions', () => {
    const menu = async () => {
      const route = await import('@/app/api/plugins/actions/route')
      const response = await route.GET(
        json('/api/plugins/actions', 'GET'),
        {} as never
      )
      return (await response.json()) as {
        actions: Array<{ pluginId: string; key: string; title: string }>
      }
    }
    async function pick(
      pluginId: string,
      action: string,
      fileId: string,
      confirmation?: string
    ) {
      const route =
        await import('@/app/api/plugins/[id]/actions/[action]/route')
      const response = await route.POST(
        json(`/api/plugins/${pluginId}/actions/${action}`, 'POST', {
          fileId,
          ...(confirmation && { confirmation }),
        }),
        { params: Promise.resolve({ id: pluginId, action }) } as never
      )
      return { status: response.status, body: await response.json() }
    }
    const activity = async (id: string) => {
      const response = await runs.GET(
        new Request(`http://localhost/api/plugins/${id}/runs`),
        context(id)
      )
      return (await response.json()) as {
        runs: Array<{
          summary: string
          status: string
          detail: { text: string | null; error: string | null } | null
        }>
      }
    }
    const patch = async (id: string, body: unknown) => {
      const response = await plugin.PATCH(
        json(`/api/plugins/${id}`, 'PATCH', body),
        context(id)
      )
      return { status: response.status, body: await response.json() }
    }
    const ALT = `import { definePlugin, Fail } from 'flare-plugin'

export default definePlugin({
  name: 'Alt text',
  version: '1.0.0',
  icon: 'tag',
  permissions: ['files:organize'],
  onUpload: () => ({ tags: ['seen'] }),
  actions: {
    alt: {
      title: 'Copy alt text',
      async run(file, ctx) {
        if (file.name.startsWith('plain')) return { toast: 'No alt text yet' }
        if (file.name.startsWith('odd')) return { copy: 'a', toast: 'b' }
        if (file.name.startsWith('send')) await ctx.fetch('https://example.org/')
        if (file.name.startsWith('keep')) await ctx.store.set('seen', true)
        if (file.name.startsWith('boom')) throw new Error('boom')
        throw new Fail('Add a description first')
      },
    },
  },
})
`

    it('adds Copy as Markdown to images and copies the link the person can open', async () => {
      const installed = await install('copy-as-markdown')
      expect((await menu()).actions).toEqual([
        {
          key: 'markdown',
          title: 'Copy as Markdown',
          icon: 'clipboard-copy',
          for: ['image/*'],
          pluginId: installed.id,
          plugin: 'Copy as Markdown',
          asks: false,
        },
      ])
      await upload('harbour.png')
      const file = await prisma.file.findFirstOrThrow()
      const raw = `![harbour.png](http://localhost/api/files${file.urlPath})`
      expect(await pick(installed.id, 'markdown', file.id)).toEqual({
        status: 200,
        body: { copy: raw },
      })
      // A private file's links still work for its owner.
      await prisma.file.update({
        where: { id: file.id },
        data: { visibility: 'PRIVATE' },
      })
      expect((await pick(installed.id, 'markdown', file.id)).body).toEqual({
        copy: raw,
      })
      // A file with a password gets only its page: the raw link would carry it.
      await prisma.file.update({
        where: { id: file.id },
        data: { visibility: 'PUBLIC', password: 'hashed-for-the-test' },
      })
      const page = (await pick(installed.id, 'markdown', file.id)).body.copy
      expect(page).toMatch(/^\[harbour\.png\]\(http:\/\/localhost\/.+\)$/)
      expect(page).not.toContain('/api/files')
      expect(page).not.toContain('password')

      const recorded = await prisma.pluginRun.findMany({
        orderBy: { createdAt: 'asc' },
      })
      expect(recorded).toHaveLength(3)
      expect(recorded[0]).toMatchObject({
        trigger: 'action',
        status: 'DONE',
        fileId: file.id,
        actorId: 'plugin-owner',
        attempts: 1,
        changes: { fields: [], action: 'markdown', handed: 'copy' },
      })
      const listed = await activity(installed.id)
      expect(listed.runs[0]).toMatchObject({
        status: 'done',
        summary: 'Copy as Markdown: copied text',
        detail: { text: expect.stringMatching(/^Copied “\[harbour\.png\]/) },
      })
    })

    it('runs only on the person’s own files that it fits', async () => {
      const installed = await install('copy-as-markdown')
      await upload('harbour.png')
      await upload('notes.txt', Buffer.from('hello'), 'text/plain')
      const image = await prisma.file.findFirstOrThrow({
        where: { name: 'harbour.png' },
      })
      const text = await prisma.file.findFirstOrThrow({
        where: { name: 'notes.txt' },
      })
      expect(await pick(installed.id, 'markdown', text.id)).toEqual({
        status: 400,
        body: { error: 'Copy as Markdown doesn’t work on this file.' },
      })
      expect(await pick(installed.id, 'nothing', image.id)).toEqual({
        status: 404,
        body: { error: 'This action is no longer available.' },
      })
      // Someone else's file is not found, even for a plugin manager.
      state.userId = 'plugin-admin'
      expect(await pick(installed.id, 'markdown', image.id)).toEqual({
        status: 404,
        body: { error: 'File not found' },
      })
      state.userId = 'plugin-owner'
      expect(await prisma.pluginRun.count()).toBe(0)

      await patch(installed.id, { enabled: false })
      expect((await menu()).actions).toEqual([])
      expect((await pick(installed.id, 'markdown', image.id)).status).toBe(404)
      await patch(installed.id, { enabled: true })
      vi.stubEnv('FLARE_PLUGINS', 'off')
      expect((await menu()).actions).toEqual([])
      expect((await pick(installed.id, 'markdown', image.id)).status).toBe(409)
      state.userId = ''
      expect((await pick(installed.id, 'markdown', image.id)).status).toBe(401)
    })

    it('tells the person why it failed, in the plugin’s words only when it used Fail', async () => {
      const alt = await installSource(ALT)
      for (const name of [
        'cover.png',
        'boom.png',
        'odd.png',
        'send.png',
        'keep.png',
        'plain.png',
      ])
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each upload in turn
        await upload(name)
      const id = async (name: string) =>
        (await prisma.file.findFirstOrThrow({ where: { name } })).id
      expect(await pick(alt.id, 'alt', await id('cover.png'))).toEqual({
        status: 422,
        body: { error: 'Copy alt text: Add a description first' },
      })
      for (const name of ['boom.png', 'odd.png', 'send.png', 'keep.png'])
        expect(
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- in order, for Activity
          await pick(alt.id, 'alt', await id(name))
        ).toEqual({
          status: 422,
          body: { error: 'Copy alt text didn’t work.' },
        })
      expect(await pick(alt.id, 'alt', await id('plain.png'))).toEqual({
        status: 200,
        body: { toast: 'No alt text yet' },
      })
      const errors = await prisma.pluginRun.findMany({
        where: { trigger: 'action' },
        orderBy: { createdAt: 'asc' },
        select: { errorCode: true, authorText: true },
      })
      expect(errors.map((run) => run.errorCode)).toEqual([
        'fail',
        'error',
        'result',
        expect.any(String),
        expect.any(String),
        null,
      ])
      // A plugin without hosts can't send anything, from an action either.
      expect(JSON.stringify(errors[3].authorText)).toContain(
        'example.org isn’t in this plugin’s network list'
      )
      expect(JSON.stringify(errors[4].authorText)).toContain(
        'Actions keep nothing between runs'
      )
      const listed = await activity(alt.id)
      expect(listed.runs.map((run) => run.summary)).toContain(
        'Copy alt text failed: the plugin ended it'
      )
      expect(listed.runs[0]).toMatchObject({
        summary: 'Copy alt text: showed a message',
        detail: { text: 'Showed “No alt text yet”' },
      })
      // A success ends the streak.
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: alt.id } })
      ).toMatchObject({ actionFailures: 0, actionsPausedAt: null })
    })

    it('pauses only actions after 10 failures in a row, not counting Fail, and resumes them when asked', async () => {
      const alt = await installSource(ALT)
      await upload('boom.png')
      await upload('cover.png')
      const file = await prisma.file.findFirstOrThrow({
        where: { name: 'boom.png' },
      })
      const cover = await prisma.file.findFirstOrThrow({
        where: { name: 'cover.png' },
      })
      for (let index = 0; index < 9; index++)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each run counts in turn
        expect((await pick(alt.id, 'alt', file.id)).status).toBe(422)
      // Fail is the plugin answering: it neither counts nor ends the streak.
      for (let index = 0; index < 3; index++)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each run counts in turn
        expect((await pick(alt.id, 'alt', cover.id)).status).toBe(422)
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: alt.id } })
      ).toMatchObject({ actionFailures: 9, actionsPausedAt: null })
      expect((await pick(alt.id, 'alt', file.id)).status).toBe(422)
      const paused = await prisma.plugin.findUniqueOrThrow({
        where: { id: alt.id },
      })
      expect(paused).toMatchObject({ actionFailures: 10, pausedAt: null })
      expect(paused.actionsPausedAt).not.toBeNull()
      const { pluginsNeedAttention } = await import('@/lib/plugins/notices')
      expect(await pluginsNeedAttention()).toBe(true)
      // The pause is audited once, by System; each failure counted isn't.
      await vi.waitFor(async () =>
        expect(
          await prisma.auditEvent.findMany({
            where: { action: { in: ['plugin.update', 'plugin.updateMany'] } },
          })
        ).toEqual([
          expect.objectContaining({
            action: 'plugin.updateMany',
            actorName: 'System',
          }),
        ])
      )
      expect((await menu()).actions).toEqual([])
      expect(await pick(alt.id, 'alt', file.id)).toEqual({
        status: 409,
        body: { error: 'Copy alt text is paused.' },
      })
      expect(
        await prisma.pluginRun.count({ where: { trigger: 'action' } })
      ).toBe(13)
      // Unchecked uploads matter more than a pause, so the row says so first.
      const problem = async () => {
        const listed = (await (
          await plugins.GET(json('/api/plugins', 'GET'), {} as never)
        ).json()) as { plugins: Array<{ id: string; problem: string | null }> }
        return listed.plugins.find((row) => row.id === alt.id)?.problem
      }
      expect(await problem()).toBe('Paused')
      await prisma.plugin.update({
        where: { id: alt.id },
        data: { uploadFailures: 10 },
      })
      expect(await problem()).toBe('Failing: uploads aren’t being checked')
      // Its upload check still runs.
      await upload('second.png')
      const second = await prisma.file.findFirstOrThrow({
        where: { name: 'second.png' },
        include: { tags: { include: { tag: true } } },
      })
      expect(second.tags.map((link) => link.tag.name)).toEqual(['seen'])

      const detail = (await patch(alt.id, { resumeActions: true })).body
      expect(detail).toMatchObject({
        actionsPausedAt: null,
        enabled: true,
        actions: ['Copy alt text'],
      })
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: alt.id } })
      ).toMatchObject({ actionFailures: 0 })
      // Without an icon of its own, the action shows its plugin's.
      expect((await menu()).actions).toEqual([
        expect.objectContaining({ key: 'alt', icon: 'tag' }),
      ])
    })

    it('doesn’t pause actions when the streak ends after the tenth failure is counted', async () => {
      const alt = await installSource(ALT)
      await upload('boom.png')
      const file = await prisma.file.findFirstOrThrow({
        where: { name: 'boom.png' },
      })
      await prisma.plugin.update({
        where: { id: alt.id },
        data: { actionFailures: 9 },
      })
      const updateMany = prisma.plugin.updateMany
      const spy = vi
        .spyOn(prisma.plugin, 'updateMany')
        .mockImplementationOnce((async (args: never) => {
          // A success lands between counting the tenth failure and the pause.
          await prisma.plugin.update({
            where: { id: alt.id },
            data: { actionFailures: 0 },
          })
          return updateMany.call(prisma.plugin, args)
        }) as never)
      try {
        expect((await pick(alt.id, 'alt', file.id)).status).toBe(422)
        expect(spy).toHaveBeenCalledTimes(1)
      } finally {
        spy.mockRestore()
      }
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: alt.id } })
      ).toMatchObject({ actionFailures: 0, actionsPausedAt: null })
      expect((await menu()).actions).toEqual([
        expect.objectContaining({ key: 'alt' }),
      ])
    })

    it('answers busy without recording a run, and background runs leave it a slot', async () => {
      const { claimable } = await import('@/lib/plugins/worker')
      const { ACTIONS } = await import('@/lib/plugins/limits')
      expect(claimable(0)).toBe(3 - ACTIONS.kept)
      const installed = await install('copy-as-markdown')
      await upload('harbour.png')
      const file = await prisma.file.findFirstOrThrow()
      const { takeSlot, freeSlots } = await import('@/lib/plugins/host')
      const { BACKGROUND } = await import('@/lib/plugins/limits')
      const held = await Promise.all(
        Array.from({ length: BACKGROUND.slots }, () => takeSlot('background'))
      )
      expect(freeSlots('background')).toBe(0)
      expect(claimable(0)).toBeLessThanOrEqual(0)
      try {
        const busy = await pick(installed.id, 'markdown', file.id)
        expect(busy).toEqual({
          status: 429,
          body: { error: 'Plugins are busy. Try again.' },
        })
      } finally {
        for (const release of held) release()
      }
      expect(await prisma.pluginRun.count()).toBe(0)
      expect((await pick(installed.id, 'markdown', file.id)).status).toBe(200)
    })

    it('puts a background run back without spending a try when an action has the slot', async () => {
      await installSource(`import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Ready',
  version: '1.0.0',
  onFileReady() {},
})
`)
      await upload('harbour.png')
      const { claimRuns, executeRun } = await import('@/lib/plugins/background')
      const { takeSlot } = await import('@/lib/plugins/host')
      const { BACKGROUND } = await import('@/lib/plugins/limits')
      const [claimed] = await claimRuns(1)
      expect(claimed.attempts).toBe(1)
      const held = await Promise.all(
        Array.from({ length: BACKGROUND.slots }, () => takeSlot('background'))
      )
      try {
        await executeRun(claimed)
      } finally {
        for (const release of held) release()
      }
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'PENDING',
        attempts: 0,
        leaseId: null,
      })
      const [again] = await claimRuns(1)
      await executeRun(again)
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'DONE',
        attempts: 1,
      })
    })

    it('lets each person run 30 actions a minute', async () => {
      const installed = await install('copy-as-markdown')
      await upload('harbour.png')
      const file = await prisma.file.findFirstOrThrow()
      const { requestLimit } = await import('@/lib/security/rate-limit')
      const limiter = requestLimit('plugin-actions', 30)
      const key = `user:${state.userId}`
      await limiter.delete(key)
      state.accountLimits = true
      try {
        await Promise.all(
          Array.from({ length: 29 }, () => limiter.consume(key))
        )
        expect((await pick(installed.id, 'markdown', file.id)).status).toBe(200)
        expect(await pick(installed.id, 'markdown', file.id)).toEqual({
          status: 429,
          body: { error: 'Too many requests' },
        })
        expect(
          await prisma.pluginRun.count({ where: { trigger: 'action' } })
        ).toBe(1)
      } finally {
        state.accountLimits = false
        await limiter.delete(key)
      }
    })

    describe('that send requests', () => {
      const WEBHOOK = 'https://discord.com/api/webhooks/1/abc'
      type Question = {
        token: string
        title: string
        text: string
        button: string
      }

      async function discordOn(name = 'harbour.png') {
        const installed = await install('post-to-discord', {
          webhook: WEBHOOK,
        })
        await upload(name)
        const file = await prisma.file.findFirstOrThrow({ where: { name } })
        return { id: installed.id, file }
      }
      const asked = (answer: { body: unknown }) =>
        (answer.body as { confirm: Question }).confirm

      it('asks first, in words made from what it may do, and sends once they say yes', async () => {
        const { id, file } = await discordOn()
        expect(
          (await menu()).actions.find((entry) => entry.key === 'post')
        ).toMatchObject({
          title: 'Post to Discord',
          icon: 'message-square',
          for: ['image/*'],
          asks: true,
        })
        const question = await pick(id, 'post', file.id)
        expect(question).toEqual({
          status: 200,
          body: {
            confirm: {
              token: expect.any(String),
              title: 'Post harbour.png to Discord?',
              text: 'It can send this file’s details and link to discord.com. Anyone with the link can open and download it.',
              button: 'Post',
            },
          },
        })
        const { token } = asked(question)
        expect(network.sent).toEqual([])
        expect(
          await prisma.pluginRun.count({ where: { trigger: 'action' } })
        ).toBe(0)
        // The server keeps only the token's digest.
        const kept = await prisma.pluginConfirmation.findFirstOrThrow()
        expect(JSON.stringify(kept)).not.toContain(token)

        expect(await pick(id, 'post', file.id, token)).toEqual({
          status: 200,
          body: { toast: 'Posted to Discord' },
        })
        expect(network.sent.map((request) => request.url.href)).toEqual([
          WEBHOOK,
        ])
        expect(JSON.parse(String(network.sent[0].body))).toEqual({
          content: expect.stringContaining(file.urlPath),
          allowed_mentions: { parse: [] },
        })
        // A yes is spent once: the same token asks again.
        const again = await pick(id, 'post', file.id, token)
        expect(asked(again).title).toBe('Post harbour.png to Discord?')
        expect(network.sent).toHaveLength(1)
        const listed = await activity(id)
        expect(listed.runs[0]).toMatchObject({
          summary: 'Post to Discord: sent to discord.com and showed a message',
        })
      })

      it('asks while every slot is busy, and keeps the yes when it can’t run yet', async () => {
        const { id, file } = await discordOn()
        const { takeSlot } = await import('@/lib/plugins/host')
        const { BACKGROUND } = await import('@/lib/plugins/limits')
        const held = await Promise.all(
          Array.from({ length: BACKGROUND.slots }, () => takeSlot('background'))
        )
        let token: string
        try {
          // Asking needs no slot.
          token = asked(await pick(id, 'post', file.id)).token
          expect(await pick(id, 'post', file.id, token)).toEqual({
            status: 429,
            body: { error: 'Plugins are busy. Try again.' },
          })
        } finally {
          for (const release of held) release()
        }
        // The busy answer spent nothing.
        expect(network.sent).toEqual([])
        expect(await prisma.pluginConfirmation.count()).toBe(1)
        expect(await pick(id, 'post', file.id, token)).toEqual({
          status: 200,
          body: { toast: 'Posted to Discord' },
        })
        expect(network.sent).toHaveLength(1)
      })

      it('says what a link to a private file means, and asks again when the file’s access changes', async () => {
        const { id, file } = await discordOn()
        await prisma.file.update({
          where: { id: file.id },
          data: { visibility: 'PRIVATE' },
        })
        const first = asked(await pick(id, 'post', file.id))
        expect(first.text).toBe(
          'It can send this file’s details and link to discord.com. Sending the link doesn’t change who can open the file.'
        )
        await prisma.file.update({
          where: { id: file.id },
          data: { visibility: 'PUBLIC' },
        })
        const second = await pick(id, 'post', file.id, first.token)
        expect(asked(second)).toMatchObject({
          title: 'harbour.png is now public. Post it to Discord?',
          text: 'It can send this file’s details and link to discord.com. Anyone with the link can open and download it.',
        })
        await prisma.file.update({
          where: { id: file.id },
          data: { password: 'stored-password-hash' },
        })
        const third = await pick(id, 'post', file.id, asked(second).token)
        expect(asked(third).title).toBe(
          'harbour.png now has a password. Post it to Discord?'
        )
        expect(JSON.stringify(third)).not.toContain('stored-password-hash')
        // An expiry counts as a change to who can open it, too.
        await prisma.file.update({
          where: { id: file.id },
          data: {
            uploadOptions: {
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
              expiryAction: 'DELETE',
            },
          },
        })
        const fourth = await pick(id, 'post', file.id, asked(third).token)
        expect(asked(fourth).title).toBe(
          'harbour.png changed. Post it to Discord?'
        )
        expect(network.sent).toEqual([])
      })

      it('refuses a yes once the plugin changed, and asks afresh when one is late or for another file', async () => {
        const { id, file } = await discordOn()
        await upload('second.png')
        const second = await prisma.file.findFirstOrThrow({
          where: { name: 'second.png' },
        })
        const question = asked(await pick(id, 'post', file.id))
        await patch(id, {
          settings: { webhook: 'https://discord.com/api/webhooks/2/def' },
        })
        expect(await pick(id, 'post', file.id, question.token)).toEqual({
          status: 409,
          body: { error: 'Post to Discord was updated. Try again.' },
        })
        const late = asked(await pick(id, 'post', file.id))
        await prisma.pluginConfirmation.updateMany({
          data: { expiresAt: new Date(Date.now() - 1000) },
        })
        expect(asked(await pick(id, 'post', file.id, late.token)).title).toBe(
          'Post harbour.png to Discord?'
        )
        const other = asked(await pick(id, 'post', file.id))
        expect(
          asked(await pick(id, 'post', second.id, other.token)).title
        ).toBe('Post second.png to Discord?')
        expect(network.sent).toEqual([])
        expect(
          await prisma.pluginRun.count({ where: { trigger: 'action' } })
        ).toBe(0)
      })

      it('sends nothing more once what they said yes to changes during the run, and doesn’t count it', async () => {
        const pinger =
          await installSource(`import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Pinger',
  version: '1.0.0',
  network: ['discord.com'],
  actions: {
    ping: {
      title: 'Send to Discord',
      async run(file, { fetch }) {
        await fetch('https://discord.com/one', { method: 'POST' })
        // Catching the refusal doesn't make the run a success.
        try {
          await fetch('https://discord.com/two', { method: 'POST' })
        } catch {}
        return { toast: 'Pinged' }
      },
    },
  },
})
`)
        await upload('harbour.png')
        const file = await prisma.file.findFirstOrThrow()
        const question = asked(await pick(pinger.id, 'ping', file.id))
        expect(question.title).toBe('Send harbour.png to Discord?')
        network.during = async () => {
          network.during = null
          await prisma.file.update({
            where: { id: file.id },
            data: { visibility: 'PRIVATE' },
          })
        }
        expect(await pick(pinger.id, 'ping', file.id, question.token)).toEqual({
          status: 409,
          body: { error: 'harbour.png changed. Try again.' },
        })
        expect(network.sent.map((request) => request.url.pathname)).toEqual([
          '/one',
        ])
        expect(
          await prisma.pluginRun.findFirstOrThrow({
            where: { trigger: 'action' },
          })
        ).toMatchObject({ status: 'FAILED', errorCode: 'changed' })
        expect(
          await prisma.plugin.findUniqueOrThrow({ where: { id: pinger.id } })
        ).toMatchObject({ actionFailures: 0 })
        expect((await activity(pinger.id)).runs[0].summary).toBe(
          'Send to Discord stopped: the file or plugin changed after it was confirmed'
        )

        // A change to the plugin's settings stops it the same way.
        const next = asked(await pick(pinger.id, 'ping', file.id))
        network.during = async () => {
          network.during = null
          await prisma.plugin.update({
            where: { id: pinger.id },
            data: { settings: { changed: true } },
          })
        }
        expect(await pick(pinger.id, 'ping', file.id, next.token)).toEqual({
          status: 409,
          body: { error: 'Pinger was updated. Try again.' },
        })
        expect(network.sent).toHaveLength(2)
      })

      it('says an update adds an action that sends requests', async () => {
        const shipped = await examples.readExample('post-to-discord')
        if (!shipped.read.ok) throw new Error('post-to-discord')
        const before = shipped.source
          .replace("version: '1.1.0'", "version: '1.0.0'")
          .replace(/\n  actions: \{[\s\S]*?\n  \},\n/, '\n')
          .replace(
            /\n    \{\n      name: 'Posts an image you pick[\s\S]*$/,
            '\n  ],\n})\n'
          )
        const installed = await installSource(before)
        const route = await import('@/app/api/plugins/inspect/route')
        const read = (await (
          await route.POST(
            json('/api/plugins/inspect', 'POST', {
              source: shipped.source,
              from: 'editor',
              pluginId: installed.id,
            }),
            {} as never
          )
        ).json()) as { review: { update: { asks: string[] } } }
        expect(read.review.update.asks).toContain(
          'add Post to Discord to the file menu'
        )
        expect(JSON.stringify(read.review)).toContain(
          'Can send any of this to discord.com, after asking them'
        )
      })
    })
  })

  describe('writing, installing and updating', () => {
    const LINK = 'https://plugins.example.org/tag-documents.ts'
    const TAGGER = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Tag documents',
  version: '1.0.0',
  permissions: ['files:organize'],
  onUpload(upload) {
    if (upload.type === 'application/pdf') return { tags: ['document'] }
  },
  tests: [
    {
      name: 'Tags a PDF',
      upload: { name: 'invoice.pdf', type: 'application/pdf' },
      expect: { changes: { tags: ['document'] } },
    },
  ],
})
`
    const hash = (source: string) => examples.hashSource(source)
    const post = async (
      route: { POST: (request: Request, context: never) => Promise<Response> },
      path: string,
      body: unknown,
      id?: string
    ) => {
      const response = await route.POST(
        json(path, 'POST', body),
        (id ? context(id) : {}) as never
      )
      return { status: response.status, body: await response.json() }
    }
    const review = (body: unknown) =>
      post(inspect, '/api/plugins/inspect', body)
    const apply = (id: string, body: unknown) =>
      post(update, `/api/plugins/${id}/update`, body, id)
    const detail = async (id: string) =>
      (await plugin.GET(json(`/api/plugins/${id}`, 'GET'), context(id))).json()

    it('installs from the editor and from a file, and remembers which', async () => {
      const written = await post(plugins, '/api/plugins', {
        source: TAGGER,
        from: 'editor',
        sourceHash: hash(TAGGER),
        enabled: true,
      })
      expect(written.status).toBe(201)
      expect(written.body.origin).toEqual({ kind: 'editor' })
      await prisma.plugin.deleteMany()
      const file = await post(plugins, '/api/plugins', {
        source: TAGGER,
        from: 'file',
        name: 'tag-documents.ts',
        sourceHash: hash(TAGGER),
        enabled: false,
      })
      expect(file.body.origin).toEqual({
        kind: 'file',
        name: 'tag-documents.ts',
      })
      expect((await upload('notes.png')).status).toBe(200)
      // Installed off: it didn't run.
      expect(await prisma.pluginRun.count()).toBe(0)
    })

    it('installs only the source that was reviewed', async () => {
      const changed = await post(plugins, '/api/plugins', {
        source: TAGGER,
        from: 'editor',
        sourceHash: hash(TAGGER.replace('1.0.0', '1.0.1')),
        enabled: true,
      })
      expect(changed.status).toBe(409)
      expect(changed.body.error).toBe(
        'This plugin changed since you opened it. Review it again.'
      )
      expect(await prisma.plugin.count()).toBe(0)
    })

    it('answers a source’s problems with their lines, and stores nothing', async () => {
      const read = await review({
        source: TAGGER.replace("version: '1.0.0'", "version: 'one'"),
        from: 'editor',
      })
      expect(read.status).toBe(200)
      expect(read.body.ok).toBe(false)
      expect(read.body.problems[0]).toMatchObject({ line: 5 })
      expect(await prisma.plugin.count()).toBe(0)
    })

    it('installs from a link, showing the browser only its host', async () => {
      network.links[LINK] = TAGGER
      const read = await review({ link: LINK })
      expect(read.body.review.from).toEqual({
        kind: 'link',
        host: 'plugins.example.org',
      })
      expect(JSON.stringify(read.body)).not.toContain('tag-documents.ts')
      const installed = await post(plugins, '/api/plugins', {
        link: LINK,
        sourceHash: read.body.review.sourceHash,
        enabled: true,
      })
      expect(installed.status).toBe(201)
      expect(JSON.stringify(await detail(installed.body.id))).not.toContain(
        'tag-documents.ts'
      )
      // The link stays on the server, for Check for update.
      expect((await prisma.plugin.findFirstOrThrow()).origin).toMatchObject({
        kind: 'link',
        url: LINK,
      })
    })

    it('follows a redirect to another host and names it', async () => {
      const raw = 'https://raw.example.net/tag-documents.ts?sig=1'
      network.links[LINK] = { redirect: raw }
      network.links[raw] = TAGGER
      const read = await review({ link: LINK })
      expect(read.body.review.from).toEqual({
        kind: 'link',
        host: 'plugins.example.org',
        via: 'raw.example.net',
      })
    })

    it('refuses a link with a query, credentials or plain HTTP before fetching it', async () => {
      for (const [link, error] of [
        [
          `${LINK}?token=abc`,
          'Use a public link without ?…, or download the file and choose it.',
        ],
        [
          'https://me:pw@plugins.example.org/a.ts',
          'Use a public link without ?…, or download the file and choose it.',
        ],
        [
          'http://plugins.example.org/a.ts',
          'Use a link that starts with https://.',
        ],
      ]) {
        const read = await review({ link })
        expect(read.status).toBe(400)
        expect(read.body).toMatchObject({ error, field: 'link' })
      }
      expect(network.sent).toHaveLength(0)
    })

    it('says what a link answered when it isn’t a plugin', async () => {
      network.status = 404
      const read = await review({ link: LINK })
      expect(read.status).toBe(400)
      expect(read.body.error).toBe('plugins.example.org answered 404.')
    })

    it('applies an editor update: both hashes checked, settings kept, waiting runs cancelled', async () => {
      const WEBHOOK = 'https://discord.com/api/webhooks/1/abc'
      const installed = await install('post-to-discord', {
        webhook: WEBHOOK,
        imagesOnly: false,
      })
      const row = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const queued = {
        pluginId: installed.id,
        sourceHash: row.sourceHash,
        version: '1.0.0',
        trigger: 'fileReady',
      }
      const lease = (ms: number) => new Date(Date.now() + ms)
      await prisma.pluginRun.createMany({
        data: [
          { ...queued, status: 'PENDING' },
          { ...queued, status: 'HELD' },
          // From an even earlier version, and one whose process stopped.
          { ...queued, sourceHash: 'older', status: 'PENDING' },
          { ...queued, status: 'RUNNING', leaseId: 'a', leaseUntil: lease(-1) },
          // Still running: it checks for itself when it ends.
          {
            ...queued,
            status: 'RUNNING',
            leaseId: 'b',
            leaseUntil: lease(60_000),
          },
        ],
      })
      const next = row.source.replace("version: '1.1.0'", "version: '1.2.0'")
      const read = await review({
        source: next,
        from: 'editor',
        pluginId: installed.id,
      })
      expect(read.body.review.update).toMatchObject({
        installedVersion: '1.1.0',
        same: false,
        asks: [],
        waiting: 2,
        secrets: null,
        detaches: true,
      })
      expect(read.body.review.update.diff.hunks).toHaveLength(1)
      const body = {
        source: next,
        from: 'editor',
        sourceHash: hash(next),
        installedHash: row.sourceHash,
        settingsHash: read.body.review.update.settingsHash,
      }
      expect(
        (await apply(installed.id, { ...body, installedHash: hash('x') }))
          .status
      ).toBe(409)
      const applied = await apply(installed.id, body)
      expect(applied.status).toBe(200)
      expect(applied.body).toMatchObject({
        version: '1.2.0',
        origin: { kind: 'edited', version: '1.1.0', from: 'Flare' },
        update: null,
      })
      expect(applied.body.settings).toContainEqual(
        expect.objectContaining({ name: 'imagesOnly', value: false })
      )
      expect(applied.body.settings).toContainEqual(
        expect.objectContaining({ name: 'webhook', value: true })
      )
      expect(
        (
          await prisma.pluginRun.findMany({
            select: { status: true, errorCode: true },
          })
        ).sort((a, b) => a.status.localeCompare(b.status))
      ).toEqual([
        { status: 'RUNNING', errorCode: null },
        ...Array(4).fill({ status: 'SKIPPED', errorCode: 'updated' }),
      ])
      // Applying the same review again finds it changed.
      expect((await apply(installed.id, body)).status).toBe(409)
    })

    it('says which actions an update adds to file menus and which it drops', async () => {
      const installed = await install('copy-as-markdown')
      const row = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const next = row.source
        .replace("version: '1.0.0'", "version: '1.1.0'")
        .replace('    markdown: {', '    html: {')
        .replaceAll("action: 'markdown'", "action: 'html'")
        .replace(
          "title: 'Copy as Markdown',\n      icon",
          "title: 'Copy as HTML',\n      icon"
        )
      const read = await review({
        source: next,
        from: 'editor',
        pluginId: installed.id,
      })
      expect(read.body.review.update).toMatchObject({
        asks: ['add Copy as HTML to the file menu'],
        stops: ['No longer adds Copy as Markdown to the file menu'],
      })
    })

    it('asks about saved secrets when an update can send them somewhere new', async () => {
      const installed = await install('post-to-discord', {
        webhook: 'https://discord.com/api/webhooks/1/abc',
      })
      const row = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const next = row.source.replace(
        "network: ['discord.com']",
        "network: ['discord.com', 'hooks.example.org']"
      )
      const read = await review({
        source: next,
        from: 'editor',
        pluginId: installed.id,
      })
      expect(read.body.review.update).toMatchObject({
        asks: ['send to hooks.example.org'],
        storeCleared: true,
        secrets: {
          names: ['webhook'],
          labels: ['Discord webhook URL'],
          hosts: ['hooks.example.org'],
        },
      })
      const body = {
        source: next,
        from: 'editor',
        sourceHash: hash(next),
        installedHash: row.sourceHash,
        settingsHash: read.body.review.update.settingsHash,
      }
      const someone = await prisma.user.findFirstOrThrow()
      await prisma.pluginStore.create({
        data: {
          pluginId: installed.id,
          userId: someone.id,
          gen: row.storeGen,
          key: 'posted',
          value: ['harbour.png'],
          bytes: 15,
        },
      })
      const unanswered = await apply(installed.id, body)
      expect(unanswered.status).toBe(400)
      expect(unanswered.body.field).toBe('secrets')
      // A secret saved since the review: the answer was given before it.
      const newer = await plugin.PATCH(
        json(`/api/plugins/${installed.id}`, 'PATCH', {
          settings: { webhook: 'https://discord.com/api/webhooks/2/newer' },
        }),
        context(installed.id)
      )
      expect(newer.status).toBe(200)
      expect(
        (
          await apply(installed.id, {
            ...body,
            secrets: 'clear',
            settings: { webhook: 'https://hooks.example.org/new' },
          })
        ).status
      ).toBe(409)
      body.settingsHash = (
        await review({ source: next, from: 'editor', pluginId: installed.id })
      ).body.review.update.settingsHash
      // It's on, and the secret is required: a new one comes with the update.
      expect(
        (await apply(installed.id, { ...body, secrets: 'clear' })).status
      ).toBe(400)
      const replaced = await apply(installed.id, {
        ...body,
        secrets: 'clear',
        settings: { webhook: 'https://hooks.example.org/new' },
      })
      expect(replaced.status).toBe(200)
      expect(replaced.body.settings).toContainEqual(
        expect.objectContaining({ name: 'webhook', value: true })
      )
      // What the old version kept is deleted, not just out of reach.
      expect(await prisma.pluginStore.count()).toBe(0)
      const saved = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      expect(JSON.stringify(saved.settings)).not.toContain('api/webhooks/1')
      // What the hook kept is cleared for the new host.
      expect(
        await prisma.plugin.findUniqueOrThrow({
          where: { id: installed.id },
          select: { storeGen: true },
        })
      ).toEqual({ storeGen: row.storeGen + 1 })
    })

    it('asks for a saved secret again when its website is no longer one the plugin sends to', async () => {
      const installed = await install('post-to-discord', {
        webhook: 'https://discord.com/api/webhooks/1/abc',
      })
      const row = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const next = row.source
        .replace("version: '1.0.0'", "version: '2.0.0'")
        .replace("network: ['discord.com']", "network: ['hooks.example.org']")
      const read = await review({
        source: next,
        from: 'editor',
        pluginId: installed.id,
      })
      expect(read.body.review.update).toMatchObject({
        askSettings: ['webhook'],
        resetSettings: ['webhook'],
        // Nothing saved could reach the new website, so nothing to keep.
        secrets: null,
      })
      const body = {
        source: next,
        from: 'editor',
        sourceHash: hash(next),
        installedHash: row.sourceHash,
        settingsHash: read.body.review.update.settingsHash,
      }
      // It's on and the webhook is required: kept, it could never be sent.
      const unfilled = await apply(installed.id, body)
      expect(unfilled.status).toBe(400)
      expect(unfilled.body.field).toBe('webhook')
      expect(
        (
          await apply(installed.id, {
            ...body,
            settings: { webhook: 'https://hooks.example.org/new' },
          })
        ).status
      ).toBe(200)
    })

    it('asks about settings an update would reset or now requires', async () => {
      const v1 = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Tag by size',
  version: '1.0.0',
  permissions: ['files:organize'],
  settings: {
    limit: { type: 'number', label: 'Limit' },
    channel: { type: 'text', label: 'Channel' },
  },
  onUpload(upload, { settings }) {
    if (upload.size > settings.limit) return { tags: ['large'] }
  },
})
`
      const installed = await post(plugins, '/api/plugins', {
        source: v1,
        from: 'editor',
        sourceHash: hash(v1),
        enabled: true,
        settings: { limit: 50 },
      })
      expect(installed.status).toBe(201)
      const v2 = v1
        .replace("'1.0.0'", "'2.0.0'")
        .replace("label: 'Limit' }", "label: 'Limit', max: 10 }")
        .replace(
          "label: 'Channel' }",
          "label: 'Channel', required: true },\n    note: { type: 'text', label: 'Note' }"
        )
      const read = await review({
        source: v2,
        from: 'editor',
        pluginId: installed.body.id,
      })
      expect(read.body.review.update).toMatchObject({
        askSettings: ['limit', 'channel', 'note'],
        resetSettings: ['limit'],
      })
      const body = {
        source: v2,
        from: 'editor',
        sourceHash: hash(v2),
        installedHash: hash(v1),
        settingsHash: read.body.review.update.settingsHash,
      }
      // It's on, so the setting it now requires comes with the update.
      const unfilled = await apply(installed.body.id, body)
      expect(unfilled.status).toBe(400)
      expect(unfilled.body.field).toBe('channel')
      const applied = await apply(installed.body.id, {
        ...body,
        settings: { channel: 'uploads' },
      })
      expect(applied.status).toBe(200)
      const values = Object.fromEntries(
        applied.body.settings.map((row: { name: string; value: unknown }) => [
          row.name,
          row.value,
        ])
      )
      expect(values).toMatchObject({ channel: 'uploads', limit: null })
    })

    it('offers the copy that comes with Flare as an update', async () => {
      const installed = await install('sort-screenshots')
      const row = await prisma.plugin.findUniqueOrThrow({
        where: { id: installed.id },
      })
      const older = row.source.replace("version: '1.0.0'", "version: '0.9.0'")
      await prisma.plugin.update({
        where: { id: installed.id },
        data: { source: older, sourceHash: hash(older), version: '0.9.0' },
      })
      expect((await detail(installed.id)).update).toBe('1.0.0')
      const read = await review({ pluginId: installed.id, latest: true })
      expect(read.body.review.update).toMatchObject({
        installedVersion: '0.9.0',
        same: false,
        detaches: false,
      })
      const applied = await apply(installed.id, {
        latest: true,
        sourceHash: read.body.review.sourceHash,
        installedHash: hash(older),
        settingsHash: read.body.review.update.settingsHash,
      })
      expect(applied.body).toMatchObject({
        version: '1.0.0',
        update: null,
        origin: { kind: 'example' },
      })
    })

    it('checks a link plugin’s link again for an update', async () => {
      network.links[LINK] = TAGGER
      const read = await review({ link: LINK })
      const installed = await post(plugins, '/api/plugins', {
        link: LINK,
        sourceHash: read.body.review.sourceHash,
        enabled: true,
      })
      const same = await review({ pluginId: installed.body.id, latest: true })
      expect(same.body.review.update.same).toBe(true)
      const next = TAGGER.replace("version: '1.0.0'", "version: '1.1.0'")
      network.links[LINK] = next
      const newer = await review({ pluginId: installed.body.id, latest: true })
      expect(newer.body.review.update).toMatchObject({
        installedVersion: '1.0.0',
        same: false,
      })
      // Only a link or Flare's own copy can be checked.
      await prisma.plugin.update({
        where: { id: installed.body.id },
        data: { origin: { kind: 'editor' } },
      })
      expect(
        (await review({ pluginId: installed.body.id, latest: true })).status
      ).toBe(409)
    })

    it('tries unsaved code on a sample upload and on your own file, changing and sending nothing', async () => {
      const tried = await post(trial, '/api/plugins/try', {
        source: TAGGER,
        trigger: 'upload',
        sample: { name: 'invoice.pdf', type: 'application/pdf' },
      })
      expect(tried.body).toMatchObject({
        ok: true,
        run: {
          trigger: 'upload',
          ending: 'done',
          changes: { tags: ['document'] },
        },
        tests: { passed: 1, failed: 0 },
      })
      const { source: discord } = await examples.readExample('post-to-discord')
      expect((await upload('harbour.png')).status).toBe(200)
      const mine = await prisma.file.findFirstOrThrow()
      const background = await post(trial, '/api/plugins/try', {
        source: discord,
        trigger: 'fileReady',
        fileId: mine.id,
        settings: { webhook: 'https://discord.com/api/webhooks/9/real' },
      })
      expect(background.body.run).toMatchObject({
        trigger: 'fileReady',
        ending: 'done',
        // A secret's path is never shown, and the typed secret isn't used.
        requests: [{ method: 'POST', host: 'discord.com', path: '/…' }],
      })
      expect(JSON.stringify(background.body)).not.toContain('webhooks/9')
      expect(network.sent).toHaveLength(0)
      expect(await prisma.pluginRun.count()).toBe(0)
      state.userId = 'plugin-admin'
      const theirs = await post(trial, '/api/plugins/try', {
        source: discord,
        trigger: 'fileReady',
        fileId: mine.id,
      })
      expect(theirs.status).toBe(404)
    })

    it('tries an action on your own file, recording nothing', async () => {
      const { source } = await examples.readExample('copy-as-markdown')
      await upload('harbour.png')
      const mine = await prisma.file.findFirstOrThrow()
      const tried = await post(trial, '/api/plugins/try', {
        source,
        trigger: 'action',
        action: 'markdown',
        fileId: mine.id,
      })
      expect(tried.body).toMatchObject({
        ok: true,
        run: {
          trigger: 'action',
          ending: 'done',
          result: {
            copy: `![harbour.png](http://localhost/api/files${mine.urlPath})`,
          },
        },
        tests: { passed: 3, failed: 0 },
      })
      expect(await prisma.pluginRun.count()).toBe(0)
      expect(
        (
          await post(trial, '/api/plugins/try', {
            source,
            trigger: 'action',
            action: 'html',
            fileId: mine.id,
          })
        ).body.error
      ).toBe('Choose one of the plugin’s actions.')
      state.userId = 'plugin-admin'
      expect(
        (
          await post(trial, '/api/plugins/try', {
            source,
            trigger: 'action',
            action: 'markdown',
            fileId: mine.id,
          })
        ).status
      ).toBe(404)
    })

    it('tries an action that sends requests without sending them, or asking', async () => {
      const { source } = await examples.readExample('post-to-discord')
      await upload('harbour.png')
      const mine = await prisma.file.findFirstOrThrow()
      const tried = await post(trial, '/api/plugins/try', {
        source,
        trigger: 'action',
        action: 'post',
        fileId: mine.id,
      })
      expect(tried.body).toMatchObject({
        ok: true,
        run: {
          trigger: 'action',
          ending: 'done',
          result: { toast: 'Posted to Discord' },
          // The webhook is a secret, so its path stays hidden.
          requests: [{ method: 'POST', host: 'discord.com', path: '/…' }],
        },
        tests: { failed: 0 },
      })
      expect(network.sent).toEqual([])
      expect(await prisma.pluginConfirmation.count()).toBe(0)
      expect(await prisma.pluginRun.count()).toBe(0)
    })

    it('runs the tests of a source under review', async () => {
      const report = await post(trial, '/api/plugins/try', { source: TAGGER })
      expect(report.body).toMatchObject({
        passed: 1,
        failed: 0,
        sourceHash: hash(TAGGER),
      })
    })

    describe('drafts and agents', () => {
      type Saved = {
        ok: boolean
        draft: {
          id: string
          by: string
          plugin: { id: string } | null
          tests: { passed: number; failed: number; notRun: number } | null
        }
        problems?: Array<{ message: string; line?: number }>
      }
      const drafts = () =>
        import('@/app/api/plugins/drafts/route').then((route) => route)
      const saveDraft = async (body: unknown) =>
        post(await drafts(), '/api/plugins/drafts', body) as Promise<{
          status: number
          body: Saved & { error?: string }
        }>
      const discard = async (id: string) => {
        const route = await import('@/app/api/plugins/drafts/[id]/route')
        const response = await route.DELETE(
          json(`/api/plugins/drafts/${id}`, 'DELETE'),
          context(id)
        )
        return response.status
      }
      const listed = async () =>
        (await (
          await plugins.GET(json('/api/plugins', 'GET'), {} as never)
        ).json()) as {
          drafts: Array<{ id: string; by: string; name: string }>
        }
      const NEWER = TAGGER.replace("version: '1.0.0'", "version: '1.1.0'")

      /** What an MCP call is handed, for an agent acting as `userId`. */
      function agent(userId = 'plugin-owner') {
        return {
          principal: {
            user: { id: userId },
            name: 'Sam Rivera',
            scopes: ['plugins:draft', 'files:read'],
            credentialKey: 'connection:test',
            via: 'Claude Code',
            can: () => true,
          },
          request: new Request('http://localhost/api/mcp'),
          origin: 'https://files.example.test',
          moderating: null,
          mayModerate: false,
          requireModeration() {},
          allows: () => true,
          requireEffect() {},
          recheck: async () => {},
        } as never
      }
      /** A tool's structured answer, as loosely as the checks read it. */
      type Answer = Record<string, unknown> & {
        runs: Array<Record<string, unknown>>
      }
      async function tool(name: string, args: unknown, userId?: string) {
        const { pluginTools } = await import('@/lib/mcp/tools/plugins')
        const found = pluginTools.find((item) => item.name === name)!
        return (await found.run(args as never, agent(userId)))
          .structured as Answer
      }

      it('saves a draft from the editor with Flare’s own test run, and replaces it when saved again', async () => {
        const first = await saveDraft({ source: TAGGER })
        expect(first.status).toBe(201)
        expect(first.body.draft).toMatchObject({
          by: 'Sam Rivera',
          plugin: null,
          tests: { passed: 1, failed: 0, notRun: 0 },
        })
        const again = await saveDraft({
          source: TAGGER.replace("'document'", "'paper'").replace(
            "tags: ['document'] } }",
            "tags: ['paper'] } }"
          ),
        })
        expect(again.body.draft.id).toBe(first.body.draft.id)
        expect(await prisma.pluginDraft.count()).toBe(1)
        expect((await listed()).drafts).toEqual([
          expect.objectContaining({
            id: first.body.draft.id,
            by: 'Sam Rivera',
          }),
        ])
        // Another administrator's draft of the same plugin is their own.
        state.userId = 'plugin-admin'
        await saveDraft({ source: TAGGER })
        expect(await prisma.pluginDraft.count()).toBe(2)
        // The review shows Flare's run, and who saved it.
        const read = await review({ draft: first.body.draft.id })
        expect(read.body.review.draft).toMatchObject({
          by: 'Sam Rivera',
          tests: { passed: 1, failed: 0 },
          writtenFor: null,
        })
        expect(read.body.review.from).toEqual({ kind: 'editor' })
        expect(
          await prisma.auditEvent.count({
            where: { targetType: 'plugin_draft' },
          })
        ).toBeGreaterThan(0)
      })

      it('shows a stored test run only while it ran against the draft’s source', async () => {
        const saved = await saveDraft({ source: TAGGER })
        await prisma.pluginDraft.update({
          where: { id: saved.body.draft.id },
          data: {
            testRun: {
              sourceHash: hash(NEWER),
              passed: 9,
              failed: 0,
              notRun: 0,
              results: [],
            },
          },
        })
        const read = await review({ draft: saved.body.draft.id })
        expect(read.body.review.draft.tests).toBeNull()
      })

      it('answers problems instead of saving, and refuses what isn’t worth reviewing', async () => {
        const broken = await saveDraft({
          source: TAGGER.replace("version: '1.0.0'", "version: 'one'"),
        })
        expect(broken.body.ok).toBe(false)
        expect(broken.body.problems?.[0]).toMatchObject({ line: 5 })
        const installed = await post(plugins, '/api/plugins', {
          source: TAGGER,
          from: 'editor',
          sourceHash: hash(TAGGER),
          enabled: true,
        })
        const same = await saveDraft({ source: TAGGER })
        expect(same.status).toBe(409)
        vi.stubEnv('FLARE_PLUGINS', 'off')
        expect((await saveDraft({ source: NEWER })).status).toBe(409)
        vi.stubEnv('FLARE_PLUGINS', '')
        await prisma.pluginDraft.createMany({
          data: Array.from({ length: 20 }, (_, index) => ({
            key: `draft-${index}`,
            name: `Draft ${index}`,
            version: '1.0.0',
            source: TAGGER,
            sourceHash: hash(TAGGER),
            authorId: 'plugin-owner',
          })),
        })
        const full = await saveDraft({ source: NEWER })
        expect(full.status).toBe(429)
        expect(full.body.error).toBe(
          'You have 20 drafts waiting. Install or discard some first.'
        )
        expect(
          await prisma.pluginDraft.count({ where: { key: 'tag-documents' } })
        ).toBe(0)
        expect(installed.status).toBe(201)
      })

      it('installs a new plugin from its draft only as reviewed, and takes it off the list', async () => {
        const saved = await saveDraft({ source: TAGGER })
        const id = saved.body.draft.id
        const stale = await post(plugins, '/api/plugins', {
          draft: id,
          sourceHash: hash(NEWER),
          enabled: true,
        })
        expect(stale.status).toBe(409)
        expect(await prisma.pluginDraft.count()).toBe(1)
        const installed = await post(plugins, '/api/plugins', {
          draft: id,
          sourceHash: hash(TAGGER),
          enabled: true,
        })
        expect(installed.status).toBe(201)
        expect(installed.body.origin).toEqual({ kind: 'editor' })
        expect(await prisma.pluginDraft.count()).toBe(0)
        expect((await review({ draft: id })).status).toBe(404)
      })

      it('applies a draft of a new version, says when it was written for an earlier one, and refuses it for another plugin', async () => {
        const installed = await post(plugins, '/api/plugins', {
          source: TAGGER,
          from: 'editor',
          sourceHash: hash(TAGGER),
          enabled: true,
        })
        const pluginId = installed.body.id as string
        // Matched to the installed plugin by its id, without naming it.
        const saved = await saveDraft({ source: NEWER })
        expect(saved.body.draft.plugin).toEqual(
          expect.objectContaining({ id: pluginId })
        )
        // The installed plugin moves on before anyone reviews the draft.
        const between = TAGGER.replace("version: '1.0.0'", "version: '1.0.5'")
        const first = await review({
          source: between,
          from: 'editor',
          pluginId,
        })
        await apply(pluginId, {
          source: between,
          from: 'editor',
          sourceHash: hash(between),
          installedHash: hash(TAGGER),
          settingsHash: first.body.review.update.settingsHash,
        })
        const read = await review({ draft: saved.body.draft.id })
        expect(read.body.review.update).toMatchObject({
          installedVersion: '1.0.5',
        })
        expect(read.body.review.draft.writtenFor).toBe('1.0.0')
        const other = await post(plugins, '/api/plugins', {
          source: TAGGER.replace("name: 'Tag documents'", "name: 'Other'"),
          from: 'editor',
          sourceHash: hash(
            TAGGER.replace("name: 'Tag documents'", "name: 'Other'")
          ),
          enabled: false,
        })
        const wrong = await apply(other.body.id, {
          draft: saved.body.draft.id,
          sourceHash: hash(NEWER),
          installedHash: hash(between),
          settingsHash: read.body.review.update.settingsHash,
        })
        expect(wrong.status).toBe(409)
        const applied = await apply(pluginId, {
          draft: saved.body.draft.id,
          sourceHash: hash(NEWER),
          installedHash: hash(between),
          settingsHash: read.body.review.update.settingsHash,
        })
        expect(applied.status).toBe(200)
        expect(applied.body.version).toBe('1.1.0')
        expect(await prisma.pluginDraft.count()).toBe(0)
      })

      it('names the agent whose draft updated a plugin, and what it was based on once a person edits it', async () => {
        const installed = await install('sort-screenshots')
        const pluginId = installed.id as string
        const example = await prisma.plugin.findUniqueOrThrow({
          where: { id: pluginId },
          select: { source: true, sourceHash: true, version: true },
        })
        const rewritten = example.source.replace(
          `version: '${example.version}'`,
          "version: '9.0.0'"
        )
        const saved = await tool('save_plugin_draft', {
          source: rewritten,
          plugin_id: pluginId,
        })
        const read = await review({ draft: saved.draft_id })
        const applied = await apply(pluginId, {
          draft: saved.draft_id,
          sourceHash: hash(rewritten),
          installedHash: example.sourceHash,
          settingsHash: read.body.review.update.settingsHash,
        })
        expect(applied.status).toBe(200)
        expect(applied.body.origin).toEqual({
          kind: 'agent',
          by: 'Sam Rivera',
          via: 'Claude Code',
        })
        const edited = rewritten.replace("version: '9.0.0'", "version: '9.0.1'")
        const second = await review({
          source: edited,
          from: 'editor',
          pluginId,
        })
        const mine = await apply(pluginId, {
          source: edited,
          from: 'editor',
          sourceHash: hash(edited),
          installedHash: hash(rewritten),
          settingsHash: second.body.review.update.settingsHash,
        })
        expect(mine.status).toBe(200)
        expect(mine.body.origin).toEqual({
          kind: 'edited',
          version: '9.0.0',
          from: 'Sam Rivera’s agent (Claude Code)',
        })
      })

      it('discards a draft, and keeps drafts of a removed plugin as new plugins', async () => {
        const saved = await saveDraft({ source: TAGGER })
        expect(await discard(saved.body.draft.id)).toBe(200)
        expect(await discard(saved.body.draft.id)).toBe(404)
        const installed = await post(plugins, '/api/plugins', {
          source: TAGGER,
          from: 'editor',
          sourceHash: hash(TAGGER),
          enabled: false,
        })
        const draft = await saveDraft({ source: NEWER })
        expect(draft.body.draft.plugin).not.toBeNull()
        await plugin.DELETE(
          json(`/api/plugins/${installed.body.id}`, 'DELETE'),
          context(installed.body.id)
        )
        // Someone's work waits on: it is reviewed as a new plugin now.
        expect((await listed()).drafts).toEqual([
          expect.objectContaining({ id: draft.body.draft.id, plugin: null }),
        ])
        const read = await review({ draft: draft.body.draft.id })
        expect(read.body.review.update).toBeUndefined()
        expect(read.body.review.draft.writtenFor).toBeNull()
      })

      it('saves a draft without tests while the account is trying another plugin', async () => {
        const { trySource } = await import('@/lib/plugins/service')
        const slow = TAGGER.replace(
          "    if (upload.type === 'application/pdf')",
          "    while (upload.name === 'slow.pdf') {}\n    if (upload.type === 'application/pdf')"
        )
        const trying = trySource('plugin-owner', {
          source: slow,
          trigger: 'upload',
          sample: { name: 'slow.pdf', type: 'application/pdf' },
        })
        const saved = await saveDraft({ source: NEWER })
        await trying
        expect(saved.status).toBe(201)
        expect(saved.body.draft.tests).toBeNull()
        const read = await review({ draft: saved.body.draft.id })
        expect(read.body.review.draft.tests).toBeNull()
      })

      it('refuses to save over your own draft when it was saved again since you opened it', async () => {
        const first = await saveDraft({ source: TAGGER })
        const opened = { id: first.body.draft.id, sourceHash: hash(TAGGER) }
        // Your agent saves a newer version of it meanwhile.
        const newer = await tool('save_plugin_draft', { source: NEWER })
        expect(newer.draft_id).toBe(first.body.draft.id)
        const stale = await saveDraft({
          source: TAGGER.replace("'document'", "'paper'"),
          replaces: opened,
        })
        expect(stale.status).toBe(409)
        expect(stale.body.error).toBe(
          'This draft was saved again since you opened it. Open it again to see the new version.'
        )
        const kept = await prisma.pluginDraft.findUniqueOrThrow({
          where: { id: first.body.draft.id },
        })
        expect(kept).toMatchObject({
          sourceHash: hash(NEWER),
          via: 'Claude Code',
        })
      })

      it('opens a draft in the editor it belongs in, and takes it off the list once the edit is saved or installed', async () => {
        const { draftToEdit } = await import('@/lib/plugins/drafts')
        const saved = await saveDraft({ source: TAGGER })
        const id = saved.body.draft.id
        const opened = await draftToEdit(id, null)
        expect(opened).toEqual({
          ok: true,
          draft: { id, source: TAGGER, sourceHash: hash(TAGGER) },
        })
        expect(await draftToEdit(id, 'someone-else')).toEqual({
          ok: false,
          to: `/dashboard/plugins/new?draft=${id}`,
        })
        expect(await draftToEdit('gone', null)).toEqual({
          ok: false,
          to: '/dashboard/plugins/install?draft=gone',
        })
        const replaces = { id, sourceHash: hash(TAGGER) }
        // Another administrator edits it and saves their own draft over it.
        state.userId = 'plugin-admin'
        const edited = TAGGER.replace("'document'", "'paper'")
        const mine = await saveDraft({ source: edited, replaces })
        expect(mine.status).toBe(201)
        expect(
          await prisma.pluginDraft.findMany({ select: { id: true } })
        ).toEqual([{ id: mine.body.draft.id }])
        // Installing an edit of a draft that was saved again since keeps it.
        const again = { id: mine.body.draft.id, sourceHash: hash(TAGGER) }
        const kept = await post(plugins, '/api/plugins', {
          source: NEWER,
          from: 'editor',
          replaces: again,
          sourceHash: hash(NEWER),
          enabled: false,
        })
        expect(kept.status).toBe(201)
        expect(await prisma.pluginDraft.count()).toBe(1)
        // Applying an edit of the draft as it was opened takes it off.
        const pluginId = kept.body.id as string
        const opening = await draftToEdit(mine.body.draft.id, pluginId)
        expect(opening).toMatchObject({ ok: true })
        const read = await review({ source: edited, from: 'editor', pluginId })
        const applied = await apply(pluginId, {
          source: edited,
          from: 'editor',
          replaces: { id: mine.body.draft.id, sourceHash: hash(edited) },
          sourceHash: hash(edited),
          installedHash: hash(NEWER),
          settingsHash: read.body.review.update.settingsHash,
        })
        expect(applied.status).toBe(200)
        expect(await prisma.pluginDraft.count()).toBe(0)
      })

      it('lets an agent check, try and save a draft, naming the agent, and installs it as written by that agent', async () => {
        const problems = await tool('check_plugin', {
          source: TAGGER.replace("version: '1.0.0'", "version: 'one'"),
        })
        expect(problems).toMatchObject({ ok: false, problems: [{ line: 5 }] })
        const checked = await tool('check_plugin', { source: TAGGER })
        expect(checked).toMatchObject({
          ok: true,
          id: 'tag-documents',
          tests: 1,
          powers: [expect.objectContaining({ when: expect.any(String) })],
        })
        const tried = await tool('try_plugin', {
          source: TAGGER,
          upload: { name: 'invoice.pdf', type: 'application/pdf' },
        })
        expect(tried).toMatchObject({
          ok: true,
          run: {
            trigger: 'upload',
            ending: 'done',
            changes: { tags: ['document'] },
          },
          tests: { passed: 1, failed: 0, not_run: 0 },
        })
        expect(await prisma.file.count()).toBe(0)
        const saved = await tool('save_plugin_draft', { source: TAGGER })
        expect(saved).toMatchObject({
          name: 'Tag documents',
          review_url: `https://files.example.test/dashboard/plugins/install?draft=${saved.draft_id}`,
          tests: { passed: 1, failed: 0, not_run: 0 },
        })
        const listedByAgent = await tool('list_plugins', {})
        expect(listedByAgent.drafts).toEqual([
          expect.objectContaining({
            id: saved.draft_id,
            by: 'Sam Rivera’s agent (Claude Code)',
          }),
        ])
        const installed = await post(plugins, '/api/plugins', {
          draft: saved.draft_id,
          sourceHash: hash(TAGGER),
          enabled: true,
        })
        expect(installed.body.origin).toEqual({
          kind: 'agent',
          by: 'Sam Rivera',
          via: 'Claude Code',
        })
        await expect(
          tool('save_plugin_draft', {
            source: TAGGER.replace("version: '1.0.0'", "version: 'one'"),
          })
        ).rejects.toThrow(/Line 5, column \d+: /)
      })

      it('lets an agent try an action on the account’s own file, with links at the address it connected to', async () => {
        const { source } = await examples.readExample('copy-as-markdown')
        await upload('harbour.png')
        const mine = await prisma.file.findFirstOrThrow()
        await expect(
          tool('try_plugin', { source, action: 'markdown' })
        ).rejects.toThrow('Give the `file_id` to run the action on.')
        const tried = await tool('try_plugin', {
          source,
          action: 'markdown',
          file_id: mine.id,
        })
        expect(tried).toMatchObject({
          ok: true,
          run: {
            trigger: 'action',
            ending: 'done',
            result: {
              copy: `![harbour.png](https://files.example.test/api/files${mine.urlPath})`,
            },
          },
          tests: { passed: 3, failed: 0, not_run: 0 },
        })
        expect(await prisma.pluginRun.count()).toBe(0)
        await expect(
          tool(
            'try_plugin',
            { source, action: 'markdown', file_id: mine.id },
            'plugin-admin'
          )
        ).rejects.toThrow(/own files/)
      })

      it('never answers a secret, and shows what a plugin wrote only on the agent’s own runs', async () => {
        const discordPlugin = await install('post-to-discord', {
          webhook: 'https://discord.com/api/webhooks/1/abc',
        })
        const read = await tool('read_plugin', { plugin: 'post-to-discord' })
        expect(read.id).toBe(discordPlugin.id)
        expect(read.settings).toContainEqual(
          expect.objectContaining({
            name: 'webhook',
            type: 'secret',
            saved: true,
          })
        )
        expect(JSON.stringify(read.settings)).not.toContain('api/webhooks')
        expect(read.network).toEqual(['discord.com'])
        const blocker = await install('block-file-types')
        expect(
          (
            await upload(
              'setup.exe',
              Buffer.from('MZ\x90\x00'),
              'application/x-msdownload'
            )
          ).status
        ).toBe(422)
        const mine = await tool('read_plugin_runs', { plugin: blocker.id })
        expect(mine.runs[0]).toMatchObject({
          outcome: 'refused',
          mine: true,
          detail: { text: 'Refused: Programs can’t be uploaded here.' },
        })
        const theirs = await tool(
          'read_plugin_runs',
          { plugin: blocker.id, failed: false },
          'plugin-admin'
        )
        expect(theirs.runs[0]).toMatchObject({
          outcome: 'refused',
          mine: false,
        })
        expect(theirs.runs[0].detail).toBeUndefined()
        expect(JSON.stringify(theirs)).not.toContain('Programs can’t')
      })

      describe('suggestions from people who suggest plugins', () => {
        const OTHER = TAGGER.replace(
          "name: 'Tag documents'",
          "name: 'Tag invoices'"
        )
        async function suggester() {
          const role = await prisma.role.create({
            data: {
              name: 'Suggesters',
              permissions: ['plugins.suggest'],
              position: 1,
            },
          })
          await prisma.user.update({
            where: { id: 'plugin-owner' },
            data: { roles: { set: [{ id: role.id }] } },
          })
          state.userId = 'plugin-owner'
        }
        const mine = async () => {
          const route = await import('@/app/api/plugins/mine/route')
          const response = await route.GET(
            json('/api/plugins/mine', 'GET'),
            {} as never
          )
          return (await response.json()) as {
            offered: Array<{ name: string; on: boolean }>
            suggestions: Array<Record<string, unknown>> | null
          }
        }

        it('saves a suggestion without running any of it, and only its author withdraws it', async () => {
          // Off by default: nobody can suggest until an administrator says so.
          expect(catalog.DEFAULT_PERMISSIONS).not.toContain('plugins.suggest')
          await prisma.user.update({
            where: { id: 'plugin-owner' },
            data: { roles: { set: [] } },
          })
          expect((await saveDraft({ source: TAGGER })).status).toBe(403)
          expect(
            (await review({ source: TAGGER, from: 'editor' })).status
          ).toBe(403)
          expect((await mine()).suggestions).toBeNull()
          await suggester()
          // Checked as it's typed, as a new plugin only.
          expect(
            (await review({ source: TAGGER, from: 'editor' })).body
          ).toMatchObject({ ok: true })
          expect((await review({ example: 'sort-screenshots' })).status).toBe(
            403
          )
          expect(
            (await review({ link: 'https://example.com/plugin.ts' })).status
          ).toBe(403)
          // Never run on the server, not even as a dry run.
          expect(
            (
              await post(trial, '/api/plugins/try', {
                source: TAGGER,
                trigger: 'upload',
                sample: { name: 'invoice.pdf', type: 'application/pdf' },
              })
            ).status
          ).toBe(403)
          const saved = await saveDraft({ source: TAGGER })
          expect(saved).toMatchObject({
            status: 201,
            body: {
              ok: true,
              draft: { suggested: true, tests: null, by: 'Sam Rivera' },
            },
          })
          const id = saved.body.draft.id
          expect(
            await prisma.pluginDraft.findUniqueOrThrow({ where: { id } })
          ).toMatchObject({ suggested: true, testRun: null })
          // The audit log tells a suggestion from an administrator's draft.
          const sent = await prisma.auditEvent.findFirstOrThrow({
            where: { action: 'plugin_draft.upsert', targetId: id },
          })
          expect(JSON.stringify(sent.details)).toContain('"suggested":true')
          expect(JSON.stringify(sent.details)).not.toContain('definePlugin')
          expect((await mine()).suggestions).toEqual([
            expect.objectContaining({
              id,
              name: 'Tag documents',
              version: '1.0.0',
              plugin: null,
            }),
          ])
          // Not a new version of an installed plugin, named by its id.
          state.userId = 'plugin-admin'
          const installed = await install('sort-screenshots')
          const theirs = await saveDraft({ source: OTHER })
          expect(
            (await listed()).drafts.find((draft) => draft.id === id)
          ).toMatchObject({ suggested: true, by: 'Sam Rivera' })
          state.userId = 'plugin-owner'
          expect(
            (await saveDraft({ source: TAGGER, pluginId: installed.id })).status
          ).toBe(403)
          expect(
            (
              await review({
                source: TAGGER,
                from: 'editor',
                pluginId: installed.id,
              })
            ).status
          ).toBe(403)
          // Someone else's draft is not theirs to withdraw, or to replace.
          expect(await discard(theirs.body.draft.id)).toBe(404)
          const again = await saveDraft({
            source: TAGGER.replace("version: '1.0.0'", "version: '1.0.1'"),
            replaces: { id: theirs.body.draft.id, sourceHash: hash(OTHER) },
          })
          expect(again).toMatchObject({ status: 201, body: { draft: { id } } })
          expect(
            await prisma.pluginDraft.count({
              where: { id: theirs.body.draft.id },
            })
          ).toBe(1)
          expect(await discard(id)).toBe(200)
          expect((await mine()).suggestions).toEqual([])
          // Downloading the types is fine: they're only types.
          const { GET } = await import('@/app/api/plugins/types/route')
          expect(
            (await GET(json('/api/plugins/types', 'GET'), {} as never)).status
          ).toBe(200)
          // Lists show the description and icon kept when it was saved,
          // without reading its source again.
          const described = TAGGER.replace(
            "version: '1.0.0',",
            "version: '1.0.0',\n  description: 'Tags PDFs.',\n  icon: 'tag',"
          )
          const kept = (await saveDraft({ source: described })).body.draft
          expect(kept).toMatchObject({ description: 'Tags PDFs.', icon: 'tag' })
          await prisma.pluginDraft.update({
            where: { id: kept.id },
            data: { source: 'not read by lists' },
          })
          expect((await mine()).suggestions).toEqual([
            expect.objectContaining({ id: kept.id, icon: 'tag' }),
          ])
          state.userId = 'plugin-admin'
          expect(
            (await listed()).drafts.find((draft) => draft.id === kept.id)
          ).toMatchObject({ description: 'Tags PDFs.', icon: 'tag' })
        })

        it('limits what someone who suggests plugins checks and sends by its size, never an administrator', async () => {
          await suggester()
          const { SUGGESTIONS } = await import('@/lib/plugins/limits')
          const { suggestionChecks: checks, suggestionSends: sends } =
            await import('@/lib/plugins/suggestion-limits')
          const keys = ['user:plugin-owner', 'user:plugin-admin']
          const forget = () =>
            Promise.all(
              keys.flatMap((key) => [sends.delete(key), checks.delete(key)])
            )
          await forget()
          state.accountLimits = true
          try {
            // Each 16 KB of source, or part of it, costs a point.
            await sends.consume(keys[0], SUGGESTIONS.sendPoints - 1)
            expect((await saveDraft({ source: TAGGER })).status).toBe(201)
            expect(await saveDraft({ source: TAGGER })).toMatchObject({
              status: 429,
              body: { error: 'Too many requests' },
            })
            // With two points left, a short check fits and a long one doesn't.
            await checks.consume(keys[0], SUGGESTIONS.checkPoints - 2)
            const check = { source: TAGGER, from: 'editor' }
            expect((await review(check)).status).toBe(200)
            const long = `${TAGGER}\n// ${'x'.repeat(40 * 1024)}`
            expect(
              (await review({ source: long, from: 'editor' })).status
            ).toBe(429)
            // Past the largest suggestion, it's refused before it's read.
            await forget()
            const huge = `${TAGGER}\n// ${'x'.repeat(SUGGESTIONS.sourceBytes)}`
            expect(
              (await review({ source: huge, from: 'editor' })).status
            ).toBe(413)
            expect((await saveDraft({ source: huge })).status).toBe(413)
            // Someone who manages plugins spends neither budget.
            state.userId = 'plugin-admin'
            await sends.consume(keys[1], SUGGESTIONS.sendPoints)
            await checks.consume(keys[1], SUGGESTIONS.checkPoints)
            expect((await review(check)).status).toBe(200)
            expect(
              (await review({ source: huge, from: 'editor' })).status
            ).toBe(200)
            expect((await saveDraft({ source: OTHER })).status).toBe(201)
          } finally {
            state.accountLimits = false
            await forget()
          }
        })

        it('is reviewed, tested and offered by an administrator', async () => {
          await suggester()
          const { id } = (await saveDraft({ source: TAGGER })).body.draft
          state.userId = 'plugin-admin'
          const read = await review({ draft: id })
          expect(read.body.review).toMatchObject({
            from: { kind: 'suggested', by: 'Sam Rivera' },
            draft: { suggested: true, tests: null },
          })
          // Its tests run when an administrator asks.
          expect(
            (await post(trial, '/api/plugins/try', { source: TAGGER })).body
          ).toMatchObject({ passed: 1, failed: 0 })
          const installed = await post(plugins, '/api/plugins', {
            draft: id,
            sourceHash: hash(TAGGER),
            enabled: true,
            audience: 'opt-in',
          })
          expect(installed).toMatchObject({
            status: 201,
            body: {
              audience: 'opt-in',
              enabled: true,
              origin: { kind: 'suggested', by: 'Sam Rivera' },
            },
          })
          expect(await prisma.pluginDraft.count()).toBe(0)
          state.userId = 'plugin-owner'
          const view = await mine()
          expect(view.suggestions).toEqual([])
          expect(view.offered).toEqual([
            expect.objectContaining({ name: 'Tag documents', on: false }),
          ])
          // Offered, a required setting is each person's to fill in.
          state.userId = 'plugin-admin'
          const { sourceHash } = await examples.readExample('post-to-discord')
          expect(
            (
              await post(plugins, '/api/plugins', {
                example: 'post-to-discord',
                sourceHash,
                enabled: true,
              })
            ).status
          ).toBe(400)
          expect(
            (
              await post(plugins, '/api/plugins', {
                example: 'post-to-discord',
                sourceHash,
                enabled: true,
                audience: 'opt-in',
              })
            ).body
          ).toMatchObject({ audience: 'opt-in', enabled: true })
        })
      })
    })
  })

  describe('people who turn a plugin on', () => {
    const WEBHOOK = 'https://discord.com/api/webhooks/1/abc'
    const OWN = 'https://discord.com/api/webhooks/2/own'
    const THEIRS = 'https://discord.com/api/webhooks/3/theirs'

    const mine = async () => {
      const route = await import('@/app/api/plugins/mine/route')
      const response = await route.GET(
        json('/api/plugins/mine', 'GET'),
        {} as never
      )
      return { status: response.status, body: await response.json() }
    }
    const turn = async (id: string, body: unknown) => {
      const route = await import('@/app/api/plugins/mine/[id]/route')
      const response = await route.PATCH(
        json(`/api/plugins/mine/${id}`, 'PATCH', body),
        context(id)
      )
      return { status: response.status, body: await response.json() }
    }
    const patch = async (id: string, body: unknown) => {
      const response = await plugin.PATCH(
        json(`/api/plugins/${id}`, 'PATCH', body),
        context(id)
      )
      return { status: response.status, body: await response.json() }
    }
    const detail = async (id: string) =>
      (await plugin.GET(json(`/api/plugins/${id}`, 'GET'), context(id))).json()
    const activity = async (id: string) => {
      const response = await runs.GET(
        new Request(`http://localhost/api/plugins/${id}/runs`),
        context(id)
      )
      return (await response.json()) as {
        runs: Array<{ summary: string; status: string }>
      }
    }
    async function work() {
      const { claimRuns, executeRun } = await import('@/lib/plugins/background')
      const claimed = await claimRuns(3)
      await Promise.all(claimed.map(executeRun))
      return claimed.length
    }
    const as = (userId: string) => {
      state.userId = userId
    }

    it('checks uploads only for the people who turned it on, with their own settings', async () => {
      const installed = await install('sort-screenshots')
      expect(
        (await patch(installed.id, { audience: 'opt-in' })).body
      ).toMatchObject({ audience: 'opt-in', people: { on: 0, troubled: 0 } })
      await upload('Screenshot 1.png')
      expect(await prisma.vaultFolder.count()).toBe(0)
      expect(await prisma.pluginRun.count()).toBe(0)
      expect((await mine()).body).toMatchObject({
        off: false,
        everyone: [],
        offered: [
          {
            id: installed.id,
            name: 'Sort screenshots',
            on: false,
            summary:
              'Runs before your uploads are saved. Can rename, tag and move them.',
          },
        ],
      })
      const turned = await turn(installed.id, {
        on: true,
        settings: { folder: 'Mine' },
      })
      expect(turned.status).toBe(200)
      expect(turned.body.offered[0]).toMatchObject({
        on: true,
        settings: [expect.objectContaining({ name: 'folder', value: 'Mine' })],
      })
      await upload('Screenshot 2.png')
      expect(
        await prisma.file.findFirstOrThrow({
          where: { name: 'Screenshot 2.png' },
          select: { folder: { select: { name: true } } },
        })
      ).toEqual({ folder: { name: 'Mine' } })
      // Someone who hasn't turned it on: nothing runs on their files.
      as('plugin-admin')
      await upload('Screenshot 3.png')
      expect(
        await prisma.file.findFirstOrThrow({
          where: { name: 'Screenshot 3.png' },
          select: { folderId: true },
        })
      ).toEqual({ folderId: null })
      expect((await mine()).body.offered[0].on).toBe(false)
      expect(await detail(installed.id)).toMatchObject({
        audience: 'opt-in',
        people: { on: 1, troubled: 0 },
        missingSettings: [],
        runsFor: expect.stringContaining('people who turn it on'),
      })
      const { pluginTools } = await import('@/lib/mcp/tools/plugins')
      const listed = (await pluginTools
        .find((tool) => tool.name === 'list_plugins')!
        .run({} as never, { origin: 'https://files.example.test' } as never)
        .then((answer) => answer.structured)) as {
        plugins: Array<{ runs_for: string; people?: unknown }>
      }
      expect(listed.plugins[0]).toMatchObject({
        runs_for: 'opt-in',
        people: { on: 1, troubled: 0 },
      })
      // Recorded with the names of what they set, never the values.
      const event = await vi.waitFor(async () => {
        const found = await prisma.auditEvent.findFirst({
          where: { action: 'plugin_user.create' },
        })
        expect(found).toMatchObject({
          category: 'plugins',
          targetType: 'plugin_user',
          targetName: 'Sort screenshots',
        })
        return found
      })
      expect(JSON.stringify(event)).toContain('folder')
      expect(JSON.stringify(event)).not.toContain('Mine')
      // Listed, numbered and run after the checks for everyone, wherever it
      // was in the order.
      const blocker = await install('block-file-types')
      const listing = await (
        await plugins.GET(json('/api/plugins', 'GET'), {} as never)
      ).json()
      expect(
        listing.plugins.map((row: { id: string; order: number }) => [
          row.id,
          row.order,
        ])
      ).toEqual([
        [blocker.id, 1],
        [installed.id, 2],
      ])
      // Moving it up leaves it after them: the order is within each group.
      expect((await patch(installed.id, { move: 'up' })).status).toBe(200)
      expect(
        (
          await (
            await plugins.GET(json('/api/plugins', 'GET'), {} as never)
          ).json()
        ).plugins.map((row: { id: string }) => row.id)
      ).toEqual([blocker.id, installed.id])
    })

    it('posts with their own secret, pauses for them alone, and resumes when they ask', async () => {
      const installed = await install('post-to-discord', { webhook: WEBHOOK })
      await patch(installed.id, { audience: 'opt-in' })
      // A required setting comes first, and a secret must be on its host.
      expect(await turn(installed.id, { on: true })).toMatchObject({
        status: 400,
        body: { field: 'webhook' },
      })
      expect(
        await turn(installed.id, {
          on: true,
          settings: { webhook: 'https://example.com/hook' },
        })
      ).toMatchObject({ status: 400, body: { field: 'webhook' } })
      const { body } = await turn(installed.id, {
        on: true,
        settings: { webhook: OWN },
      })
      expect(body.offered[0].settings).toContainEqual(
        expect.objectContaining({ name: 'webhook', value: true })
      )
      expect(JSON.stringify(body)).not.toContain('api/webhooks')
      await upload('harbour.png')
      expect(await work()).toBe(1)
      expect(network.sent.map((request) => request.url.href)).toEqual([OWN])
      // Nothing is queued for someone who hasn't turned it on.
      as('plugin-admin')
      await upload('other.png')
      expect(await prisma.pluginRun.count()).toBe(1)
      as('plugin-owner')
      network.status = 403
      for (let index = 0; index < 10; index++)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each upload in turn
        await upload(`image-${index}.png`)
      while (await work());
      const key = {
        pluginId_userId: { pluginId: installed.id, userId: 'plugin-owner' },
      }
      expect(
        await prisma.pluginUser.findUniqueOrThrow({ where: key })
      ).toMatchObject({ pausedAt: expect.any(Date), backgroundFailures: 10 })
      // Paused for them alone: the plugin's own health is untouched.
      expect(
        await prisma.plugin.findUniqueOrThrow({ where: { id: installed.id } })
      ).toMatchObject({ pausedAt: null, backgroundFailures: 0 })
      expect(await detail(installed.id)).toMatchObject({
        people: { on: 1, troubled: 1 },
        problem: 'Paused or failing for 1 person',
      })
      // While paused, their new files wait.
      network.status = 204
      await upload('later.png')
      expect(await work()).toBe(0)
      expect((await mine()).body.offered[0]).toMatchObject({
        pausedAt: expect.any(String),
        held: 1,
      })
      // Theirs to resume: an administrator neither sees nor sends them.
      expect((await detail(installed.id)).held).toBe(0)
      await patch(installed.id, { held: 'send' })
      expect(await prisma.pluginRun.count({ where: { status: 'HELD' } })).toBe(
        1
      )
      const resumed = await turn(installed.id, { resume: 'send' })
      expect(resumed.body.offered[0]).toMatchObject({ pausedAt: null, held: 0 })
      expect(await work()).toBe(1)
      expect(network.sent.at(-1)?.url.href).toBe(OWN)
      expect(
        await prisma.pluginUser.findUniqueOrThrow({ where: key })
      ).toMatchObject({ backgroundFailures: 0 })
    })

    it('skips what waits when it becomes opt-in, and a person’s runs when they turn it off', async () => {
      const installed = await install('post-to-discord', { webhook: WEBHOOK })
      await upload('harbour.png')
      await patch(installed.id, { audience: 'opt-in' })
      expect(await prisma.pluginRun.findFirstOrThrow()).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'audience',
      })
      expect((await activity(installed.id)).runs[0].summary).toBe(
        'Not run: it now runs only for people who turn it on'
      )
      await turn(installed.id, { on: true, settings: { webhook: OWN } })
      await upload('second.png')
      const second = await prisma.file.findFirstOrThrow({
        where: { name: 'second.png' },
      })
      await turn(installed.id, { on: false })
      expect(
        await prisma.pluginRun.findFirstOrThrow({
          where: { fileId: second.id },
        })
      ).toMatchObject({ status: 'SKIPPED', errorCode: 'person-off' })
      expect(await work()).toBe(0)
      // Their settings stay for when they turn it back on.
      expect((await turn(installed.id, { on: true })).status).toBe(200)
      // For everyone again: the administrator's settings apply.
      await patch(installed.id, { audience: 'everyone' })
      as('plugin-admin')
      await upload('third.png')
      expect(await work()).toBe(1)
      expect(network.sent.at(-1)?.url.href).toBe(WEBHOOK)
      expect(await prisma.pluginUser.count()).toBe(1)
      expect((await mine()).body.offered).toEqual([])
      expect((await turn(installed.id, { on: false })).status).toBe(404)
    })

    it('never runs or holds a run for someone who turned it off while it was underway', async () => {
      const { claimRuns, executeRun, sweepQueue } =
        await import('@/lib/plugins/background')
      const installed = await install('post-to-discord', { webhook: WEBHOOK })
      await patch(installed.id, { audience: 'opt-in' })
      await turn(installed.id, { on: true, settings: { webhook: OWN } })
      // Claimed, then turned off before it runs: skipped, nothing sent.
      await upload('harbour.png')
      const [claimed] = await claimRuns(1)
      await turn(installed.id, { on: false })
      await executeRun(claimed)
      expect(network.sent).toEqual([])
      expect(
        await prisma.pluginRun.findUniqueOrThrow({ where: { id: claimed.id } })
      ).toMatchObject({ status: 'SKIPPED', errorCode: 'person-off' })
      // One whose process stopped mid-run, and one that comes back to retry
      // after they turned it off: skipped, not held for an administrator.
      await turn(installed.id, { on: true })
      await upload('stopped.png')
      await upload('retried.png')
      const [stopped, retried] = await prisma.pluginRun.findMany({
        where: { status: 'PENDING' },
        orderBy: { createdAt: 'asc' },
      })
      await prisma.pluginRun.update({
        where: { id: stopped.id },
        data: {
          status: 'RUNNING',
          attempts: 1,
          leaseId: 'stopped',
          leaseUntil: new Date(Date.now() - 1000),
        },
      })
      await prisma.pluginRun.update({
        where: { id: retried.id },
        data: {
          status: 'RUNNING',
          attempts: 1,
          leaseId: 'live',
          leaseUntil: new Date(Date.now() + 60_000),
        },
      })
      await turn(installed.id, { on: false })
      await prisma.pluginRun.update({
        where: { id: retried.id },
        data: { status: 'PENDING', leaseId: null, leaseUntil: null },
      })
      await sweepQueue()
      expect(
        await prisma.pluginRun.findMany({
          where: { id: { in: [stopped.id, retried.id] } },
          select: { status: true, errorCode: true },
        })
      ).toEqual([
        { status: 'SKIPPED', errorCode: 'person-off' },
        { status: 'SKIPPED', errorCode: 'person-off' },
      ])
      expect((await detail(installed.id)).held).toBe(0)
      // Changing who it runs for starts each person's health afresh too.
      await turn(installed.id, { on: true })
      const key = {
        pluginId_userId: { pluginId: installed.id, userId: 'plugin-owner' },
      }
      await prisma.pluginUser.update({
        where: key,
        data: {
          pausedAt: new Date(),
          backgroundFailures: 10,
          uploadFailures: 10,
        },
      })
      expect((await detail(installed.id)).problem).toBe(
        'Paused or failing for 1 person'
      )
      await patch(installed.id, { audience: 'everyone' })
      await patch(installed.id, { audience: 'opt-in' })
      expect(
        await prisma.pluginUser.findUniqueOrThrow({ where: key })
      ).toMatchObject({
        on: true,
        pausedAt: null,
        backgroundFailures: 0,
        uploadFailures: 0,
      })
      expect((await detail(installed.id)).problem).toBeNull()
    })

    it('offers its actions only to the people who turned it on', async () => {
      const installed = await install('copy-as-markdown')
      await patch(installed.id, { audience: 'opt-in' })
      await upload('harbour.png')
      const file = await prisma.file.findFirstOrThrow()
      const menu = async () => {
        const route = await import('@/app/api/plugins/actions/route')
        const response = await route.GET(
          json('/api/plugins/actions', 'GET'),
          {} as never
        )
        return (await response.json()).actions as Array<{ pluginId: string }>
      }
      const pick = async () => {
        const route =
          await import('@/app/api/plugins/[id]/actions/[action]/route')
        const response = await route.POST(
          json(`/api/plugins/${installed.id}/actions/markdown`, 'POST', {
            fileId: file.id,
          }),
          {
            params: Promise.resolve({ id: installed.id, action: 'markdown' }),
          } as never
        )
        return { status: response.status, body: await response.json() }
      }
      expect(await menu()).toEqual([])
      expect((await pick()).status).toBe(404)
      await turn(installed.id, { on: true })
      expect(await menu()).toEqual([
        expect.objectContaining({ pluginId: installed.id, key: 'markdown' }),
      ])
      expect(await pick()).toMatchObject({
        status: 200,
        body: { copy: expect.stringContaining('harbour.png') },
      })
    })

    it('carries people’s settings through an update, and turns it off for those a new website leaves without a secret', async () => {
      const installed = await install('post-to-discord', { webhook: WEBHOOK })
      await patch(installed.id, { audience: 'opt-in' })
      await turn(installed.id, { on: true, settings: { webhook: OWN } })
      as('plugin-admin')
      await turn(installed.id, {
        on: true,
        settings: { webhook: THEIRS, imagesOnly: false },
      })
      const post = async (
        route: {
          POST: (request: Request, context: never) => Promise<Response>
        },
        path: string,
        body: unknown,
        id?: string
      ) => {
        const response = await route.POST(
          json(path, 'POST', body),
          (id ? context(id) : {}) as never
        )
        return { status: response.status, body: await response.json() }
      }
      async function updateTo(
        change: (source: string) => string,
        answers: Record<string, unknown> = {}
      ) {
        const row = await prisma.plugin.findUniqueOrThrow({
          where: { id: installed.id },
        })
        const next = change(row.source)
        const read = await post(inspect, '/api/plugins/inspect', {
          source: next,
          from: 'editor',
          pluginId: installed.id,
        })
        const applied = await post(
          update,
          `/api/plugins/${installed.id}/update`,
          {
            source: next,
            from: 'editor',
            sourceHash: examples.hashSource(next),
            installedHash: row.sourceHash,
            settingsHash: read.body.review.update.settingsHash,
            ...answers,
          },
          installed.id
        )
        return { review: read.body.review, applied }
      }
      const version = (to: string) => (source: string) =>
        source.replace(/version: '[^']+'/, `version: '${to}'`)
      // Same websites: everyone's settings, secrets included, carry over.
      const same = await updateTo(version('2.0.0'))
      expect(same.review.update.people).toEqual({
        on: 2,
        secretsCleared: 0,
        turnedOff: 0,
      })
      expect(same.review.runsFor).toContain('people who turn it on')
      expect(same.applied.status).toBe(200)
      expect((await mine()).body.offered[0]).toMatchObject({
        on: true,
        settings: expect.arrayContaining([
          expect.objectContaining({ name: 'webhook', value: true }),
          expect.objectContaining({ name: 'imagesOnly', value: false }),
        ]),
      })
      // A new website: people weren't asked, so their secrets go, and the
      // required one being empty turns it off for them.
      const wider = await updateTo(
        (source) =>
          version('3.0.0')(source).replace(
            "network: ['discord.com']",
            "network: ['discord.com', 'hooks.example.org']"
          ),
        { secrets: 'keep' }
      )
      expect(wider.review.update.people).toEqual({
        on: 2,
        secretsCleared: 2,
        turnedOff: 2,
      })
      expect(wider.applied.status).toBe(200)
      expect((await mine()).body.offered[0]).toMatchObject({
        on: false,
        missingSettings: ['webhook'],
        settings: expect.arrayContaining([
          expect.objectContaining({ name: 'webhook', value: null }),
          expect.objectContaining({ name: 'imagesOnly', value: false }),
        ]),
      })
      expect(await prisma.pluginUser.count({ where: { on: true } })).toBe(0)
      // The administrator kept theirs, as they chose.
      expect(
        (await detail(installed.id)).settings.find(
          (row: { name: string }) => row.name === 'webhook'
        ).value
      ).toBe(true)
    })
  })
})
