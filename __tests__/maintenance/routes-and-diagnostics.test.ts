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
    async (viewer: { canRun: boolean; files: boolean }) => ({
      canRun: viewer.canRun,
      storageProvider: 's3',
      storageTargetSummary: 'S3 · secret-bucket-name (us-east-1)',
      systems: {
        checks: [
          {
            id: 'public-origin',
            status: 'ok',
            summary: 'https://private.internal.local',
          },
        ],
        database: {},
        runtime: { publicOrigin: 'https://private.internal.local' },
      },
      queues: [],
      lastScan: {
        targetSummary: 'S3 · secret-bucket-name (us-east-1)',
        orphansTotalCount: 1,
        orphans: [
          { path: viewer.files ? 'uploads/alice/uuid/secret-doc.pdf' : null },
        ],
      },
    })
  ),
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
