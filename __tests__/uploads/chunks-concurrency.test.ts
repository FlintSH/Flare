import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { parseSingleFileUpload } from '@/lib/files/streaming-upload'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import type { StorageProvider } from '@/lib/storage'

const mocks = vi.hoisted(() => ({
  txQueue: Promise.resolve(),
  lockHeld: false,
  lockFailNext: null as Error | null,
  commitFailNext: null as Error | null,
  committedFile: null as Record<string, unknown> | null,
  abortMultipartUpload: vi.fn(),
  completeMultipartUpload: vi.fn(),
  deleteFile: vi.fn(),
  getFileSize: vi.fn(),
  listUploadedParts: vi.fn(),
  initializeMultipartUpload: vi.fn(),
  storageKind: 'local' as 'local' | 's3',
  finalizeUpload: vi.fn(),
  cleanupUncommittedUpload: vi.fn(),
  enqueueUploadProcessing: vi.fn(),
  resolveUploadOptions: vi.fn(),
}))

vi.mock('@/lib/database/locks', () => ({
  lockUploadSession: vi.fn(async () => {}),
}))

vi.mock('@/lib/database/prisma', () => {
  const makeTx = () => ({
    $executeRaw: vi.fn(async () => 1),
    file: {
      findFirst: vi.fn(async () => mocks.committedFile),
    },
  })

  return {
    prisma: {
      file: {
        findFirst: vi.fn(async () => mocks.committedFile),
      },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        if (mocks.lockFailNext) {
          const err = mocks.lockFailNext
          mocks.lockFailNext = null
          throw err
        }
        // Serialize transactions to model `pg_advisory_xact_lock`
        let release!: () => void
        const prev = mocks.txQueue
        mocks.txQueue = new Promise<void>((r) => {
          release = r
        })
        await prev
        mocks.lockHeld = true
        try {
          const result = await fn(makeTx())
          if (mocks.commitFailNext) {
            const err = mocks.commitFailNext
            mocks.commitFailNext = null
            throw err
          }
          return result
        } finally {
          mocks.lockHeld = false
          release()
        }
      }),
    },
  }
})

vi.mock('@/lib/config', () => {
  const cfg = async () => ({
    settings: {
      general: {
        storage: {
          provider: mocks.storageKind,
          s3: {},
          maxUploadSize: { value: 100, unit: 'MB' },
          quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
        },
      },
    },
  })
  return { getConfig: cfg, readConfig: cfg }
})

vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    kind: mocks.storageKind,
    initializeMultipartUpload: mocks.initializeMultipartUpload,
    completeMultipartUpload: mocks.completeMultipartUpload,
    abortMultipartUpload: mocks.abortMultipartUpload,
    deleteFile: mocks.deleteFile,
    getFileSize: mocks.getFileSize,
    listUploadedParts: mocks.listUploadedParts,
  }),
}))

vi.mock('@/lib/storage/targets', () => ({
  captureStorageTarget: (storage: { kind: string }) => ({
    provider: storage.kind,
  }),
  parseStorageTarget: (target: unknown) => target ?? null,
  sameStorageTarget: (a: { provider?: string }, b: { provider?: string }) =>
    a?.provider === b?.provider,
}))

vi.mock('@/lib/uploads/finalize', () => ({
  cleanupUncommittedUpload: mocks.cleanupUncommittedUpload,
  enqueueUploadProcessing: mocks.enqueueUploadProcessing,
  finalizeUpload: mocks.finalizeUpload,
  prepareUploadDestination: vi.fn(async (_user, filename: string) => ({
    filePath: `uploads/alice/uuid/${filename}`,
    urlPath: `/alice/${filename}`,
    displayName: filename,
    urlSafeName: filename,
  })),
}))

vi.mock('@/lib/uploads/options', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/uploads/options')>()
  return {
    ...actual,
    resolveUploadOptions: mocks.resolveUploadOptions,
  }
})

type Chunks = typeof import('@/lib/uploads/chunks')

const user: AuthenticatedUser = {
  id: 'alice',
  storageUsed: 0,
  urlId: 'alice',
  vanityId: null,
  roles: [],
  permissions: [...DEFAULT_PERMISSIONS],
  randomizeFileUrls: false,
  credential: 'session',
}

