import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { validateFileType } from '@/lib/security/file-validation'
import type { StorageProvider } from '@/lib/storage'
import { finalizeUpload } from '@/lib/uploads/finalize'
import { mergeUploadOptions } from '@/lib/uploads/schema'

const mocks = vi.hoisted(() => ({
  quotas: { enabled: false, default: { value: 10, unit: 'GB' } },
  applyProfileTags: vi.fn(),
  applyAutomaticTags: vi.fn(),
  enqueueFileReady: vi.fn(),
  transaction: vi.fn(),
  tx: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    user: { update: vi.fn() },
    file: { create: vi.fn() },
    vaultFolder: { findFirst: vi.fn() },
    uploadProfile: { findFirst: vi.fn() },
  },
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $transaction: mocks.transaction },
}))
vi.mock('@/lib/tags/service', () => ({
  applyProfileTags: mocks.applyProfileTags,
  applyAutomaticTags: mocks.applyAutomaticTags,
  validateOwnedTagIds: vi.fn(),
}))
vi.mock('@/lib/config', () => ({
  configSchema: { parse: (value: unknown) => value },
}))
vi.mock('@/lib/security/file-validation', () => ({
  validateFileType: vi.fn(async () => ({ valid: true })),
}))
vi.mock('@/lib/integrations/webhooks', () => ({
  enqueueFileReady: mocks.enqueueFileReady,
}))
vi.mock('@/lib/ocr', () => ({ ocrQueue: { add: vi.fn() } }))

const user: AuthenticatedUser = {
  id: 'alice',
  storageUsed: 0,
  urlId: 'alice',
  vanityId: null,
  roles: [],
  permissions: [...DEFAULT_PERMISSIONS],
  randomizeFileUrls: true,
  credential: 'session',
}
/** The row `publishState` reads under the account's lock. */
const state = (changes: Record<string, unknown> = {}) => ({
  config: {
    settings: {
      general: {
        storage: {
          maxUploadSize: { value: 10, unit: 'MB' },
          quotas: mocks.quotas,
        },
      },
    },
  },
  urlId: user.urlId,
  storageUsed: 0,
  granted: [...DEFAULT_PERMISSIONS],
  tokenId: null,
  tokenProfileId: null,
  tokenExpiresAt: null,
  tokenRevokedAt: null,
  urlTaken: false,
  filenameRules: true,
  webhooks: true,
  ...changes,
})
const reads = (changes: Record<string, unknown>) =>
  mocks.tx.$queryRaw.mockResolvedValue([state(changes)])
const file = {
  id: 'file-one',
  userId: 'alice',
  name: 'Invoice September.txt',
  path: 'uploads/alice/random.txt',
  mimeType: 'text/plain',
}
const input = () => ({
  user,
  storage: {
    kind: 'local',
    target: { provider: 'local' },
    getFileStream: async () => Readable.from([Buffer.from('invoice')]),
  } as unknown as StorageProvider,
  filePath: file.path,
  urlPath: '/alice/random.txt',
  displayName: file.name,
  mimeType: 'text/plain',
  size: 7,
  options: mergeUploadOptions({}, { tagIds: ['work'] }, {}),
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.quotas.enabled = false
  reads({})
  mocks.tx.file.create.mockResolvedValue(file)
  mocks.transaction.mockImplementation((callback) => callback(mocks.tx))
})

