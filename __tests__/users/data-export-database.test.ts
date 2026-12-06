import { readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import yauzl from 'yauzl'

// A database of its own: these tests claim every waiting export.
const databaseUrl = process.env.FLARE_DATA_EXPORT_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

/**
 * Storage as an export sees it: objects to read, and the ZIPs it writes kept
 * in memory. `hold` makes reads of an object wait until released.
 */
const storage = vi.hoisted(() => {
  const state = {
    objects: new Map<string, Buffer>(),
    written: new Map<string, Buffer>(),
    deleted: [] as string[],
    held: new Map<string, Promise<void>>(),
    failWrites: 0,
    signed: false,
    signedFor: [] as number[],
  }
  const provider = {
    kind: 's3' as const,
    target: {
      provider: 's3' as const,
      bucket: 'exports',
      region: 'test',
      endpoint: '',
      forcePathStyle: false,
    },
    async getFileStream(path: string, range?: { start: number; end: number }) {
      if (state.written.has(path)) {
        const bytes = state.written.get(path)!
        return Readable.from([
          range ? bytes.subarray(range.start, range.end + 1) : bytes,
        ])
      }
      const bytes = state.objects.get(path)
      if (!bytes)
        throw Object.assign(new Error(`NoSuchKey: ${path}`), {
          name: 'NoSuchKey',
        })
      const wait = state.held.get(path)
      return Readable.from(
        (async function* () {
          yield bytes.subarray(0, 1)
          await wait
          yield bytes.subarray(1)
        })()
      )
    },
    async uploadStream(
      stream: Readable,
      path: string,
      _type: string,
      signal?: AbortSignal
    ) {
      const chunks: Buffer[] = []
      await pipeline(
        stream,
        new Writable({
          write(chunk, _encoding, done) {
            chunks.push(chunk)
            done()
          },
        }),
        { signal }
      )
      if (state.failWrites > 0) {
        state.failWrites--
        throw new Error('Storage refused the write')
      }
      const bytes = Buffer.concat(chunks)
      state.written.set(path, bytes)
      return { size: bytes.length }
    },
    async deleteFile(path: string) {
      state.deleted.push(path)
      state.written.delete(path)
    },
    async getFileSize(path: string) {
      const bytes = state.written.get(path)
      if (!bytes)
        throw Object.assign(new Error('NotFound'), { name: 'NotFound' })
      return bytes.length
    },
    async getDownloadUrl(
      path: string,
      _name?: string,
      _type?: string,
      expiresIn = 21600
    ) {
      if (!state.signed) return null
      state.signedFor.push(expiresIn)
      return `https://exports.test/${path}?expires=${expiresIn}`
    },
  }
  return { state, provider }
})

vi.mock('@/lib/storage', async (original) => ({
  ...(await original<typeof import('@/lib/storage')>()),
  getStorageProvider: async () => storage.provider,
}))
vi.mock('@/lib/storage/target-provider', () => ({
  StorageTargetChangedError: class extends Error {},
  getStorageProviderForTarget: vi.fn(async () => storage.provider),
}))
const owner = vi.hoisted(() => ({ id: 'export-owner' }))
vi.mock('@/lib/users/export-access', () => ({
  requireExportOwner: async () => ({ id: owner.id }),
}))

async function unzip(archive: Buffer) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(archive, { lazyEntries: true }, (error, file) =>
      error ? reject(error) : resolve(file)
    )
  )
  const entries = new Map<string, Buffer>()
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) =>
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error)
        const chunks: Buffer[] = []
        for await (const chunk of stream) chunks.push(chunk as Buffer)
        entries.set(entry.fileName, Buffer.concat(chunks))
        zip.readEntry()
      })
    )
    zip.on('end', resolve)
    zip.on('error', reject)
    zip.readEntry()
  })
  return entries
}

