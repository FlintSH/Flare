import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { runMaintenanceAction } from '@/lib/maintenance/actions'

import { storageTarget } from './mocks'

type Failed = { id: string; status: string }

const mockState = await vi.hoisted(async () => {
  // The upload sessions are real files in tmp/uploads of the working directory.
  const { mkdtemp } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const originalCwd = process.cwd()
  process.chdir(await mkdtemp(join(tmpdir(), 'flare-maint-sessions-')))
  return {
    originalCwd,
    root: process.cwd(),
    configStore: new Map<string, unknown>(),
    storageDeletions: [] as unknown[],
    deletedStorageDeletionIds: [] as string[],
    mailRows: [] as Array<
      Failed & { tokenId: string | null; maxAttempts: number }
    >,
    emailTokens: [] as Array<{ id: string; email: string }>,
    webhookDeliveries: [] as Failed[],
    lockedSession: null as string | null,
    abortError: null as Error | null,
    abortedUploads: [] as string[],
    multipartUploads: [] as Array<{
      path: string
      uploadId: string
      initiatedAt: Date
    }>,
  }
})

vi.mock('@/lib/database/locks', () => ({
  lockMaintenance: vi.fn(async () => {}),
  lockWebhookQueue: vi.fn(async () => {}),
  lockUploadSession: vi.fn(async (_tx: unknown, id: string) => {
    if (id === mockState.lockedSession)
      throw new Error('Simulated upload lock timeout')
  }),
}))

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }))

vi.mock('@/lib/config', async () => {
  const { instanceConfig } = await import('./mocks')
  return {
    getConfig: vi.fn(async () => instanceConfig('s3', 'active-bucket')),
  }
})

vi.mock('@/lib/email/config', () => ({
  getEmailConfig: vi.fn(async () => ({
    enabled: true,
    verification: { enabled: true },
    recovery: { enabled: true },
  })),
}))

vi.mock('@/lib/storage', async () => {
  const { storageTarget } = await import('./mocks')
  const storage = {
    kind: 's3',
    target: storageTarget('s3', 'active-bucket'),
    listIncompleteMultipartUploads: vi.fn(async () => ({
      supported: true,
      uploads: mockState.multipartUploads,
      truncated: false,
    })),
    deleteFile: vi.fn(async () => {}),
    abortMultipartUpload: vi.fn(async (_path: string, uploadId: string) => {
      if (mockState.abortError) throw mockState.abortError
      mockState.abortedUploads.push(uploadId)
    }),
  }
  return {
    getStorageProvider: vi.fn(async () => storage),
    loadS3Provider: async () => {},
    savedStorageProvider: () => storage,
    StorageSettingsError: class extends Error {},
  }
})

vi.mock('@/lib/maintenance/health', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/maintenance/health')>()),
  getMaintenanceSnapshot: vi.fn(async () => ({})),
}))

vi.mock('@/lib/database/prisma', async () => {
  const { configTable } = await import('./mocks')
  const byId =
    <Row extends { id: string }>(rows: () => Row[]) =>
    async ({ where }: { where: { id: string } }) =>
      rows().find(({ id }) => id === where.id) ?? null
  const none = async () => []
  const tx = {
    config: configTable(mockState.configStore),
    user: { findMany: vi.fn(async () => [{ urlId: 'alice' }]) },
    file: { findFirst: vi.fn(async () => null) },
    $queryRaw: vi.fn(none),
    dataExport: { findMany: vi.fn(none) },
    storageDeletion: {
      findMany: vi.fn(async () => mockState.storageDeletions),
      deleteMany: vi.fn(
        async ({ where }: { where: { id: { in: string[] } } }) => {
          mockState.deletedStorageDeletionIds.push(...where.id.in)
          return { count: where.id.in.length }
        }
      ),
    },
    emailToken: { findUnique: vi.fn(byId(() => mockState.emailTokens)) },
    mailOutbox: {
      findMany: vi.fn(async () => [...mockState.mailRows]),
      findUnique: vi.fn(byId(() => mockState.mailRows)),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: object }) => {
          const row = mockState.mailRows.find(({ id }) => id === where.id)
          Object.assign(row!, data)
          return { count: 1 }
        }
      ),
    },
    webhookDelivery: {
      findMany: vi.fn(async () => [...mockState.webhookDeliveries]),
      findFirst: vi.fn(byId(() => mockState.webhookDeliveries)),
      count: vi.fn(async () => 0),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: object }) => {
          const row = mockState.webhookDeliveries.find(
            ({ id }) => id === where.id
          )
          Object.assign(row!, data)
        }
      ),
    },
  }
  return {
    prisma: {
      ...tx,
      // A copy for each transaction, because upload locks remember theirs.
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn({ ...tx })
      ),
    },
  }
})