describe('tags at the shared upload commit boundary', () => {
  it('publishes empty files without issuing an invalid S3 range request', async () => {
    const upload = input()
    const getFileStream = vi
      .fn()
      .mockRejectedValue(new Error('S3 range not satisfiable'))
    upload.size = 0
    upload.storage.getFileStream = getFileStream
    await finalizeUpload(upload)
    expect(getFileStream).not.toHaveBeenCalled()
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ size: 0 }) })
    )
  })
  it('judges the type by the first bytes it is given instead of reading them back', async () => {
    const upload = input()
    const getFileStream = vi.fn(upload.storage.getFileStream)
    upload.storage.getFileStream = getFileStream
    await finalizeUpload({ ...upload, head: Buffer.from('kept') })
    expect(getFileStream).not.toHaveBeenCalled()
    expect(validateFileType).toHaveBeenLastCalledWith(
      Buffer.from('kept'),
      'text/plain'
    )

    await finalizeUpload(upload)
    expect(validateFileType).toHaveBeenLastCalledWith(
      Buffer.from('invoice'),
      'text/plain'
    )
    expect(getFileStream).toHaveBeenCalledOnce()
  })
  it('records the actual writing backend even when current configuration differs', async () => {
    const upload = input()
    upload.storage = {
      ...upload.storage,
      kind: 's3',
      target: {
        provider: 's3',
        bucket: 'original-upload-bucket',
        region: 'us-east-1',
        endpoint: 'https://objects.example.test',
        forcePathStyle: true,
      },
    }
    await finalizeUpload(upload)
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ storageTarget: upload.storage.target }),
      })
    )
  })

  it('rechecks folder ownership under the user lock before publishing direct and chunk uploads', async () => {
    mocks.tx.vaultFolder.findFirst.mockResolvedValue({ id: 'marketing' })
    const upload = input()
    upload.options.folderId = 'marketing'
    await finalizeUpload({ ...upload, transaction: mocks.tx as never })
    expect(mocks.tx.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'marketing', userId: user.id },
      select: { id: true },
    })
    expect(mocks.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.tx.vaultFolder.findFirst.mock.invocationCallOrder[0]
    )
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ folderId: 'marketing' }),
      })
    )
    mocks.tx.file.create.mockClear()
    mocks.tx.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(finalizeUpload(upload)).rejects.toMatchObject({ status: 404 })
    expect(mocks.tx.file.create).not.toHaveBeenCalled()
  })

  it('publishes profile tags and filename matches in the file transaction using the original name', async () => {
    await finalizeUpload(input())
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Invoice September.txt',
          urlPath: '/alice/random.txt',
        }),
      })
    )
    expect(mocks.applyProfileTags).toHaveBeenCalledWith(mocks.tx, file, [
      'work',
    ])
    expect(mocks.applyAutomaticTags).toHaveBeenCalledWith(
      file.id,
      'filename',
      mocks.tx
    )
    expect(mocks.applyAutomaticTags.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enqueueFileReady.mock.invocationCallOrder[0]
    )
  })

  it('leaves tag rules and webhooks alone for an account without any', async () => {
    reads({ filenameRules: false, webhooks: false })
    await finalizeUpload(input())
    expect(mocks.tx.file.create).toHaveBeenCalledOnce()
    expect(mocks.applyAutomaticTags).not.toHaveBeenCalled()
    expect(mocks.enqueueFileReady).not.toHaveBeenCalled()
  })

  it('waits up to ten seconds for a connection to publish a file that is already stored', async () => {
    await finalizeUpload(input())
    expect(mocks.transaction).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      { maxWait: 10_000, timeout: 120_000 }
    )
  })

  it("publishes one account's uploads in turn, without holding up other accounts", async () => {
    const releases: (() => void)[] = []
    mocks.transaction.mockImplementation(async (callback) => {
      await new Promise<void>((resolve) => releases.push(resolve))
      return callback(mocks.tx)
    })
    const first = finalizeUpload(input())
    const second = finalizeUpload(input())
    const other = finalizeUpload({ ...input(), user: { ...user, id: 'bob' } })
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    releases[1]()
    await other
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    mocks.tx.file.create.mockRejectedValueOnce(new Error('Connection lost'))
    releases[0]()
    await expect(first).rejects.toThrow('Connection lost')
    await vi.waitFor(() => expect(releases).toHaveLength(3))
    releases[2]()
    await second
  })

  it('lets only the next upload go ahead of one the database never answers', async () => {
    const limits: AbortController[] = []
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const limit = new AbortController()
      limits.push(limit)
      return limit.signal
    })
    const releases: (() => void)[] = []
    mocks.transaction.mockImplementation(async (callback) => {
      await new Promise<void>((resolve) => releases.push(resolve))
      return callback(mocks.tx)
    })
    const uploads = [1, 2, 3].map(() => finalizeUpload(input()))
    await vi.waitFor(() => expect(limits).toHaveLength(1))
    expect(timeout).toHaveBeenCalledWith(130_000)
    limits[0].abort()
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    // The third one's time hasn't started: it waits for the second.
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(limits).toHaveLength(2)
    expect(releases).toHaveLength(2)
    releases[1]()
    await uploads[1]
    await vi.waitFor(() => expect(releases).toHaveLength(3))
    releases[0]()
    releases[2]()
    await Promise.all(uploads)
    timeout.mockRestore()
  })

  it('uses the existing chunk assembly transaction without opening another transaction', async () => {
    await finalizeUpload({ ...input(), transaction: mocks.tx as never })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(mocks.applyProfileTags).toHaveBeenCalledWith(mocks.tx, file, [
      'work',
    ])
    expect(mocks.applyAutomaticTags).toHaveBeenCalledWith(
      file.id,
      'filename',
      mocks.tx
    )
  })

  it('fails the commit if a selected tag was deleted or belongs to another account', async () => {
    mocks.applyProfileTags.mockRejectedValue(
      new Error('One or more tags are unavailable.')
    )
    await expect(finalizeUpload(input())).rejects.toThrow('unavailable')
    expect(mocks.tx.user.update).not.toHaveBeenCalled()
    expect(mocks.enqueueFileReady).not.toHaveBeenCalled()
  })

  it('rejects revoked upload permissions read after every lock, despite stale caller authority', async () => {
    reads({ granted: ['files.read'] })
    await expect(finalizeUpload(input())).rejects.toMatchObject({ status: 403 })
    const [locked, read] = mocks.tx.$queryRaw.mock.invocationCallOrder
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      locked
    )
    // A statement of its own: one that waited would answer from before the wait.
    expect(read).toBeGreaterThan(locked)
    expect(mocks.tx.file.create).not.toHaveBeenCalled()
  })

  it('requires paste, folder, and tag grants independently at commit time', async () => {
    reads({ granted: ['files.upload'] })
    for (const upload of [
      { ...input(), isPaste: true },
      {
        ...input(),
        options: mergeUploadOptions({}, {}, { folderId: 'marketing' }),
      },
      input(),
    ])
      await expect(finalizeUpload(upload)).rejects.toMatchObject({
        status: 403,
      })
    expect(mocks.tx.file.create).not.toHaveBeenCalled()
  })

  it('forces new files private when the current role cannot share', async () => {
    reads({ granted: ['files.upload'] })
    await finalizeUpload({
      ...input(),
      options: mergeUploadOptions({}, {}, { visibility: 'PUBLIC' }),
    })
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ visibility: 'PRIVATE' }),
      })
    )
  })
})

