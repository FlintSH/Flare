import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { parseSingleFileUpload } from '@/lib/files/streaming-upload'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import type { StorageProvider } from '@/lib/storage'
import type { UploadMetadata } from '@/lib/uploads/chunks'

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
  local: null as StorageProvider | null,
  storageForTarget: vi.fn(),
  s3: { accessKeyId: 'old', secretAccessKey: 'old' },
  finalizeUpload: vi.fn(),
  uploadHead: vi.fn(),
  removeUploadLocation: vi.fn(),
  enqueueUploadProcessing: vi.fn(),
  resolveUploadOptions: vi.fn(),
}))

vi.mock('@/lib/database/locks', () => ({
  lockUploadSession: vi.fn(async () => {}),
}))

vi.mock('@/lib/http/access', () => ({
  requireAccount: async () => user,
}))

vi.mock('@/lib/database/prisma', () => {
  const makeTx = () => ({
    $executeRaw: vi.fn(async () => 1),
    storageDeletion: { findFirst: vi.fn(async () => null) },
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
          s3: mocks.s3,
          maxUploadSize: { value: 100, unit: 'MB' },
          quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
        },
      },
    },
  })
  return { getConfig: cfg, readConfig: cfg }
})

vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () =>
    mocks.local ?? {
      kind: mocks.storageKind,
      target: { provider: mocks.storageKind },
      initializeMultipartUpload: mocks.initializeMultipartUpload,
      completeMultipartUpload: mocks.completeMultipartUpload,
      abortMultipartUpload: mocks.abortMultipartUpload,
      deleteFile: mocks.deleteFile,
      getFileSize: mocks.getFileSize,
      listUploadedParts: mocks.listUploadedParts,
    },
}))

vi.mock('@/lib/storage/target-provider', () => ({
  getStorageProviderForTarget: mocks.storageForTarget,
}))

vi.mock('@/lib/storage/targets', () => ({
  parseStorageTarget: (target: unknown) => target ?? null,
  s3StorageTarget: () => ({ provider: 's3' }),
  sameStorageTarget: (a: { provider?: string }, b: { provider?: string }) =>
    a?.provider === b?.provider,
}))

vi.mock('@/lib/uploads/finalize', () => ({
  enqueueUploadProcessing: mocks.enqueueUploadProcessing,
  finalizeUpload: mocks.finalizeUpload,
  removeUploadLocation: mocks.removeUploadLocation,
  uploadHead: mocks.uploadHead,
  prepareUploadDestination: vi.fn(async (_user, filename: string) => ({
    filePath: `uploads/alice/uuid/${filename}`,
    urlPath: `/alice/${filename}`,
    displayName: filename,
    urlSafeName: filename,
  })),
}))

// Mocks outlive vi.resetModules(), so the options mock below and a freshly
// imported chunks.ts keep sharing one HttpError class.
vi.mock('@/lib/http/errors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/http/errors')>()),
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

const s3Target = {
  provider: 's3',
  bucket: 'files',
  region: 'us-east-1',
  endpoint: '',
  forcePathStyle: false,
} as const

const options = {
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
} satisfies UploadMetadata['options']

