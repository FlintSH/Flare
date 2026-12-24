import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runMaintenanceAction } from '@/lib/maintenance/actions'
import { formatHistoryForViewer } from '@/lib/maintenance/health'

const mockState = vi.hoisted(() => ({
  configStore: new Map<string, unknown>(),
  storageDeletions: [] as Array<{
    id: string
    path: string
    provider: string
    target: unknown
    status: string
    writePending: boolean
    createdAt: Date
    leaseUntil: Date | null
  }>,
  deletedStorageDeletionIds: [] as string[],
  updatedStorageDeletionIds: [] as string[],
  mailRows: [] as Array<{
    id: string
    userId: string | null
    recipient: string
    purpose: string
    token: {
      email: string
      userId: string | null
      purpose: string
      consumedAt: Date | null
      expiresAt: Date
    } | null
  }>,
  retriedMailIds: [] as string[],
  retriedMailMaxAttempts: [] as number[],
  webhookDeliveries: [] as Array<{
    id: string
    webhookId: string
    lastError: string | null
    webhook: { userId: string }
  }>,
  userPendingWebhookCount: 0,
  perWebhookPendingCounts: [] as Array<{
    webhookId: string
    _count: number
  }>,
  retriedWebhookBatches: [] as string[][],
  lastWebhookUpdateWhere: null as Record<string, unknown> | null,
  chunkSessions: [] as Array<{
    id: string
    s3UploadId: string
    filename: string
    totalSize: number
    lastActivity: number
    metadataPath?: string
  }>,
  unreadableSessionsCount: 0,
  failUploadLock: false,
  abortedS3Uploads: [] as string[],
  s3MultipartUploads: [] as Array<{
    path: string
    uploadId: string
    initiatedAt: Date
  }>,
  storageKind: 's3' as 'local' | 's3',
}))

vi.mock('@/lib/database/locks', () => ({
  lockMaintenance: vi.fn(async () => {}),
  lockUserRow: vi.fn(async () => {}),
  lockWebhookQueue: vi.fn(async () => {}),
}))

vi.mock('@/lib/audit', () => ({
  recordAudit: vi.fn(async () => {}),
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(async () => ({
    settings: {
      general: {
        storage: {
          provider: mockState.storageKind,
          s3: {
            bucket: 'active-bucket',
            region: 'us-east-1',
            endpoint: '',
            forcePathStyle: false,
            accessKeyId: 'k',
            secretAccessKey: 's',
          },
        },
        ocr: { enabled: false },
        visualSearch: { enabled: false },
      },
      appearance: { favicon: null },
    },
  })),
}))

vi.mock('@/lib/email/config', () => ({
  getEmailConfig: vi.fn(async () => ({
    enabled: true,
    delivery: { maxAttempts: 5 },
    verification: { enabled: true },
    recovery: { enabled: true },
  })),
}))

vi.mock('@/lib/uploads/chunks', () => ({
  CHUNK_SESSION_TTL_MS: 24 * 60 * 60 * 1000,
  withUploadLock: vi.fn(async (_id: string, fn: () => Promise<unknown>) => {
    if (mockState.failUploadLock) {
      throw new Error('Simulated upload lock timeout')
    }
    return fn()
  }),
  readSession: vi.fn(
    async (id: string) =>
      mockState.chunkSessions.find((s) => s.id === id) ?? null
  ),
  abortSession: vi.fn(async () => {}),
}))

vi.mock('@/lib/maintenance/references', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/maintenance/references')>()
  return {
    ...actual,
    readChunkSessionInventory: vi.fn(async () => ({
      sessions: mockState.chunkSessions.map((s) => ({
        ...s,
        metadataPath: s.metadataPath ?? `/tmp/meta-${s.id}.json`,
        fileKey: `uploads/alice/11111111-1111-1111-1111-111111111111/${s.filename}`,
        userId: 'u1',
        storageTarget: {
          provider: 's3',
          bucket: 'active-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
      })),
      unreadableCount: mockState.unreadableSessionsCount,
    })),
    collectProtectedReferences: vi.fn(async () => ({
      paths: new Set<string>(),
      filePaths: new Set<string>(),
      activeUploadIds: new Set<string>(),
      knownUrlIds: new Set(['alice']),
      chunkSessions: mockState.chunkSessions,
    })),
  }
})

vi.mock('@/lib/storage', () => ({
  getStorageProvider: vi.fn(async () => ({
    kind: mockState.storageKind,
    target:
      mockState.storageKind === 'local'
        ? { provider: 'local' as const }
        : {
            provider: 's3' as const,
            bucket: 'active-bucket',
            region: 'us-east-1',
            endpoint: '',
            forcePathStyle: false,
          },
    listIncompleteMultipartUploads: vi.fn(async () => ({
      supported: true,
      uploads: mockState.s3MultipartUploads,
      truncated: false,
    })),
    abortMultipartUpload: vi.fn(async (_path: string, uploadId: string) => {
      mockState.abortedS3Uploads.push(uploadId)
    }),
  })),
  StorageSettingsError: class extends Error {},
}))

