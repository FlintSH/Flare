import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

// A database of its own: these tests claim every waiting file.
const databaseUrl = process.env.FLARE_VISUAL_SEARCH_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

const mocks = vi.hoisted(() => ({
  frames: vi.fn(),
  embed: vi.fn(),
  embedText: vi.fn(),
  ocr: vi.fn(),
  modelState: vi.fn(),
}))
// The model and the bytes are stand-ins; the queue, claims, vectors and
// counts are real.
vi.mock('@/lib/search/visual/frames', async (original) => ({
  ...(await original<typeof import('@/lib/search/visual/frames')>()),
  framesFor: mocks.frames,
}))
vi.mock('@/lib/search/visual/embedder', () => ({
  embedFrames: mocks.embed,
  embedText: mocks.embedText,
}))
vi.mock('@/lib/search/visual/model', async (original) => ({
  ...(await original<typeof import('@/lib/search/visual/model')>()),
  modelState: mocks.modelState,
  modelPresent: async () => true,
}))
vi.mock('@/lib/ocr', () => ({ ocrQueue: { request: mocks.ocr } }))

const WIDTH = 512
const vector = (hot: number) => {
  const values = new Float32Array(WIDTH)
  values[hot] = 1
  return values
}

suite('visual search indexing against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let indexer: typeof import('@/lib/search/visual/indexer')
  let store: typeof import('@/lib/search/visual/store')
  let search: typeof import('@/lib/search/visual/search')
  let config: typeof import('@/lib/config')
  const owner = 'visual-owner'
  const everything = { accounts: true, files: true }
  const other = 'visual-other'

  async function settings(visualSearch: boolean, ocr: boolean) {
    const value = structuredClone(config.DEFAULT_CONFIG)
    value.settings.general.visualSearch.enabled = visualSearch
    value.settings.general.ocr.enabled = ocr
    await prisma.config.upsert({
      where: { key: 'flare_config' },
      create: { key: 'flare_config', value: value as object },
      update: { value: value as object },
    })
  }

  async function file(
    id: string,
    mimeType: string,
    minutesAgo: number,
    data: { userId?: string; ocrConfidence?: number } = {}
  ) {
    await prisma.file.create({
      data: {
        id,
        name: id,
        urlPath: `/${id}`,
        path: `uploads/${id}`,
        mimeType,
        size: 1,
        userId: owner,
        uploadedAt: new Date(Date.now() - minutesAgo * 60_000),
        ...data,
      },
    })
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use an explicitly named disposable local _test database')
    vi.stubEnv('DATABASE_URL', url.toString())
    prisma = (await import('@/lib/database/prisma')).prisma
    // Timestamp columns hold UTC; a session in another zone must not move
    // claims and leases by hours.
    await prisma.$executeRawUnsafe(
      `ALTER DATABASE "${url.pathname.slice(1)}" SET timezone TO 'America/New_York'`
    )
    await prisma.$disconnect()
    indexer = await import('@/lib/search/visual/indexer')
    store = await import('@/lib/search/visual/store')
    search = await import('@/lib/search/visual/search')
    config = await import('@/lib/config')
  })

  beforeEach(async () => {
    vi.resetAllMocks()
    mocks.modelState.mockResolvedValue({ status: 'ready' })
    store.forgetVectors()
    await prisma.user.deleteMany()
    for (const id of [owner, other])
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: id },
      })
    await file('photo-new', 'image/jpeg', 1)
    await file('photo-old', 'image/png', 60, { ocrConfidence: 90 })
    await file('clip', 'video/mp4', 30)
    await file('drawing', 'image/svg+xml', 5)
    await file('notes', 'text/plain', 2)
    await file('theirs', 'image/webp', 10, { userId: other })
    mocks.frames.mockImplementation(async ({ mimeType }) =>
      mimeType.startsWith('video/')
        ? [Buffer.alloc(1), Buffer.alloc(1)]
        : [Buffer.alloc(1)]
    )
    mocks.embed.mockImplementation(async (frames: Buffer[]) =>
      frames.map((_, index) => vector(index))
    )
    // Recognition records its confidence, as the real OCR task does.
    mocks.ocr.mockImplementation(async ({ fileId }) => {
      await prisma.file.update({
        where: { id: fileId },
        data: { isOcrProcessed: true, ocrConfidence: 80 },
      })
      return { status: 'done', result: { success: true } }
    })
  })

  afterAll(async () => {
    await prisma?.user.deleteMany()
    await prisma?.$disconnect()
  })

  it('queues only what the enabled kinds of search have not read', async () => {
    await settings(true, false)
    // Images and videos without vectors; never SVG or text.
    expect(await indexer.queueExistingFiles()).toBe(4)
    // Files already waiting keep their place.
    expect(await indexer.queueExistingFiles()).toBe(0)
    await indexer.clearQueue()

    await settings(false, true)
    // Images whose text hasn't been read, SVG included as OCR always has.
    expect(await indexer.queueExistingFiles()).toBe(3)
    await indexer.clearQueue()

    await settings(false, false)
    expect(await indexer.queueExistingFiles()).toBe(0)
  })

  it('indexes the newest first, records vectors, and reads missing text', async () => {
    await settings(true, true)
    await indexer.queueExistingFiles()
    expect(await indexer.indexPendingFiles()).toBe(5)
    // Newest upload first.
    expect(mocks.frames.mock.calls.map(([file]) => file.path)).toEqual([
      'uploads/photo-new',
      'uploads/theirs',
      'uploads/clip',
      'uploads/photo-old',
    ])
    // Text only for images that have none: not photo-old, not the video.
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId).sort()).toEqual([
      'drawing',
      'photo-new',
      'theirs',
    ])
    const rows = await prisma.fileVisualIndex.findMany({
      orderBy: { fileId: 'asc' },
    })
    expect(rows.map((row) => [row.fileId, row.userId, row.frames])).toEqual([
      ['clip', owner, 2],
      ['photo-new', owner, 1],
      ['photo-old', owner, 1],
      ['theirs', other, 1],
    ])
    expect(rows[0].vectors).toHaveLength(2 * WIDTH)

    const status = await indexer.searchIndexStatus()
    expect(status.visualSearch).toMatchObject({
      files: 4,
      indexed: 4,
      unreadable: 0,
    })
    expect(status.queued).toBe(0)
    expect(await indexer.queueExistingFiles()).toBe(0)
  })

  it('remembers a file with nothing to read, and retries a model failure', async () => {
    await settings(true, false)
    mocks.frames.mockImplementation(async ({ path }) =>
      path === 'uploads/clip' ? [] : [Buffer.alloc(1)]
    )
    mocks.embed.mockImplementation(async () => {
      throw new Error('model crashed')
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    // The video had nothing to read: recorded, not retried.
    const rows = await prisma.fileVisualIndex.findMany()
    expect(rows.map((row) => [row.fileId, row.frames])).toEqual([['clip', 0]])
    // The images wait again, after the claim's time.
    const waiting = await prisma.file.findMany({
      where: { searchIndexPendingAt: { gt: new Date() } },
      select: { id: true },
    })
    expect(waiting.map(({ id }) => id).sort()).toEqual([
      'photo-new',
      'photo-old',
      'theirs',
    ])
    const status = await indexer.searchIndexStatus(everything)
    expect(status.visualSearch.unreadable).toBe(1)
    // Settings says which files failed, whose they are, and why.
    expect(status.failed).toBe(1)
    expect(
      status.failures
        .map((failure) => [
          failure.fileId,
          failure.account?.id,
          failure.error,
          failure.retrying,
        ])
        .sort()
    ).toEqual([
      ['clip', owner, 'Nothing to read in the file', false],
      ['photo-new', owner, 'model crashed', true],
      ['photo-old', owner, 'model crashed', true],
      ['theirs', other, 'model crashed', true],
    ])
    // Indexing existing files again tries the video again; the images are
    // still waiting.
    expect(await indexer.queueExistingFiles()).toBe(1)
  })

  it('backs off, gives up after five tries, and starts over when asked', async () => {
    await settings(true, false)
    mocks.embed.mockRejectedValue(new Error('model crashed'))
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    const waitUntil = async () =>
      (
        await prisma.file.findUniqueOrThrow({
          where: { id: 'photo-new' },
          select: { searchIndexPendingAt: true },
        })
      ).searchIndexPendingAt
    const failure = () =>
      prisma.searchIndexFailure.findUnique({ where: { fileId: 'photo-new' } })
    const delays: number[] = []
    for (let run = 1; run <= 5; run++) {
      const started = Date.now()
      expect(await indexer.indexPendingFiles()).toBe(1)
      const next = await waitUntil()
      if (next) {
        delays.push(Math.round((next.getTime() - started) / 60_000))
        // Due now, as if the wait had passed.
        await prisma.file.update({
          where: { id: 'photo-new' },
          data: { searchIndexPendingAt: new Date() },
        })
      }
      expect(await failure()).toMatchObject({ attempts: run })
    }
    // Each try waits longer; the fifth failure is the last.
    expect(delays).toEqual([15, 30, 45, 60])
    expect(await waitUntil()).toBeNull()
    expect((await failure())?.gaveUpAt).not.toBeNull()
    expect(await indexer.indexPendingFiles()).toBe(0)

    // Index existing files gives it a full round again, and a success
    // clears the record.
    await indexer.queueExistingFiles()
    expect(await failure()).toMatchObject({ attempts: 0, gaveUpAt: null })
    mocks.embed.mockImplementation(async (frames: Buffer[]) =>
      frames.map((_, index) => vector(index))
    )
    await indexer.indexPendingFiles()
    expect(await failure()).toBeNull()
  })

  it('tries again when storage is away, rather than calling the file unreadable', async () => {
    await settings(true, false)
    const { StorageUnavailable } = await import('@/lib/search/visual/frames')
    mocks.frames.mockRejectedValue(new StorageUnavailable(new Error('timeout')))
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    await indexer.indexPendingFiles()
    expect(
      await prisma.searchIndexFailure.findUnique({
        where: { fileId: 'photo-new' },
      })
    ).toMatchObject({
      attempts: 1,
      gaveUpAt: null,
      error: 'The file could not be read from storage',
    })
    expect(await prisma.fileVisualIndex.count()).toBe(0)
  })

  it('lists the accounts whose files are waiting or failed', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    let status = await indexer.searchIndexStatus(everything)
    expect(
      status.accounts.map(({ id, waiting, failed }) => [id, waiting, failed])
    ).toEqual([
      [owner, 3, 0],
      [other, 1, 0],
    ])
    expect(status.accountCount).toBe(2)

    // Theirs can't be read; the owner's files index.
    mocks.frames.mockImplementation(async ({ path }) =>
      path === 'uploads/theirs' ? [] : [Buffer.alloc(1)]
    )
    await indexer.indexPendingFiles()
    status = await indexer.searchIndexStatus(everything)
    expect(
      status.accounts.map(({ id, waiting, failed }) => [id, waiting, failed])
    ).toEqual([[other, 0, 1]])
    expect(status.queued).toBe(0)

    // A settings reader who can't see accounts or their files gets counts.
    const counts = await indexer.searchIndexStatus()
    expect(counts).toMatchObject({
      failed: 1,
      accountCount: 1,
      accounts: [],
      failures: [],
    })
    // Files without accounts.
    const files = await indexer.searchIndexStatus({
      accounts: false,
      files: true,
    })
    expect(
      files.failures.map(({ fileName, account }) => [fileName, account])
    ).toEqual([['theirs', null]])
  })

  it('scores only the account’s own files, and sees new and deleted ones', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    const query = vector(1)
    const scores = async () =>
      Object.fromEntries(
        (await store.scoreAccount(owner, query)).map(({ fileId, score }) => [
          fileId,
          Math.round(score * 100) / 100,
        ])
      )
    // The video's second frame is the query; images only have the first.
    expect(await scores()).toEqual({ clip: 1, 'photo-new': 0, 'photo-old': 0 })

    // A file indexed later is read without reading the rest again.
    await file('later', 'image/jpeg', 0)
    mocks.embed.mockImplementation(async () => [vector(1)])
    await indexer.queueUpload({ id: 'later', mimeType: 'image/jpeg' })
    await indexer.indexPendingFiles()
    expect((await scores()).later).toBe(1)

    // Deleting a file deletes its vectors with it.
    await prisma.file.delete({ where: { id: 'clip' } })
    expect(
      await prisma.fileVisualIndex.count({ where: { fileId: 'clip' } })
    ).toBe(0)
  })

  it('queues uploads only while visual search is on', async () => {
    await settings(false, true)
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    await settings(true, true)
    await indexer.queueUpload({ id: 'notes', mimeType: 'text/plain' })
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { not: null } },
      })
    ).toBe(0)
    await indexer.queueUpload({ id: 'clip', mimeType: 'video/mp4' })
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { not: null } },
      })
    ).toBe(1)
  })

  it('stops before the next claimed file once the queue is cleared', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    // Stop arrives while the first file is being read.
    mocks.frames.mockImplementationOnce(async () => {
      await indexer.clearQueue()
      return [Buffer.alloc(1)]
    })
    await indexer.indexPendingFiles()
    expect(mocks.frames).toHaveBeenCalledOnce()
    expect(await prisma.fileVisualIndex.count()).toBe(1)
  })

  it('keeps an image queued when OCR turns the request away', async () => {
    await settings(false, true)
    mocks.ocr.mockResolvedValue({ status: 'busy' })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { gt: new Date() } },
      })
    ).toBe(3)

    // Recognition that ran and failed is not retried by the worker.
    await indexer.clearQueue()
    mocks.ocr.mockResolvedValue({
      status: 'done',
      result: { success: false, error: 'unreadable' },
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { not: null } },
      })
    ).toBe(0)
  })

  it('never lets a deleted file decide which live files match', async () => {
    await settings(true, false)
    // Images look like the query; the video only a little.
    mocks.embed.mockImplementation(async (frames: Buffer[]) =>
      frames.map(() => vector(frames.length > 1 ? 2 : 0))
    )
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    const query = vector(0)
    query[2] = 0.3
    mocks.embedText.mockResolvedValue(query)
    const ids = async (text: string) =>
      (await search.visualMatches(owner, text))
        .map(({ fileId }) => fileId)
        .sort()
    // The images are far better matches, so the video is left out.
    expect(await ids('red lighthouse')).toEqual(['photo-new', 'photo-old'])

    // With the images deleted, the video's own score stands, though the
    // vectors held in memory still include the images.
    await prisma.file.deleteMany({
      where: { id: { in: ['photo-new', 'photo-old'] } },
    })
    expect(await ids('blue lighthouse')).toEqual(['clip'])
  })

  it('reads a row written late with an earlier time', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    await store.scoreAccount(owner, vector(5))
    // Another worker's write commits after this process read the newest.
    await file('late', 'image/jpeg', 0)
    const values = new Int8Array(WIDTH)
    values[5] = 127
    await prisma.fileVisualIndex.create({
      data: {
        fileId: 'late',
        userId: owner,
        model: 'clip-vit-b32-int8',
        vectors: new Uint8Array(values.buffer),
        frames: 1,
        createdAt: new Date(Date.now() - 60_000),
      },
    })
    const scores = await store.scoreAccount(owner, vector(5))
    expect(scores.find(({ fileId }) => fileId === 'late')?.score).toBeCloseTo(1)
  })

  it('leaves a file another run has claimed, and renews its own claims', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    const pending = async (id: string) =>
      (
        await prisma.file.findUniqueOrThrow({
          where: { id },
          select: { searchIndexPendingAt: true },
        })
      ).searchIndexPendingAt
    const taken = new Date(Date.now() + 3_600_000)
    let renewed: Date | null = null
    mocks.frames.mockImplementation(async ({ path }) => {
      if (path === 'uploads/photo-new') {
        // Another replica claims the next file after this run's lease ran out.
        await prisma.file.update({
          where: { id: 'theirs' },
          data: { searchIndexPendingAt: taken },
        })
        renewed = await pending('clip')
      }
      return [Buffer.alloc(1)]
    })
    const before = Date.now()
    await indexer.indexPendingFiles()
    // The other run's file was neither read nor released.
    expect(mocks.frames.mock.calls.map(([file]) => file.path)).toEqual([
      'uploads/photo-new',
      'uploads/clip',
      'uploads/photo-old',
    ])
    expect(await pending('theirs')).toEqual(taken)
    // Files still ahead were renewed from when each file started.
    expect(renewed!.getTime()).toBeGreaterThan(before + 14 * 60_000)
    expect(await pending('clip')).toBeNull()
  })

  it('reads text while the model is missing, and keeps visual work queued', async () => {
    await settings(true, true)
    mocks.modelState.mockResolvedValue({ status: 'downloading' })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(mocks.frames).not.toHaveBeenCalled()
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId).sort()).toEqual([
      'drawing',
      'photo-new',
      'theirs',
    ])
    // Files that need the model wait, without counting as failures.
    const waiting = await prisma.file.findMany({
      where: { searchIndexPendingAt: { gt: new Date() } },
      select: { id: true },
      orderBy: { id: 'asc' },
    })
    expect(waiting.map(({ id }) => id)).toEqual([
      'clip',
      'photo-new',
      'photo-old',
      'theirs',
    ])
    expect(await prisma.searchIndexFailure.count()).toBe(0)

    // Without OCR, a run without the model does nothing.
    await settings(true, false)
    mocks.ocr.mockClear()
    await prisma.file.updateMany({
      where: { searchIndexPendingAt: { not: null } },
      data: { searchIndexPendingAt: new Date() },
    })
    expect(await indexer.indexPendingFiles()).toBe(0)
  })
})
