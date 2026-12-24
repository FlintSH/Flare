import type { PrismaClient } from '@prisma/client'
import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { requiredApiScope } from '@/lib/integrations/bearer-routes'
import { ALL_PERMISSIONS, DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import {
  MATRIX_ORIGIN,
  type MatrixWorld,
  createAgentAccessToken,
  createNamedToken,
  loadMatrixApp,
  matrixOwnerUrlId,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  send,
  sessionFor,
  status,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('tokens')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('@/lib/auth/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/server')>()
  return {
    ...actual,
    getServerSession: vi.fn(async () => currentSession),
  }
})

describeMatrix(
  'access matrix: named token scopes and credential boundaries',
  () => {
    let prisma: PrismaClient
    let world: MatrixWorld

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', matrixDbUrl!)
      vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
      vi.stubEnv(
        'NEXTAUTH_SECRET',
        'matrix-test-secret-do-not-use-outside-tests'
      )

      prisma = (await import('@/lib/database/prisma')).prisma
      await loadMatrixApp()
    })

    beforeEach(async () => {
      currentSession = null
      world = await resetMatrixDatabase(prisma, {
        mcpEnabled: true,
        mcpAdministration: true,
      })
    })

    afterAll(async () => {
      await rm(join(process.cwd(), 'uploads', matrixOwnerUrlId()), {
        recursive: true,
        force: true,
      }).catch(() => {})
      if (prisma) await prisma.$disconnect()
    })

    it('matches every operation in docs/site/public/openapi.json to bearer-routes requiredApiScope', () => {
      const openapi = JSON.parse(
        readFileSync(
          join(process.cwd(), 'docs/site/public/openapi.json'),
          'utf8'
        )
      ) as {
        paths: Record<
          string,
          Record<
            string,
            {
              'x-flare-scope'?: string
              security?: Array<Record<string, string[]>>
            }
          >
        >
      }

      const samplePath = (template: string) =>
        template
          .replace('{uploadId}', 'abc123')
          .replace('{partNumber}', '1')
          .replace('{id}', 'item123')

      const checked: string[] = []
      for (const [pathTemplate, methods] of Object.entries(openapi.paths)) {
        for (const [method, op] of Object.entries(methods)) {
          const upper = method.toUpperCase()
          if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(upper))
            continue
          const scope =
            op['x-flare-scope'] ??
            op.security?.flatMap((s) => Object.values(s).flat())[0]
          if (!scope) continue
          const actual = requiredApiScope(upper, samplePath(pathTemplate))
          expect(actual, `${upper} ${pathTemplate}`).toBe(scope)
          checked.push(`${upper} ${pathTemplate} -> ${scope}`)
        }
      }
      expect(checked.length).toBeGreaterThanOrEqual(15)
    })

    it('enforces exact scopes, revocation, expiry, role permissions, and ownership across all 16 named-token routes', async () => {
      const tokRead = 'flr_matrix_scope_files_read_0123456789'
      const tokUpload = 'flr_matrix_scope_files_upload_0123456789'
      const tokUrlsRead = 'flr_matrix_scope_urls_read_0123456789'
      const tokUrlsWrite = 'flr_matrix_scope_urls_write_0123456789'
      const tokRevoked = 'flr_matrix_scope_revoked_0123456789'
      const tokExpired = 'flr_matrix_scope_expired_0123456789'
      const tokOtherUpload = 'flr_matrix_scope_other_upload_0123456789'
      const agentTok = 'fla_matrix_agent_cannot_hit_rest_0123456789'

      await createNamedToken(prisma, world.users.owner.id, tokRead, [
        'files:read',
      ])
      await createNamedToken(prisma, world.users.owner.id, tokUpload, [
        'files:upload',
      ])
      await createNamedToken(prisma, world.users.owner.id, tokUrlsRead, [
        'urls:read',
      ])
      await createNamedToken(prisma, world.users.owner.id, tokUrlsWrite, [
        'urls:write',
      ])
      await createNamedToken(
        prisma,
        world.users.owner.id,
        tokRevoked,
        ['files:read', 'files:upload', 'urls:read', 'urls:write'],
        { revokedAt: new Date(Date.now() - 1000) }
      )
      await createNamedToken(
        prisma,
        world.users.owner.id,
        tokExpired,
        ['files:read', 'files:upload', 'urls:read', 'urls:write'],
        { expiresAt: new Date(Date.now() - 1000) }
      )
      await createNamedToken(prisma, world.users.other.id, tokOtherUpload, [
        'files:upload',
      ])
      await createAgentAccessToken(prisma, world.users.owner.id, agentTok, [
        'files:read',
        'files:upload',
        'urls:read',
        'urls:write',
      ])

      // files:read
      for (const path of [
        '/api/files',
        '/api/files/timeline',
        '/api/files/types',
      ]) {
        for (const [label, token, expected] of [
          ['valid', tokRead, 200],
          ['wrong scope', tokUpload, 401],
          ['wrong scope 2', tokUrlsRead, 401],
          ['revoked', tokRevoked, 401],
          ['expired', tokExpired, 401],
          ['mcp oauth', agentTok, 401],
        ] as const) {
          expect(await status('GET', path, { token }), `${path} ${label}`).toBe(
            expected
          )
        }
      }

      // files:upload direct upload (POST /api/files) & chunk lifecycle (8 chunk endpoints)
      const uploadForm = () => {
        const fd = new FormData()
        fd.append(
          'file',
          new File(['hello-token'], 'tok.txt', { type: 'text/plain' })
        )
        return fd
      }
      expect(
        await status('POST', '/api/files', {
          token: tokRead,
          body: uploadForm(),
        })
      ).toBe(401)
      expect(
        await status('POST', '/api/files', {
          token: tokUpload,
          body: uploadForm(),
        })
      ).toBe(200)

      // Initialize chunk upload as owner with files:upload
      expect(
        await status('POST', '/api/files/chunks', {
          json: { filename: 'chunked.txt', mimeType: 'text/plain', size: 11 },
          token: tokRead,
        })
      ).toBe(401)

      const initRes = await send('POST', '/api/files/chunks', {
        json: { filename: 'chunked.txt', mimeType: 'text/plain', size: 11 },
        token: tokUpload,
      })
      expect(initRes.status).toBe(200)
      const uploadId = (await initRes.json()).data.uploadId as string

      // Chunk routes reject wrong scope (tokRead) AND reject other user's files:upload token (IDOR -> 404)
      expect(
        await status('GET', `/api/files/chunks/${uploadId}`, { token: tokRead })
      ).toBe(401)
      expect(
        await status('GET', `/api/files/chunks/${uploadId}`, {
          token: tokOtherUpload,
        })
      ).toBe(404)
      expect(
        await status(
          'GET',
          `/api/files/chunks?uploadId=${uploadId}&partNumber=1`,
          { token: tokOtherUpload }
        )
      ).toBe(404)
      expect(
        await status('GET', `/api/files/chunks/${uploadId}/part/1`, {
          token: tokOtherUpload,
        })
      ).toBe(404)
      expect(
        await status('PUT', `/api/files/chunks/${uploadId}/part/1`, {
          token: tokOtherUpload,
          body: 'hijack-data',
        })
      ).toBe(404)
      expect(
        await status('POST', `/api/files/chunks/${uploadId}/complete`, {
          json: { parts: [{ PartNumber: 1, ETag: '"fake"' }] },
          token: tokOtherUpload,
        })
      ).toBe(404)
      expect(
        await status('PUT', '/api/files/chunks', {
          json: { uploadId, parts: [{ PartNumber: 1, ETag: '"fake"' }] },
          token: tokOtherUpload,
        })
      ).toBe(404)
      expect(
        await status('DELETE', `/api/files/chunks/${uploadId}`, {
          token: tokOtherUpload,
        })
      ).toBe(404)

      // Owner inspects, uploads part, and cancels cleanly
      expect(
        await status('GET', `/api/files/chunks/${uploadId}`, {
          token: tokUpload,
        })
      ).toBe(200)
      expect(
        await status('PUT', `/api/files/chunks/${uploadId}/part/1`, {
          token: tokUpload,
          body: 'hello-chunk',
        })
      ).toBe(200)
      expect(
        await status('DELETE', `/api/files/chunks/${uploadId}`, {
          token: tokUpload,
        })
      ).toBe(200)

      // urls:read and urls:write
      expect(await status('GET', '/api/urls', { token: tokUrlsRead })).toBe(200)
      expect(await status('GET', '/api/urls', { token: tokUrlsWrite })).toBe(
        401
      )
      const createdUrl = await send('POST', '/api/urls', {
        json: { url: 'https://example.test/scoped' },
        token: tokUrlsWrite,
      })
      expect(createdUrl.status).toBe(200)
      const urlId = (await createdUrl.json()).data.id as string
      expect(
        await status('PATCH', `/api/urls/${urlId}`, {
          json: { url: 'https://example.test/new' },
          token: tokUrlsRead,
        })
      ).toBe(401)
      expect(
        await status('DELETE', `/api/urls/${urlId}`, { token: tokUrlsWrite })
      ).toBe(204)

      // Role permission revocation immediately blocks valid scoped token with 403
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'files.read'),
        },
      })
      expect(await status('GET', '/api/files', { token: tokRead })).toBe(403)
    })

    it('rejects admin-scoped named tokens, OAuth tokens, and legacy upload tokens on session-only and admin routes', async () => {
      const adminNamedTok = 'flr_matrix_admin_named_token_0123456789'
      const adminAgentBearer = 'fla_matrix_admin_oauth_token_0123456789'
      await createNamedToken(
        prisma,
        world.users.admin.id,
        adminNamedTok,
        [
          'mcp',
          'files:read',
          'files:upload',
          'admin:read',
          'admin:users',
          'admin:content',
          'admin:settings',
        ],
        { expiresAt: new Date(Date.now() + 3_600_000) }
      )
      await createAgentAccessToken(
        prisma,
        world.users.admin.id,
        adminAgentBearer,
        ['admin:read', 'admin:users', 'admin:content', 'admin:settings']
      )

      const creds = [
        ['named admin token', adminNamedTok],
        ['oauth admin token', adminAgentBearer],
        ['legacy admin upload token', world.users.admin.uploadToken],
      ] as const

      for (const [label, token] of creds) {
        for (const path of [
          '/api/integrations',
          '/api/users',
          '/api/roles',
          '/api/audit',
          '/api/invites',
          '/api/profile/sessions',
        ]) {
          expect(await status('GET', path, { token }), `${label} ${path}`).toBe(
            401
          )
        }
        expect(
          await status('PATCH', '/api/settings', {
            json: { settings: { general: { credits: { showFooter: false } } } },
            token,
          }),
          `${label} PATCH /api/settings`
        ).toBe(401)

        // GET /api/settings with bearer token returns public projection ONLY (never full admin settings)
        const settingsGet = await send('GET', '/api/settings', { token })
        expect(settingsGet.status).toBe(200)
        const settingsBody = await settingsGet.json()
        expect(settingsBody.data.settings.general.storage).toBeUndefined()
        expect(settingsBody.data.settings.general.oidc).toBeUndefined()
        expect(settingsBody.data.settings.email).toBeUndefined()
      }

      // Sanity check: admin browser session DOES get 200 on admin routes
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      expect(await status('GET', '/api/users')).toBe(200)
    })
  }
)
