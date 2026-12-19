import { NextRequest } from 'next/server'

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
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('tokens')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('next-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-auth')>()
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

    let filesRoute: typeof import('@/app/api/files/route')
    let timelineRoute: typeof import('@/app/api/files/timeline/route')
    let typesRoute: typeof import('@/app/api/files/types/route')
    let chunksRoute: typeof import('@/app/api/files/chunks/route')
    let chunkIdRoute: typeof import('@/app/api/files/chunks/[uploadId]/route')
    let chunkPartRoute: typeof import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    let chunkCompleteRoute: typeof import('@/app/api/files/chunks/[uploadId]/complete/route')
    let urlsRoute: typeof import('@/app/api/urls/route')
    let urlIdRoute: typeof import('@/app/api/urls/[id]/route')
    let integrationsRoute: typeof import('@/app/api/integrations/route')
    let usersRoute: typeof import('@/app/api/users/route')
    let rolesRoute: typeof import('@/app/api/roles/route')
    let auditRoute: typeof import('@/app/api/audit/route')
    let settingsRoute: typeof import('@/app/api/settings/route')
    let invitesRoute: typeof import('@/app/api/invites/route')
    let sessionsRoute: typeof import('@/app/api/profile/sessions/route')

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', matrixDbUrl!)
      vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
      vi.stubEnv(
        'NEXTAUTH_SECRET',
        'matrix-test-secret-do-not-use-outside-tests'
      )

      const prismaMod = await import('@/lib/database/prisma')
      prisma = prismaMod.prisma

      filesRoute = await import('@/app/api/files/route')
      timelineRoute = await import('@/app/api/files/timeline/route')
      typesRoute = await import('@/app/api/files/types/route')
      chunksRoute = await import('@/app/api/files/chunks/route')
      chunkIdRoute = await import('@/app/api/files/chunks/[uploadId]/route')
      chunkPartRoute =
        await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
      chunkCompleteRoute =
        await import('@/app/api/files/chunks/[uploadId]/complete/route')
      urlsRoute = await import('@/app/api/urls/route')
      urlIdRoute = await import('@/app/api/urls/[id]/route')
      integrationsRoute = await import('@/app/api/integrations/route')
      usersRoute = await import('@/app/api/users/route')
      rolesRoute = await import('@/app/api/roles/route')
      auditRoute = await import('@/app/api/audit/route')
      settingsRoute = await import('@/app/api/settings/route')
      invitesRoute = await import('@/app/api/invites/route')
      sessionsRoute = await import('@/app/api/profile/sessions/route')
    })

    beforeEach(async () => {
      currentSession = null
      world = await resetMatrixDatabase(prisma, {
        mcpEnabled: true,
        mcpAdministration: true,
      })
    })

    afterAll(async () => {
      await rm(join(process.cwd(), 'uploads', 'own01'), {
        recursive: true,
        force: true,
      }).catch(() => {})
      await rm(join(process.cwd(), 'tmp', 'uploads'), {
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

      const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` })

      // 1. files:read routes (/api/files GET, /api/files/timeline GET, /api/files/types GET)
      for (const [label, call] of [
        [
          'GET /api/files',
          (tok: string) =>
            filesRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
                headers: bearer(tok),
              })
            ),
        ],
        [
          'GET /api/files/timeline',
          (tok: string) =>
            timelineRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/files/timeline`, {
                headers: bearer(tok),
              })
            ),
        ],
        [
          'GET /api/files/types',
          (tok: string) =>
            typesRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/files/types`, {
                headers: bearer(tok),
              })
            ),
        ],
      ] as const) {
        expect((await call(tokRead)).status, `${label} valid`).toBe(200)
        expect((await call(tokUpload)).status, `${label} wrong scope`).toBe(401)
        expect((await call(tokUrlsRead)).status, `${label} wrong scope 2`).toBe(
          401
        )
        expect((await call(tokRevoked)).status, `${label} revoked`).toBe(401)
        expect((await call(tokExpired)).status, `${label} expired`).toBe(401)
        expect((await call(agentTok)).status, `${label} mcp oauth`).toBe(401)
      }

      // 2. files:upload direct upload (POST /api/files) & chunk lifecycle (8 chunk endpoints)
      const uploadForm = () => {
        const fd = new FormData()
        fd.append(
          'file',
          new File(['hello-token'], 'tok.txt', { type: 'text/plain' })
        )
        return fd
      }
      expect(
        (
          await filesRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
              method: 'POST',
              headers: bearer(tokRead),
              body: uploadForm(),
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await filesRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
              method: 'POST',
              headers: bearer(tokUpload),
              body: uploadForm(),
            })
          )
        ).status
      ).toBe(200)

      // Initialize chunk upload as owner with files:upload
      expect(
        (
          await chunksRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks`, {
              method: 'POST',
              headers: {
                ...bearer(tokRead),
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                filename: 'chunked.txt',
                mimeType: 'text/plain',
                size: 11,
              }),
            })
          )
        ).status
      ).toBe(401)

      const initRes = await chunksRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks`, {
          method: 'POST',
          headers: {
            ...bearer(tokUpload),
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            filename: 'chunked.txt',
            mimeType: 'text/plain',
            size: 11,
          }),
        })
      )
      expect(initRes.status).toBe(200)
      const uploadId = (await initRes.json()).data.uploadId as string

      // Chunk routes reject wrong scope (tokRead) AND reject other user's files:upload token (IDOR -> 404)
      expect(
        (
          await chunkIdRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks/${uploadId}`, {
              headers: bearer(tokRead),
            }),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(401)
      expect(
        (
          await chunkIdRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks/${uploadId}`, {
              headers: bearer(tokOtherUpload),
            }),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunksRoute.GET(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/files/chunks?uploadId=${uploadId}&partNumber=1`,
              { headers: bearer(tokOtherUpload) }
            )
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunkPartRoute.GET(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/files/chunks/${uploadId}/part/1`,
              { headers: bearer(tokOtherUpload) }
            ),
            { params: Promise.resolve({ uploadId, partNumber: '1' }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunkPartRoute.PUT(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/files/chunks/${uploadId}/part/1`,
              {
                method: 'PUT',
                headers: bearer(tokOtherUpload),
                body: 'hijack-data',
              }
            ),
            { params: Promise.resolve({ uploadId, partNumber: '1' }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunkCompleteRoute.POST(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/files/chunks/${uploadId}/complete`,
              {
                method: 'POST',
                headers: {
                  ...bearer(tokOtherUpload),
                  'content-type': 'application/json',
                },
                body: JSON.stringify({
                  parts: [{ PartNumber: 1, ETag: '"fake"' }],
                }),
              }
            ),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunksRoute.PUT(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks`, {
              method: 'PUT',
              headers: {
                ...bearer(tokOtherUpload),
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                uploadId,
                parts: [{ PartNumber: 1, ETag: '"fake"' }],
              }),
            })
          )
        ).status
      ).toBe(404)
      expect(
        (
          await chunkIdRoute.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks/${uploadId}`, {
              method: 'DELETE',
              headers: bearer(tokOtherUpload),
            }),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(404)

      // Owner inspects, uploads part, and cancels cleanly
      expect(
        (
          await chunkIdRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks/${uploadId}`, {
              headers: bearer(tokUpload),
            }),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(200)
      expect(
        (
          await chunkPartRoute.PUT(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/files/chunks/${uploadId}/part/1`,
              {
                method: 'PUT',
                headers: bearer(tokUpload),
                body: 'hello-chunk',
              }
            ),
            { params: Promise.resolve({ uploadId, partNumber: '1' }) }
          )
        ).status
      ).toBe(200)
      expect(
        (
          await chunkIdRoute.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/chunks/${uploadId}`, {
              method: 'DELETE',
              headers: bearer(tokUpload),
            }),
            { params: Promise.resolve({ uploadId }) }
          )
        ).status
      ).toBe(200)

      // 3. urls:read and urls:write
      expect(
        (
          await urlsRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/urls`, {
              headers: bearer(tokUrlsRead),
            })
          )
        ).status
      ).toBe(200)
      expect(
        (
          await urlsRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/urls`, {
              headers: bearer(tokUrlsWrite),
            })
          )
        ).status
      ).toBe(401)
      const createdUrl = await urlsRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/urls`, {
          method: 'POST',
          headers: {
            ...bearer(tokUrlsWrite),
            'content-type': 'application/json',
          },
          body: JSON.stringify({ url: 'https://example.test/scoped' }),
        })
      )
      expect([200, 201]).toContain(createdUrl.status)
      const urlId = (await createdUrl.json()).data.id as string
      expect(
        (
          await urlIdRoute.PATCH(
            new NextRequest(`${MATRIX_ORIGIN}/api/urls/${urlId}`, {
              method: 'PATCH',
              headers: {
                ...bearer(tokUrlsRead),
                'content-type': 'application/json',
              },
              body: JSON.stringify({ url: 'https://example.test/new' }),
            }),
            { params: Promise.resolve({ id: urlId }) }
          )
        ).status
      ).toBe(401)
      expect(
        (
          await urlIdRoute.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/urls/${urlId}`, {
              method: 'DELETE',
              headers: bearer(tokUrlsWrite),
            }),
            { params: Promise.resolve({ id: urlId }) }
          )
        ).status
      ).toBe(204)

      // 4. Role permission revocation immediately blocks valid scoped token with 403
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'files.read'),
        },
      })
      expect(
        (
          await filesRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
              headers: bearer(tokRead),
            })
          )
        ).status
      ).toBe(403)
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

      for (const [label, secret] of creds) {
        const headers = { authorization: `Bearer ${secret}` }
        expect(
          (
            await integrationsRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/integrations`, { headers })
            )
          ).status,
          `${label} /api/integrations`
        ).toBe(401)
        expect(
          (
            await usersRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/users`, { headers })
            )
          ).status,
          `${label} /api/users`
        ).toBe(401)
        expect(
          (
            await rolesRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/roles`, { headers })
            )
          ).status,
          `${label} /api/roles`
        ).toBe(401)
        expect(
          (
            await auditRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/audit`, { headers })
            )
          ).status,
          `${label} /api/audit`
        ).toBe(401)
        expect(
          (
            await invitesRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/invites`, { headers })
            )
          ).status,
          `${label} /api/invites`
        ).toBe(401)
        expect(
          (
            await sessionsRoute.GET(
              new NextRequest(`${MATRIX_ORIGIN}/api/profile/sessions`, {
                headers,
              })
            )
          ).status,
          `${label} /api/profile/sessions`
        ).toBe(401)
        expect(
          (
            await settingsRoute.PATCH(
              new NextRequest(`${MATRIX_ORIGIN}/api/settings`, {
                method: 'PATCH',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({
                  settings: { general: { credits: { showFooter: false } } },
                }),
              })
            )
          ).status,
          `${label} PATCH /api/settings`
        ).toBe(401)

        // GET /api/settings with bearer token returns public projection ONLY (never full admin settings)
        const settingsGet = await settingsRoute.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings`, { headers })
        )
        expect(settingsGet.status).toBe(200)
        const settingsBody = await settingsGet.json()
        expect(settingsBody.data.settings.general.storage).toBeUndefined()
        expect(settingsBody.data.settings.general.oidc).toBeUndefined()
        expect(settingsBody.data.settings.email).toBeUndefined()
      }

      // Sanity check: admin browser session DOES get 200 on admin routes
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      expect(
        (await usersRoute.GET(new NextRequest(`${MATRIX_ORIGIN}/api/users`)))
          .status
      ).toBe(200)
    })
  }
)
