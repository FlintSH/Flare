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
  storageProviderKind: 'local' as 'local' | 's3',
  mostFilesRead: 0,
}))

vi.mock('@/lib/database/locks', () => ({
  lockMaintenance: vi.fn(async () => {}),
  lockUserRow: vi.fn(async () => {}),
}))

vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }))

vi.mock('@/lib/config', async () => {
  const { instanceConfig } = await import('./mocks')
  return {
    getConfig: vi.fn(async () =>
      instanceConfig(state.storageProviderKind, 'b')
    ),
  }
})

vi.mock('@/lib/storage', async () => {
  const { storageTarget } = await import('./mocks')
  return {
    getStorageProvider: vi.fn(async () => ({
      kind: state.storageProviderKind,
      target: storageTarget(state.storageProviderKind, 'b'),
      listObjects: vi.fn(
        async (opts?: { knownUrlIds?: ReadonlySet<string> }) => {
          state.lastListedKnownUrlIds = opts?.knownUrlIds ?? null
          return {
            objects: state.listedObjects,
            truncated: false,
            skippedSymlinks: 0,
            unrecognizedPrefixes: [],
          }
        }
      ),
      getObjectInfo: vi.fn(async (path: string) =>
        state.objectInfoMap.has(path) ? state.objectInfoMap.get(path)! : null
      ),
      deleteFile: vi.fn(async (path: string) => {
        state.deletedPaths.push(path)
      }),
      pruneEmptyDirectories: vi.fn(async () => {}),
    })),
    StorageSettingsError: class extends Error {},
  }
})

vi.mock('@/lib/maintenance/health', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/maintenance/health')>()),
  getMaintenanceSnapshot: vi.fn(async () => ({})),
}))

