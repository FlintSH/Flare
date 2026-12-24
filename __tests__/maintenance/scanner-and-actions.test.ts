import { beforeEach, describe, expect, it, vi } from 'vitest'

import { runMaintenanceAction } from '@/lib/maintenance/actions'
import { runStorageIntegrityScan } from '@/lib/maintenance/scanner'
import { readStoredScan } from '@/lib/maintenance/store'

const state = vi.hoisted(() => ({
  configStore: new Map<string, unknown>(),
  files: [] as Array<{
    id: string
    name: string
    path: string
    size: number
    uploadedAt: Date
    storageTarget: unknown
    userId: string
    user: { name: string | null; email: string | null }
  }>,
  users: [] as Array<{
    id: string
    urlId: string
    avatarStoragePath: string | null
    image: string | null
    storageUsed: number
  }>,
  storageDeletions: [] as Array<{ id: string; path: string }>,
  dataExports: [] as Array<{ path: string | null }>,
  listedObjects: [] as Array<{ path: string; size: number; modifiedAt: Date }>,
  deletedPaths: [] as string[],
  objectInfoMap: new Map<
    string,
    { size: number; modifiedAt: Date; isSymlink?: boolean } | null
  >(),
  liveReferencedPaths: new Set<string>(),
  lastListedKnownUrlIds: null as ReadonlySet<string> | null,
  auditEvents: [] as unknown[],
  storageProviderKind: 'local' as 'local' | 's3',
}))

vi.mock('@/lib/database/locks', () => ({
  lockMaintenance: vi.fn(async () => {}),
  lockUserRow: vi.fn(async () => {}),
  lockWebhookQueue: vi.fn(async () => {}),
}))