const rowOf = (id: string, metadata: UploadMetadata) => ({
  id,
  urlPath: metadata.urlPath,
  name: metadata.filename,
  mimeType: metadata.mimeType,
  size: 100 / 1024 ** 2,
  path: metadata.fileKey,
})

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
    mocks.local = null
    mocks.s3 = { accessKeyId: 'old', secretAccessKey: 'old' }
    mocks.storageForTarget.mockResolvedValue({
      abortMultipartUpload: mocks.abortMultipartUpload,
      deleteFile: mocks.deleteFile,
    })
    mocks.abortMultipartUpload.mockResolvedValue(undefined)
    mocks.finalizeUpload.mockReset()
    mocks.uploadHead.mockResolvedValue(Buffer.alloc(0))
    mocks.removeUploadLocation.mockReset().mockResolvedValue(undefined)
    mocks.completeMultipartUpload.mockResolvedValue(undefined)
    mocks.deleteFile.mockResolvedValue(undefined)
    mocks.getFileSize.mockResolvedValue(100)
    mocks.listUploadedParts.mockResolvedValue([])
    mocks.initializeMultipartUpload.mockResolvedValue('s3-up-1')
    mocks.resolveUploadOptions.mockResolvedValue(options)
  })

  afterEach(async () => {
    process.chdir(prevCwd)
    await rm(tempRoot, { recursive: true, force: true })
  })

  async function seedSession(
    uploadId: string,
    overrides: Partial<UploadMetadata> = {}
  ) {
    const chunks = await import('@/lib/uploads/chunks')
    const metadata: UploadMetadata = {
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
      options,
      storageTarget: { provider: 'local' },
      ...overrides,
    }
    await chunks.saveUploadMetadata(uploadId, metadata)
    return { chunks, metadata }
  }

  it('never deletes an in-flight completion object when a concurrent completion times out waiting on the lock', async () => {
    const { chunks, metadata } = await seedSession('race1')

    const { promise: finalizeGate, resolve: releaseFinalize } =
      Promise.withResolvers<void>()
    const { promise: enteredFinalizePromise, resolve: enteredFinalize } =
      Promise.withResolvers<void>()

    mocks.finalizeUpload.mockImplementation(async () => {
      enteredFinalize()
      await finalizeGate
      const row = rowOf('file-race-1', metadata)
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

    expect(mocks.deleteFile).not.toHaveBeenCalled()

    releaseFinalize()
    const completed = await req1
    expect(completed.id).toBe('file-race-1')
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  const complete = { parts: [{ ETag: '"e1"', PartNumber: 1 }] }
  const publishes = (metadata: UploadMetadata) => async () => {
    mocks.committedFile = rowOf('file-1', metadata)
    return mocks.committedFile
  }

  it('joins the parts outside the transaction, once for repeated requests', async () => {
    const { chunks, metadata } = await seedSession('longcopy1')
    let finishCopy!: () => void
    const copy = new Promise<void>((resolve) => {
      finishCopy = resolve
    })
    mocks.completeMultipartUpload.mockReturnValue(copy)
    mocks.finalizeUpload.mockImplementation(publishes(metadata))

    const first = chunks.completeChunkUpload(user, 'longcopy1', complete)
    const repeated = chunks.completeChunkUpload(user, 'longcopy1', complete)
    await vi.waitFor(() =>
      expect(mocks.completeMultipartUpload).toHaveBeenCalled()
    )
    // Waits for the lock, which the running copy doesn't hold.
    await chunks.touchUploadSession(user, 'longcopy1')
    finishCopy()

    expect((await first).id).toBe('file-1')
    expect((await repeated).id).toBe('file-1')
    expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(mocks.finalizeUpload).toHaveBeenCalledTimes(1)
  })

  describe('the location of a photo or video', () => {
    const id = 'located1'
    const video = async () => {
      mocks.uploadHead.mockResolvedValue(Buffer.from('\0\0\0\x18ftypisom'))
      mocks.storageKind = 's3'
      const seeded = await seedSession(id, { storageTarget: s3Target })
      mocks.finalizeUpload.mockImplementation(publishes(seeded.metadata))
      return seeded
    }

    it('goes after the join and before the transaction that publishes', async () => {
      const { chunks } = await video()
      mocks.removeUploadLocation.mockImplementation(async () => {
        expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
        expect(mocks.finalizeUpload).not.toHaveBeenCalled()
        // Waits for the lock, which the removal doesn't hold.
        await chunks.touchUploadSession(user, id)
      })
      const file = await chunks.completeChunkUpload(user, id, complete)
      expect(file.id).toBe('file-1')
      expect(mocks.removeUploadLocation).toHaveBeenCalledTimes(1)
      expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
      expect(mocks.finalizeUpload.mock.calls[0][0].locationRemoved).toBe(true)
    })

    it('keeps the file unpublished for a retry when storage fails', async () => {
      const { chunks } = await video()
      mocks.removeUploadLocation.mockRejectedValueOnce(new Error('no answer'))
      await expect(
        chunks.completeChunkUpload(user, id, complete)
      ).rejects.toThrow('no answer')
      expect(mocks.finalizeUpload).not.toHaveBeenCalled()
      expect(mocks.deleteFile).not.toHaveBeenCalled()
      const file = await chunks.completeChunkUpload(user, id, complete)
      expect(file.id).toBe('file-1')
      expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
    })

    it('deletes a file it refuses', async () => {
      const { HttpError } = await import('@/lib/http/errors')
      const { chunks, metadata } = await video()
      mocks.removeUploadLocation.mockRejectedValueOnce(
        new HttpError(400, 'Too much')
      )
      await expect(
        chunks.completeChunkUpload(user, id, complete)
      ).rejects.toThrow('Too much')
      expect(mocks.finalizeUpload).not.toHaveBeenCalled()
      expect(mocks.deleteFile).toHaveBeenCalledWith(metadata.fileKey)
    })
  })

  it('reports a finished upload when the bucket forgot its parts before they are published', async () => {
    mocks.storageKind = 's3'
    const { chunks, metadata } = await seedSession('joined1', {
      storageTarget: s3Target,
    })
    let joined!: () => void
    mocks.completeMultipartUpload.mockReturnValue(
      new Promise<void>((resolve) => {
        joined = resolve
      })
    )
    mocks.finalizeUpload.mockImplementation(publishes(metadata))
    mocks.listUploadedParts.mockRejectedValue(
      Object.assign(new Error('gone'), { name: 'NoSuchUpload' })
    )

    const completion = chunks.completeChunkUpload(user, 'joined1', complete)
    await vi.waitFor(() =>
      expect(mocks.completeMultipartUpload).toHaveBeenCalled()
    )
    const status = chunks.getChunkUploadStatus(user, 'joined1')
    await vi.waitFor(() =>
      expect(mocks.listUploadedParts).toHaveBeenCalledTimes(2)
    )
    joined()

    await completion
    expect((await status).completed).toBe(true)
  })

  it.each(['local', 's3'] as const)(
    'reports a file committed while listing %s parts with its final part hashes',
    async (kind) => {
      mocks.storageKind = kind
      const { chunks, metadata } = await seedSession('inspectrace', {
        storageTarget: kind === 's3' ? s3Target : { provider: 'local' },
      })
      const hash = 'a'.repeat(64)
      mocks.listUploadedParts.mockImplementationOnce(async () => {
        // The last part and the file land after the initial status lookup.
        await chunks.recordUploadedPart(
          user,
          'inspectrace',
          1,
          '"final"',
          100,
          metadata,
          hash
        )
        mocks.committedFile = rowOf('file-final', metadata)
        if (kind === 's3')
          throw Object.assign(new Error('Joined'), { name: 'NoSuchUpload' })
        return []
      })

      const status = await chunks.getChunkUploadStatus(user, 'inspectrace')
      expect(status).toMatchObject({
        completed: true,
        file: { id: 'file-final' },
        parts: [{ PartNumber: 1, ETag: '"final"', size: 100, sha256: hash }],
      })
    }
  )

  it('prefers the committed file when a part listing arrives late with earlier bytes', async () => {
    const { chunks, metadata } = await seedSession('listedlate')
    const part = {
      PartNumber: 1,
      ETag: '"final"',
      size: 100,
      sha256: 'a'.repeat(64),
    }
    mocks.listUploadedParts.mockImplementationOnce(async () => {
      await chunks.recordUploadedPart(
        user,
        'listedlate',
        1,
        part.ETag,
        part.size,
        metadata,
        part.sha256
      )
      // The listing started before commit and returns before the publisher
      // can record the file ID in the session.
      mocks.committedFile = rowOf('published', metadata)
      return [{ PartNumber: 1, ETag: '"prior"', size: 50 }]
    })
    expect(await chunks.getChunkUploadStatus(user, 'listedlate')).toMatchObject(
      {
        completed: true,
        file: { id: 'published' },
        parts: [part],
      }
    )
  })

  it('never lets a bucket join a list that leaves a part out, since the rest would be gone', async () => {
    mocks.storageKind = 's3'
    const { chunks, metadata } = await seedSession('missing1', {
      storageTarget: s3Target,
    })
    const half = (PartNumber: number) => ({ PartNumber, ETag: 'e', size: 50 })
    mocks.listUploadedParts.mockResolvedValue([half(1)])
    mocks.getFileSize.mockRejectedValueOnce(new Error('NotFound'))

    await expect(
      chunks.completeChunkUpload(user, 'missing1', complete)
    ).rejects.toMatchObject({ status: 400 })
    expect(mocks.completeMultipartUpload).not.toHaveBeenCalled()
    expect(mocks.deleteFile).not.toHaveBeenCalled()

    mocks.listUploadedParts.mockResolvedValue([half(1), half(2)])
    mocks.finalizeUpload.mockImplementation(publishes(metadata))
    const parts = [1, 2].map((PartNumber) => ({ PartNumber, ETag: 'e' }))
    const file = await chunks.completeChunkUpload(user, 'missing1', { parts })
    expect(file.id).toBe('file-1')
  })

  it('keeps the parts for a retry when storage cannot check the completion list', async () => {
    mocks.storageKind = 's3'
    const { chunks, metadata } = await seedSession('listoutage', {
      storageTarget: s3Target,
    })
    const outage = new Error('ListParts timed out')
    mocks.listUploadedParts.mockRejectedValueOnce(outage)
    mocks.getFileSize.mockImplementation(async () => {
      if (mocks.completeMultipartUpload.mock.calls.length) return 50
      throw new Error('NotFound')
    })

    // Completing with only part 1 would consume both parts on S3.
    await expect(
      chunks.completeChunkUpload(user, 'listoutage', complete)
    ).rejects.toBe(outage)
    expect(mocks.completeMultipartUpload).not.toHaveBeenCalled()
    expect(mocks.deleteFile).not.toHaveBeenCalled()
    expect(mocks.finalizeUpload).not.toHaveBeenCalled()

    const parts = [2, 1].map((PartNumber) => ({
      PartNumber,
      ETag: `"e${PartNumber}"`,
    }))
    mocks.listUploadedParts.mockResolvedValue(
      parts.map((part) => ({ ...part, size: 50 }))
    )
    mocks.getFileSize.mockResolvedValue(100)
    mocks.finalizeUpload.mockImplementation(publishes(metadata))
    const file = await chunks.completeChunkUpload(user, 'listoutage', { parts })
    expect(file.id).toBe('file-1')
    expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
  })

  it('refuses duplicate part numbers before joining or publishing anything', async () => {
    const { chunks } = await seedSession('duplicate')
    const parts = [
      { PartNumber: 1, ETag: '"old"' },
      { PartNumber: 1, ETag: '"new"' },
    ]
    await expect(
      chunks.completeChunkUpload(user, 'duplicate', { parts })
    ).rejects.toMatchObject({ status: 400, message: 'Duplicate upload part.' })
    expect(mocks.completeMultipartUpload).not.toHaveBeenCalled()
    expect(mocks.finalizeUpload).not.toHaveBeenCalled()
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  it('deletes a refused file while it holds the lock', async () => {
    const { chunks, metadata } = await seedSession('refused1')
    const { HttpError } = await import('@/lib/http/errors')
    let lockHeldDuringDelete = false
    mocks.deleteFile.mockImplementation(async () => {
      lockHeldDuringDelete = mocks.lockHeld
    })
    mocks.finalizeUpload.mockRejectedValueOnce(
      new HttpError(413, 'Quota exceeded')
    )

    await expect(
      chunks.completeChunkUpload(user, 'refused1', complete)
    ).rejects.toThrow('Quota exceeded')
    expect(mocks.deleteFile).toHaveBeenCalledWith(metadata.fileKey)
    expect(lockHeldDuringDelete).toBe(true)
    await expect(
      chunks.getChunkUploadStatus(user, 'refused1')
    ).rejects.toMatchObject({ status: 404 })
  })

  it('keeps a joined file when publishing it fails, and publishes it on the next try', async () => {
    const { chunks, metadata } = await seedSession('commitfail1')
    mocks.finalizeUpload.mockRejectedValueOnce(new Error('Connection lost'))
    await expect(
      chunks.completeChunkUpload(user, 'commitfail1', complete)
    ).rejects.toThrow('Connection lost')

    mocks.finalizeUpload.mockImplementationOnce(async () => {
      mocks.commitFailNext = new Error('Serialization failure on commit')
    })

    await expect(
      chunks.completeChunkUpload(user, 'commitfail1', complete)
    ).rejects.toThrow('Serialization failure on commit')
    expect(mocks.deleteFile).not.toHaveBeenCalled()

    // The parts are gone by now, so joining them again fails.
    mocks.completeMultipartUpload.mockRejectedValue(new Error('ENOENT'))
    mocks.finalizeUpload.mockImplementation(publishes(metadata))
    const file = await chunks.completeChunkUpload(user, 'commitfail1', complete)
    expect(file.id).toBe('file-1')
    expect(mocks.deleteFile).not.toHaveBeenCalled()
  })

  it('publishes nothing when the upload is cancelled while its parts are joined', async () => {
    const { chunks, metadata } = await seedSession('cancelled1')
    mocks.completeMultipartUpload.mockImplementation(() =>
      chunks.abandonChunkUpload(user, 'cancelled1')
    )

    await expect(
      chunks.completeChunkUpload(user, 'cancelled1', complete)
    ).rejects.toMatchObject({ status: 404 })
    expect(mocks.finalizeUpload).not.toHaveBeenCalled()
    expect(mocks.deleteFile).toHaveBeenLastCalledWith(metadata.fileKey)
  })

  it('refuses a file whose storage was switched while its parts were joined', async () => {
    const { chunks, metadata } = await seedSession('switching1')
    mocks.completeMultipartUpload.mockImplementation(async () => {
      mocks.storageKind = 's3'
    })
    mocks.finalizeUpload.mockImplementation(async (input) => {
      await input.authorize(input.transaction)
      return publishes(metadata)()
    })

    await expect(
      chunks.completeChunkUpload(user, 'switching1', complete)
    ).rejects.toMatchObject({ status: 409 })
    expect(mocks.committedFile).toBeNull()
    expect(mocks.deleteFile).toHaveBeenCalledWith(metadata.fileKey)
  })

  it('keeps an upload usable after the S3 keys change', async () => {
    mocks.storageKind = 's3'
    const chunks = await import('@/lib/uploads/chunks')
    const { uploadId } = await chunks.initializeChunkUpload(
      new Request('https://flare.test/api/files/chunks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'rotated.bin',
          mimeType: 'application/octet-stream',
          size: 100,
        }),
      }),
      user
    )
    mocks.s3 = { accessKeyId: 'new', secretAccessKey: 'new' }

    expect((await chunks.getChunkUploadStatus(user, uploadId)).completed).toBe(
      false
    )
  })

  it('frees the parts of an expired upload where it started, after storage changed', async () => {
    const { chunks, metadata } = await seedSession('switched1', {
      lastActivity: 0,
    })
    mocks.storageKind = 's3'

    expect(await chunks.getUploadMetadata('switched1')).toBeNull()
    await chunks.sweepExpiredSessions()
    expect(mocks.storageForTarget).toHaveBeenCalledWith({ provider: 'local' })
    expect(mocks.abortMultipartUpload).toHaveBeenCalledWith(
      metadata.fileKey,
      metadata.s3UploadId
    )
  })

  it('retries a failed abort on the next sweep without reviving a cancelled upload', async () => {
    const { chunks, metadata } = await seedSession('retryabort')
    mocks.abortMultipartUpload.mockRejectedValueOnce(new Error('Disk busy'))
    mocks.deleteFile.mockRejectedValue(
      Object.assign(new Error('No joined file'), { code: 'ENOENT' })
    )
    await chunks.abandonChunkUpload(user, 'retryabort')
    await expect(
      chunks.getChunkUploadStatus(user, 'retryabort')
    ).rejects.toMatchObject({ status: 404 })
    expect(mocks.abortMultipartUpload).toHaveBeenCalledTimes(1)

    expect(await chunks.sweepExpiredSessions()).toEqual({
      removed: ['retryabort'],
      failed: 0,
    })
    expect(mocks.abortMultipartUpload).toHaveBeenCalledTimes(2)
    expect(mocks.abortMultipartUpload).toHaveBeenLastCalledWith(
      metadata.fileKey,
      metadata.s3UploadId
    )
    expect(await chunks.sweepExpiredSessions()).toEqual({
      removed: [],
      failed: 0,
    })
    expect(mocks.abortMultipartUpload).toHaveBeenCalledTimes(2)
  })

  it('retries deletion of an expired joined object even when S3 has forgotten its parts', async () => {
    const { chunks, metadata } = await seedSession('retrydelete', {
      lastActivity: 0,
      storageTarget: s3Target,
    })
    mocks.deleteFile.mockRejectedValueOnce(new Error('Bucket unavailable'))
    mocks.abortMultipartUpload.mockRejectedValue(
      Object.assign(new Error('Already joined'), { name: 'NoSuchUpload' })
    )

    expect(await chunks.sweepExpiredSessions()).toEqual({
      removed: [],
      failed: 1,
    })
    expect(await chunks.sweepExpiredSessions()).toEqual({
      removed: ['retrydelete'],
      failed: 0,
    })
    expect(mocks.deleteFile).toHaveBeenCalledTimes(2)
    expect(mocks.deleteFile).toHaveBeenLastCalledWith(metadata.fileKey)
    expect(await chunks.sweepExpiredSessions()).toEqual({
      removed: [],
      failed: 0,
    })
    expect(mocks.deleteFile).toHaveBeenCalledTimes(2)
  })

  it('sweeps expired sessions under their lock, so a completion in flight keeps its file', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { chunks, metadata } = await seedSession('expiring1')
    const worker = chunks.startUploadCleanupWorker()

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
      mocks.committedFile = rowOf('file-exp-1', metadata)
      return mocks.committedFile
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
    worker.wake()
    await vi.waitFor(() =>
      expect(mocks.abortMultipartUpload).toHaveBeenCalledWith(
        metadata.fileKey,
        'mp-abandoned1'
      )
    )
    worker.stop()
  })

  it('keeps all parts while a session file is damaged, since nobody knows which are its own', async () => {
    const { chunks } = await seedSession('intact1')
    const folder = join(tempRoot, 'uploads/.parts/local-unknown')
    await mkdir(folder, { recursive: true })
    await utimes(folder, 1, 1)
    const damaged = join(tempRoot, 'tmp/uploads/meta-damaged1')
    await writeFile(damaged, '{}')
    await expect(chunks.sweepAbandonedParts()).rejects.toThrow('damaged')
    await expect(stat(folder)).resolves.toBeTruthy()

    await rm(damaged)
    await chunks.sweepAbandonedParts()
    await expect(stat(folder)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  async function localPartFixture() {
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    const provider = new LocalStorageProvider()
    mocks.local = provider
    const id = 'replaced'
    const fileKey = 'uploads/alice/uuid/replaced.bin'
    const s3UploadId = await provider.initializeMultipartUpload(
      fileKey,
      'application/octet-stream'
    )
    const { chunks, metadata } = await seedSession(id, {
      fileKey,
      s3UploadId,
      partSize: 100,
    })
    const { PUT } =
      await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    const put = (body: string, length = body.length) =>
      PUT(
        new Request(`https://flare.test/api/files/chunks/${id}/part/1`, {
          method: 'PUT',
          body,
          headers: { 'Content-Length': String(length) },
        }),
        { params: Promise.resolve({ uploadId: id, partNumber: '1' }) }
      )
    const hash = (bytes: string) =>
      createHash('sha256').update(bytes).digest('hex')
    const old = 'a'.repeat(100)
    const next = 'b'.repeat(100)
    const part = { PartNumber: 1, ETag: `"${s3UploadId}-1-100"`, size: 100 }
    const status = async () =>
      (await chunks.getChunkUploadStatus(user, id)).parts
    const stored = () =>
      readFile(join('uploads/.parts', s3UploadId, 'part-1'), 'utf8')
    const recordOld = () =>
      chunks.recordUploadedPart(
        user,
        id,
        1,
        part.ETag,
        part.size,
        metadata,
        hash(old)
      )
    return {
      put,
      status,
      old,
      next,
      part,
      provider,
      hash,
      stored,
      recordOld,
      id,
      chunks,
      metadata,
    }
  }

  async function interruptedLocalUpload() {
    const fixture = await localPartFixture()
    const { put, old, part, id, chunks, metadata } = fixture
    const finish = () =>
      chunks.completeChunkUpload(user, id, {
        parts: [{ PartNumber: 1, ETag: part.ETag }],
      })
    expect((await put(old)).status).toBe(200)
    mocks.finalizeUpload.mockRejectedValueOnce(new Error('Database offline'))
    await expect(finish()).rejects.toThrow('Database offline')
    expect(await readFile(metadata.fileKey, 'utf8')).toBe(old)
    expect(mocks.committedFile).toBeNull()
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    return { ...fixture, finish }
  }

  it('reports the verified local parts while a joined file awaits publication', async () => {
    const { status, part, hash, old, finish } = await interruptedLocalUpload()
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    expect((await finish()).id).toBe('file-1')
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
  })

  it('keeps a successful join when storage briefly cannot confirm its size', async () => {
    const { chunks, metadata, id, provider, old, put, status, part, hash } =
      await localPartFixture()
    const body = { parts: [{ PartNumber: 1, ETag: part.ETag }] }
    expect((await put(old)).status).toBe(200)
    const join = vi.spyOn(provider, 'completeMultipartUpload')
    vi.spyOn(provider, 'getFileSize').mockRejectedValueOnce(
      new Error('Volume offline')
    )
    await expect(chunks.completeChunkUpload(user, id, body)).rejects.toThrow(
      'Volume offline'
    )
    expect(mocks.finalizeUpload).not.toHaveBeenCalled()
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    expect((await chunks.completeChunkUpload(user, id, body)).id).toBe('file-1')
    expect(join).toHaveBeenCalledTimes(1)
    expect(await readFile(metadata.fileKey, 'utf8')).toBe(old)
  })

  it.each(['status', 'replacement'])(
    'protects a local join on the next %s if PostgreSQL was down before the publication lock',
    async (action) => {
      const {
        chunks,
        metadata,
        id,
        provider,
        old,
        put,
        next,
        status,
        part,
        hash,
      } = await localPartFixture()
      const body = { parts: [{ PartNumber: 1, ETag: part.ETag }] }
      expect((await put(old)).status).toBe(200)
      const assemble = provider.completeMultipartUpload.bind(provider)
      vi.spyOn(provider, 'completeMultipartUpload').mockImplementationOnce(
        async (...args) => {
          await assemble(...args)
          mocks.lockFailNext = new Error('No database connection')
        }
      )
      await expect(chunks.completeChunkUpload(user, id, body)).rejects.toThrow(
        'No database connection'
      )
      expect(mocks.finalizeUpload).not.toHaveBeenCalled()
      if (action === 'replacement') expect((await put(next)).status).toBe(409)
      expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
      mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
      expect((await chunks.completeChunkUpload(user, id, body)).id).toBe(
        'file-1'
      )
      expect(await readFile(metadata.fileKey, 'utf8')).toBe(old)
      expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    }
  )

  it('never pairs a joined local file with a replacement sent after a database outage', async () => {
    const { put, status, next, part, old, hash, finish, metadata } =
      await interruptedLocalUpload()
    const replacement = await put(next)
    expect((await finish()).id).toBe('file-1')
    expect(await readFile(metadata.fileKey, 'utf8')).toBe(old)
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    expect(replacement.status).toBe(409)
    expect(mocks.enqueueUploadProcessing).toHaveBeenCalledTimes(1)
  })

  it('refuses a part record that arrives after the file was joined but before publication', async () => {
    const { id, chunks, metadata, hash, next, part, status, old } =
      await interruptedLocalUpload()
    await expect(
      chunks.recordUploadedPart(
        user,
        id,
        1,
        part.ETag,
        part.size,
        metadata,
        hash(next)
      )
    ).rejects.toMatchObject({ status: 409 })
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    expect(await readFile(metadata.fileKey, 'utf8')).toBe(old)
  })

  it.each(['dedicated', 'compatibility'])(
    'refuses a %s part URL for an upload already joined by storage',
    async (route) => {
      const { id } = await interruptedLocalUpload()
      const base = 'https://flare.test/api/files/chunks'
      const { GET } =
        route === 'dedicated'
          ? await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
          : await import('@/app/api/files/chunks/route')
      const path =
        route === 'dedicated'
          ? base + '/' + id + '/part/1'
          : base + '?uploadId=' + id + '&partNumber=1'
      const reply = await GET(new Request(path), {
        params: Promise.resolve({ uploadId: id, partNumber: '1' }),
      })
      expect(reply.status).toBe(409)
      expect((await reply.json()).error).toMatch(/joined|assembled/i)
    }
  )

  it('keeps the assembled bytes when publication returns a temporary 503', async () => {
    const { chunks, metadata } = await seedSession('retry503')
    const { HttpError } = await import('@/lib/http/errors')
    mocks.finalizeUpload.mockRejectedValueOnce(
      new HttpError(503, 'Unavailable')
    )
    await expect(
      chunks.completeChunkUpload(user, 'retry503', complete)
    ).rejects.toMatchObject({ status: 503 })
    expect(mocks.deleteFile).not.toHaveBeenCalled()
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    expect(
      (await chunks.completeChunkUpload(user, 'retry503', complete)).id
    ).toBe('file-1')
    expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
  })

  it('resumes a joined S3 upload after the database commit fails and S3 forgets the parts', async () => {
    mocks.storageKind = 's3'
    const digest = 'a'.repeat(64)
    const { chunks, metadata } = await seedSession('joinedretry', {
      storageTarget: s3Target,
      parts: { 1: { etag: '"e1"', size: 100, sha256: digest } },
    })
    const part = { PartNumber: 1, ETag: '"e1"', size: 100 }
    mocks.listUploadedParts
      .mockResolvedValueOnce([part])
      .mockRejectedValue(
        Object.assign(new Error('Gone'), { name: 'NoSuchUpload' })
      )
    mocks.finalizeUpload.mockImplementationOnce(async () => {
      mocks.commitFailNext = new Error('Commit failed')
    })
    const finish = () =>
      chunks.completeChunkUpload(user, 'joinedretry', complete)
    await expect(finish()).rejects.toThrow('Commit failed')
    expect(
      await chunks.getChunkUploadStatus(user, 'joinedretry')
    ).toMatchObject({
      completed: false,
      parts: [{ ...part, sha256: digest }],
    })
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    expect((await finish()).id).toBe('file-1')
    expect(mocks.completeMultipartUpload).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueUploadProcessing).toHaveBeenCalledTimes(1)
  })

  it('omits a proxy hash when a direct S3 part replaced it before completion', async () => {
    mocks.storageKind = 's3'
    const { chunks, metadata } = await seedSession('directreplace', {
      storageTarget: s3Target,
      parts: { 1: { etag: '"proxy"', size: 100, sha256: 'a'.repeat(64) } },
    })
    mocks.listUploadedParts.mockResolvedValue([
      { PartNumber: 1, ETag: '"e1"', size: 100 },
    ])
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    await chunks.completeChunkUpload(user, 'directreplace', complete)
    expect(
      await chunks.getChunkUploadStatus(user, 'directreplace')
    ).toMatchObject({
      completed: true,
      parts: [],
    })
  })

  it('never pairs a replacement part with the old hash when saving its record fails', async () => {
    const { put, status, old, next, part, provider, hash, stored } =
      await localPartFixture()
    expect((await put(old)).status).toBe(200)
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    // An interrupted replacement never gets installed. The previous bytes
    // are still there and can still be verified.
    expect((await put(next.slice(0, 50), 100)).status).toBe(500)
    expect(await status()).toEqual([{ ...part, sha256: hash(old) }])

    const save = provider.uploadPartStream.bind(provider)
    vi.spyOn(provider, 'uploadPartStream').mockImplementationOnce(
      async (...args) => {
        const saved = await save(...args)
        mocks.lockFailNext = new Error(
          'Database dropped after storage accepted the replacement'
        )
        return saved
      }
    )
    expect((await put(next)).status).toBe(500)
    expect(await stored()).toBe(next)
    expect(await status()).toEqual([part])

    expect((await put(next)).status).toBe(200)
    expect(await status()).toEqual([{ ...part, sha256: hash(next) }])
  })

  it('never trusts the first hash when two first writes race and the second cannot record its bytes', async () => {
    const { put, status, old, next, part, provider, hash, stored, recordOld } =
      await localPartFixture()
    const ready = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const save = provider.uploadPartStream.bind(provider)
    vi.spyOn(provider, 'uploadPartStream').mockImplementationOnce(
      async (...args) => {
        // Both requests have seen an empty session. Only one can record its bytes.
        ready.resolve()
        await release.promise
        const saved = await save(...args)
        mocks.lockFailNext = new Error(
          'Database dropped after a competing first write'
        )
        return saved
      }
    )
    const delayed = put(next)
    await ready.promise
    try {
      expect((await put(old)).status).toBe(200)
      expect(await status()).toEqual([{ ...part, sha256: hash(old) }])
    } finally {
      release.resolve()
    }
    expect((await delayed).status).toBe(500)
    expect(await stored()).toBe(next)
    expect(await status()).toEqual([part])
    vi.spyOn(provider, 'listUploadedParts').mockRejectedValueOnce(
      new Error('Disk unavailable')
    )
    expect(await status()).toEqual([part])
    // A delayed record from the first writer cannot put the old hash back.
    await recordOld()
    expect(await status()).toEqual([part])
    expect((await put(next)).status).toBe(200)
    expect(await status()).toEqual([{ ...part, sha256: hash(next) }])
    await recordOld()
    expect(await status()).toEqual([{ ...part, sha256: hash(next) }])
  })

  it('withholds the hash when concurrent local writes disagree on the same part', async () => {
    const id = 'concurrentpart'
    const { chunks, metadata } = await seedSession(id)
    const part = { PartNumber: 1, ETag: '"same-size"', size: 100 }
    mocks.listUploadedParts.mockResolvedValue([part])
    // Both started from the same empty record. Disk writes can finish in
    // a different order than their database locks.
    for (const hash of ['a', 'b'])
      await chunks.recordUploadedPart(
        user,
        id,
        1,
        part.ETag,
        part.size,
        metadata,
        hash.repeat(64)
      )
    expect((await chunks.getChunkUploadStatus(user, id)).parts).toEqual([part])
  })

  it('cleans up orphan local part directories when a late part hits 409 already complete', async () => {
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

  it('aborts initialized multipart upload if saving metadata fails during initializeChunkUpload', async () => {
    const chunks = await import('@/lib/uploads/chunks')
    // Block `tmp/uploads` directory creation by placing a regular file at `tmp`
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

  it('waits on withUploadLock after NoSuchUpload in getChunkUploadStatus while completion is committing', async () => {
    const { chunks, metadata } = await seedSession('statusrace1')
    const events: string[] = []
    const { promise: commitGate, resolve: releaseCommit } =
      Promise.withResolvers<void>()
    const { promise: completionHoldingLock, resolve: completionStarted } =
      Promise.withResolvers<void>()

    // Hold withUploadLock simulating completeChunkUpload between S3 completeMultipartUpload and DB commit.
    const completionPromise = chunks.withUploadLock('statusrace1', async () => {
      events.push('complete:lock-acquired')
      completionStarted()
      await commitGate
      mocks.committedFile = rowOf('file-status-1', metadata)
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

  it('blocks a fixed-settings token without profileId from accessing a chunk session with incompatible options', async () => {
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

  it('returns upload: null whenever streaming-upload hits size limit even if uploadStream resolves cleanly', async () => {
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
      removeLocation: async () => true,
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

  it('clears unverified part hashes when recovering a local upload whose part changed during assembly', async () => {
    const { chunks, metadata } = await seedSession('recoverhash1', {
      assembly: 'joining',
      parts: {
        '1': {
          etag: '"local-1-100"',
          size: 100,
          sha256: 'b'.repeat(64),
        },
        '2': {
          etag: '"local-2-100"',
          size: 100,
          sha256: 'c'.repeat(64),
        },
      },
      localPartVersions: { '1': 2, '2': 1 },
      joiningPartVersions: { '1': 1, '2': 1 },
      joiningParts: {
        '1': {
          etag: '"local-1-100"',
          size: 100,
          sha256: 'a'.repeat(64),
        },
        '2': {
          etag: '"local-2-100"',
          size: 100,
          sha256: 'c'.repeat(64),
        },
      },
    })
    const targetPath = join(tempRoot, metadata.fileKey)
    await mkdir(join(targetPath, '..'), { recursive: true })
    await writeFile(targetPath, Buffer.alloc(100, 1))

    const recovered = await chunks.getUploadMetadata('recoverhash1')
    expect(recovered?.assembly).toBe('joined')
    expect(recovered?.parts).toEqual({
      '2': { etag: '"local-2-100"', size: 100, sha256: 'c'.repeat(64) },
    })
  })

  it('never trusts a replacement hash when a second completion races an interrupted local join', async () => {
    const { chunks, metadata, id, provider, old, next, put, status, part } =
      await localPartFixture()
    const body = { parts: [{ PartNumber: 1, ETag: part.ETag }] }
    expect((await put(old)).status).toBe(200)

    // Simulate a first process that entered joining with `old`, copied `old`
    // bytes, then saw a same-size replacement `next` land before placing the
    // joined object (and before `recordAssembly` could run).
    const assemble = provider.completeMultipartUpload.bind(provider)
    vi.spyOn(provider, 'completeMultipartUpload').mockImplementationOnce(
      async (...args) => {
        await assemble(...args)
        mocks.lockFailNext = new Error('Process stopped before recordAssembly')
      }
    )
    // Start a second completion while assembly is still `joining` and part 1
    // has already been replaced with `next`; the existing pre-join snapshot
    // must not be overwritten with `next`.
    await chunks.saveUploadMetadata(id, {
      ...(await chunks.getUploadMetadata(id))!,
      assembly: 'joining',
      joiningPartVersions: { '1': 1 },
      joiningParts: {
        '1': {
          etag: part.ETag,
          size: part.size,
          sha256: 'a'.repeat(64),
        },
      },
    })
    expect((await put(next)).status).toBe(200)
    await expect(chunks.completeChunkUpload(user, id, body)).rejects.toThrow(
      'Process stopped before recordAssembly'
    )

    // Recovery must omit the ambiguous replacement digest rather than pairing
    // `next`'s hash with whichever copy won the rename.
    expect(await status()).toEqual([])
    mocks.finalizeUpload.mockImplementationOnce(publishes(metadata))
    expect((await chunks.completeChunkUpload(user, id, body)).id).toBe('file-1')
    expect(await status()).toEqual([])
  })
})