vi.mock('@/lib/database/prisma', async () => {
  const { configTable } = await import('./mocks')
  const tx = {
    config: configTable(state.configStore),
    file: {
      findMany: vi.fn(
        async ({
          where,
          take,
        }: {
          where: { id: { gt?: string; in?: string[] } }
          take?: number
        }) => {
          const { gt, in: listed } = where.id
          const rows = (
            listed
              ? state.files
                  .filter((file) => listed.includes(file.id))
                  .sort(
                    (a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime()
                  )
              : state.files
                  .filter((file) => file.id > gt!)
                  .sort((a, b) => (a.id < b.id ? -1 : 1))
          ).slice(0, take)
          state.mostFilesRead = Math.max(state.mostFilesRead, rows.length)
          return rows
        }
      ),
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
    event: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) =>
      sql.join('').includes('split_part')
        ? state.files
        : state.users.map(({ id }) => ({ id }))
    ),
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

    const scan = await runStorageIntegrityScan()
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

    const skippedRes = await runMaintenanceAction({
      action: 'delete_orphans',
      scanId: scan.scanId,
      candidateIds: [scan.orphans[0]!.id],
    })
    expect(skippedRes.affected).toBe(0)
    expect(skippedRes.skipped).toBe(1)
    expect(state.deletedPaths).toEqual([])

    // Remove the live reference: deletion now proceeds and removes the orphan.
    state.liveReferencedPaths.clear()
    const deletedRes = await runMaintenanceAction({
      action: 'delete_orphans',
      scanId: scan.scanId,
      candidateIds: [scan.orphans[0]!.id],
    })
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

    const scan = await runStorageIntegrityScan()
    expect(scan.suspectedRestore).toBe(true)

    await expect(
      runMaintenanceAction({
        action: 'delete_orphans',
        scanId: scan.scanId,
        candidateIds: [scan.orphans[0]!.id],
      })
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

    const scan = await runStorageIntegrityScan()
    expect(scan.suspectedUnmount).toBe(true)
    expect(scan.missingTotalCount).toBe(1)

    await expect(
      runMaintenanceAction({
        action: 'remove_missing_files',
        scanId: scan.scanId,
        fileIds: ['f1'],
      })
    ).rejects.toThrow(/blocked while storage may be unmounted/)

    // Also test wrong-mount scenario: 1 active file missing (100% > 50% => suspectedUnmount) + 1 unrelated orphan.
    state.listedObjects = [
      {
        path: 'uploads/other/22222222-2222-2222-2222-222222222222/other.bin',
        size: 512,
        modifiedAt: old,
      },
    ]
    const wrongMountScan = await runStorageIntegrityScan()
    expect(wrongMountScan.suspectedUnmount).toBe(true)
    expect(wrongMountScan.orphans).toHaveLength(1)
    await expect(
      runMaintenanceAction({
        action: 'delete_orphans',
        scanId: wrongMountScan.scanId,
        candidateIds: [wrongMountScan.orphans[0]!.id],
      })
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
    const emptyDbScan = await runStorageIntegrityScan()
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
    const unreferencedTargetScan = await runStorageIntegrityScan()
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
    const legacyScan = await runStorageIntegrityScan()
    expect(legacyScan.unknownTargetFileCount).toBe(1)
    expect(legacyScan.missingTotalCount).toBe(0)
    expect(legacyScan.suspectedUnmount).toBe(false)
  })

  it('reads a large library a page at a time and lists the newest missing files', async () => {
    const old = Date.now() - 48 * 60 * 60 * 1000
    const pathOf = (id: string) =>
      `uploads/u1/11111111-1111-1111-1111-111111111111/${id}.txt`
    // Every tenth file has no object: 1,200 of 12,000 over three pages.
    state.files = Array.from({ length: 12_000 }, (_, i) => {
      const id = `f${String(i).padStart(5, '0')}`
      return {
        id,
        name: `${id}.txt`,
        path: pathOf(id),
        size: 1,
        uploadedAt: new Date(old - ((i * 7919) % 12_000) * 1000),
        storageTarget: { provider: 'local' },
        userId: 'u1',
        user: { name: 'User', email: null },
      }
    })
    const missing = state.files.filter((_, i) => i % 10 === 0)
    state.listedObjects = state.files
      .filter((_, i) => i % 10 !== 0)
      .map(({ path }) => ({ path, size: 1, modifiedAt: new Date(old) }))
    state.mostFilesRead = 0

    const scan = await runStorageIntegrityScan()
    expect(scan.referencedObjects).toBe(10_800)
    expect(scan.orphansTotalCount).toBe(0)
    expect(scan.missingTotalCount).toBe(1200)
    expect(scan.missingFiles.map(({ fileId }) => fileId)).toEqual(
      missing
        .toSorted((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())
        .slice(0, 500)
        .map(({ id }) => id)
    )
    expect(state.mostFilesRead).toBe(5000)
  })

  it('lists the largest orphans and keeps folder counts for the ones it does not list', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.listedObjects = Array.from({ length: 2100 }, (_, i) => ({
      path: `uploads/${i % 2 ? 'odd' : 'even'}/22222222-2222-2222-2222-222222222222/${i}.bin`,
      size: i + 1,
      modifiedAt: old,
    }))

    const scan = await runStorageIntegrityScan()
    expect(scan.orphans).toHaveLength(2000)
    expect(scan.orphans[0]?.size).toBe(2100)

    const largest = scan.orphans[0]!
    state.objectInfoMap.set(largest.path, { size: 2100, modifiedAt: old })
    await runMaintenanceAction({
      action: 'delete_orphans',
      scanId: scan.scanId,
      candidateIds: [largest.id],
      typedConfirm: '1',
    })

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
    const scan = await runStorageIntegrityScan()
    const redacted = formatScanForViewer(scan, {
      canRun: false,
      accounts: false,
      files: false,
    })
    expect(redacted?.orphans[0]?.path).toBeNull()
    expect(redacted?.orphans[0]?.prefix).toBe('upload')
    expect(redacted?.orphanPrefixes).toEqual([])
    expect(redacted?.tempArtifacts[0]?.label).toBe('Temporary upload file')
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
    const scan = await runStorageIntegrityScan()
    state.storageProviderKind = 's3'

    await expect(
      runMaintenanceAction({
        action: 'delete_orphans',
        scanId: scan.scanId,
        candidateIds: [scan.orphans[0]!.id],
      })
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

    const scan = await runStorageIntegrityScan()
    expect(scan.missingTotalCount).toBe(0)
    expect(state.lastListedKnownUrlIds?.has('current-handle')).toBe(true)
    expect(state.lastListedKnownUrlIds?.has('renamed-active-prefix')).toBe(true)
    expect(state.lastListedKnownUrlIds?.has('old-bucket-prefix')).toBe(false)
  })

  it('removes the record of a file that is gone, keeps one that came back, and corrects the account total', async () => {
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    state.users = [
      {
        id: 'u1',
        urlId: 'u1',
        avatarStoragePath: null,
        image: null,
        storageUsed: 7,
      },
    ]
    state.files = ['gone', 'back', 'here', 'there'].map((id) => ({
      id,
      name: `${id}.txt`,
      path: `uploads/u1/11111111-1111-1111-1111-111111111111/${id}.txt`,
      size: 1,
      uploadedAt: old,
      storageTarget: { provider: 'local' },
      userId: 'u1',
      user: { name: 'User', email: null },
    }))
    const object = { size: 1024, modifiedAt: old }
    state.listedObjects = state.files
      .slice(2)
      .map(({ path }) => ({ path, ...object }))
    const scan = await runStorageIntegrityScan()
    expect(scan.missingFiles.map(({ fileId }) => fileId).toSorted()).toEqual([
      'back',
      'gone',
    ])
    state.objectInfoMap.set(state.files[1]!.path, object)

    const result = await runMaintenanceAction({
      action: 'remove_missing_files',
      scanId: scan.scanId,
      fileIds: ['gone', 'back'],
    })

    expect(result).toMatchObject({ affected: 1, skipped: 1, failed: 0 })
    expect(state.files.map(({ id }) => id)).toEqual(['back', 'here', 'there'])
    expect(state.users[0]!.storageUsed).toBe(3)
  })

  it('recalculates an account total from its files', async () => {
    const user = { avatarStoragePath: null, image: null }
    state.users = [
      { ...user, id: 'u1', urlId: 'u1', storageUsed: -2 },
      { ...user, id: 'u2', urlId: 'u2', storageUsed: 0 },
    ]
    state.files = [
      {
        id: 'f1',
        name: 'a.txt',
        path: 'uploads/u1/11111111-1111-1111-1111-111111111111/a.txt',
        size: 3,
        uploadedAt: new Date(),
        storageTarget: { provider: 'local' },
        userId: 'u1',
        user: { name: 'User', email: null },
      },
    ]

    const result = await runMaintenanceAction({ action: 'recalculate_quotas' })

    expect(result.affected).toBe(1)
    expect(state.users.map(({ storageUsed }) => storageUsed)).toEqual([3, 0])
  })
})