vi.mock('@/lib/maintenance/health', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/maintenance/health')>()
  return {
    ...actual,
    getMaintenanceSnapshot: vi.fn(async () => ({
      checkedAt: new Date().toISOString(),
      canRun: true,
      storageProvider: mockState.storageKind,
      storageTargetSummary: 'S3 · active-bucket (us-east-1)',
      attention: [],
      systems: {
        checks: [],
        database: {
          connected: true,
          latencyMs: 1,
          version: '16',
          sizeBytes: 1000,
          largestTables: [],
        },
        disk: {
          trackedFilesBytes: 0,
          dataExportsBytes: 0,
          modelsBytes: 0,
          tempUploadsBytes: 0,
          orphansBytes: 0,
          localDiskTotalBytes: null,
          localDiskFreeBytes: null,
        },
        lastProbe: null,
        runtime: {
          flareVersion: '3.2.0',
          commit: null,
          nodeVersion: process.version,
          uptimeSeconds: 10,
          rssBytes: 100,
          heapUsedBytes: 50,
          heapTotalBytes: 80,
          heapWarningBytes: 1024 ** 3,
          publicOrigin: null,
          auditRetentionDays: null,
          auditRetentionError: null,
        },
      },
      queues: [],
      blockedStorageDeletions: [],
      hygiene: {
        videoFrames: {
          cachedCount: 0,
          cachedBytes: 0,
          failedCount: 0,
          stalePathCount: 0,
        },
        visualIndex: { rowCount: 0, totalBytes: 0, outdatedModelCount: 0 },
        expiredRecords: {
          total: 0,
          browserSessions: 0,
          authChallenges: 0,
          authRateLimits: 0,
          emailTokens: 0,
          emailRateLimits: 0,
          agentTransfers: 0,
          oauthCodes: 0,
          unusedOAuthClients: 0,
          expiredAgentTokens: 0,
          expiredExports: 0,
        },
        quotaDrift: { driftedUsers: 0, totalDeltaMb: 0 },
        unusedModels: [],
      },
      lastScan: null,
      history: [],
    })),
  }
})

vi.mock('@/lib/database/prisma', () => {
  const tx = {
    config: {
      findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
        mockState.configStore.has(where.key)
          ? { key: where.key, value: mockState.configStore.get(where.key) }
          : null
      ),
      upsert: vi.fn(
        async ({
          where,
          update,
        }: {
          where: { key: string }
          update: { value: unknown }
        }) => {
          mockState.configStore.set(where.key, update.value)
          return { key: where.key, value: update.value }
        }
      ),
      deleteMany: vi.fn(async ({ where }: { where: { key: string } }) => {
        const existed = mockState.configStore.delete(where.key)
        return { count: existed ? 1 : 0 }
      }),
    },
    user: {
      findMany: vi.fn(async () => [{ urlId: 'alice' }]),
    },
    file: {
      findMany: vi.fn(async () => []),
      findFirst: vi.fn(async () => null),
    },
    storageDeletion: {
      findMany: vi.fn(async () => mockState.storageDeletions),
      deleteMany: vi.fn(
        async ({ where }: { where: { id: { in: string[] } } }) => {
          mockState.deletedStorageDeletionIds.push(...where.id.in)
          return { count: where.id.in.length }
        }
      ),
      updateMany: vi.fn(
        async ({ where }: { where: { id: { in: string[] } } }) => {
          mockState.updatedStorageDeletionIds.push(...where.id.in)
          return { count: where.id.in.length }
        }
      ),
    },
    mailOutbox: {
      findMany: vi.fn(async () => mockState.mailRows),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: { in: string[] } }
          data: { maxAttempts: number }
        }) => {
          mockState.retriedMailIds.push(...where.id.in)
          mockState.retriedMailMaxAttempts.push(data.maxAttempts)
          return { count: where.id.in.length }
        }
      ),
    },
    webhookDelivery: {
      findMany: vi.fn(async () => mockState.webhookDeliveries),
      count: vi.fn(async () => mockState.userPendingWebhookCount),
      groupBy: vi.fn(async () => mockState.perWebhookPendingCounts),
      updateMany: vi.fn(
        async ({
          where,
        }: {
          where: Record<string, unknown> & { id: { in: string[] } }
        }) => {
          mockState.lastWebhookUpdateWhere = where
          mockState.retriedWebhookBatches.push(where.id.in)
          return { count: where.id.in.length }
        }
      ),
    },
  }
  return {
    prisma: {
      ...tx,
      $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) =>
        fn(tx)
      ),
    },
  }
})

