import type { Prisma } from '@prisma/client'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  IMAGE_CENTER,
  TEXT_CENTER,
  quantize,
} from '@/lib/search/visual/vectors'

import { testDatabaseUrl } from '../helpers/database'

// One connection, as small deployments run: work that holds a
// transaction and reads through another connection stalls here.
const databaseUrl = testDatabaseUrl('visual_search', {
  connection_limit: '1',
  pool_timeout: '5',
})
const suite = databaseUrl ? describe : describe.skip

const mocks = vi.hoisted(() => ({
  frames: vi.fn(),
  embed: vi.fn(),
  embedText: vi.fn(),
  ocr: vi.fn(),
  modelState: vi.fn(),
  ocrModelState: vi.fn(),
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
vi.mock('@/lib/ocr/model', async (original) => ({
  ...(await original<typeof import('@/lib/ocr/model')>()),
  ocrModelState: mocks.ocrModelState,
}))

const WIDTH = 512
const MODELS = {
  ocrModel: 'pp-ocrv6-small',
  visualModel: 'clip-vit-b32-int8',
}
const vector = (hot: number) => {
  const values = new Float32Array(WIDTH)
  values[hot] = 1
  return values
}

/** The score search gives a frame: the cosine, each from its center. */
function like(query: Float32Array, frame: Float32Array) {
  const from = (values: Float32Array, center: Float32Array) => {
    const moved = values.map((value, index) => value - center[index])
    const length = Math.hypot(...moved)
    return moved.map((value) => value / length)
  }
  const a = from(query, TEXT_CENTER)
  const b = from(frame, IMAGE_CENTER)
  return a.reduce((sum, value, index) => sum + value * b[index], 0)
}

suite('visual search indexing against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let indexer: typeof import('@/lib/search/visual/indexer')
  let store: typeof import('@/lib/search/visual/store')
  let search: typeof import('@/lib/search/visual/search')
  let config: typeof import('@/lib/config')
  let searchIndexLive: typeof import('@/lib/search/activity').searchIndexLive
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

  const row = (id: string) => prisma.file.findUniqueOrThrow({ where: { id } })
  const setFile = (id: string, data: Prisma.FileUpdateInput) =>
    prisma.file.update({ where: { id }, data })
  const markRead = (id: string) =>
    setFile(id, { ocrModel: MODELS.ocrModel, ocrConfidence: 80, ocrText: 'a' })
  const onlyQueued = (id: string) =>
    prisma.file.updateMany({
      where: { id: { not: id } },
      data: { searchIndexPendingAt: null },
    })
  const waitingFiles = () =>
    prisma.file.count({ where: { searchIndexPendingAt: { not: null } } })
  const failureOf = (fileId: string) =>
    prisma.searchIndexFailure.findUnique({ where: { fileId } })
  const failed = (fileId: string, attempts = 1) =>
    prisma.searchIndexFailure.create({
      data: { fileId, userId: owner, attempts, error: 'x' },
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    // Timestamp columns hold UTC; a session in another zone must not move
    // claims and leases by hours.
    await prisma.$executeRawUnsafe(
      `ALTER DATABASE flare_test_visual_search SET timezone TO 'America/New_York'`
    )
    await prisma.$disconnect()
    indexer = await import('@/lib/search/visual/indexer')
    store = await import('@/lib/search/visual/store')
    search = await import('@/lib/search/visual/search')
    config = await import('@/lib/config')
    ;({ searchIndexLive } = await import('@/lib/search/activity'))
  })

  beforeEach(async () => {
    vi.resetAllMocks()
    mocks.modelState.mockResolvedValue({ status: 'ready' })
    mocks.ocrModelState.mockResolvedValue({ status: 'ready' })
    store.forgetVectors()
    await prisma.searchIndexActivity.deleteMany()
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
    // Recognition records its text and model, as the real OCR task does.
    mocks.ocr.mockImplementation(async ({ fileId, onLines }) => {
      onLines?.(2)
      await setFile(fileId, {
        isOcrProcessed: true,
        ocrConfidence: 80,
        ocrText: `first line of ${fileId}\nsecond line`,
        ocrModel: 'pp-ocrv6-small',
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
    // Images whose text the current model hasn't read, including text
    // Tesseract read (photo-old); never SVG.
    expect(await indexer.queueExistingFiles()).toBe(3)
    await indexer.clearQueue()

    await settings(false, false)
    expect(await indexer.queueExistingFiles()).toBe(0)
  })

  it('indexes the newest first, records vectors, and reads missing text', async () => {
    await settings(true, true)
    await indexer.queueExistingFiles()
    // Not the SVG: neither kind reads it.
    expect(await indexer.indexPendingFiles()).toBe(4)
    // Newest upload first.
    expect(mocks.frames.mock.calls.map(([file]) => file.path)).toEqual([
      'uploads/photo-new',
      'uploads/theirs',
      'uploads/clip',
      'uploads/photo-old',
    ])
    // Text for images, Tesseract's included; not the SVG or the video.
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId).sort()).toEqual([
      'photo-new',
      'photo-old',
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
    const waitUntil = async () => (await row('photo-new')).searchIndexPendingAt
    const failure = () => failureOf('photo-new')
    const delays: number[] = []
    for (let run = 1; run <= 5; run++) {
      const started = Date.now()
      expect(await indexer.indexPendingFiles()).toBe(1)
      const next = await waitUntil()
      if (next) {
        delays.push(Math.round((next.getTime() - started) / 60_000))
        // Due now, as if the wait had passed.
        await setFile('photo-new', { searchIndexPendingAt: new Date() })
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

  it.each([
    ['StorageUnavailable', 'The file could not be read from storage'],
    [
      'DecoderLost',
      'The process decoding the image stopped before it finished',
    ],
  ] as const)(
    'tries again after %s, rather than calling the file unreadable',
    async (name, error) => {
      await settings(true, false)
      const frames = await import('@/lib/search/visual/frames')
      mocks.frames.mockRejectedValue(new frames[name](new Error('timeout')))
      await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
      await indexer.indexPendingFiles()
      expect(await failureOf('photo-new')).toMatchObject({
        attempts: 1,
        gaveUpAt: null,
        error,
      })
      expect(await prisma.fileVisualIndex.count()).toBe(0)
    }
  )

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

  it('counts a file both waiting and given up on under each, and its account once', async () => {
    await settings(true, false)
    await prisma.searchIndexFailure.createMany({
      data: ['photo-old', 'clip'].map((fileId) => ({
        fileId,
        userId: owner,
        error: 'model crashed',
        gaveUpAt: new Date(),
      })),
    })
    await setFile('photo-old', { searchIndexPendingAt: new Date() })
    expect(await indexer.searchIndexStatus(everything)).toMatchObject({
      queued: 1,
      failed: 2,
      accountCount: 1,
      accounts: [{ id: owner, waiting: 1, failed: 2 }],
    })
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
          score,
        ])
      )
    // The video's second frame is the query; images only have the first.
    const found = await scores()
    expect(Object.keys(found).sort()).toEqual([
      'clip',
      'photo-new',
      'photo-old',
    ])
    expect(found.clip).toBeCloseTo(like(query, vector(1)), 2)
    expect(found['photo-new']).toBeCloseTo(like(query, vector(0)), 2)
    expect(found['photo-old']).toBeCloseTo(like(query, vector(0)), 2)
    expect(found.clip).toBeGreaterThan(found['photo-new'] + 0.5)

    // A file indexed later is read without reading the rest again.
    await file('later', 'image/jpeg', 0)
    mocks.embed.mockImplementation(async () => [vector(1)])
    await indexer.queueUpload({ id: 'later', mimeType: 'image/jpeg' })
    await indexer.indexPendingFiles()
    expect((await scores()).later).toBeCloseTo(found.clip, 2)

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
    expect(await waitingFiles()).toBe(0)
    await indexer.queueUpload({ id: 'clip', mimeType: 'video/mp4' })
    expect(await waitingFiles()).toBe(1)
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
    const waiting = await prisma.file.findMany({
      where: { searchIndexPendingAt: { gt: new Date() } },
      select: { searchIndexPendingAt: true },
    })
    expect(waiting).toHaveLength(3)
    // Soon, and without using up a try: a busy server isn't the file's fault.
    for (const { searchIndexPendingAt } of waiting)
      expect(searchIndexPendingAt!.getTime()).toBeLessThan(Date.now() + 60_000)
    expect(await prisma.searchIndexFailure.count()).toBe(0)

    // Nor is an image that failed moments ago, as after its upload.
    await indexer.clearQueue()
    mocks.ocr.mockResolvedValue({
      status: 'failed-recently',
      retryAfterMs: 5 * 60_000,
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(
      await prisma.file.count({
        where: {
          searchIndexPendingAt: { gt: new Date(Date.now() + 4 * 60_000) },
        },
      })
    ).toBe(3)
    expect(await prisma.searchIndexFailure.count()).toBe(0)

    // An image that can't be read is recorded as failed, not tried again.
    await indexer.clearQueue()
    mocks.ocr.mockResolvedValue({
      status: 'done',
      result: { success: false, error: 'Not an image', unreadable: true },
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(await waitingFiles()).toBe(0)
    expect(
      await prisma.searchIndexFailure.count({
        where: { gaveUpAt: { not: null } },
      })
    ).toBe(3)
  })

  it('tries reading again when it failed for a reason that may pass', async () => {
    await settings(false, true)
    mocks.ocr.mockResolvedValue({
      status: 'done',
      result: { success: false, error: 'The OCR model stopped' },
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    const failures = await prisma.searchIndexFailure.findMany()
    expect(failures).toHaveLength(3)
    expect(failures.every(({ gaveUpAt }) => gaveUpAt === null)).toBe(true)
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { gt: new Date() } },
      })
    ).toBe(3)
    // Tesseract's text stays while the new reading hasn't worked.
    expect(await row('photo-old')).toMatchObject({
      ocrConfidence: 90,
      ocrQueued: true,
    })
  })

  it('keeps a file queued, not finished, while its reading outlasts the wait', async () => {
    await settings(false, true)
    mocks.ocr.mockResolvedValue({ status: 'pending' })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    // The run keeps waiting on the same reading, holding the file so no
    // other process starts it again, then leaves it for a later run.
    expect(
      mocks.ocr.mock.calls.filter(([task]) => task.fileId === 'photo-new')
    ).toHaveLength(5)
    const files = await prisma.file.findMany({
      where: { id: { in: ['photo-new', 'photo-old', 'theirs'] } },
      select: { searchIndexPendingAt: true, searchIndexedAt: true },
    })
    for (const file of files) {
      expect(file.searchIndexedAt).toBeNull()
      expect(file.searchIndexPendingAt!.getTime()).toBeGreaterThan(Date.now())
    }
    expect(await prisma.searchIndexFailure.count()).toBe(0)
  })

  it('stops waiting on a reading once the file is taken off the queue', async () => {
    await settings(false, true)
    await indexer.queueExistingFiles()
    mocks.ocr.mockImplementation(async () => {
      await indexer.clearQueue()
      return { status: 'pending' }
    })
    await indexer.indexPendingFiles()
    // One wait each for the first file; Stop leaves the rest unclaimed.
    expect(mocks.ocr).toHaveBeenCalledOnce()
    expect(await waitingFiles()).toBe(0)
  })

  it('reads text asked for while a run held the file', async () => {
    await settings(true, true)
    await indexer.queueUpload({ id: 'photo-old', mimeType: 'image/png' })
    // Index existing files is chosen while the run looks at the picture.
    mocks.frames.mockImplementationOnce(async () => {
      await indexer.queueExistingFiles()
      return [Buffer.alloc(1)]
    })
    expect(await indexer.indexPendingFiles()).toBe(1)
    expect(await row('photo-old')).toMatchObject({
      ocrQueued: true,
      ocrConfidence: 90,
    })
    expect((await row('photo-old')).searchIndexPendingAt).not.toBeNull()
    // The next run reads it.
    mocks.ocr.mockClear()
    while ((await indexer.indexPendingFiles()) > 0);
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId)).toContain(
      'photo-old'
    )
    expect(await prisma.file.count({ where: { ocrQueued: true } })).toBe(0)
  })

  it('keeps a file queued when its text waits, even after a failed last try', async () => {
    await settings(true, true)
    await indexer.queueExistingFiles()
    await failed('photo-old', 4)
    await onlyQueued('photo-old')
    mocks.embed.mockRejectedValue(new Error('model crashed'))
    mocks.ocr.mockResolvedValue({ status: 'busy' })
    await indexer.indexPendingFiles()
    expect(await row('photo-old')).toMatchObject({
      searchIndexPendingAt: expect.any(Date),
      ocrQueued: true,
    })
    // Not the fifth failure: the try isn't used up while text waits.
    expect(await failureOf('photo-old')).toMatchObject({
      attempts: 4,
      gaveUpAt: null,
    })
  })

  it('lists a failure that happens while the other part waits for its model', async () => {
    await settings(true, true)
    mocks.modelState.mockResolvedValue({ status: 'missing' })
    mocks.ocr.mockRejectedValue(new Error('storage away'))
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toMatchObject({
      attempts: 0,
      gaveUpAt: null,
      error: 'storage away',
    })
    expect((await row('photo-new')).searchIndexPendingAt).not.toBeNull()
    // Just finished shows it as one to be tried again.
    const live = await searchIndexLive(everything, MODELS)
    expect(live.recent.find(({ id }) => id === 'photo-new')).toMatchObject({
      outcome: 'retrying',
    })

    // Pause takes it off the queue: paused, not to be tried again.
    await indexer.clearQueue()
    expect(
      (await searchIndexLive(everything, MODELS)).recent.find(
        ({ id }) => id === 'photo-new'
      )
    ).toMatchObject({ outcome: 'paused' })
    expect(
      (await indexer.searchIndexStatus(everything)).failures.find(
        ({ fileId }) => fileId === 'photo-new'
      )
    ).toMatchObject({ retrying: false, paused: true })

    // Queued again, its text reads this time while visual search still
    // waits: the record stays until the whole file is done, since it
    // doesn't say which part failed.
    await indexer.queueExistingFiles()
    mocks.ocr.mockReset()
    mocks.ocr.mockImplementation(async ({ fileId }) => {
      await markRead(fileId)
      return { status: 'done', result: { success: true } }
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toMatchObject({
      error: 'storage away',
    })

    // The models swap: visual search is there, the text model isn't. Its
    // picture is indexed, and with nothing left the record goes.
    mocks.modelState.mockResolvedValue({ status: 'ready' })
    mocks.ocrModelState.mockResolvedValue({ status: 'missing' })
    await setFile('photo-new', { searchIndexPendingAt: new Date() })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toBeNull()
  })

  it('keeps a text failure while only the picture works, the text model away', async () => {
    await settings(true, true)
    // Text failed with visual search away.
    mocks.modelState.mockResolvedValue({ status: 'missing' })
    mocks.ocr.mockRejectedValue(new Error('storage away'))
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    await indexer.indexPendingFiles()
    // Now the picture works but the text model is gone.
    mocks.modelState.mockResolvedValue({ status: 'ready' })
    mocks.ocrModelState.mockResolvedValue({ status: 'missing' })
    await setFile('photo-new', { searchIndexPendingAt: new Date() })
    await indexer.indexPendingFiles()
    expect(
      await prisma.fileVisualIndex.count({ where: { fileId: 'photo-new' } })
    ).toBe(1)
    expect(await failureOf('photo-new')).toMatchObject({
      error: 'storage away',
    })
    expect((await row('photo-new')).ocrQueued).toBe(true)
  })

  it('passes on a request for text made while OCR was off when the run began', async () => {
    await settings(true, false)
    await indexer.queueUpload({ id: 'photo-old', mimeType: 'image/png' })
    // OCR is turned on and Index existing files chosen mid-run.
    mocks.frames.mockImplementationOnce(async () => {
      await settings(true, true)
      await indexer.queueExistingFiles()
      return [Buffer.alloc(1)]
    })
    expect(await indexer.indexPendingFiles()).toBe(1)
    expect(await row('photo-old')).toMatchObject({
      ocrQueued: true,
      searchIndexPendingAt: expect.any(Date),
    })
  })

  it('leaves a newer run’s success alone when a stale run then fails', async () => {
    await settings(false, true)
    await indexer.queueExistingFiles()
    await onlyQueued('photo-new')
    mocks.ocr.mockImplementation(async ({ fileId }) => {
      // Pause, a fresh start, and another process reads it and finishes.
      await indexer.clearQueue()
      await new Promise((resolve) => setTimeout(resolve, 5))
      await setFile(fileId, {
        ocrModel: 'pp-ocrv6-small',
        ocrConfidence: 80,
        ocrText: 'a',
        searchIndexedAt: new Date(),
      })
      throw new Error('storage away')
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toBeNull()
  })

  it('finishes the picture and keeps the request for text while OCR is off', async () => {
    await settings(true, false)
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    await failed('photo-new')
    await indexer.indexPendingFiles()
    expect(mocks.ocr).not.toHaveBeenCalled()
    expect((await row('photo-new')).ocrQueued).toBe(true)
    expect((await indexer.searchIndexStatus()).queued).toBe(0)
    const live = await searchIndexLive(everything, MODELS)
    expect(live.queued).toBe(0)
    expect(live.throughput.at(-1)).toBe(1)
    // The picture worked and nothing reads the text while OCR is off.
    expect(await failureOf('photo-new')).toBeNull()

    // Its text is read once OCR is back on, without looking again.
    await settings(true, true)
    expect((await indexer.searchIndexStatus()).queued).toBe(1)
    expect(await indexer.indexPendingFiles()).toBe(1)
    expect(mocks.frames).toHaveBeenCalledOnce()
    expect(mocks.ocr).toHaveBeenCalledOnce()
  })

  it('leaves waiting files alone while their switch is off', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    await prisma.file.updateMany({ data: { searchIndexedAt: null } })
    await settings(true, true)
    expect(await indexer.queueExistingFiles()).toBe(3)

    await settings(true, false)
    expect(await indexer.indexPendingFiles()).toBe(0)
    expect(await indexer.searchIndexStatus(everything)).toMatchObject({
      queued: 0,
      accounts: [],
      accountCount: 0,
    })
    expect(await searchIndexLive(everything, MODELS)).toMatchObject({
      queued: 0,
      recent: [],
    })

    // Turned back on, it goes on where it stopped.
    await settings(true, true)
    expect((await indexer.searchIndexStatus()).queued).toBe(3)
    expect(await indexer.indexPendingFiles()).toBe(3)
    expect(mocks.ocr).toHaveBeenCalledTimes(3)
  })

  it('stops waiting on a reading whose request was dropped', async () => {
    await settings(false, true)
    await indexer.queueExistingFiles()
    await onlyQueued('photo-new')
    mocks.ocr.mockImplementationOnce(async ({ fileId }) => {
      await setFile(fileId, { ocrQueued: false })
      return { status: 'pending' }
    })
    await indexer.indexPendingFiles()
    expect(mocks.ocr).toHaveBeenCalledTimes(1)
    expect((await row('photo-new')).searchIndexedAt).toBeNull()
    expect((await indexer.searchIndexStatus()).queued).toBe(0)
  })

  it('reads no text once Pause came while it looked at the picture', async () => {
    await settings(true, true)
    await indexer.queueExistingFiles()
    await onlyQueued('photo-new')
    mocks.frames.mockImplementationOnce(async () => {
      await indexer.clearQueue()
      return [Buffer.alloc(1)]
    })
    await indexer.indexPendingFiles()
    expect(mocks.ocr).not.toHaveBeenCalled()
    expect(await row('photo-new')).toMatchObject({
      ocrQueued: false,
      searchIndexPendingAt: null,
    })
  })

  it('leaves a video for the next run when visual search comes back on', async () => {
    await settings(false, true)
    mocks.ocrModelState.mockImplementationOnce(async () => {
      // Visual search back on, and Index existing files, after this run
      // read it as off.
      await settings(true, true)
      await indexer.queueExistingFiles()
      return { status: 'ready' }
    })
    expect(await indexer.indexPendingFiles()).toBe(3)
    expect(mocks.frames).not.toHaveBeenCalled()
    expect((await row('clip')).searchIndexedAt).toBeNull()
    await indexer.indexPendingFiles()
    expect(mocks.frames.mock.calls.map(([file]) => file.id)).toContain('clip')
  })

  it('records no failure for text another process read meanwhile', async () => {
    await settings(false, true)
    await indexer.queueExistingFiles()
    await onlyQueued('photo-new')
    mocks.ocr.mockImplementationOnce(async ({ fileId }) => {
      // Another process's reading of the same image finishes first; this
      // one then fails.
      await markRead(fileId)
      throw new Error('storage away')
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toBeNull()
    expect(await row('photo-new')).toMatchObject({
      ocrQueued: false,
      searchIndexPendingAt: null,
    })
  })

  it('shows a failed file as paused while its switch is off', async () => {
    await settings(false, false)
    const later = new Date(Date.now() + 600_000)
    await setFile('photo-new', { ocrQueued: true, searchIndexPendingAt: later })
    await failed('photo-new')
    await indexer.indexPendingFiles()
    expect(await row('photo-new')).toMatchObject({
      ocrQueued: true,
      searchIndexPendingAt: later,
    })
    const [off] = (await indexer.searchIndexStatus(everything)).failures
    expect(off).toMatchObject({ error: 'x', retrying: false, paused: true })
    await settings(false, true)
    const [on] = (await indexer.searchIndexStatus(everything)).failures
    expect(on).toMatchObject({ retrying: true, paused: false })
  })

  it('keeps picture work waiting while OCR is off and models are away', async () => {
    await settings(true, true)
    mocks.modelState.mockResolvedValue({ status: 'downloading' })
    mocks.ocrModelState.mockResolvedValue({ status: 'downloading' })
    await indexer.queueExistingFiles()
    await settings(true, false)
    expect(await indexer.indexPendingFiles()).toBe(0)
    expect((await indexer.searchIndexStatus()).queued).toBe(4)
    // Back on, with the models there: pictures and the text asked for.
    mocks.modelState.mockResolvedValue({ status: 'ready' })
    mocks.ocrModelState.mockResolvedValue({ status: 'ready' })
    await settings(true, true)
    await indexer.indexPendingFiles()
    expect(mocks.frames).toHaveBeenCalledTimes(4)
    expect(mocks.ocr).toHaveBeenCalledTimes(3)
  })

  it('records a retry that worked though Pause came during it', async () => {
    await settings(false, true)
    await indexer.queueExistingFiles()
    await onlyQueued('photo-new')
    await failed('photo-new')
    mocks.ocr.mockImplementation(async ({ fileId }) => {
      await indexer.clearQueue()
      await markRead(fileId)
      return { status: 'done', result: { success: true } }
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toBeNull()
    expect((await row('photo-new')).searchIndexPendingAt).toBeNull()
  })

  it('keeps a newer run’s failure when an older run then finishes', async () => {
    await settings(true, false)
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    mocks.frames.mockImplementationOnce(async () => {
      await indexer.clearQueue()
      await settings(false, true)
      await indexer.queueExistingFiles()
      await onlyQueued('photo-new')
      mocks.ocr.mockRejectedValueOnce(new Error('newer'))
      await indexer.indexPendingFiles()
      return [Buffer.alloc(1)]
    })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toMatchObject({
      attempts: 1,
      error: 'newer',
    })
  })

  it('doesn’t read text an upload read while the run looked at the picture', async () => {
    await settings(true, true)
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    mocks.frames.mockImplementationOnce(async () => {
      await markRead('photo-new')
      return [Buffer.alloc(1)]
    })
    await indexer.indexPendingFiles()
    expect(mocks.ocr).not.toHaveBeenCalled()
  })

  it('gives up on an image text can’t decode, without waiting for visual search', async () => {
    await settings(true, true)
    mocks.modelState.mockResolvedValue({ status: 'missing' })
    mocks.ocr.mockResolvedValue({
      status: 'done',
      result: { success: false, error: 'Not an image', unreadable: true },
    })
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    await indexer.indexPendingFiles()
    expect((await row('photo-new')).searchIndexPendingAt).toBeNull()
    expect(await failureOf('photo-new')).toMatchObject({
      gaveUpAt: expect.any(Date),
      error: 'Not an image',
    })
    // Not read again while visual search is still away.
    expect(await indexer.indexPendingFiles()).toBe(0)
    expect(mocks.ocr).toHaveBeenCalledOnce()
  })

  it('keeps a failure’s tries while the next run only waits', async () => {
    await settings(true, true)
    // Its picture is indexed; its text failed once.
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    mocks.ocr.mockRejectedValueOnce(new Error('storage away'))
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toMatchObject({ attempts: 1 })
    // The next run finds the OCR queue busy: nothing worked, nothing failed.
    await setFile('photo-new', { searchIndexPendingAt: new Date() })
    mocks.ocr.mockResolvedValue({ status: 'busy' })
    await indexer.indexPendingFiles()
    expect(await failureOf('photo-new')).toMatchObject({
      attempts: 1,
      error: 'storage away',
    })
  })

  it('waits without failing when the model goes away mid-run', async () => {
    await settings(false, true)
    mocks.ocr.mockResolvedValue({
      status: 'done',
      result: { success: false, error: 'not yet', waiting: true },
    })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(await prisma.searchIndexFailure.count()).toBe(0)
    expect(
      await prisma.file.count({
        where: { searchIndexPendingAt: { gt: new Date() } },
      })
    ).toBe(3)
  })

  it('takes a reading that finished while the claims were renewed', async () => {
    await settings(false, true)
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    // The first wait times out; the reading lands before the next request.
    mocks.ocr.mockImplementationOnce(async ({ fileId }) => {
      await markRead(fileId)
      return { status: 'pending' }
    })
    await indexer.indexPendingFiles()
    expect(mocks.ocr).toHaveBeenCalledOnce()
    expect(await row('photo-new')).toMatchObject({ searchIndexPendingAt: null })
  })

  it('joins the reading it waited on instead of starting another', async () => {
    await settings(false, true)
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    // The first wait times out, and the reading ends without text before
    // the run joins it again.
    mocks.ocr
      .mockResolvedValueOnce({ status: 'pending' })
      .mockResolvedValueOnce({ status: 'ended' })
    await indexer.indexPendingFiles()
    expect(
      mocks.ocr.mock.calls.map(([, options]) => options?.joinOnly)
    ).toEqual([false, true])
    // It waits for a later run, without using up a try.
    expect(
      (await row('photo-new')).searchIndexPendingAt!.getTime()
    ).toBeGreaterThan(Date.now())
    expect(await prisma.searchIndexFailure.count()).toBe(0)
  })

  it('reads text even when looking at the picture failed', async () => {
    await settings(true, true)
    mocks.embed.mockRejectedValue(new Error('model crashed'))
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    await setFile('photo-new', { ocrQueued: true })
    await indexer.indexPendingFiles()
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId)).toEqual([
      'photo-new',
    ])
    expect(await row('photo-new')).toMatchObject({ ocrModel: 'pp-ocrv6-small' })
    expect(await failureOf('photo-new')).toMatchObject({
      attempts: 1,
      gaveUpAt: null,
    })
  })

  it('leaves text alone for files queued before the upgrade', async () => {
    await settings(true, true)
    // Queued for visual search by an older version: photo-old has
    // Tesseract text, photo-new none.
    await prisma.file.updateMany({
      where: { id: { in: ['photo-old', 'photo-new'] } },
      data: { searchIndexPendingAt: new Date() },
    })
    await indexer.indexPendingFiles()
    // Visual search only: no text is read, not even for the image without
    // any, until someone asks.
    expect(mocks.ocr).not.toHaveBeenCalled()
    expect(mocks.frames).toHaveBeenCalledTimes(2)

    // Indexing existing files asks for it, also of a file already waiting.
    await setFile('photo-old', { searchIndexPendingAt: new Date() })
    mocks.ocr.mockClear()
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId)).toContain(
      'photo-old'
    )
    expect(await prisma.file.count({ where: { ocrQueued: true } })).toBe(0)
  })

  it('drops news of lines from a file the worker has left', async () => {
    const { showActivity, showProgress } = await import('@/lib/search/activity')
    const startedAt = new Date()
    await showActivity({ fileId: 'photo-new', stage: 'finding', startedAt })
    await showProgress('photo-old', 40)
    expect(await prisma.searchIndexActivity.findFirst()).toMatchObject({
      fileId: 'photo-new',
      stage: 'finding',
      lines: null,
    })
    await showActivity(null)
    // Pause cleared the row; late news doesn't bring it back.
    await showProgress('photo-new', 12)
    expect(await prisma.searchIndexActivity.count()).toBe(0)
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
    // They are left out of what is held from then on.
    expect(
      (await store.scoreAccount(owner, query)).map(({ fileId }) => fileId)
    ).toEqual(['clip'])
  })

  /** Files indexed at the same moment, more than one query reads. */
  async function largeLibrary(files: number) {
    await prisma.$executeRaw`
      INSERT INTO "File" (id, name, "urlPath", path, "mimeType", size, "userId")
      SELECT 'many-' || n, 'x', '/many/' || n, 'x', 'image/png', 1, ${owner}
      FROM generate_series(1, ${files}) n`
    await prisma.$executeRaw`
      INSERT INTO "FileVisualIndex"
        ("fileId", "userId", model, vectors, frames, "createdAt")
      SELECT 'many-' || n, ${owner}, ${MODELS.visualModel}, ${quantize([vector(1)])},
        1, '2026-01-01'
      FROM generate_series(1, ${files}) n`
  }
  const times = (scores: { fileId: string }[], id: string) =>
    scores.filter(({ fileId }) => fileId === id).length

  it('reads a library larger than one query, skipping a damaged row', async () => {
    await largeLibrary(9_000)
    await prisma.fileVisualIndex.update({
      where: { fileId: 'many-1' },
      data: { frames: 2 },
    })
    const scores = await store.scoreAccount(owner, vector(1))
    expect(new Set(scores.map(({ fileId }) => fileId)).size).toBe(8_999)
    expect(scores).toHaveLength(8_999)
    expect(times(scores, 'many-1')).toBe(0)
    const worst = Math.min(...scores.map(({ score }) => score))
    expect(worst).toBeCloseTo(like(vector(1), vector(1)), 2)
  })

  it('lists a file once when it is indexed again while the library is read', async () => {
    await largeLibrary(9_000)
    const again = () =>
      prisma.fileVisualIndex.update({
        where: { fileId: 'many-1' },
        data: {
          vectors: new Uint8Array(quantize([vector(2)])),
          createdAt: new Date(),
        },
      })
    // With one connection, the write waits its turn between two reads.
    const [scores] = await Promise.all([
      store.scoreAccount(owner, vector(2)),
      again(),
    ])
    expect(scores).toHaveLength(9_000)
    expect(times(scores, 'many-1')).toBe(1)
    const next = await store.scoreAccount(owner, vector(2))
    expect(next).toHaveLength(9_000)
    expect(next.find(({ fileId }) => fileId === 'many-1')?.score).toBeCloseTo(
      like(vector(2), vector(2)),
      2
    )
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
    expect(scores.find(({ fileId }) => fileId === 'late')?.score).toBeCloseTo(
      like(vector(5), vector(5)),
      2
    )
  })

  it('leaves a file another run has claimed, and keeps its own claims', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    const pending = async (id: string) => (await row(id)).searchIndexPendingAt
    const taken = new Date(Date.now() + 3_600_000)
    const claims: (Date | null)[] = []
    mocks.frames.mockImplementation(async ({ path }) => {
      if (path === 'uploads/photo-new')
        // Another replica claims the next file after this run's lease ran out.
        await setFile('theirs', { searchIndexPendingAt: taken })
      claims.push(await pending('photo-old'))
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
    // The first claim lasts; it isn't written again for every file.
    expect(claims[0]!.getTime()).toBeGreaterThan(before + 14 * 60_000)
    expect(claims).toEqual([claims[0], claims[0], claims[0]])
    expect(await pending('clip')).toBeNull()
  })

  it('renews its claims in a batch that takes longer than one lasts', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    const real = Date.now
    let passed = 0
    const now = vi.spyOn(Date, 'now').mockImplementation(() => real() + passed)
    const left: number[] = []
    mocks.frames.mockImplementation(async () => {
      const { searchIndexPendingAt } = await row('photo-old')
      left.push((searchIndexPendingAt!.getTime() - Date.now()) / 60_000)
      // Each file takes 4 minutes, so four outlast the 15-minute claim.
      passed += 4 * 60_000
      return [Buffer.alloc(1)]
    })
    try {
      await indexer.indexPendingFiles()
    } finally {
      now.mockRestore()
    }
    // Once less than 10 minutes were left, they got 15 again.
    expect(left.map(Math.round)).toEqual([15, 11, 15, 11])
    expect(await prisma.fileVisualIndex.count()).toBe(4)
    expect(await waitingFiles()).toBe(0)
  })

  it('reads text while the model is missing, and keeps visual work queued', async () => {
    await settings(true, true)
    mocks.modelState.mockResolvedValue({ status: 'downloading' })
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(mocks.frames).not.toHaveBeenCalled()
    expect(mocks.ocr.mock.calls.map(([task]) => task.fileId).sort()).toEqual([
      'photo-new',
      'photo-old',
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
  it('counts text Tesseract read apart, and keeps it until it is read again', async () => {
    await settings(false, true)
    let status = await indexer.searchIndexStatus()
    // The SVG isn't counted; photo-old's text came from Tesseract.
    expect(status.ocr).toMatchObject({ files: 3, read: 0, older: 1 })
    expect(await row('photo-old')).toMatchObject({ ocrConfidence: 90 })

    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    status = await indexer.searchIndexStatus()
    expect(status.ocr).toMatchObject({ files: 3, read: 3, older: 0 })
    expect(await indexer.queueExistingFiles()).toBe(0)
  })

  it('reads text again without looking at indexed pictures again', async () => {
    await settings(true, false)
    await indexer.queueExistingFiles()
    await indexer.indexPendingFiles()
    expect(mocks.frames).toHaveBeenCalledTimes(4)
    mocks.frames.mockClear()

    // OCR turned on later: only the images' text is left to do.
    await settings(true, true)
    expect(await indexer.queueExistingFiles()).toBe(3)
    await indexer.indexPendingFiles()
    expect(mocks.frames).not.toHaveBeenCalled()
    expect(mocks.ocr).toHaveBeenCalledTimes(3)
  })

  it('gives the pace from files finished over a while', async () => {
    await settings(true, true)
    const now = Date.now()
    // Three files, 20 seconds apart: three a minute.
    for (const [index, id] of ['photo-new', 'photo-old', 'theirs'].entries())
      await setFile(id, { searchIndexedAt: new Date(now - index * 20_000) })
    const live = await searchIndexLive(everything, MODELS)
    expect(live.perMinute).toBeCloseTo(3, 1)

    // A file to be tried again hasn't left the queue, so it isn't progress.
    await setFile('clip', {
      searchIndexedAt: new Date(now - 10_000),
      searchIndexPendingAt: new Date(now + 60_000),
    })
    const again = await searchIndexLive(everything, MODELS)
    expect(again.perMinute).toBeCloseTo(3, 1)
    expect(again.throughput.reduce((sum, files) => sum + files, 0)).toBe(3)

    // Nor once Pause took it off the queue: it was never done.
    await indexer.clearQueue()
    await failed('clip')
    const paused = await searchIndexLive(everything, MODELS)
    expect(paused.throughput.reduce((sum, files) => sum + files, 0)).toBe(3)
  })

  it('leaves out a process that stopped mid-file', async () => {
    await settings(true, true)
    const startedAt = new Date(Date.now() - 90_000)
    await prisma.searchIndexActivity.createMany({
      data: [
        // Killed during an update: last confirmed 40 seconds ago.
        {
          worker: 'old:1',
          fileId: 'photo-old',
          stage: 'reading',
          lines: 130,
          startedAt,
          updatedAt: new Date(Date.now() - 40_000),
        },
        {
          worker: 'new:2',
          fileId: 'photo-new',
          stage: 'finding',
          startedAt,
          updatedAt: new Date(Date.now() - 5_000),
        },
      ],
    })
    const live = await searchIndexLive(everything, MODELS)
    expect(live.now.map(({ id }) => id)).toEqual(['photo-new'])
  })

  it('shows what indexing is doing and what it just finished', async () => {
    await settings(true, true)
    await indexer.queueExistingFiles()
    const seen: { stage: string; lines: number | null }[] = []
    mocks.frames.mockImplementation(async () => {
      const row = await prisma.searchIndexActivity.findFirst()
      if (row) seen.push({ stage: row.stage, lines: row.lines })
      return [Buffer.alloc(1)]
    })
    await indexer.indexPendingFiles()
    expect(seen[0]).toEqual({ stage: 'looking', lines: null })
    // Nothing is shown as in progress once the queue is empty.
    expect(await prisma.searchIndexActivity.count()).toBe(0)

    const live = await searchIndexLive(everything, MODELS)
    expect(live.queued).toBe(0)
    expect(live.now).toEqual([])
    // Every file finished in the last few seconds.
    expect(live.throughput).toHaveLength(24)
    expect(live.throughput.at(-1)).toBe(4)
    // Finished a moment apart: too soon to give a pace.
    expect(live.perMinute).toBeNull()
    expect(live.recent).toHaveLength(4)
    const photo = live.recent.find(({ id }) => id === 'photo-new')
    expect(photo).toMatchObject({
      name: 'photo-new',
      kind: 'image',
      outcome: 'indexed',
      frames: 1,
      lines: 2,
      account: { id: owner },
    })
    // Never what a file says, whoever asks.
    expect(JSON.stringify(live)).not.toContain('first line')
    // The video has no text of its own.
    expect(live.recent.find(({ id }) => id === 'clip')).toMatchObject({
      kind: 'video',
      frames: 1,
      lines: null,
    })

    // Without users.read and content.read: no names or accounts.
    const counts = await searchIndexLive(
      { accounts: false, files: false },
      MODELS
    )
    expect(
      counts.recent.every(
        (result) => result.name === null && result.account === null
      )
    ).toBe(true)
    // Nor file IDs or failure reasons: keys that stay the same instead.
    const ids = new Set(live.recent.map(({ id }) => id))
    expect(counts.recent.some(({ id }) => ids.has(id))).toBe(false)
    expect(new Set(counts.recent.map(({ id }) => id)).size).toBe(4)
    const again = await searchIndexLive(
      { accounts: false, files: false },
      MODELS
    )
    expect(again.recent.map(({ id }) => id)).toEqual(
      counts.recent.map(({ id }) => id)
    )
    // Reasons stay in the failures list, which needs content.read.
    expect(counts.recent.every((file) => !('error' in file))).toBe(true)
  })

  it('shows the file being read, with the lines found', async () => {
    await settings(false, true)
    await indexer.queueUpload({ id: 'photo-new', mimeType: 'image/jpeg' })
    await setFile('photo-new', {
      searchIndexPendingAt: new Date(),
      ocrQueued: true,
    })
    let during: Awaited<ReturnType<typeof searchIndexLive>> | null = null
    mocks.ocr.mockImplementation(async ({ fileId, onLines }) => {
      onLines?.(7)
      // Recorded without waiting on it; give it a moment.
      await new Promise((resolve) => setTimeout(resolve, 100))
      during = await searchIndexLive(everything, MODELS)
      await setFile(fileId, {
        ocrModel: 'pp-ocrv6-small',
        ocrConfidence: 0,
        ocrText: '',
      })
      return { status: 'done', result: { success: true } }
    })
    await indexer.indexPendingFiles()
    expect(during!.now).toEqual([
      expect.objectContaining({
        id: 'photo-new',
        name: 'photo-new',
        stage: 'reading',
        lines: 7,
      }),
    ])
    expect(during!.queued).toBe(1)
  })
})