suite('data exports against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let jobs: typeof import('@/lib/users/export-jobs')
  let config: typeof import('@/lib/config')
  let deletion: typeof import('@/lib/storage/deletion')
  let download: typeof import('@/app/api/profile/export/prepared/download/route')
  let prepared: typeof import('@/app/api/profile/export/prepared/route')

  async function lifetime(hours: number) {
    const value = structuredClone(config.DEFAULT_CONFIG)
    value.settings.general.storage.exportLifetimeHours = hours
    await prisma.config.upsert({
      where: { key: 'flare_config' },
      create: { key: 'flare_config', value: value as object },
      update: { value: value as object },
    })
  }

  async function file(name: string, bytes: string, data: object = {}) {
    const path = `uploads/owner/${name}`
    storage.state.objects.set(path, Buffer.from(bytes))
    return prisma.file.create({
      data: {
        name,
        urlPath: `/${name}`,
        path,
        mimeType: 'text/plain',
        size: bytes.length / 1024 / 1024,
        userId: owner.id,
        uploadedAt: new Date('2026-11-01T10:00:00Z'),
        ...data,
      },
    })
  }

  /** Starts an export as the page would, naming the one it replaces. */
  const start = async (replaces: string | null = null) =>
    (await jobs.startExport(owner.id, replaces)).export
  const claim = () => jobs.claimExport(storage.provider)
  const run = (claimed: Awaited<ReturnType<typeof claim>>) =>
    jobs.runExport(claimed!, storage.provider as never)

  /** Claims the next export and runs it to the end. */
  async function work() {
    const claimed = await claim()
    expect(claimed).not.toBeNull()
    await run(claimed)
    return claimed!
  }

  const queuedPaths = async () =>
    (await prisma.storageDeletion.findMany()).map((job) => job.path).sort()

  /** Waits until the running export reports `current` as the file it is adding. */
  const adding = (current: string) =>
    vi.waitFor(
      async () =>
        expect((await jobs.findPreparedExport(owner.id))?.current).toBe(
          current
        ),
      { timeout: 5_000, interval: 50 }
    )

  const row = () =>
    prisma.dataExport.findUniqueOrThrow({ where: { userId: owner.id } })

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use an explicitly named disposable local _test database')
    url.searchParams.set('connection_limit', '2')
    vi.stubEnv('DATABASE_URL', url.toString())
    prisma = (await import('@/lib/database/prisma')).prisma
    jobs = await import('@/lib/users/export-jobs')
    config = await import('@/lib/config')
    deletion = await import('@/lib/storage/deletion')
    download = await import('@/app/api/profile/export/prepared/download/route')
    prepared = await import('@/app/api/profile/export/prepared/route')
    ;(await import('@/lib/audit')).configureAuditWriter(async () => {})
  })

  afterAll(async () => {
    await prisma?.$disconnect()
  })

  beforeEach(async () => {
    storage.state.objects.clear()
    storage.state.written.clear()
    storage.state.deleted = []
    storage.state.held.clear()
    storage.state.failWrites = 0
    storage.state.signed = false
    storage.state.signedFor = []
    await prisma.storageDeletion.deleteMany()
    await prisma.user.deleteMany()
    await prisma.user.create({
      data: {
        id: owner.id,
        name: 'Owner',
        email: 'owner@example.test',
        urlId: 'owner',
        uploadToken: 'owner-token',
      },
    })
    await lifetime(72)
  })

  it('prepares the ZIP in storage and keeps it for the configured lifetime', async () => {
    const folder = await prisma.vaultFolder.create({
      data: { userId: owner.id, name: 'Work', normalizedName: 'work' },
    })
    const tag = await prisma.vaultTag.create({
      data: { userId: owner.id, name: 'Receipts', normalizedName: 'receipts' },
    })
    const notes = await file('notes.txt', 'first file', { folderId: folder.id })
    await prisma.vaultFileTag.create({
      data: { fileId: notes.id, tagId: tag.id },
    })
    await file('plan.txt', 'second file')
    await prisma.shortenedUrl.create({
      data: {
        userId: owner.id,
        shortCode: 'abc',
        targetUrl: 'https://example.test',
      },
    })
    await lifetime(24)

    const started = await start()
    // Answered at once; the worker counts the files.
    expect(started).toMatchObject({ status: 'queued', files: 0 })
    // Asking again while it waits changes nothing.
    expect((await start()).createdAt).toBe(started.createdAt)

    const before = Date.now()
    const claimed = await work()
    const view = await jobs.findPreparedExport(owner.id)
    expect(view).toMatchObject({
      id: claimed.id,
      status: 'ready',
      stage: null,
      files: 2,
      filesDone: 2,
      skipped: 0,
    })
    const expires = new Date(view!.expiresAt!).getTime()
    expect(expires - before).toBeGreaterThanOrEqual(24 * 3_600_000 - 1_000)
    expect(expires - before).toBeLessThan(24 * 3_600_000 + 60_000)

    const saved = await row()
    expect(saved.path).toBe(
      `uploads/.exports/${saved.id}-${claimed.leaseId}.zip`
    )
    expect(Number(saved.size)).toBe(
      storage.state.written.get(saved.path!)!.length
    )
    const entries = await unzip(storage.state.written.get(saved.path!)!)
    // The record of the files is written after them, from what was written.
    expect([...entries.keys()]).toEqual([
      'files/2026-11-01/notes.txt',
      'files/2026-11-01/plan.txt',
      'user-data.json',
    ])
    expect(entries.get('files/2026-11-01/notes.txt')?.toString()).toBe(
      'first file'
    )
    const data = JSON.parse(entries.get('user-data.json')!.toString())
    expect(data.files).toEqual([
      expect.objectContaining({
        name: 'notes.txt',
        entry: 'files/2026-11-01/notes.txt',
        folder: 'Work',
        tags: ['Receipts'],
      }),
      expect.objectContaining({ name: 'plan.txt', folder: null, tags: [] }),
    ])
    expect(data.shortenedUrls).toEqual([
      expect.objectContaining({ shortCode: 'abc', clicks: 0 }),
    ])
  })

  it('names folder paths only for folders that hold files, however deep the tree', async () => {
    // A 3,000-deep chain of empty folders under the one a file is in.
    const ids = Array.from({ length: 3_000 }, (_, n) => `deep-${n}`)
    await prisma.vaultFolder.createMany({
      data: ids.map((id, n) => ({
        id,
        userId: owner.id,
        name: `level-${n}`,
        normalizedName: `level-${n}`,
        parentId: n ? ids[n - 1] : null,
      })),
    })
    await file('top.txt', 'top', { folderId: ids[0] })
    // Its path is reused for the deeper folder below it.
    await file('middle.txt', 'middle', { folderId: ids[1_499] })
    await file('bottom.txt', 'bottom', { folderId: ids[2_999] })
    await start()
    await work()
    const entries = await unzip(storage.state.written.get((await row()).path!)!)
    const data = JSON.parse(entries.get('user-data.json')!.toString())
    const folderOf = (name: string) =>
      data.files.find((f: { name: string }) => f.name === name).folder
    expect(folderOf('top.txt')).toBe('level-0')
    expect(folderOf('middle.txt').split('/')).toHaveLength(1_500)
    expect(folderOf('bottom.txt')).toBe(
      ids.map((_, n) => `level-${n}`).join('/')
    )
  })

  it('leaves out files uploaded after the export started', async () => {
    await file('before.txt', 'kept')
    await start()
    await file('after.txt', 'later', {
      uploadedAt: new Date(Date.now() + 1000),
    })

    await work()
    const entries = await unzip(storage.state.written.get((await row()).path!)!)
    expect(
      [...entries.keys()].filter((name) => name.startsWith('files/'))
    ).toEqual(['files/2026-11-01/before.txt'])
  })

  it('saves what it is adding as it goes, for the export page', async () => {
    let release!: () => void
    await file('a-small.txt', 'small')
    await file('b-large.txt', 'x'.repeat(4096))
    storage.state.held.set(
      'uploads/owner/b-large.txt',
      new Promise<void>((resolve) => (release = resolve))
    )
    await start()
    const claimed = await claim()
    const running = run(claimed)

    await vi.waitFor(
      async () => {
        const view = await jobs.findPreparedExport(owner.id)
        expect(view).toMatchObject({
          status: 'running',
          stage: 'files',
          filesDone: 1,
          current: 'b-large.txt',
        })
      },
      { timeout: 5_000, interval: 100 }
    )
    release()
    await running
    expect((await jobs.findPreparedExport(owner.id))?.status).toBe('ready')
  })

  it('stops a run its owner cancels and deletes what it wrote once its claim runs out', async () => {
    await file('large.txt', 'x'.repeat(4096))
    storage.state.held.set('uploads/owner/large.txt', new Promise(() => {}))
    await start()
    const claimed = await claim()
    const running = run(claimed)
    await adding('large.txt')

    const response = await prepared.DELETE(
      new Request(
        `https://flare.test/api/profile/export/prepared?id=${claimed!.id}`,
        { method: 'DELETE' }
      )
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ export: null })
    // The worker sees the export is gone at its next save and stops.
    await running
    expect(await jobs.findPreparedExport(owner.id)).toBeNull()
    expect(storage.state.written.size).toBe(0)
    const [queued] = await prisma.storageDeletion.findMany()
    expect(queued.path).toBe(claimed!.path)
    expect(queued.availableAt.getTime()).toBeGreaterThan(Date.now() + 60_000)
  })

  it('fails a run whose storage read never answers, so the worker is free again', async () => {
    await file('large.txt', 'x'.repeat(4096))
    storage.state.held.set('uploads/owner/large.txt', new Promise(() => {}))
    await start()
    const claimed = await claim()
    await jobs.runExport(claimed!, storage.provider as never, {
      stallMs: 1_500,
    })
    expect(await row()).toMatchObject({
      status: 'queued',
      attempts: 1,
      path: null,
    })
    expect(storage.state.written.size).toBe(0)
  })

  it('lets its claim run out when storage never lets go of a stopped run', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    const updateMany = vi.spyOn(prisma.dataExport, 'updateMany')
    let savesWhenStopped = -1
    const stuck = {
      ...storage.provider,
      uploadStream: (
        _stream: unknown,
        _path: string,
        _type: string,
        signal: AbortSignal
      ) => {
        signal.addEventListener('abort', () => {
          savesWhenStopped = updateMany.mock.calls.length
        })
        return new Promise(() => {})
      },
    }
    try {
      void jobs.runExport(claimed!, stuck as never, { stallMs: 1_000 })
      await vi.waitFor(() => expect(savesWhenStopped).toBeGreaterThan(-1), {
        timeout: 5_000,
        interval: 50,
      })
      // Stopped by the stall check, it renews nothing, not even on that tick.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      expect(updateMany.mock.calls.length).toBe(savesWhenStopped)
    } finally {
      updateMany.mockRestore()
    }
  })

  it('fails a run whose count of the library never answers', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    const aggregate = vi
      .spyOn(prisma.file, 'aggregate')
      .mockImplementationOnce((() => new Promise(() => {})) as never)
    try {
      await jobs.runExport(claimed!, storage.provider as never, {
        stallMs: 1_500,
      })
    } finally {
      aggregate.mockRestore()
    }
    expect(await row()).toMatchObject({ status: 'queued', attempts: 1 })
  })

  it('frees the worker when saving the totals never answers', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    const update = prisma.dataExport.updateMany.bind(prisma.dataExport)
    const updateMany = vi
      .spyOn(prisma.dataExport, 'updateMany')
      .mockImplementation(((args: { data: { stage?: string } }) =>
        args.data.stage === 'files'
          ? new Promise(() => {})
          : update(args as never)) as never)
    try {
      await jobs.runExport(claimed!, storage.provider as never, {
        stallMs: 1_500,
      })
    } finally {
      updateMany.mockRestore()
    }
    expect(await row()).toMatchObject({ status: 'queued', attempts: 1 })
    // The same worker goes on to the next run.
    await prisma.dataExport.update({
      where: { id: claimed!.id },
      data: { leaseUntil: new Date(Date.now() - 1) },
    })
    await work()
    expect((await row()).status).toBe('ready')
  })

  it('keeps a finished ZIP through a short database blip', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    const update = prisma.dataExport.updateMany.bind(prisma.dataExport)
    let blipped = false
    const updateMany = vi
      .spyOn(prisma.dataExport, 'updateMany')
      .mockImplementation(((args: { data: { status?: string } }) => {
        // The first try at the final save fails; the next goes through.
        if (args.data.status === 'ready' && !blipped) {
          blipped = true
          return Promise.reject(new Error('Connection reset'))
        }
        return update(args as never)
      }) as never)
    try {
      await run(claimed)
    } finally {
      updateMany.mockRestore()
    }
    expect((await row()).status).toBe('ready')
    expect(storage.state.written.has(claimed!.path!)).toBe(true)
  })

  it('removes what it noted down when storage never opens a file', async () => {
    await file('a.txt', 'first')
    await file('b.txt', 'second', {
      uploadedAt: new Date('2026-11-01T11:00:00Z'),
    })
    const opened = storage.provider.getFileStream.bind(storage.provider)
    const getFileStream = vi
      .spyOn(storage.provider, 'getFileStream')
      .mockImplementation(((path: string) =>
        path.endsWith('b.txt') ? new Promise(() => {}) : opened(path)) as never)
    await start()
    const claimed = await claim()
    try {
      await jobs.runExport(claimed!, storage.provider as never, {
        stallMs: 1_500,
      })
    } finally {
      getFileStream.mockRestore()
    }
    expect((await row()).status).toBe('queued')
    // a.txt's record was spooled; the spool goes though the open never ends.
    await vi.waitFor(async () =>
      expect(
        (await readdir(tmpdir())).filter((name) =>
          name.startsWith(`flare-export-${process.pid}-`)
        )
      ).toEqual([])
    )
  })

  it('fails, rather than skips, files on storage the settings no longer reach', async () => {
    const targets = await import('@/lib/storage/target-provider')
    await file('old.txt', 'bytes', {
      storageTarget: {
        provider: 's3',
        bucket: 'retired',
        region: 'test',
        endpoint: '',
        forcePathStyle: false,
      },
    })
    vi.mocked(targets.getStorageProviderForTarget).mockRejectedValueOnce(
      new targets.StorageTargetChangedError('The bucket changed')
    )
    await start()
    await work()
    expect(await row()).toMatchObject({ status: 'queued', attempts: 1 })
    expect(storage.state.written.size).toBe(0)
  })

  it('fails an export after its tries when storage can’t be used at all', async () => {
    await start()
    for (let attempt = 1; attempt <= jobs.EXPORT_ATTEMPTS; attempt++) {
      await jobs.failNextExport()
      const saved = await row()
      expect(saved.attempts).toBe(attempt)
      expect(saved.path).toBeNull()
      await prisma.dataExport.update({
        where: { id: saved.id },
        data: { leaseUntil: new Date(Date.now() - 1) },
      })
    }
    expect(await jobs.findPreparedExport(owner.id)).toMatchObject({
      status: 'failed',
      error: jobs.FAILED_MESSAGE,
    })
    expect(await prisma.storageDeletion.count()).toBe(0)
  })

  it('retries a failed run, then reports the failure', async () => {
    await file('notes.txt', 'bytes')
    storage.state.failWrites = jobs.EXPORT_ATTEMPTS
    await start()

    await work()
    let saved = await row()
    expect(saved).toMatchObject({ status: 'queued', attempts: 1, path: null })
    // It waits before the next try.
    expect(await claim()).toBeNull()
    // What it wrote is deleted; the next try writes its own.
    expect((await prisma.storageDeletion.findMany())[0]).toMatchObject({
      path: expect.stringMatching(/^uploads\/\.exports\//),
    })

    for (let attempt = 2; attempt <= jobs.EXPORT_ATTEMPTS; attempt++) {
      await prisma.dataExport.update({
        where: { id: saved.id },
        data: { leaseUntil: new Date(Date.now() - 1) },
      })
      await work()
      saved = await row()
    }
    expect(await jobs.findPreparedExport(owner.id)).toMatchObject({
      status: 'failed',
      error: jobs.FAILED_MESSAGE,
    })
    expect(saved.expiresAt).not.toBeNull()

    // Trying again starts afresh.
    expect((await start(saved.id)).status).toBe('queued')
    expect((await row()).attempts).toBe(0)
  })

  it('retries soon when the database fails before the files are read', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const aggregate = vi
      .spyOn(prisma.file, 'aggregate')
      .mockRejectedValueOnce(new Error('Query timed out'))
    try {
      await work()
    } finally {
      aggregate.mockRestore()
    }
    const saved = await row()
    expect(saved).toMatchObject({ status: 'queued', attempts: 1, path: null })
    // The 30-second pause, not the two-minute claim.
    expect(saved.leaseUntil!.getTime() - Date.now()).toBeLessThan(31_000)
  })

  it('keeps its claim while it counts a large library', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    const count = prisma.file.aggregate.bind(prisma.file)
    let release!: () => void
    const aggregate = vi
      .spyOn(prisma.file, 'aggregate')
      .mockImplementationOnce((async (args: never) => {
        await new Promise<void>((resolve) => (release = resolve))
        return count(args)
      }) as never)
    try {
      const running = run(claimed)
      await vi.waitFor(
        async () =>
          expect((await row()).leaseUntil!.getTime()).toBeGreaterThan(
            claimed!.leaseUntil!.getTime()
          ),
        { timeout: 5_000, interval: 100 }
      )
      release()
      await running
    } finally {
      aggregate.mockRestore()
    }
    expect((await row()).status).toBe('ready')
  })

  it('takes over an export whose worker stopped renewing its claim', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const first = await claim()
    expect(await claim()).toBeNull()
    await prisma.dataExport.update({
      where: { id: first!.id },
      data: { leaseUntil: new Date(Date.now() - 1) },
    })

    const second = await claim()
    expect(second).toMatchObject({ id: first!.id, attempts: 2 })
    expect(second!.leaseId).not.toBe(first!.leaseId)
    // Each run writes its own ZIP; the abandoned one's is deleted after a
    // pause, by when its worker has stopped.
    expect(second!.path).not.toBe(first!.path)
    const [abandoned] = await prisma.storageDeletion.findMany()
    expect(abandoned.path).toBe(first!.path)
    expect(abandoned.availableAt.getTime()).toBeGreaterThan(Date.now())
    // The first worker's claim is no longer good for anything.
    await run(first)
    expect((await row()).status).toBe('running')
    await run(second)
    expect((await row()).status).toBe('ready')
  })

  it('keeps a worker that lost its claim out of the ZIP of the one that took over', async () => {
    let release!: () => void
    await file('a.txt', 'first')
    await file('b.txt', 'x'.repeat(4096))
    storage.state.held.set(
      'uploads/owner/b.txt',
      new Promise<void>((resolve) => (release = resolve))
    )
    await start()
    const first = await claim()
    const stalled = run(first)
    await adding('b.txt')

    // Another worker takes over while the first is still alive.
    await prisma.dataExport.update({
      where: { id: first!.id },
      data: { leaseUntil: new Date(Date.now() - 1) },
    })
    const second = await claim()
    storage.state.held.delete('uploads/owner/b.txt')
    await run(second)
    release()
    await stalled

    const saved = await row()
    expect(saved).toMatchObject({ status: 'ready', path: second!.path })
    const entries = await unzip(storage.state.written.get(second!.path!)!)
    expect(entries.get('files/2026-11-01/b.txt')?.length).toBe(4096)
  })

  it('records where a run writes as it is claimed, so a cancel right after deletes it', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const claimed = await claim()
    expect(claimed!.path).toBe(
      `uploads/.exports/${claimed!.id}-${claimed!.leaseId}.zip`
    )

    expect(await jobs.discardExport(owner.id, claimed!.id)).toBeNull()
    // The worker finds the export gone and writes nothing that is kept.
    await run(claimed)
    // Deleted after the worker stops, and again a day later.
    expect(await queuedPaths()).toEqual([claimed!.path, claimed!.path])
    const [first, again] = (
      await prisma.storageDeletion.findMany({ orderBy: { availableAt: 'asc' } })
    ).map((job) => job.availableAt.getTime())
    expect(again - first).toBe(jobs.LATE_WRITE_MS)
    expect(await prisma.dataExport.count()).toBe(0)
  })

  it('reads every file when one is deleted at the edge of a page', async () => {
    const at = new Date('2026-11-01T10:00:00Z').getTime()
    const rows = Array.from({ length: 600 }, (_, index) => ({
      name: `f${String(index).padStart(3, '0')}.txt`,
      uploadedAt: new Date(at + index * 1000),
    }))
    for (const { name } of rows)
      storage.state.objects.set(`uploads/owner/${name}`, Buffer.from(name))
    await prisma.file.createMany({
      data: rows.map(({ name, uploadedAt }) => ({
        name,
        urlPath: `/${name}`,
        path: `uploads/owner/${name}`,
        mimeType: 'text/plain',
        size: 0.00001,
        userId: owner.id,
        uploadedAt,
      })),
    })
    let release!: () => void
    storage.state.held.set(
      'uploads/owner/f001.txt',
      new Promise<void>((resolve) => (release = resolve))
    )
    await start()
    const running = run(await claim())
    await adding('f001.txt')
    // The last file of the first page goes while the export runs.
    await prisma.file.deleteMany({ where: { name: 'f499.txt' } })
    release()
    await running

    const entries = await unzip(storage.state.written.get((await row()).path!)!)
    const files = [...entries.keys()].filter((name) =>
      name.startsWith('files/')
    )
    expect(files).toHaveLength(600)
    const data = JSON.parse(entries.get('user-data.json')!.toString())
    expect(data.files).toHaveLength(600)
  })

  it('describes the entries the ZIP holds, even when files change during the run', async () => {
    let release!: () => void
    await file('report.txt', 'older', {
      uploadedAt: new Date('2026-11-01T09:00:00Z'),
    })
    await file('hold.txt', 'held', {
      uploadedAt: new Date('2026-11-01T09:30:00Z'),
    })
    await file('Report.txt', 'newer')
    await file('gone.txt', 'deleted from storage')
    await file('dropped.txt', 'deleted by its owner', {
      uploadedAt: new Date('2026-11-01T11:00:00Z'),
    })
    storage.state.held.set(
      'uploads/owner/hold.txt',
      new Promise<void>((resolve) => (release = resolve))
    )
    await start()
    const running = run(await claim())
    await adding('hold.txt')
    await prisma.file.deleteMany({ where: { name: 'report.txt' } })
    storage.state.objects.delete('uploads/owner/gone.txt')
    // Deleted by its owner: the record goes, then the bytes.
    await prisma.file.deleteMany({ where: { name: 'dropped.txt' } })
    storage.state.objects.delete('uploads/owner/dropped.txt')
    release()
    await running

    const entries = await unzip(storage.state.written.get((await row()).path!)!)
    const data = JSON.parse(entries.get('user-data.json')!.toString())
    const named = data.files.map((item: { entry: string | null }) => item.entry)
    expect(named).toEqual([
      'files/2026-11-01/report.txt',
      'files/2026-11-01/hold.txt',
      'files/2026-11-01/Report (2).txt',
      null,
    ])
    for (const entry of named.filter(Boolean))
      expect(entries.has(entry)).toBe(true)
    const skipped = entries.get('skipped-files.txt')?.toString()
    expect(skipped).toContain('files/2026-11-01/gone.txt')
    // A file its owner deleted is left out, not reported missing.
    expect(skipped).not.toContain('dropped.txt')
    // Four files considered, one of them missing: the card counts three.
    expect(await row()).toMatchObject({ skipped: 1, filesDone: 4 })
  })

  it('replaces a finished export with a new one and deletes the old ZIP', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const old = await work()

    await start(old.id)
    expect((await row()).id).not.toBe(old.id)
    expect(
      (await prisma.storageDeletion.findMany()).map((job) => job.path)
    ).toEqual([old.path])
  })

  it('tells an export waiting behind another account’s that it is waiting', async () => {
    await prisma.user.create({
      data: {
        id: 'other-owner',
        name: 'Other',
        email: 'other@example.test',
        urlId: 'other',
        uploadToken: 'other-token',
      },
    })
    await jobs.startExport('other-owner', null)
    await file('notes.txt', 'bytes')
    await start()
    expect(await jobs.findPreparedExport(owner.id)).toMatchObject({
      status: 'queued',
      waiting: true,
    })
    expect(await jobs.findPreparedExport('other-owner')).toMatchObject({
      waiting: false,
    })
    // One paused before a retry isn't ahead: this one goes first.
    await prisma.dataExport.update({
      where: { userId: 'other-owner' },
      data: { attempts: 1, leaseUntil: new Date(Date.now() + 30_000) },
    })
    expect(await jobs.findPreparedExport(owner.id)).toMatchObject({
      waiting: false,
    })
  })

  it('never lets a page left open replace or delete an export it hasn’t seen', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const ready = await work()

    // A tab that still shows no export, or an older one, asks to start.
    for (const stale of [null, 'older-export']) {
      const answer = await jobs.startExport(owner.id, stale)
      expect(answer).toMatchObject({
        started: false,
        export: { id: ready.id, status: 'ready' },
      })
    }
    // And one showing an older export asks to delete it.
    expect(await jobs.discardExport(owner.id, 'older-export')).toMatchObject({
      id: ready.id,
      status: 'ready',
    })
    expect(await prisma.storageDeletion.count()).toBe(0)

    const response = await prepared.POST(
      new Request('https://flare.test/api/profile/export/prepared', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replaces: null }),
      })
    )
    expect(response.status).toBe(200)
    expect((await response.json()).export.id).toBe(ready.id)
  })

  it('removes an export past its lifetime', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const done = await work()
    expect(await jobs.expireExports()).toBe(0)

    await prisma.dataExport.update({
      where: { id: done.id },
      data: { expiresAt: new Date(Date.now() - 1) },
    })
    expect(await jobs.findPreparedExport(owner.id)).toBeNull()
    expect(await jobs.expireExports()).toBe(1)
    expect(await prisma.dataExport.count()).toBe(0)
    expect(
      (await prisma.storageDeletion.findMany()).map((job) => job.path)
    ).toEqual([done.path])
  })

  it('queues the ZIP with the account’s files when the account is deleted', async () => {
    await file('notes.txt', 'bytes')
    await start()
    const done = await work()

    await prisma.$transaction((tx) =>
      deletion.queueAccountFileDeletions(tx, owner.id)
    )
    const paths = (await prisma.storageDeletion.findMany()).map(
      (job) => job.path
    )
    expect(paths.sort()).toEqual(['uploads/owner/notes.txt', done.path].sort())
  })

  it('waits for a running export to stop before deleting its ZIP with the account', async () => {
    await file('large.txt', 'x'.repeat(4096))
    storage.state.held.set('uploads/owner/large.txt', new Promise(() => {}))
    await start()
    const claimed = await claim()
    const running = run(claimed)
    await adding('large.txt')

    await prisma.$transaction(async (tx) => {
      await deletion.queueAccountFileDeletions(tx, owner.id)
      await tx.user.delete({ where: { id: owner.id } })
    })
    await running
    const zips = (
      await prisma.storageDeletion.findMany({ orderBy: { availableAt: 'asc' } })
    ).filter((job) => job.path === claimed!.path)
    expect(zips).toHaveLength(2)
    expect(zips[0].availableAt.getTime()).toBeGreaterThan(
      claimed!.leaseUntil!.getTime()
    )
    // Once more a day later, for a write that lands late.
    expect(zips[1].availableAt.getTime() - zips[0].availableAt.getTime()).toBe(
      jobs.LATE_WRITE_MS
    )
  })

  it('downloads the finished ZIP whole or from a byte offset', async () => {
    await file('notes.txt', 'bytes')
    await start()
    await work()
    const zip = storage.state.written.get((await row()).path!)!
    const url = `https://flare.test/api/profile/export/prepared/download?id=${(await row()).id}`

    const whole = await download.GET(new Request(url))
    expect(whole.status).toBe(200)
    expect(whole.headers.get('Content-Type')).toBe('application/zip')
    expect(whole.headers.get('Content-Disposition')).toMatch(
      /^attachment; filename="flare-data-export-\d+\.zip"/
    )
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(zip)

    const rest = await download.GET(
      new Request(url, { headers: { Range: 'bytes=10-' } })
    )
    expect(rest.status).toBe(206)
    expect(rest.headers.get('Content-Range')).toBe(
      `bytes 10-${zip.length - 1}/${zip.length}`
    )
    expect(Buffer.from(await rest.arrayBuffer())).toEqual(zip.subarray(10))

    // A page still showing an export that was since replaced gets nothing.
    const other = new URL(url)
    other.searchParams.set('id', 'replaced')
    expect((await download.GET(new Request(other))).status).toBe(404)

    await prisma.dataExport.updateMany({
      data: { expiresAt: new Date(Date.now() - 1) },
    })
    expect((await download.GET(new Request(url))).status).toBe(404)
  })

  it('answers 404 for a ZIP deleted between its size and its bytes', async () => {
    await file('notes.txt', 'bytes')
    await start()
    await work()
    const { createReadStream } = await import('node:fs')
    const getFileStream = vi
      .spyOn(storage.provider, 'getFileStream')
      .mockImplementationOnce((async () =>
        createReadStream('/nonexistent/flare-export.zip')) as never)
    try {
      const url = `https://flare.test/api/profile/export/prepared/download?id=${(await row()).id}`
      expect((await download.GET(new Request(url))).status).toBe(404)
    } finally {
      getFileStream.mockRestore()
    }
  })

  it('answers 404 when opening the ZIP takes it past its time', async () => {
    await file('notes.txt', 'bytes')
    await start()
    await work()
    await prisma.dataExport.updateMany({
      data: { expiresAt: new Date(Date.now() + 1_500) },
    })
    const getFileStream = vi
      .spyOn(storage.provider, 'getFileStream')
      .mockImplementationOnce((async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_700))
        return Readable.from([Buffer.from('zip')])
      }) as never)
    try {
      const url = `https://flare.test/api/profile/export/prepared/download?id=${(await row()).id}`
      expect((await download.GET(new Request(url))).status).toBe(404)
    } finally {
      getFileStream.mockRestore()
    }
  })

  it('signs a storage URL that stops working when the export does', async () => {
    storage.state.signed = true
    await file('notes.txt', 'bytes')
    await start()
    const done = await work()
    const url = `https://flare.test/api/profile/export/prepared/download?id=${done.id}`

    expect((await download.GET(new Request(url))).status).toBe(302)
    // Three days left: the six-hour cap.
    expect(storage.state.signedFor).toEqual([21_600])

    await prisma.dataExport.update({
      where: { id: done.id },
      data: { expiresAt: new Date(Date.now() + 90_000) },
    })
    const near = await download.GET(new Request(url))
    expect(near.headers.get('Location')).toMatch(/expires=(89|90)$/)
  })
})