vi.mock('@/lib/audit', () => ({
  recordAudit: vi.fn(async (input: unknown) => {
    state.auditEvents.push(input)
  }),
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(async () => ({
    settings: {
      general: {
        storage: {
          provider: state.storageProviderKind,
          s3: {
            bucket: 'b',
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
      appearance: {
        favicon: null,
      },
    },
  })),
}))

vi.mock('@/lib/storage', () => ({
  getStorageProvider: vi.fn(async () => ({
    kind: state.storageProviderKind,
    target:
      state.storageProviderKind === 'local'
        ? { provider: 'local' as const }
        : {
            provider: 's3' as const,
            bucket: 'b',
            region: 'us-east-1',
            endpoint: '',
            forcePathStyle: false,
          },
    listObjects: vi.fn(async (opts?: { knownUrlIds?: ReadonlySet<string> }) => {
      state.lastListedKnownUrlIds = opts?.knownUrlIds ?? null
      return {
        objects: state.listedObjects,
        truncated: false,
        skippedSymlinks: 0,
        unrecognizedPrefixes: [],
      }
    }),
    getObjectInfo: vi.fn(async (path: string) =>
      state.objectInfoMap.has(path) ? state.objectInfoMap.get(path)! : null
    ),
    deleteFile: vi.fn(async (path: string) => {
      state.deletedPaths.push(path)
    }),
    pruneEmptyDirectories: vi.fn(async () => {}),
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
      storageProvider: state.storageProviderKind,
      storageTargetSummary: 'Local filesystem (uploads/)',
      attention: [],
      systems: {
        checks: [],
        database: {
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
        visualIndex: {
          rowCount: 0,
          totalBytes: 0,
          outdatedModelCount: 0,
        },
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
        state.configStore.has(where.key)
          ? { key: where.key, value: state.configStore.get(where.key) }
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
          state.configStore.set(where.key, update.value)
          return { key: where.key, value: update.value }
        }
      ),
      deleteMany: vi.fn(async ({ where }: { where: { key: string } }) => {
        const existed = state.configStore.delete(where.key)
        return { count: existed ? 1 : 0 }
      }),
    },
    file: {
      findMany: vi.fn(async () => state.files),
      findFirst: vi.fn(
        async ({
          where,
          orderBy,
        }: {
          where?: { path?: { in?: string[] } }
          orderBy?: unknown
        }) => {
          if (orderBy && !where) {
            return state.files.length > 0
              ? { uploadedAt: state.files[0]!.uploadedAt }
              : null
          }
          const candidates = where?.path?.in ?? []
          const hit = candidates.some((p) => state.liveReferencedPaths.has(p))
          return hit ? { id: 'live-file' } : null
        }
      ),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          state.files.find((f) => f.id === where.id) ?? null
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.files = state.files.filter((f) => f.id !== where.id)
      }),
      aggregate: vi.fn(async ({ where }: { where: { userId: string } }) => {
        const sum = state.files
          .filter((f) => f.userId === where.userId)
          .reduce((acc, f) => acc + f.size, 0)
        return { _sum: { size: sum } }
      }),
    },
    user: {
      findMany: vi.fn(async () => state.users),
      findFirst: vi.fn(async () => null),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) =>
          state.users.find((u) => u.id === where.id) ?? null
      ),
      update: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string }
          data: { storageUsed: number }
        }) => {
          const u = state.users.find((user) => user.id === where.id)
          if (u) u.storageUsed = data.storageUsed
        }
      ),
    },
    dataExport: {
      findMany: vi.fn(async () => state.dataExports),
      findFirst: vi.fn(async () => null),
    },
    storageDeletion: {
      findMany: vi.fn(async () => state.storageDeletions),
      findFirst: vi.fn(async () => null),
    },
    event: {
      deleteMany: vi.fn(async () => ({ count: 0 })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    $queryRaw: vi.fn(async () => []),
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

describe('maintenance storage scan and safety guards', () => {
  beforeEach(() => {
    state.configStore.clear()
    state.files = []
    state.users = []
    state.storageDeletions = []
    state.dataExports = []
    state.listedObjects = []
    state.deletedPaths = []
    state.objectInfoMap.clear()
    state.liveReferencedPaths.clear()
    state.lastListedKnownUrlIds = null
    state.auditEvents = []
    state.storageProviderKind = 'local'
  })

  it('protects referenced files, avatars, pending deletions, and recent objects while flagging old orphans', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    const recent = new Date(Date.now() - 2 * 60 * 60 * 1000)

    state.users = [
      {
        id: 'u1',
        urlId: 'alice',
        avatarStoragePath: 'uploads/avatars/alice.jpg',
        image: '/api/avatars/alice.jpg',
        storageUsed: 10,
      },
    ]
    state.files = [
      {
        id: 'f1',
        name: 'keep.png',
        path: 'uploads/alice/11111111-1111-1111-1111-111111111111/keep.png',
        size: 10,
        uploadedAt: old,
        storageTarget: { provider: 'local' },
        userId: 'u1',
        user: { name: 'Alice', email: 'alice@example.com' },
      },
    ]
    state.storageDeletions = [
      { id: 'sd1', path: 'uploads/avatars/pending-avatar.jpg' },
    ]
    state.listedObjects = [
      {
        path: 'uploads/alice/11111111-1111-1111-1111-111111111111/keep.png',
        size: 10 * 1024 * 1024,
        modifiedAt: old,
      },
      { path: 'uploads/avatars/alice.jpg', size: 1000, modifiedAt: old },
      {
        path: 'uploads/avatars/pending-avatar.jpg',
        size: 1000,
        modifiedAt: old,
      },
      {
        path: 'uploads/alice/22222222-2222-2222-2222-222222222222/in-flight.png',
        size: 5000,
        modifiedAt: recent,
      },
      {
        path: 'uploads/alice/33333333-3333-3333-3333-333333333333/orphan.png',
        size: 2048,
        modifiedAt: old,
      },
    ]

    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(scan.orphansTotalCount).toBe(1)
    expect(scan.orphans[0]?.path).toBe(
      'uploads/alice/33333333-3333-3333-3333-333333333333/orphan.png'
    )
    expect(scan.skippedRecentCount).toBe(1)
    expect(scan.suspectedUnmount).toBe(false)
    expect(scan.suspectedRestore).toBe(false)

    // Now test live re-verification: if the orphan becomes referenced before delete, skip it!
    state.objectInfoMap.set(scan.orphans[0]!.path, {
      size: 2048,
      modifiedAt: old,
      isSymlink: false,
    })
    state.liveReferencedPaths.add(scan.orphans[0]!.path)

    const skippedRes = await runMaintenanceAction(
      {
        action: 'delete_orphans',
        scanId: scan.scanId,
        candidateIds: [scan.orphans[0]!.id],
        confirmCount: 1,
      },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )
    expect(skippedRes.affected).toBe(0)
    expect(skippedRes.skipped).toBe(1)
    expect(state.deletedPaths).toEqual([])

    // Remove the live reference: deletion now proceeds and removes the orphan.
    state.liveReferencedPaths.clear()
    const deletedRes = await runMaintenanceAction(
      {
        action: 'delete_orphans',
        scanId: scan.scanId,
        candidateIds: [scan.orphans[0]!.id],
        confirmCount: 1,
      },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )
    expect(deletedRes.affected).toBe(1)
    expect(state.deletedPaths).toEqual([scan.orphans[0]!.path])
  })

  it('triggers restore guard when orphan bytes exceed 25% of referenced bytes and requires typed count', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.files = [
      {
        id: 'f1',
        name: 'small.txt',
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/small.txt',
        size: 0.001,
        uploadedAt: old,
        storageTarget: { provider: 'local' },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]
    state.listedObjects = [
      {
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/small.txt',
        size: 1000,
        modifiedAt: old,
      },
      {
        path: 'uploads/u1/22222222-2222-2222-2222-222222222222/huge-orphan.bin',
        size: 10_000,
        modifiedAt: old,
      },
    ]

    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(scan.suspectedRestore).toBe(true)

    await expect(
      runMaintenanceAction(
        {
          action: 'delete_orphans',
          scanId: scan.scanId,
          candidateIds: [scan.orphans[0]!.id],
          confirmCount: 1,
        },
        'Admin',
        { canRun: true, accounts: true, files: true }
      )
    ).rejects.toThrow(/Type 1 to confirm/)
  })

  it('triggers unmount guard when storage listing is empty while files exist and blocks both missing-record removal and orphan deletion', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.files = [
      {
        id: 'f1',
        name: 'a.txt',
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/a.txt',
        size: 1,
        uploadedAt: old,
        storageTarget: { provider: 'local' },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]
    state.listedObjects = []

    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(scan.suspectedUnmount).toBe(true)
    expect(scan.missingTotalCount).toBe(1)

    await expect(
      runMaintenanceAction(
        {
          action: 'remove_missing_files',
          scanId: scan.scanId,
          fileIds: ['f1'],
          confirmCount: 1,
        },
        'Admin',
        { canRun: true, accounts: true, files: true }
      )
    ).rejects.toThrow(/blocked while storage may be unmounted/)

    // Also test wrong-mount scenario: 1 active file missing (100% > 50% => suspectedUnmount) + 1 unrelated orphan.
    state.listedObjects = [
      {
        path: 'uploads/other/22222222-2222-2222-2222-222222222222/other.bin',
        size: 512,
        modifiedAt: old,
      },
    ]
    const wrongMountScan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(wrongMountScan.suspectedUnmount).toBe(true)
    expect(wrongMountScan.orphans).toHaveLength(1)
    await expect(
      runMaintenanceAction(
        {
          action: 'delete_orphans',
          scanId: wrongMountScan.scanId,
          candidateIds: [wrongMountScan.orphans[0]!.id],
          confirmCount: 1,
        },
        'Admin',
        { canRun: true, accounts: true, files: true }
      )
    ).rejects.toThrow(/unmounted/)
  })

  it('excludes files with null/unknown storageTarget from missing-record eligibility and triggers restore guard on empty DB or unreferenced bucket', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    // Empty File table with a referenced avatar + an orphan must STILL trigger suspectedRestore.
    state.users = [
      {
        id: 'u1',
        urlId: 'u1',
        avatarStoragePath: 'uploads/avatars/u1.jpg',
        image: '/api/avatars/u1.jpg',
        storageUsed: 0,
      },
    ]
    state.listedObjects = [
      { path: 'uploads/avatars/u1.jpg', size: 10000, modifiedAt: old },
      {
        path: 'uploads/u1/22222222-2222-2222-2222-222222222222/orphan.bin',
        size: 512,
        modifiedAt: old,
      },
    ]
    const emptyDbScan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(emptyDbScan.suspectedRestore).toBe(true)
    expect(emptyDbScan.restoreReasons[0]).toContain('no file records')

    // DB has files pinned to another target, and active storage has a referenced avatar plus
    // unreferenced objects -> referencedFileObjects === 0 must STILL trigger suspectedRestore!
    state.users = [
      {
        id: 'u1',
        urlId: 'u1',
        avatarStoragePath: 'uploads/avatars/u1.jpg',
        image: '/api/avatars/u1.jpg',
        storageUsed: 5,
      },
    ]
    state.files = [
      {
        id: 'remote-1',
        name: 'remote.png',
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/remote.png',
        size: 5,
        uploadedAt: old,
        storageTarget: {
          provider: 's3',
          bucket: 'other-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]
    state.listedObjects = [
      { path: 'uploads/avatars/u1.jpg', size: 10_000, modifiedAt: old },
      {
        path: 'uploads/u1/22222222-2222-2222-2222-222222222222/other-instance.bin',
        size: 512,
        modifiedAt: new Date(Date.now() - 96 * 60 * 60 * 1000),
      },
    ]
    const unreferencedTargetScan = await runStorageIntegrityScan({
      actorName: 'Admin',
    })
    expect(unreferencedTargetScan.suspectedRestore).toBe(true)
    expect(unreferencedTargetScan.referencedObjects).toBe(1)
    expect(unreferencedTargetScan.restoreReasons[0]).toContain(
      'none of the files tracked in PostgreSQL'
    )

    // File with null storageTarget is counted as unknownTargetFileCount, never missing.
    state.files = [
      {
        id: 'legacy-1',
        name: 'legacy.png',
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/legacy.png',
        size: 1,
        uploadedAt: old,
        storageTarget: null,
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]
    state.listedObjects = []
    const legacyScan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(legacyScan.unknownTargetFileCount).toBe(1)
    expect(legacyScan.missingTotalCount).toBe(0)
    expect(legacyScan.suspectedUnmount).toBe(false)
  })

  it('lists the largest orphans and keeps folder counts for the ones it does not list', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.listedObjects = Array.from({ length: 2100 }, (_, i) => ({
      path: `uploads/${i % 2 ? 'odd' : 'even'}/22222222-2222-2222-2222-222222222222/${i}.bin`,
      size: i + 1,
      modifiedAt: old,
    }))

    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(scan.orphans).toHaveLength(2000)
    expect(scan.orphans[0]?.size).toBe(2100)
    expect(scan.orphansCapped).toBe(true)

    const largest = scan.orphans[0]!
    state.objectInfoMap.set(largest.path, { size: 2100, modifiedAt: old })
    await runMaintenanceAction(
      {
        action: 'delete_orphans',
        scanId: scan.scanId,
        candidateIds: [largest.id],
        confirmCount: 1,
        typedConfirm: '1',
      },
      'Admin',
      { canRun: true, accounts: true, files: true }
    )

    const stored = await readStoredScan()
    expect(stored?.orphansTotalCount).toBe(2099)
    // Sizes 1 to 2100: odd folder holds the even sizes, minus the deleted 2100.
    expect(stored?.orphanPrefixes).toEqual([
      { prefix: 'even/', count: 1050, bytes: 1_102_500 },
      { prefix: 'odd/', count: 1049, bytes: 1_101_450 },
    ])
  })

  it('redacts sensitive labels, prefixes, and paths in formatScanForViewer without content.read', async () => {
    const { formatScanForViewer } = await import('@/lib/maintenance/health')
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.listedObjects = [
      {
        path: 'uploads/secretuser/22222222-2222-2222-2222-222222222222/private-report.pdf',
        size: 512,
        modifiedAt: old,
      },
      {
        path: 'uploads/secretuser/22222222-2222-2222-2222-222222222222/in-progress.bin.12345678-1234-1234-1234-1234567890ab.tmp',
        size: 256,
        modifiedAt: old,
      },
    ]
    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    const redacted = formatScanForViewer(scan, {
      canRun: false,
      accounts: false,
      files: false,
    })
    expect(redacted?.orphans[0]?.path).toBeNull()
    expect(redacted?.orphans[0]?.prefix).toBe('upload')
    expect(redacted?.orphanPrefixes).toEqual([])
    expect(redacted?.tempArtifacts[0]?.label).toBe('Temporary upload file')
    expect(redacted?.tempArtifacts[0]?.label).not.toContain('secretuser')
  })

  it('rejects orphan deletion with 409 if storage provider changed after scan', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.listedObjects = [
      {
        path: 'uploads/u1/22222222-2222-2222-2222-222222222222/orphan.bin',
        size: 512,
        modifiedAt: old,
      },
    ]
    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    state.storageProviderKind = 's3'

    await expect(
      runMaintenanceAction(
        {
          action: 'delete_orphans',
          scanId: scan.scanId,
          candidateIds: [scan.orphans[0]!.id],
          confirmCount: 1,
        },
        'Admin',
        { canRun: true, accounts: true, files: true }
      )
    ).rejects.toThrow(/Storage configuration changed/)
  })

  it('scopes historical prefixes in knownUrlIds to records matching the active storage target', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.storageProviderKind = 's3'
    state.users = [
      {
        id: 'u1',
        urlId: 'current-handle',
        avatarStoragePath: null,
        image: null,
        storageUsed: 2,
      },
    ]
    state.files = [
      {
        id: 'f-active',
        name: 'renamed.png',
        path: 'uploads/renamed-active-prefix/11111111-1111-1111-1111-111111111111/renamed.png',
        size: 1,
        uploadedAt: old,
        storageTarget: {
          provider: 's3',
          bucket: 'b',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
      {
        id: 'f-other-bucket',
        name: 'other.png',
        path: 'uploads/old-bucket-prefix/22222222-2222-2222-2222-222222222222/other.png',
        size: 1,
        uploadedAt: old,
        storageTarget: {
          provider: 's3',
          bucket: 'retired-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]
    state.listedObjects = [
      {
        path: 'uploads/renamed-active-prefix/11111111-1111-1111-1111-111111111111/renamed.png',
        size: 1024,
        modifiedAt: old,
      },
    ]

    const scan = await runStorageIntegrityScan({ actorName: 'Admin' })
    expect(scan.missingTotalCount).toBe(0)
    expect(state.lastListedKnownUrlIds?.has('current-handle')).toBe(true)
    expect(state.lastListedKnownUrlIds?.has('renamed-active-prefix')).toBe(true)
    expect(state.lastListedKnownUrlIds?.has('old-bucket-prefix')).toBe(false)
  })
})
