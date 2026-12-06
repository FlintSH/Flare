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
vi.mock('@/lib/security/rate-limit', async (original) => ({
  ...(await original()),
  rateLimit: async () => null,
}))
vi.mock('@/lib/storage', () => ({ getStorageProvider: async () => storage }))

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
  })

  beforeEach(async () => {
    state.userId = 'plugin-owner'
    state.objects.clear()
    vi.stubEnv('FLARE_PLUGINS', '')
    await prisma.pluginRun.deleteMany()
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

  async function install(example: 'sort-screenshots' | 'block-file-types') {
    const { sourceHash } = await examples.readExample(example)
    const response = await plugins.POST(
      json('/api/plugins', 'POST', { example, sourceHash, enabled: true }),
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
        granted: { permissions: permissions ?? read.manifest.permissions },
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
})