const pending = (rows: Failed[]) =>
  rows.filter(({ status }) => status === 'pending').map(({ id }) => id)

const old = Date.now() - 48 * 60 * 60 * 1000

const writeSession = (id: string, text: string) =>
  writeFile(`tmp/uploads/meta-${id}`, text)

/** An upload session on disk that nobody touched for two days. */
const expiredSession = (id: string) =>
  writeSession(
    id,
    JSON.stringify({
      fileKey: `uploads/alice/11111111-1111-1111-1111-111111111111/${id}.bin`,
      filename: `${id}.bin`,
      totalSize: 1024,
      userId: 'u1',
      lastActivity: old,
      s3UploadId: `upload-${id}`,
      storageTarget: storageTarget('s3', 'active-bucket'),
    })
  )

const incompleteUpload = (id: string) => ({
  path: `uploads/alice/11111111-1111-1111-1111-111111111111/${id}.bin`,
  uploadId: `upload-${id}`,
  initiatedAt: new Date(old),
})

describe('maintenance retry and cleanup safety', () => {
  beforeEach(async () => {
    mockState.configStore.clear()
    mockState.storageDeletions = []
    mockState.deletedStorageDeletionIds = []
    mockState.mailRows = []
    mockState.emailTokens = []
    mockState.webhookDeliveries = []
    mockState.lockedSession = null
    mockState.abortError = null
    mockState.abortedUploads = []
    mockState.multipartUploads = []
    await rm('tmp', { recursive: true, force: true })
    await mkdir('tmp/uploads', { recursive: true })
  })

  afterAll(async () => {
    process.chdir(mockState.originalCwd)
    await rm(mockState.root, { recursive: true, force: true })
  })

  it('keeps stale avatar writePending intents inspection-only while dismissing unreachable target jobs', async () => {
    const createdAt = new Date(Date.now() - 3 * 60 * 60 * 1000)
    mockState.storageDeletions = [
      {
        id: 'sd-avatar',
        path: 'uploads/avatars/u1.jpg',
        provider: 's3',
        target: storageTarget('s3', 'active-bucket'),
        status: 'pending',
        writePending: true,
        createdAt,
        leaseUntil: null,
      },
      {
        id: 'sd-old-bucket',
        path: 'uploads/alice/uuid/old.png',
        provider: 's3',
        target: storageTarget('s3', 'retired-bucket'),
        status: 'pending',
        writePending: false,
        createdAt,
        leaseUntil: null,
      },
    ]

    const result = await runMaintenanceAction({
      action: 'dismiss_storage_deletions',
      ids: ['sd-avatar', 'sd-old-bucket'],
    })

    expect(result.affected).toBe(1)
    expect(result.skipped).toBe(1)
    expect(mockState.deletedStorageDeletionIds).toEqual(['sd-old-bucket'])
  })

  it('rejects deleted or mismatched email tokens when retrying mail outbox and refreshes maxAttempts', async () => {
    const mail = {
      userId: 'u1',
      recipient: 'a@example.com',
      purpose: 'verify',
      status: 'failed',
      payload: 'encrypted',
      expiresAt: null,
      maxAttempts: 1,
    }
    mockState.mailRows = [
      { ...mail, id: 'mail-deleted-token', tokenId: null },
      { ...mail, id: 'mail-mismatch', tokenId: 'other' },
      { ...mail, id: 'mail-valid', tokenId: 'valid' },
    ]
    const token = {
      email: 'a@example.com',
      userId: 'u1',
      purpose: 'verify',
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    }
    mockState.emailTokens = [
      { ...token, id: 'other', email: 'other@example.com' },
      { ...token, id: 'valid' },
    ]

    const result = await runMaintenanceAction({
      action: 'retry_queue',
      queue: 'mail',
    })

    expect(result).toMatchObject({ affected: 1, skipped: 2 })
    expect(pending(mockState.mailRows)).toEqual(['mail-valid'])
    expect(mockState.mailRows[2]!.maxAttempts).toBe(3)
  })

  it('retries webhook deliveries except permanent 3xx/4xx failures and ones that just failed', async () => {
    const delivery = (id: string, lastError: string, updatedAt = old) => ({
      id,
      status: 'failed',
      webhookId: 'w1',
      lastError,
      updatedAt: new Date(updatedAt),
      webhook: { userId: 'u1' },
    })
    mockState.webhookDeliveries = [
      delivery('wh-301', 'HTTP 301 Moved Permanently'),
      delivery('wh-409', 'HTTP 409 Conflict'),
      delivery('wh-415', 'HTTP 415 Unsupported Media Type'),
      delivery('wh-429', 'HTTP 429 Too Many Requests'),
      delivery('wh-502', 'HTTP 502 Bad Gateway'),
      delivery('wh-just-now', 'HTTP 502 Bad Gateway', Date.now()),
    ]

    const result = await runMaintenanceAction({
      action: 'retry_queue',
      queue: 'webhooks',
    })

    expect(result).toMatchObject({ affected: 2, skipped: 4 })
    expect(pending(mockState.webhookDeliveries)).toEqual(['wh-429', 'wh-502'])
  })

  it('ends expired sessions, but keeps the parts of one it could not lock', async () => {
    mockState.lockedSession = 'locked'
    await expiredSession('expired')
    await expiredSession('locked')
    mockState.multipartUploads = [
      incompleteUpload('locked'),
      incompleteUpload('orphan'),
    ]

    const result = await runMaintenanceAction({ action: 'clean_temp_uploads' })

    expect(result).toMatchObject({ affected: 2, failed: 1 })
    expect(mockState.abortedUploads).toEqual([
      'upload-expired',
      'upload-orphan',
    ])
    await expect(readdir('tmp/uploads')).resolves.toEqual(['meta-locked'])
  })

  it('reports an expired session whose parts could not be freed', async () => {
    mockState.abortError = new Error('Simulated storage failure')
    await expiredSession('stuck')

    const result = await runMaintenanceAction({ action: 'clean_temp_uploads' })

    expect(result).toMatchObject({ ok: false, affected: 0, failed: 1 })
  })

  it('counts an expired session as cleaned when storage no longer has its upload', async () => {
    mockState.abortError = Object.assign(new Error(), { name: 'NoSuchUpload' })
    await expiredSession('finished')

    const result = await runMaintenanceAction({ action: 'clean_temp_uploads' })

    expect(result).toMatchObject({ ok: true, affected: 1, failed: 0 })
  })

  it('leaves every incomplete upload alone while a session file cannot be read', async () => {
    await writeSession('corrupt', '{not-valid-json')
    mockState.multipartUploads = [incompleteUpload('orphan')]

    const result = await runMaintenanceAction({ action: 'clean_temp_uploads' })

    expect(result.failed).toBe(1)
    expect(mockState.abortedUploads).toEqual([])
    expect(result.skipReasons?.[0]).toContain('could not be read')
    await expect(readdir('tmp/uploads')).resolves.toEqual(['meta-corrupt'])
  })
})