describe('maintenance Round 2 safety, retry, and redaction invariants', () => {
  beforeEach(() => {
    mockState.configStore.clear()
    mockState.storageDeletions = []
    mockState.deletedStorageDeletionIds = []
    mockState.updatedStorageDeletionIds = []
    mockState.mailRows = []
    mockState.retriedMailIds = []
    mockState.retriedMailMaxAttempts = []
    mockState.webhookDeliveries = []
    mockState.userPendingWebhookCount = 0
    mockState.perWebhookPendingCounts = []
    mockState.retriedWebhookBatches = []
    mockState.lastWebhookUpdateWhere = null
    mockState.chunkSessions = []
    mockState.unreadableSessionsCount = 0
    mockState.failUploadLock = false
    mockState.abortedS3Uploads = []
    mockState.s3MultipartUploads = []
    mockState.storageKind = 's3'
  })

  it('redacts failed probe summaries and actor names in history for non-admin viewers', () => {
    const entries = [
      {
        id: 'h1',
        action: 'probe_storage',
        at: '2026-12-20T16:00:00.000Z',
        actorName: 'Flint',
        outcome: 'failure' as const,
        summary: 'Storage probe failed: AccessDenied on s3://private-bucket',
      },
      {
        id: 'h2',
        action: 'scan_storage',
        at: '2026-12-20T16:01:00.000Z',
        actorName: 'Flint',
        outcome: 'success' as const,
        summary: 'Scanned 10 objects',
      },
    ]

    const redacted = formatHistoryForViewer(entries, {
      canRun: false,
      accounts: false,
      files: false,
    })
    expect(redacted[0]).toMatchObject({
      actorName: 'Administrator',
      summary: 'Storage probe failed.',
    })
    expect(redacted[1]).toMatchObject({
      actorName: 'Administrator',
      summary: 'Scanned 10 objects',
    })

    const adminView = formatHistoryForViewer(entries, {
      canRun: true,
      accounts: true,
      files: true,
    })
    expect(adminView[0]?.summary).toContain('private-bucket')
    expect(adminView[0]?.actorName).toBe('Flint')
  })

  it('keeps stale avatar writePending intents inspection-only while dismissing unreachable target jobs', async () => {
    const old = new Date(Date.now() - 3 * 60 * 60 * 1000)
    mockState.storageDeletions = [
      {
        id: 'sd-avatar',
        path: 'uploads/avatars/u1.jpg',
        provider: 's3',
        target: {
          provider: 's3',
          bucket: 'active-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        status: 'pending',
        writePending: true,
        createdAt: old,
        leaseUntil: null,
      },
      {
        id: 'sd-old-bucket',
        path: 'uploads/alice/uuid/old.png',
        provider: 's3',
        target: {
          provider: 's3',
          bucket: 'retired-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        status: 'pending',
        writePending: false,
        createdAt: old,
        leaseUntil: null,
      },
    ]

    const result = await runMaintenanceAction(
      {
        action: 'dismiss_storage_deletions',
        ids: ['sd-avatar', 'sd-old-bucket'],
      },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    expect(result.affected).toBe(1)
    expect(result.skipped).toBe(1)
    expect(mockState.deletedStorageDeletionIds).toEqual(['sd-old-bucket'])
    expect(mockState.updatedStorageDeletionIds).toEqual([])
  })

  it('rejects deleted or mismatched email tokens when retrying mail outbox and refreshes maxAttempts', async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000)
    mockState.mailRows = [
      {
        id: 'mail-deleted-token',
        userId: 'u1',
        recipient: 'a@example.com',
        purpose: 'verify',
        token: null,
      },
      {
        id: 'mail-mismatch',
        userId: 'u1',
        recipient: 'a@example.com',
        purpose: 'reset',
        token: {
          email: 'other@example.com',
          userId: 'u1',
          purpose: 'reset',
          consumedAt: null,
          expiresAt: future,
        },
      },
      {
        id: 'mail-valid',
        userId: 'u1',
        recipient: 'a@example.com',
        purpose: 'verify',
        token: {
          email: 'a@example.com',
          userId: 'u1',
          purpose: 'verify',
          consumedAt: null,
          expiresAt: future,
        },
      },
    ]

    const result = await runMaintenanceAction(
      { action: 'retry_queue', queue: 'mail' },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    expect(result.affected).toBe(1)
    expect(result.skipped).toBe(2)
    expect(mockState.retriedMailIds).toEqual(['mail-valid'])
    expect(mockState.retriedMailMaxAttempts).toEqual([5])
  })

  it('excludes permanent 3xx/4xx webhook errors and batches admitted retries per account', async () => {
    mockState.webhookDeliveries = [
      {
        id: 'wh-301',
        webhookId: 'w1',
        lastError: 'HTTP 301 Moved Permanently',
        webhook: { userId: 'u1' },
      },
      {
        id: 'wh-409',
        webhookId: 'w1',
        lastError: 'HTTP 409 Conflict',
        webhook: { userId: 'u1' },
      },
      {
        id: 'wh-415',
        webhookId: 'w1',
        lastError: 'HTTP 415 Unsupported Media Type',
        webhook: { userId: 'u1' },
      },
      {
        id: 'wh-429',
        webhookId: 'w1',
        lastError: 'HTTP 429 Too Many Requests',
        webhook: { userId: 'u1' },
      },
      {
        id: 'wh-502',
        webhookId: 'w1',
        lastError: 'HTTP 502 Bad Gateway',
        webhook: { userId: 'u1' },
      },
    ]

    const result = await runMaintenanceAction(
      { action: 'retry_queue', queue: 'webhooks' },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    expect(result.affected).toBe(2)
    expect(result.skipped).toBe(3)
    expect(mockState.retriedWebhookBatches).toEqual([['wh-429', 'wh-502']])
    expect(mockState.lastWebhookUpdateWhere?.updatedAt).toBeDefined()
    expect(mockState.lastWebhookUpdateWhere?.createdAt).toBeDefined()
  })

  it('preserves session s3UploadId when upload lock fails so multipart sweep cannot abort it', async () => {
    const old = Date.now() - 48 * 60 * 60 * 1000
    mockState.failUploadLock = true
    mockState.chunkSessions = [
      {
        id: 'sess-1',
        s3UploadId: 'upload-active-1',
        filename: 'big.bin',
        totalSize: 1024,
        lastActivity: old,
      },
    ]
    mockState.s3MultipartUploads = [
      {
        path: 'uploads/alice/11111111-1111-1111-1111-111111111111/big.bin',
        uploadId: 'upload-active-1',
        initiatedAt: new Date(old),
      },
      {
        path: 'uploads/alice/22222222-2222-2222-2222-222222222222/orphan.bin',
        uploadId: 'upload-orphan-2',
        initiatedAt: new Date(old),
      },
    ]

    const result = await runMaintenanceAction(
      { action: 'clean_temp_uploads' },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    expect(result.failed).toBe(1)
    expect(mockState.abortedS3Uploads).toEqual(['upload-orphan-2'])
  })

  it('fails closed on corrupted session metadata parse error and preserves s3UploadId', async () => {
    const old = Date.now() - 48 * 60 * 60 * 1000
    const dir = await mkdtemp(join(tmpdir(), 'flare-maint-corrupt-'))
    const corruptPath = join(dir, 'meta-sess2.json')
    try {
      await writeFile(corruptPath, '{not-valid-json', 'utf8')
      mockState.chunkSessions = [
        {
          id: 'sess-2',
          s3UploadId: 'upload-corrupt-1',
          filename: 'video.mp4',
          totalSize: 2048,
          lastActivity: old,
          metadataPath: corruptPath,
        },
      ]
      mockState.s3MultipartUploads = [
        {
          path: 'uploads/alice/11111111-1111-1111-1111-111111111111/video.mp4',
          uploadId: 'upload-corrupt-1',
          initiatedAt: new Date(old),
        },
        {
          path: 'uploads/alice/22222222-2222-2222-2222-222222222222/orphan.bin',
          uploadId: 'upload-orphan-3',
          initiatedAt: new Date(old),
        },
      ]

      const result = await runMaintenanceAction(
        { action: 'clean_temp_uploads' },
        'Admin',
        { canRun: true, accounts: true, files: true }
      )

      expect(result.failed).toBe(1)
      expect(mockState.abortedS3Uploads).toEqual(['upload-orphan-3'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips orphan multipart sweep completely when session inventory has unreadable files', async () => {
    const old = Date.now() - 48 * 60 * 60 * 1000
    mockState.unreadableSessionsCount = 1
    mockState.s3MultipartUploads = [
      {
        path: 'uploads/alice/22222222-2222-2222-2222-222222222222/orphan.bin',
        uploadId: 'upload-orphan-4',
        initiatedAt: new Date(old),
      },
    ]

    const result = await runMaintenanceAction(
      { action: 'clean_temp_uploads' },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    expect(result.failed).toBe(1)
    expect(mockState.abortedS3Uploads).toEqual([])
    expect(result.skipReasons?.[0]).toContain('could not be read')
  })
})