describe('token-bound profiles at the upload commit', () => {
  it('refuses a token whose profile was removed, with its own answer and before writing', async () => {
    const token = { id: 'token', scopes: ['files:upload'], profileId: 'bound' }
    reads({ tokenId: 'token', tokenProfileId: 'bound' })
    mocks.tx.uploadProfile.findFirst.mockResolvedValue(null)
    const upload = { ...input(), user: { ...user, apiToken: token } }
    upload.options.profileId = 'bound'
    await expect(finalizeUpload(upload)).rejects.toMatchObject({
      name: 'UploadError',
      status: 403,
      message: 'The token upload profile was removed.',
    })
    expect(mocks.tx.uploadProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'bound', userId: 'alice' },
    })
    expect(mocks.tx.file.create).not.toHaveBeenCalled()
  })
})

describe('limits at the upload commit', () => {
  it('refuses a file over the size limit or the quota left, before writing', async () => {
    const large = input()
    large.size = 10 * 1024 ** 2 + 1
    await expect(finalizeUpload(large)).rejects.toMatchObject({
      status: 413,
      message: 'A file exceeds the upload size limit.',
    })
    mocks.quotas.enabled = true
    reads({ storageUsed: 10 * 1024 - 0.5 })
    const over = input()
    over.size = 1024 ** 2 / 2 + 1
    await expect(finalizeUpload(over)).rejects.toMatchObject({
      status: 413,
      message: 'This would exceed your storage quota.',
    })
    expect(mocks.tx.file.create).not.toHaveBeenCalled()
    await finalizeUpload({ ...over, size: 1024 ** 2 / 2 })
    expect(mocks.tx.file.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ size: 0.5 }) })
    )
  })
})
