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

import type { AuditedClient } from '@/lib/audit/prisma'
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
import { tokenContract } from './openapi'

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
    let prisma: AuditedClient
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

    it('matches OpenAPI on success, revoked tokens and lost permissions for every named-token operation', async () => {
      const token = 'flr_matrix_handbook_active_0123456789'
      const revoked = 'flr_matrix_handbook_revoked_0987654321'
      const scopes = ['files:read', 'files:upload', 'urls:read', 'urls:write']
      await createNamedToken(prisma, world.users.owner.id, token, scopes)
      await createNamedToken(prisma, world.users.owner.id, revoked, scopes, {
        revokedAt: new Date(0),
      })
      const { request, checkRevokedRole } = tokenContract(token, revoked)

      const files = '/api/files'
      const body = new FormData()
      body.set(
        'file',
        new File(['sample'], 'field-notes.txt', { type: 'text/plain' })
      )
      await request('POST', files, { body })
      await request('GET', files + '?limit=1&search=field-notes')
      await request('GET', files + '/types')
      await request('GET', files + '/timeline')
      await request('GET', files + '/timeline?sortBy=smallest')
      await request('GET', files + '/timeline?groupBy=bogus', {}, 400)

      const chunks = files + '/chunks'
      for (const mode of ['dedicated', 'compatibility', 'cancel']) {
        const {
          data: { uploadId },
        } = await request('POST', chunks, {
          json: {
            filename: mode + '.txt',
            mimeType: 'text/plain',
            size: 6,
            partSize: 3,
          },
        })
        expect(uploadId).toMatch(/^[a-z0-9]+$/)
        try {
          const session = chunks + '/' + uploadId
          const partUrl = session + '/part/1'
          const legacy = chunks + '?uploadId=' + uploadId + '&partNumber=1'
          await request('GET', legacy)
          await request('GET', partUrl)
          const parts = []
          for (const PartNumber of [2, 1]) {
            const response = await request(
              'PUT',
              session + '/part/' + PartNumber,
              {
                body: PartNumber === 1 ? 'abc' : 'def',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'Content-Length': '3',
                },
              }
            )
            parts.push({ PartNumber, ETag: response.data.etag })
          }
          const progress = await request('GET', session)
          expect(progress.data).toMatchObject({
            completed: false,
            parts: [
              { PartNumber: 1, size: 3 },
              { PartNumber: 2, size: 3 },
            ],
          })
          if (mode === 'cancel') {
            await request('DELETE', session)
            await request('GET', session, {}, 404)
            continue
          }
          const file =
            mode === 'dedicated'
              ? await request('POST', session + '/complete', {
                  json: { parts },
                })
              : (await request('PUT', chunks, { json: { parts, uploadId } }))
                  .data
          const done = await request('GET', session)
          expect(done.data).toMatchObject({
            completed: true,
            file: { id: file.id, size: 6 },
          })
          await request('GET', legacy, {}, 409)
          await request('GET', partUrl, {}, 409)
          await request('PUT', partUrl, { body: 'ghi' }, 409)
          await request('DELETE', session, {}, 409)
        } finally {
          await rm(join(process.cwd(), 'tmp', 'uploads', 'meta-' + uploadId), {
            force: true,
          })
        }
      }

      const links = '/api/urls'
      const json = { url: 'https://example.test/guide', code: 'Field_notes' }
      const created = await request('POST', links, { json })
      await request('POST', links, { json }, 409)
      await request('GET', links)
      const link = links + '/' + created.data.id
      await request('PATCH', link, {
        json: { url: 'https://example.test/updated' },
      })
      await request('DELETE', link, {}, 204)
      await request('DELETE', link, {}, 404)

      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: { permissions: [] },
      })
      await checkRevokedRole()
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
