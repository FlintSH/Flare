import { POST as postAction } from '@/app/api/settings/maintenance/actions/route'
import { GET as getDiagnostics } from '@/app/api/settings/maintenance/diagnostics/route'
import { GET as getMaintenance } from '@/app/api/settings/maintenance/route'
import { POST as postScan } from '@/app/api/settings/maintenance/scan/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const mockState = vi.hoisted(() => ({
  sessionUser: null as null | {
    id: string
    name: string
    email: string
    permissions: string[]
    sessionVersion: number
  },
}))

vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: vi.fn(async () =>
    mockState.sessionUser ? { user: mockState.sessionUser } : null
  ),
}))

vi.mock('@/lib/audit', () => ({
  auditRequest: vi.fn(
    async (_req: Request, _opts: unknown, fn: () => Promise<Response>) => fn()
  ),
  recordAudit: vi.fn(async () => {}),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () =>
        mockState.sessionUser
          ? {
              id: mockState.sessionUser.id,
              sessionVersion: mockState.sessionUser.sessionVersion,
            }
          : null
      ),
    },
  },
}))

vi.mock('@/lib/config', () => ({
  getConfig: vi.fn(async () => ({
    settings: {
      general: {
        storage: {
          provider: 's3',
          s3: {
            bucket: 'secret-bucket-name',
            region: 'us-east-1',
            endpoint: 'https://s3.internal.example',
            accessKeyId: 'AKIASECRET123',
            secretAccessKey: 'super-secret-key-do-not-leak',
            forcePathStyle: true,
          },
          quotas: { enabled: true },
        },
        registrations: { enabled: false },
        oidc: { enabled: false },
        mcp: { enabled: false },
        ocr: { enabled: true },
        visualSearch: { enabled: true },
      },
    },
  })),
}))