describe('chunked upload concurrency & cleanup invariants', () => {
  let prevCwd = ''
  let tempRoot = ''

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.resetModules()
    prevCwd = process.cwd()
    tempRoot = await mkdtemp(join(tmpdir(), 'flare-chunks-verify-'))
    process.chdir(tempRoot)

    mocks.txQueue = Promise.resolve()
    mocks.lockHeld = false
    mocks.lockFailNext = null
    mocks.commitFailNext = null
    mocks.committedFile = null
    mocks.storageKind = 'local'
    mocks.abortMultipartUpload.mockResolvedValue(undefined)
    mocks.completeMultipartUpload.mockResolvedValue(undefined)
    mocks.deleteFile.mockResolvedValue(undefined)
    mocks.cleanupUncommittedUpload.mockResolvedValue(undefined)
    mocks.getFileSize.mockResolvedValue(100)
    mocks.listUploadedParts.mockResolvedValue([])
    mocks.initializeMultipartUpload.mockResolvedValue('s3-up-1')
    mocks.resolveUploadOptions.mockResolvedValue({
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
      expiryAction: 'DELETE',
      randomizeFileUrls: false,
      shareStyle: 'framed',
      tagIds: [],
      folderId: null,
      profileId: null,
      profileRevision: null,
      expiresAt: null,
      password: null,
    })
  })

  afterEach(async () => {
    process.chdir(prevCwd)
    await rm(tempRoot, { recursive: true, force: true })
  })

  async function seedSession(
    uploadId: string,
    overrides: Partial<import('@/lib/uploads/chunks').UploadMetadata> = {}
  ) {
    const chunks = await import('@/lib/uploads/chunks')
    const metadata: import('@/lib/uploads/chunks').UploadMetadata = {
      fileKey: `uploads/alice/uuid/${uploadId}.bin`,
      filename: `${uploadId}.bin`,
      mimeType: 'application/octet-stream',
      totalSize: 100,
      parts: {},
      userId: user.id,
      visibility: 'PUBLIC',
      password: null,
      passwordHash: null,
      lastActivity: Date.now(),
      urlPath: `/alice/${uploadId}.bin`,
      s3UploadId: `mp-${uploadId}`,
      options: {
        visibility: 'PUBLIC',
        expiration: 'DISABLED',
        expiryAction: 'DELETE',
        randomizeFileUrls: false,
        shareStyle: 'framed',
        tagIds: [],
        folderId: null,
        profileId: null,
        profileRevision: null,
        expiresAt: null,
        password: null,
      },
      storageTarget: { provider: 'local' },
      ...overrides,
    }
    await chunks.saveUploadMetadata(uploadId, metadata)
    return { chunks, metadata }
  }

  /** The row a finished upload leaves. */
  const rowFor = (
    metadata: import('@/lib/uploads/chunks').UploadMetadata,
    id: string
  ) => ({
    id,
    urlPath: metadata.urlPath,
    name: metadata.filename,
    mimeType: metadata.mimeType,
    size: metadata.totalSize / 1024 ** 2,
    path: metadata.fileKey,
  })

  it('never deletes an in-flight completion object when a concurrent completion times out waiting on the lock (Bug 1B)', async () => {
    const { chunks, metadata } = await seedSession('race1')

    let releaseFinalize!: () => void
    const finalizeGate = new Promise<void>((r) => {
      releaseFinalize = r
    })
    let enteredFinalize!: () => void
    const enteredFinalizePromise = new Promise<void>((r) => {
      enteredFinalize = r
    })

    mocks.finalizeUpload.mockImplementation(async () => {
      enteredFinalize()
      await finalizeGate
      const row = {
        id: 'file-race-1',
        urlPath: metadata.urlPath,
        name: metadata.filename,
        mimeType: metadata.mimeType,
        size: 100 / 1024 ** 2,
        path: metadata.fileKey,
      }
      mocks.committedFile = row
      return row
    })

    const req1 = chunks.completeChunkUpload(user, 'race1', {
      parts: [{ ETag: '"e1"', PartNumber: 1 }],
    })
    await enteredFinalizePromise
    expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)

    // Simulate Request 2, in another process, timing out waiting on `withUploadLock`
    // while Request 1 is between assembly and DB commit
    vi.resetModules()
    const elsewhere = await import('@/lib/uploads/chunks')
    expect(elsewhere).not.toBe(chunks)
    mocks.lockFailNext = new Error('Transaction maxWait timeout')
    await expect(
      elsewhere.completeChunkUpload(user, 'race1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    ).rejects.toThrow('Transaction maxWait timeout')

    // CRITICAL: Request 2 MUST NOT delete Request 1's assembled storage object!
    expect(mocks.deleteFile).not.toHaveBeenCalled()

    releaseFinalize()
    const completed = await req1
    expect(completed.id).toBe('file-race-1')
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  it('answers every request that comes while a file is put together with that file, on one connection', async () => {
    const { chunks, metadata } = await seedSession('waiting1')
    const { prisma } = await import('@/lib/database/prisma')
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const row = rowFor(metadata, 'file-waiting-1')
    mocks.finalizeUpload.mockImplementation(async () => {
      await gate
      mocks.committedFile = row
      return row
    })
    vi.mocked(prisma.$transaction).mockClear()
    const complete = () =>
      chunks.completeChunkUpload(user, 'waiting1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    // A proxy that gives up waiting makes its client ask again and again.
    const asked = Array.from({ length: 12 }, complete)
    await vi.waitFor(() => expect(mocks.finalizeUpload).toHaveBeenCalledOnce())
    asked.push(complete())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    release()
    for (const answer of await Promise.all(asked))
      expect(answer.id).toBe('file-waiting-1')
    expect(prisma.$transaction).toHaveBeenCalledOnce()
    expect(mocks.completeMultipartUpload).toHaveBeenCalledOnce()
    expect(mocks.enqueueUploadProcessing).toHaveBeenCalledOnce()

    // Asked once more, it finds the file that is there by now.
    expect((await complete()).id).toBe('file-waiting-1')
    expect(mocks.completeMultipartUpload).toHaveBeenCalledOnce()
  })

  it('fails every request that waited for the same try, and lets a later one try again', async () => {
    const { chunks, metadata } = await seedSession('waiting2')
    const complete = () =>
      chunks.completeChunkUpload(user, 'waiting2', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    mocks.completeMultipartUpload.mockRejectedValueOnce(new Error('SlowDown'))
    const answers = await Promise.allSettled([complete(), complete()])
    expect(answers.map(({ status }) => status)).toEqual([
      'rejected',
      'rejected',
    ])
    mocks.finalizeUpload.mockResolvedValue(rowFor(metadata, 'file-waiting-2'))
    expect((await complete()).id).toBe('file-waiting-2')
  })

  /** A join of this session that goes on until it is let go. */
  async function joinSlowly(
    { chunks, metadata }: Awaited<ReturnType<typeof seedSession>>,
    id: string
  ) {
    const { prisma } = await import('@/lib/database/prisma')
    vi.mocked(prisma.$transaction).mockClear()
    let end!: (error?: Error) => void
    const ended = new Promise<Error | undefined>((resolve) => (end = resolve))
    const row = rowFor(metadata, `file-${id}`)
    mocks.finalizeUpload.mockImplementationOnce(async () => {
      const error = await ended
      if (error) throw error
      mocks.committedFile = row
      return row
    })
    const join = chunks
      .completeChunkUpload(user, id, {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
      .catch((error: Error) => error)
    await vi.waitFor(() => expect(mocks.finalizeUpload).toHaveBeenCalledOnce())
    return { end, join, transactions: vi.mocked(prisma.$transaction) }
  }

  it('takes no connection for what else is asked about a file while it is put together', async () => {
    const session = await seedSession('busy1')
    const { chunks, metadata } = session
    const { end, join, transactions } = await joinSlowly(session, 'busy1')
    // A page that was loaded again asks for the first, over and over.
    const asked = Promise.allSettled([
      ...Array.from({ length: 12 }, () =>
        chunks.getChunkUploadStatus(user, 'busy1')
      ),
      chunks.recordUploadedPart(user, 'busy1', 1, '"e1"', 100, metadata),
      chunks.abandonChunkUpload(user, 'busy1'),
    ])
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(transactions).toHaveBeenCalledOnce()

    end()
    expect(await join).toMatchObject({ id: 'file-busy1' })
    const answers = await asked
    expect(answers.slice(0, 12)).toEqual(
      Array(12).fill(expect.objectContaining({ status: 'fulfilled' }))
    )
    expect(answers.slice(12)).toMatchObject([
      { reason: { status: 409, message: 'This upload is already complete.' } },
      { reason: { status: 409, message: 'This upload has already finished.' } },
    ])
  })

  it('goes on with what waited for a file that was not put together after all', async () => {
    const session = await seedSession('busy2')
    const { end, join } = await joinSlowly(session, 'busy2')
    const touched = session.chunks.touchUploadSession(user, 'busy2')
    end(new Error('Quota exceeded'))
    expect(await join).toMatchObject({ message: 'Quota exceeded' })
    expect(await touched).toMatchObject({ filename: 'busy2.bin' })
  })

  it('says when to come back to an upload that another process holds for too long', async () => {
    const { chunks } = await seedSession('elsewhere1')
    const { lockUploadSession } = await import('@/lib/database/locks')
    // As Prisma words it that PostgreSQL gave up waiting for the lock.
    const timedOut = Object.assign(new Error('Raw query failed'), {
      code: 'P2010',
      meta: { code: '55P03' },
    })
    vi.mocked(lockUploadSession).mockRejectedValueOnce(timedOut)
    await expect(
      chunks.touchUploadSession(user, 'elsewhere1')
    ).rejects.toMatchObject({
      status: 503,
      message: 'This file is still being put together. Try again in a minute.',
      headers: { 'Retry-After': '60' },
      cause: timedOut,
    })
    expect(lockUploadSession).toHaveBeenLastCalledWith(
      expect.anything(),
      'elsewhere1',
      120_000
    )
  })

  it.each([
    [
      'is looked up after its day',
      25,
      (chunks: Chunks, id: string) => chunks.getUploadMetadata(id),
    ],
    [
      'is gone on with after its day',
      25,
      (chunks: Chunks, id: string) =>
        chunks.touchUploadSession(user, id).catch(() => null),
    ],
    [
      'is cancelled',
      0,
      (chunks: Chunks, id: string) => chunks.abandonChunkUpload(user, id),
    ],
  ])(
    'frees a file it was joined to, and then its parts, when an upload %s',
    async (_when, hours, end) => {
      const { chunks, metadata } = await seedSession('joined2', {
        lastActivity: Date.now() - hours * 60 * 60 * 1000,
      })
      const freed: unknown[] = []
      const free = (what: string) => freed.push([what, mocks.lockHeld])
      mocks.cleanupUncommittedUpload.mockImplementation(
        async (_storage, path) => void free(path)
      )
      mocks.abortMultipartUpload.mockImplementation(async (_path, id) => {
        free(id)
        // S3 forgot the parts when it joined them.
        throw Object.assign(new Error('No'), { name: 'NoSuchUpload' })
      })
      await end(chunks, 'joined2')
      expect(freed).toEqual([
        [metadata.fileKey, false],
        [metadata.s3UploadId, false],
      ])
      expect(await chunks.getUploadMetadata('joined2')).toBeNull()
    }
  )

  it.each([
    ['a small file', 1024 ** 2, 120.1],
    // Local storage copies every byte of it.
    ['10 GiB', 10 * 1024 ** 3, 120 + 1024],
    ['300 GiB', 300 * 1024 ** 3, 120 + 30 * 1024],
  ])(
    'holds the lock long enough to put %s together, however long it waited for it',
    async (_what, totalSize, seconds) => {
      const { chunks, metadata } = await seedSession('long1', { totalSize })
      const { prisma } = await import('@/lib/database/prisma')
      const { lockUploadSession } = await import('@/lib/database/locks')
      vi.mocked(prisma.$transaction).mockClear()
      mocks.getFileSize.mockResolvedValue(totalSize)
      mocks.finalizeUpload.mockResolvedValue(rowFor(metadata, 'file-long-1'))
      await chunks.completeChunkUpload(user, 'long1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
      expect(lockUploadSession).toHaveBeenLastCalledWith(
        expect.anything(),
        'long1',
        seconds * 1000
      )
      expect(vi.mocked(prisma.$transaction).mock.calls[0][1]).toEqual({
        timeout: 2 * seconds * 1000,
        maxWait: 10_000,
      })
    }
  )

  it('leaves a file alone that another request published once this one lost its lock', async () => {
    const { chunks, metadata } = await seedSession('lost1')
    const row = rowFor(metadata, 'file-lost-1')
    mocks.finalizeUpload.mockRejectedValueOnce(
      new Error('Transaction already closed')
    )
    // The other request commits between the first look for the file and the
    // lock taken to clean up.
    const { prisma } = await import('@/lib/database/prisma')
    vi.mocked(prisma.file.findFirst).mockImplementationOnce((async () => {
      mocks.committedFile = row
      return null
    }) as never)
    const answer = await chunks.completeChunkUpload(user, 'lost1', {
      parts: [{ ETag: '"e1"', PartNumber: 1 }],
    })
    expect(answer.id).toBe('file-lost-1')
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  it('deletes nothing when it cannot be sure that no other request is at the file', async () => {
    const { chunks } = await seedSession('unsure1')
    mocks.finalizeUpload.mockImplementationOnce(async () => {
      mocks.lockFailNext = new Error('No connection is free')
      throw new Error('Quota exceeded')
    })
    await expect(
      chunks.completeChunkUpload(user, 'unsure1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    ).rejects.toThrow('Quota exceeded')
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  it('cleans up an assembled object inside the lock on inner finalize failure and under lock on commit rollback', async () => {
    const { chunks, metadata } = await seedSession('innerfail1')

    let lockWasHeldDuringDelete = false
    mocks.deleteFile.mockImplementation(async () => {
      lockWasHeldDuringDelete = mocks.lockHeld
    })
    mocks.finalizeUpload.mockRejectedValueOnce(new Error('Quota exceeded'))

    await expect(
      chunks.completeChunkUpload(user, 'innerfail1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    ).rejects.toThrow('Quota exceeded')

    expect(mocks.deleteFile).toHaveBeenCalledWith(metadata.fileKey)
    expect(lockWasHeldDuringDelete).toBe(true)

    // Now test commit-time failure after inner callback returned
    mocks.deleteFile.mockClear()
    const { metadata: meta2 } = await seedSession('commitfail1')
    mocks.finalizeUpload.mockResolvedValueOnce({
      id: 'file-rolled-back',
      urlPath: meta2.urlPath,
      name: meta2.filename,
      mimeType: meta2.mimeType,
      size: 100 / 1024 ** 2,
      path: meta2.fileKey,
    })
    mocks.commitFailNext = new Error('Serialization failure on commit')

    await expect(
      chunks.completeChunkUpload(user, 'commitfail1', {
        parts: [{ ETag: '"e1"', PartNumber: 1 }],
      })
    ).rejects.toThrow('Serialization failure on commit')

    expect(mocks.deleteFile).toHaveBeenCalledWith(meta2.fileKey)
    expect(lockWasHeldDuringDelete).toBe(true)
  })

  // An upload URL opens a file's session under the same ID each time it is asked
  // about that file. One whose parts are gone would look complete for good.
  describe('the session an upload URL opened', () => {
    const TRANSFER = { transfer: 'transfer-1' }
    const storageSays = (fields: { name?: string; code?: string }) =>
      mocks.completeMultipartUpload.mockRejectedValueOnce(
        Object.assign(new Error('No'), fields)
      )

    /** Finishes an upload that fails, and answers the session it leaves. */
    async function finish(id: string) {
      const { chunks, metadata } = await seedSession(id, TRANSFER)
      mocks.finalizeUpload.mockResolvedValue({ path: metadata.fileKey })
      await expect(
        chunks.assembleChunkUpload(user, id, metadata, {
          parts: [{ ETag: '"e1"', PartNumber: 1 }],
          options: metadata.options!,
        })
      ).rejects.toThrow()
      expect(mocks.deleteFile).toHaveBeenCalledExactlyOnceWith(metadata.fileKey)
      return { metadata, left: await chunks.getUploadMetadata(id) }
    }

    it.each([
      [
        'the file cannot be published',
        () => mocks.finalizeUpload.mockRejectedValueOnce(new Error('Quota')),
      ],
      [
        'the file has another size than was said',
        () => mocks.getFileSize.mockResolvedValueOnce(99),
      ],
      [
        'its transaction does not commit',
        () => (mocks.commitFailNext = new Error('Serialization failure')),
      ],
    ])('ends when its parts were joined and %s', async (_why, fail) => {
      fail()
      expect((await finish('joined1')).left).toBeNull()
      expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()
    })

    it.each([
      ['S3 knows no such upload', { name: 'NoSuchUpload' }],
      ['S3 has other parts than were noted', { name: 'InvalidPart' }],
      ['a part is not on the disk', { code: 'ENOENT' }],
    ])('ends when %s, and what is left of it is freed', async (_why, error) => {
      storageSays(error)
      const { metadata, left } = await finish('gone1')
      expect(left).toBeNull()
      expect(mocks.abortMultipartUpload).toHaveBeenCalledExactlyOnceWith(
        metadata.fileKey,
        metadata.s3UploadId
      )
    })

    it('goes on when storage only failed to join its parts', async () => {
      storageSays({ name: 'SlowDown' })
      expect((await finish('later1')).left).toMatchObject(TRANSFER)
      expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()
    })

    it('is left alone by an earlier one of the same file', async () => {
      const { chunks, metadata } = await seedSession('again1', TRANSFER)
      await chunks.forgetChunkUpload('again1', {
        ...metadata,
        fileKey: 'uploads/alice/earlier/again1.bin',
      })
      expect(await chunks.getUploadMetadata('again1')).not.toBeNull()
      await chunks.forgetChunkUpload('again1', metadata)
      expect(await chunks.getUploadMetadata('again1')).toBeNull()
    })
  })

  it('keeps the session of a web client, which asks storage for its parts', async () => {
    const { chunks, metadata } = await seedSession('web1')
    const parts = [{ ETag: '"e1"', PartNumber: 1 }]
    mocks.finalizeUpload.mockRejectedValueOnce(new Error('Quota'))
    await expect(
      chunks.completeChunkUpload(user, 'web1', { parts })
    ).rejects.toThrow('Quota')
    mocks.completeMultipartUpload.mockRejectedValueOnce(
      Object.assign(new Error('No'), { name: 'NoSuchUpload' })
    )
    await expect(
      chunks.completeChunkUpload(user, 'web1', { parts })
    ).rejects.toThrow('No')
    await chunks.forgetChunkUpload('web1', metadata)
    expect(await chunks.getUploadMetadata('web1')).not.toBeNull()
    expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()
  })

  it('serializes expiry cleanup under withUploadLock and spares sessions refreshed or committed in flight (Bug 1A)', async () => {
    const { chunks, metadata } = await seedSession('expiring1', {
      lastActivity: Date.now() - 25 * 60 * 60 * 1000,
    })

    // Hold lock with a completion that commits while an expiry lookup arrives
    let releaseFinalize!: () => void
    const finalizeGate = new Promise<void>((r) => {
      releaseFinalize = r
    })
    let enteredLock!: () => void
    const enteredLockPromise = new Promise<void>((r) => {
      enteredLock = r
    })

    // Make session briefly fresh so precheck succeeds, then age it once lock is held
    await chunks.saveUploadMetadata('expiring1', {
      ...metadata,
      lastActivity: Date.now(),
    })

    mocks.finalizeUpload.mockImplementation(async () => {
      // Simulate clock passing TTL while completion is in flight inside lock
      await chunks.saveUploadMetadata('expiring1', {
        ...metadata,
        lastActivity: 0,
      })
      enteredLock()
      await finalizeGate
      const row = {
        id: 'file-exp-1',
        urlPath: metadata.urlPath,
        name: metadata.filename,
        mimeType: metadata.mimeType,
        size: 100 / 1024 ** 2,
        path: metadata.fileKey,
      }
      mocks.committedFile = row
      return row
    })

    const completePromise = chunks.completeChunkUpload(user, 'expiring1', {
      parts: [{ ETag: '"e1"', PartNumber: 1 }],
    })
    await enteredLockPromise

    // Concurrent expiry check sees `lastActivity === 0` and must wait for lock!
    const expiryLookup = chunks.getUploadMetadata('expiring1')

    // Give microtasks a turn: abort must NOT have fired while completion holds the lock!
    await new Promise((r) => setTimeout(r, 20))
    expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()

    releaseFinalize()
    await completePromise
    expect(await expiryLookup).toBeNull()
    // Because completion committed before the sweep acquired the lock, storage was NEVER aborted!
    expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()
  })

  it('cleans up orphan local part directories when a late part hits 409 already complete (Bug 1C)', async () => {
    const { chunks, metadata } = await seedSession('latepart1')
    mocks.committedFile = { id: 'already-done', path: metadata.fileKey }

    await expect(
      chunks.recordUploadedPart(user, 'latepart1', 2, '"e2"', 50, metadata)
    ).rejects.toMatchObject({ status: 409 })

    expect(mocks.abortMultipartUpload).toHaveBeenCalledWith(
      metadata.fileKey,
      metadata.s3UploadId
    )
  })

  it('aborts initialized multipart upload if saving metadata fails during initializeChunkUpload (Bug 1D)', async () => {
    const chunks = await import('@/lib/uploads/chunks')
    // Block `tmp/uploads` directory creation by placing a regular file at `tmp`
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(tempRoot, 'tmp'), 'blocker')

    const req = new Request('https://flare.test/api/files/chunks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'broken.bin',
        mimeType: 'application/octet-stream',
        size: 1024,
      }),
    })

    await expect(chunks.initializeChunkUpload(req, user)).rejects.toThrow()
    expect(mocks.initializeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(mocks.abortMultipartUpload).toHaveBeenCalledWith(
      'uploads/alice/uuid/broken.bin',
      's3-up-1'
    )
  })

  it('waits on withUploadLock after NoSuchUpload in getChunkUploadStatus while completion is committing (Bug 1E)', async () => {
    const { chunks, metadata } = await seedSession('statusrace1')
    const events: string[] = []
    let releaseCommit!: () => void
    const commitGate = new Promise<void>((resolve) => {
      releaseCommit = resolve
    })
    let completionStarted!: () => void
    const completionHoldingLock = new Promise<void>((resolve) => {
      completionStarted = resolve
    })

    // Hold withUploadLock simulating completeChunkUpload between S3 completeMultipartUpload and DB commit.
    const completionPromise = chunks.withUploadLock('statusrace1', async () => {
      events.push('complete:lock-acquired')
      completionStarted()
      await commitGate
      mocks.committedFile = {
        id: 'file-status-1',
        urlPath: metadata.urlPath,
        name: metadata.filename,
        mimeType: metadata.mimeType,
        size: 100 / 1024 ** 2,
        path: metadata.fileKey,
      }
      events.push('complete:committed')
    })

    await completionHoldingLock

    mocks.listUploadedParts.mockImplementationOnce(async () => {
      events.push('status:no-such-upload')
      const err = new Error('NoSuchUpload')
      err.name = 'NoSuchUpload'
      throw err
    })

    const statusPromise = chunks.getChunkUploadStatus(user, 'statusrace1')
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Release completion commit; getChunkUploadStatus must wait for the lock and observe committedFile.
    releaseCommit()

    const [, status] = await Promise.all([completionPromise, statusPromise])
    expect(status.completed).toBe(true)
    if (status.completed) {
      expect(status.file.id).toBe('file-status-1')
    }
    expect(events).toEqual([
      'complete:lock-acquired',
      'status:no-such-upload',
      'complete:committed',
    ])
  })

  it('blocks a fixed-settings token without profileId from accessing a chunk session with incompatible options (Bug 1F)', async () => {
    const { chunks } = await seedSession('tokenmismatch1')
    const restrictedTokenUser: AuthenticatedUser = {
      ...user,
      credential: 'token',
      apiToken: {
        id: 'tok-private',
        scopes: ['files:upload'],
        profileId: null,
        uploadOptions: { visibility: 'PRIVATE' },
      },
    }

    await expect(
      chunks.requireUploadMetadata(restrictedTokenUser, 'tokenmismatch1')
    ).rejects.toMatchObject({ status: 403 })
  })

  it('returns upload: null whenever streaming-upload hits size limit even if uploadStream resolves cleanly (Bug 1G)', async () => {
    const boundary = 'flare-limit-race'
    const payload = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n` +
        'x'.repeat(16 * 1024) +
        `\r\n--${boundary}--\r\n`
    )
    const storage = {
      uploadStream: async (stream: Readable) => {
        let size = 0
        try {
          for await (const chunk of stream) size += chunk.length
        } catch {
          // Swallow abort and resolve anyway to test defensive guard
        }
        return { size }
      },
    } as unknown as StorageProvider

    const result = await parseSingleFileUpload({
      req: new Request('https://flare.test/api/files', {
        method: 'POST',
        headers: {
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        body: new Uint8Array(payload),
      }),
      storageProvider: storage,
      maxBytes: 1024,
      quotaLimitBytes: Infinity,
      resolveDestination: async ({ filename }) => ({
        filePath: `uploads/alice/k/${filename}`,
        urlPath: `/alice/${filename}`,
        displayName: filename,
        urlSafeName: filename,
      }),
    })

    expect(result.limitHit).toBe('size')
    expect(result.upload).toBeNull()

    // Ensure temp folder doesn't leave stray files around
    await expect(stat(join(tempRoot, 'uploads'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
