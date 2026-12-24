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
    vi.useRealTimers()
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

    // Simulate Request 2 timing out waiting on `withUploadLock` while Request 1 is between assembly and DB commit
    mocks.lockFailNext = new Error('Transaction maxWait timeout')
    await expect(
      chunks.completeChunkUpload(user, 'race1', {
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

  it('sweeps expired sessions under their lock, so a completion in flight keeps its file (Bug 1A)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { chunks, metadata } = await seedSession('expiring1')

    let releaseFinalize!: () => void
    const finalizeGate = new Promise<void>((r) => {
      releaseFinalize = r
    })
    let enteredLock!: () => void
    const enteredLockPromise = new Promise<void>((r) => {
      enteredLock = r
    })
    mocks.finalizeUpload.mockImplementation(async () => {
      // The session expires while its completion is in flight.
      await chunks.saveUploadMetadata('expiring1', {
        ...metadata,
        lastActivity: 0,
      })
      enteredLock()
      await finalizeGate
      mocks.committedFile = { id: 'file-exp-1', path: metadata.fileKey }
      return {
        id: 'file-exp-1',
        urlPath: metadata.urlPath,
        name: metadata.filename,
        mimeType: metadata.mimeType,
        size: 100 / 1024 ** 2,
        path: metadata.fileKey,
      }
    })
    const completing = chunks.completeChunkUpload(user, 'expiring1', {
      parts: [{ ETag: '"e1"', PartNumber: 1 }],
    })
    await enteredLockPromise

    vi.advanceTimersByTime(60 * 60 * 1000)
    // The sweep reaches the session, and must wait for the completion.
    await new Promise((r) => setTimeout(r, 20))
    expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()

    releaseFinalize()
    await completing
    await vi.waitFor(() =>
      expect(
        stat(join(process.cwd(), 'tmp', 'uploads', 'meta-expiring1'))
      ).rejects.toThrow()
    )
    expect(mocks.abortMultipartUpload).not.toHaveBeenCalled()

    // The parts of one that never became a file are freed.
    mocks.committedFile = null
    await chunks.saveUploadMetadata('abandoned1', {
      ...metadata,
      s3UploadId: 'mp-abandoned1',
      lastActivity: 0,
    })
    vi.advanceTimersByTime(60 * 60 * 1000)
    await vi.waitFor(() =>
      expect(mocks.abortMultipartUpload).toHaveBeenCalledWith(
        metadata.fileKey,
        'mp-abandoned1'
      )
    )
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