vi.mock('@/lib/maintenance/health', () => ({
  getMaintenanceSnapshot: vi.fn(
    async (viewer: { canRun: boolean; accounts: boolean; files: boolean }) => ({
      checkedAt: '2026-12-20T16:00:00.000Z',
      canRun: viewer.canRun,
      storageProvider: 's3',
      storageTargetSummary: 'S3 · secret-bucket-name (us-east-1)',
      attention: [],
      systems: {
        checks: [
          {
            id: 'database',
            label: 'PostgreSQL',
            status: 'ok',
            summary: 'Connected · 3 ms · v16',
            latencyMs: 3,
          },
          {
            id: 'public-origin',
            label: 'Public origin & CORS',
            status: 'ok',
            summary: 'https://private.internal.local',
          },
        ],
        database: {
          connected: true,
          latencyMs: 3,
          version: '16',
          sizeBytes: 2048,
          largestTables: [],
        },
        disk: {
          trackedFilesBytes: 1000,
          dataExportsBytes: 0,
          modelsBytes: 0,
          tempUploadsBytes: 0,
          orphansBytes: 512,
          localDiskTotalBytes: null,
          localDiskFreeBytes: null,
        },
        lastProbe: null,
        runtime: {
          flareVersion: '3.2.0',
          commit: 'abc1234',
          nodeVersion: 'v24.0.0',
          uptimeSeconds: 120,
          rssBytes: 1000,
          heapUsedBytes: 500,
          heapTotalBytes: 800,
          heapWarningBytes: 1024 ** 3,
          publicOrigin: 'https://private.internal.local',
          auditRetentionDays: 90,
          auditRetentionError: null,
        },
      },
      queues: [],
      blockedStorageDeletions: [],
      hygiene: {
        videoFrames: {
          cachedCount: 1,
          cachedBytes: 100,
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
      lastScan: {
        scanId: 'scan-1',
        scannedAt: '2026-12-20T15:55:00.000Z',
        expiresAt: '2026-12-20T16:55:00.000Z',
        durationMs: 250,
        provider: 's3',
        targetSummary: 'S3 · secret-bucket-name (us-east-1)',
        graceHours: 24,
        truncated: false,
        objectsScanned: 10,
        referencedObjects: 9,
        referencedBytes: 1000,
        skippedRecentCount: 0,
        skippedSymlinks: 0,
        otherTargetFileCount: 0,
        suspectedUnmount: false,
        suspectedRestore: false,
        restoreReasons: [],
        orphansTotalCount: 1,
        orphansTotalBytes: 512,
        orphansCapped: false,
        orphans: [
          {
            id: 'cand-1',
            category: 'upload',
            size: 512,
            modifiedAt: '2026-12-01T00:00:00.000Z',
            prefix: 'alice/',
            path: viewer.files ? 'uploads/alice/uuid/secret-doc.pdf' : null,
          },
        ],
        orphanPrefixes: [{ prefix: 'alice/', count: 1, bytes: 512 }],
        missingCheckSkipped: false,
        missingTotalCount: 0,
        missingFiles: [],
        tempArtifactsTotalCount: 0,
        tempArtifactsTotalBytes: 0,
        tempArtifacts: [],
        s3MultipartSupported: true,
        quotaDriftCount: 0,
        quotaDriftTotalDeltaMb: 0,
        quotaDrifts: [],
        unrecognizedS3PrefixCount: 0,
        unrecognizedS3Prefixes: [],
        delta: null,
      },
      history: [],
    })
  ),
  formatScanForViewer: vi.fn((scan) => scan),
}))

describe('maintenance API routes and diagnostics redaction', () => {
  beforeEach(() => {
    mockState.sessionUser = null
  })

  it('rejects unauthenticated and bearer-token requests', async () => {
    const res1 = await getMaintenance(
      new Request('http://localhost:3000/api/settings/maintenance')
    )
    expect(res1.status).toBe(401)

    mockState.sessionUser = {
      id: 'admin-1',
      name: 'Admin',
      email: 'admin@example.com',
      permissions: ['administrator'],
      sessionVersion: 1,
    }
    const res2 = await getMaintenance(
      new Request('http://localhost:3000/api/settings/maintenance', {
        headers: { Authorization: 'Bearer flare_token_123' },
      })
    )
    expect(res2.status).toBe(401)
  })

  it('allows settings.read on GET with path redaction, but blocks scan and actions for non-admins', async () => {
    mockState.sessionUser = {
      id: 'reader-1',
      name: 'Reader',
      email: 'reader@example.com',
      permissions: ['settings.read'],
      sessionVersion: 1,
    }

    const getRes = await getMaintenance(
      new Request('http://localhost:3000/api/settings/maintenance')
    )
    expect(getRes.status).toBe(200)
    const body = await getRes.json()
    expect(body.canRun).toBe(false)
    expect(body.lastScan.orphans[0].path).toBeNull()

    const scanRes = await postScan(
      new Request('http://localhost:3000/api/settings/maintenance/scan', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: '{}',
      })
    )
    expect(scanRes.status).toBe(403)

    const actRes = await postAction(
      new Request('http://localhost:3000/api/settings/maintenance/actions', {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ action: 'probe_storage' }),
      })
    )
    expect(actRes.status).toBe(403)
    // No narrower permission opens either.
    expect(ADMIN_PERMISSIONS.runMaintenance).toEqual(['administrator'])
  })

  it('redacts secrets, bucket names, origins, and file paths from diagnostics export', async () => {
    mockState.sessionUser = {
      id: 'reader-1',
      name: 'Reader',
      email: 'reader@example.com',
      permissions: ['settings.read'],
      sessionVersion: 1,
    }

    const res = await getDiagnostics(
      new Request(
        'http://localhost:3000/api/settings/maintenance/diagnostics?download=1'
      )
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain(
      'flare-diagnostics-'
    )
    const text = await res.text()
    expect(text).not.toContain('AKIASECRET123')
    expect(text).not.toContain('super-secret-key-do-not-leak')
    expect(text).not.toContain('secret-bucket-name')
    expect(text).not.toContain('secret-doc.pdf')
    expect(text).not.toContain('private.internal.local')
    expect(text).toContain('"storageProvider": "s3"')
    expect(text).toContain('"orphansTotalCount": 1')
  })
})
