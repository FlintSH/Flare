import type { Prisma, PrismaClient } from '@prisma/client'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  ALL_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  type Permission,
} from '@/lib/permissions/catalog'
import { encryptSecret } from '@/lib/security/secret-box'

import {
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  loadMatrixApp,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  send,
  sessionFor,
  status,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('account')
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
  'access matrix: account, auth, invite, admin, and public routes',
  () => {
    let prisma: PrismaClient
    let world: MatrixWorld

    const ownerToken = 'flr_matrix_acct_owner_token_0123456789'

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
      vi.unstubAllEnvs()
      vi.stubEnv('DATABASE_URL', matrixDbUrl!)
      vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
      vi.stubEnv(
        'NEXTAUTH_SECRET',
        'matrix-test-secret-do-not-use-outside-tests'
      )
      world = await resetMatrixDatabase(prisma, {
        mcpEnabled: true,
        mcpAdministration: true,
      })
      await createNamedToken(prisma, world.users.owner.id, ownerToken, [
        'files:read',
        'files:upload',
        'urls:read',
        'urls:write',
      ])
    })

    afterAll(async () => {
      if (prisma) await prisma.$disconnect()
    })

    it('enforces boundaries on integrations, upload profiles, customization, profile, and uploader config routes', async () => {
      // Integrations: owner creates a token, other cannot revoke/delete/update it; SSRF private IP blocked
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const createdTok = await send('POST', '/api/integrations', {
        json: { action: 'create-token', name: 'MyTok', scopes: ['files:read'] },
      })
      expect(createdTok.status).toBe(200)
      const tokId = (await createdTok.json()).token.id as string

      // Webhook to loopback IP is refused
      expect(
        await status('POST', '/api/integrations', {
          json: {
            action: 'create-webhook',
            name: 'Local',
            url: 'https://127.0.0.1/hook',
          },
        })
      ).toBe(400)

      // Other user cannot revoke/delete/rotate owner's token
      currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      expect(
        await status('POST', '/api/integrations', {
          json: { action: 'revoke-token', id: tokId },
        })
      ).toBe(400)
      expect(
        await status('POST', '/api/integrations', {
          json: { action: 'delete-token', id: tokId },
        })
      ).toBe(400)

      // Upload profiles: owner creates, other cannot update/delete/export/set-default
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const profRes = await send('POST', '/api/upload-profiles', {
        json: { name: 'OwnerProf', options: { visibility: 'PRIVATE' } },
      })
      expect(profRes.status).toBe(201)
      const prof = (await profRes.json()).data as {
        id: string
        updatedAt: string
      }

      currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      expect(
        await status('PUT', `/api/upload-profiles/${prof.id}`, {
          json: { name: 'Hijack', options: {}, revision: prof.updatedAt },
        })
      ).toBe(409)
      expect(
        (await prisma.uploadProfile.findUnique({ where: { id: prof.id } }))
          ?.name
      ).toBe('OwnerProf')
      // Idempotent delete: returns 200 without revealing existence, and owner's profile remains intact
      expect(await status('DELETE', `/api/upload-profiles/${prof.id}`)).toBe(
        200
      )
      expect(
        await prisma.uploadProfile.findUnique({ where: { id: prof.id } })
      ).not.toBeNull()
      expect(
        await status('GET', `/api/upload-profiles/${prof.id}/export`)
      ).toBe(404)
      expect(
        await status('PUT', '/api/upload-profiles/default', {
          json: { profileId: prof.id },
        })
      ).toBe(404)

      // Uploader config routes reject foreign profileId and carry private, no-store
      for (const tool of ['sharex', 'itake', 'bash']) {
        expect(
          await status('GET', `/api/profile/${tool}?profileId=${prof.id}`),
          tool
        ).toBe(404)
      }
      expect(
        await status('POST', '/api/profile/flameshot', {
          json: { profileId: prof.id, useWayland: false, useCompositor: false },
        })
      ).toBe(404)
      expect(
        await status('POST', '/api/profile/spectacle', {
          json: {
            profileId: prof.id,
            scriptType: 'screenshot',
            useWayland: false,
            includePointer: false,
            captureMode: 'region',
            recordingMode: 'region',
          },
        })
      ).toBe(404)

      // Owner sharex succeeds with private, no-store
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const sharexOk = await send('GET', '/api/profile/sharex')
      expect(sharexOk.status).toBe(200)
      expect(sharexOk.headers.get('cache-control')).toBe('private, no-store')

      // Customization: regular user gets only published state and 403 on writes/assets
      const custGet = await send('GET', '/api/customization')
      expect(custGet.status).toBe(200)
      expect((await custGet.json()).data.draft).toBeUndefined()
      expect(await status('POST', '/api/customization', { json: {} })).toBe(403)
      expect(await status('POST', '/api/customization/assets')).toBe(403)
      expect(await status('GET', '/api/customization/preferences')).toBe(200)
      expect(
        await status('PATCH', '/api/customization/preferences', {
          json: { themeMode: 'dark' },
        })
      ).toBe(200)

      // Profile embed, tips, avatar, upload-token, profile PUT/DELETE
      expect(await status('GET', '/api/profile/embed')).toBe(200)
      expect(
        await status('PATCH', '/api/profile/embed', {
          json: { mode: 'minimal' },
          origin: EVIL_CORS_ORIGIN,
        })
      ).toBe(403)
      expect(
        await status('POST', '/api/profile/tips', { json: { hide: 'upload' } })
      ).toBe(200)
      expect(
        await status('GET', '/api/profile/upload-token', { token: ownerToken })
      ).toBe(401)
      expect(await status('GET', '/api/profile/upload-token')).toBe(200)
      expect(
        await status('PUT', '/api/profile', {
          json: { name: 'Updated' },
          token: ownerToken,
        })
      ).toBe(401)
      expect(
        await status('DELETE', '/api/profile', { token: ownerToken })
      ).toBe(401)
      expect(
        await status('POST', '/api/profile/avatar', {
          origin: EVIL_CORS_ORIGIN,
        })
      ).toBe(403)
    })

    it('enforces session-only, fresh-proof, and anti-IDOR rules on sessions, login-history, auth/email, and auth/security routes', async () => {
      // Anonymous rejected on all authenticated security & email routes
      for (const res of await Promise.all([
        send('GET', '/api/profile/sessions'),
        send('GET', '/api/profile/login-history'),
        send('GET', '/api/auth/email/status'),
        send('POST', '/api/auth/email/enroll', { json: {} }),
        send('POST', '/api/auth/email/change', { json: { email: 'a@b.test' } }),
        send('POST', '/api/auth/email/resend', { json: {} }),
        send('POST', '/api/auth/email/cancel-change', { json: {} }),
        send('GET', '/api/auth/security'),
        send('POST', '/api/auth/security/totp/setup', { json: {} }),
        send('POST', '/api/auth/security/totp/enable', {
          json: { code: '123456', challengeId: 'c'.repeat(24) },
        }),
        send('POST', '/api/auth/security/totp/disable', { json: {} }),
        send('POST', '/api/auth/security/recovery-codes', { json: {} }),
        send('POST', '/api/auth/security/passkeys/options', { json: {} }),
        send('POST', '/api/auth/security/passkeys/verify', { json: {} }),
        send('POST', '/api/auth/security/passkeys/require', {
          json: { required: true },
        }),
        send('POST', '/api/auth/security/passkeys/recovery-codes', {
          json: {},
        }),
      ])) {
        expect(res.status).toBe(401)
      }

      // Security routes refuse Authorization header even WITH a valid session
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        await status('GET', '/api/auth/security', { token: ownerToken })
      ).toBe(401)
      expect(
        await status('GET', '/api/profile/sessions', { token: ownerToken })
      ).toBe(401)
      expect(
        await status('POST', '/api/auth/passkeys/options', {
          token: ownerToken,
          origin: MATRIX_ORIGIN,
        })
      ).toBe(401)
      expect(
        await status('POST', '/api/auth/passkeys/options', {
          origin: EVIL_CORS_ORIGIN,
        })
      ).toBe(403)

      // Other user cannot revoke owner's session or modify owner's passkey
      const ownerSess = await prisma.browserSession.create({
        data: {
          userId: world.users.owner.id,
          sessionVersion: 1,
          authMethod: 'password',
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      })
      const ownerPk = await prisma.passkey.create({
        data: {
          id: 'pk-owner-1',
          userId: world.users.owner.id,
          name: 'OwnerKey',
          publicKey: Buffer.from('pk'),
          counter: BigInt(0),
        },
      })

      const otherSess = await prisma.browserSession.create({
        data: {
          userId: world.users.other.id,
          sessionVersion: 1,
          authMethod: 'password',
          expiresAt: new Date(Date.now() + 3_600_000),
        },
      })

      currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS, {
        sessionId: otherSess.id,
      })

      expect(
        await status('DELETE', `/api/profile/sessions/${ownerSess.id}`)
      ).toBe(404)
      expect(
        (
          await prisma.browserSession.findUnique({
            where: { id: ownerSess.id },
          })
        )?.revokedAt
      ).toBeNull()

      expect(
        await status('PATCH', `/api/auth/security/passkeys/${ownerPk.id}`, {
          json: { name: 'Stolen', password: 'Matrix-demo-only-2026!' },
        })
      ).toBe(404)
      expect(
        (await prisma.passkey.findUnique({ where: { id: ownerPk.id } }))?.name
      ).toBe('OwnerKey')

      // Public email routes: capabilities 200, request-reset generic 200, reset/verify invalid token 400
      currentSession = null
      expect(await status('GET', '/api/auth/email/capabilities')).toBe(200)
      expect(
        await status('POST', '/api/auth/email/request-reset', {
          json: { email: 'nobody@matrix.test' },
          origin: null,
        })
      ).toBe(200)
      expect(
        await status('POST', '/api/auth/email/reset', {
          json: { token: 'invalid-token', password: 'NewValidPassword123!' },
          origin: null,
        })
      ).toBe(400)
      expect(
        await status('POST', '/api/auth/email/verify', {
          json: { token: 'invalid-token' },
          origin: null,
        })
      ).toBe(400)
    })

    it('enforces invite, audit, role, user hierarchy, and moderation boundaries', async () => {
      // Regular owner gets 403 on all admin/invite routes
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      for (const res of await Promise.all([
        send('GET', '/api/invites'),
        send('GET', '/api/settings/invites'),
        send('GET', '/api/audit'),
        send('GET', '/api/roles'),
        send('GET', '/api/users'),
        send('GET', `/api/users/${world.users.other.id}/files`),
        send('GET', `/api/users/${world.users.other.id}/urls`),
        send('GET', `/api/users/${world.users.other.id}/email`),
        send('POST', `/api/users/${world.users.other.id}/login`),
      ])) {
        expect(res.status).toBe(403)
      }

      // Delegated manager (position 50) CANNOT delete, edit, clear avatar, or sign out higher-ranked admin (position 100), nor edit admin role
      const managerPerms: Permission[] = [
        ...DEFAULT_PERMISSIONS,
        'users.read',
        'users.create',
        'users.update',
        'users.roles',
        'users.sessions',
        'users.delete',
        'roles.manage',
        'invites.create',
        'invites.manage',
        'settings.read',
        'audit.read',
      ]
      currentSession = sessionFor(world.users.manager, managerPerms)
      expect(await status('DELETE', `/api/users/${world.users.admin.id}`)).toBe(
        403
      )
      expect(
        await status('DELETE', `/api/users/${world.users.admin.id}/avatar`)
      ).toBe(403)
      expect(
        await status('DELETE', `/api/users/${world.users.admin.id}/sessions`)
      ).toBe(403)
      expect(
        await status('PATCH', `/api/roles/${world.roles.admin.id}`, {
          json: { name: 'HijackedAdmin' },
        })
      ).toBe(403)
      expect(
        await status('PUT', '/api/settings/invites', {
          json: { everyoneCanInvite: true },
        })
      ).toBe(403)

      // Admin creates invite; member with only invites.create cannot view scope=all or revoke admin's invite
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      const invRes = await send('POST', '/api/invites', {
        json: { maxUses: 1, note: 'AdminInvite' },
      })
      expect(invRes.status).toBe(201)
      const invId = (await invRes.json()).invite.id as string

      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: { permissions: [...DEFAULT_PERMISSIONS, 'invites.create'] },
      })
      currentSession = sessionFor(world.users.owner, [
        ...DEFAULT_PERMISSIONS,
        'invites.create',
      ])
      expect(await status('GET', '/api/invites?scope=all')).toBe(403)
      expect(await status('DELETE', `/api/invites/${invId}`)).toBe(404)

      // Content moderation: wrong owner/fileId or urlId returns 404
      const ownerFile = await prisma.file.create({
        data: {
          name: 'mod-target.txt',
          urlPath: `/${world.users.owner.urlId}/mod-target.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: `uploads/${world.users.owner.urlId}/mod-target.txt`,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
        },
      })
      const ownerUrl = await prisma.shortenedUrl.create({
        data: {
          userId: world.users.owner.id,
          shortCode: 'modu01',
          targetUrl: 'https://example.test/mod',
        },
      })

      currentSession = sessionFor(world.users.moderator, [
        ...DEFAULT_PERMISSIONS,
        'content.read',
        'content.update',
        'content.delete',
      ])
      expect(
        await status(
          'PATCH',
          `/api/users/${world.users.other.id}/files/${ownerFile.id}`,
          { json: { visibility: 'PRIVATE' } }
        )
      ).toBe(404)
      expect(
        await status(
          'DELETE',
          `/api/users/${world.users.other.id}/urls/${ownerUrl.id}`
        )
      ).toBe(404)
    })

    it('blocks saved and env-managed SMTP password redirection and enforces settings, search-index redaction, setup, register, and public routes', async () => {
      // Seed saved secrets in config and verify GET /api/settings redacts every credential
      const cfgRow = await prisma.config.findUniqueOrThrow({
        where: { key: 'flare_config' },
      })
      const cfg = structuredClone(cfgRow.value) as Record<string, unknown>
      const cfgSettings = cfg.settings as Record<string, unknown>
      const cfgGeneral = cfgSettings.general as Record<string, unknown>
      ;(cfgGeneral.storage as Record<string, unknown>).s3 = {
        bucket: 'secret-bucket',
        region: 'us-east-1',
        accessKeyId: 'AKIA_SECRET_KEY',
        secretAccessKey: 'S3_SECRET_VALUE',
        endpoint: 'https://s3.internal.test',
        forcePathStyle: true,
      }
      cfgGeneral.oidc = {
        enabled: false,
        issuer: 'https://idp.internal.test',
        clientId: 'client-1',
        clientSecret: 'OIDC_SECRET_VALUE',
        buttonText: 'SSO',
        autoProvision: true,
        requireEmailVerified: true,
        enforceSso: false,
      }
      cfgSettings.email = {
        enabled: false,
        smtp: {
          host: 'smtp.legit.internal',
          port: 465,
          security: 'tls',
          authentication: true,
          username: 'mailer',
          password: encryptSecret('SAVED_SMTP_SECRET_CANARY', 'smtp'),
          ca: '',
          timeoutSeconds: 15,
        },
        fromAddress: 'noreply@legit.internal',
        publicUrl: 'https://flare.legit.internal',
      }
      await prisma.config.update({
        where: { key: 'flare_config' },
        data: { value: cfg as Prisma.InputJsonValue },
      })

      // Admin GET /api/settings redacts all saved secrets
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      const adminSettingsRes = await send('GET', '/api/settings')
      expect(adminSettingsRes.status).toBe(200)
      const adminSettingsText = await adminSettingsRes.text()
      expect(adminSettingsText).not.toContain('S3_SECRET_VALUE')
      expect(adminSettingsText).not.toContain('AKIA_SECRET_KEY')
      expect(adminSettingsText).not.toContain('OIDC_SECRET_VALUE')
      expect(adminSettingsText).not.toContain('SAVED_SMTP_SECRET_CANARY')

      // Changing smtp.host, port, security, or username with blank password is REFUSED on both /test and PUT /email
      for (const mutatedSmtp of [
        { host: '127.0.0.1', port: 465, security: 'tls', username: 'mailer' },
        {
          host: 'smtp.legit.internal',
          port: 2525,
          security: 'tls',
          username: 'mailer',
        },
        {
          host: 'smtp.legit.internal',
          port: 465,
          security: 'none',
          username: 'mailer',
        },
        {
          host: 'smtp.legit.internal',
          port: 465,
          security: 'tls',
          username: 'other-user',
        },
      ]) {
        const payload = {
          action: 'connection',
          config: {
            enabled: true,
            smtp: {
              ...mutatedSmtp,
              authentication: true,
              password: '',
            },
            fromAddress: 'noreply@legit.internal',
            publicUrl: 'https://flare.legit.internal',
          },
        }
        const testRes = await send('POST', '/api/settings/email/test', {
          json: payload,
        })
        expect(testRes.status, JSON.stringify(mutatedSmtp)).toBe(400)
        expect((await testRes.json()).error).toContain('Re-enter or clear')

        expect(
          await status('PUT', '/api/settings/email', {
            json: { config: payload.config },
          }),
          `PUT ${JSON.stringify(mutatedSmtp)}`
        ).toBe(400)
      }

      // Redirecting host while FLARE_EMAIL_SMTP_PASSWORD is env-managed is REFUSED
      vi.stubEnv('FLARE_EMAIL_SMTP_PASSWORD', 'ENV_SMTP_SECRET_CANARY')
      const envRedirectRes = await send('POST', '/api/settings/email/test', {
        json: {
          action: 'connection',
          config: {
            enabled: true,
            smtp: {
              host: '127.0.0.1',
              port: 2525,
              security: 'none',
              authentication: true,
              username: 'mailer',
              password: '',
            },
            fromAddress: 'noreply@legit.internal',
            publicUrl: 'https://flare.legit.internal',
          },
        },
      })
      expect(envRedirectRes.status).toBe(400)
      expect((await envRedirectRes.json()).error).toContain(
        'managed by the environment'
      )
      vi.unstubAllEnvs()
      vi.stubEnv('DATABASE_URL', matrixDbUrl!)
      vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
      vi.stubEnv(
        'NEXTAUTH_SECRET',
        'matrix-test-secret-do-not-use-outside-tests'
      )

      // Email impact POST still works when editing draft host (does not touch SMTP credentials)
      expect(
        await status('POST', '/api/settings/email/impact', {
          json: {
            config: {
              enabled: true,
              smtp: { host: '127.0.0.1', port: 2525, security: 'none' },
            },
          },
        })
      ).toBe(200)

      // Permission checks on settings subroutes (regular user -> 403)
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      for (const res of await Promise.all([
        send('DELETE', '/api/settings/favicon'),
        send('GET', '/api/settings/email'),
        send('GET', '/api/settings/email/impact'),
        send('POST', '/api/settings/email/retry', { json: { id: 'fake-id' } }),
        send('GET', '/api/settings/search-index'),
        send('POST', '/api/settings/search-index'),
        send('DELETE', '/api/settings/search-index'),
        send('GET', '/api/settings/search-index/live'),
        send('GET', '/api/updates/check'),
      ])) {
        expect(res.status).toBe(403)
      }

      // Search index live redaction: settings.read WITHOUT users.read or content.read hides file IDs, names, and accounts
      const indexedFile = await prisma.file.create({
        data: {
          name: 'super-private-filename.png',
          urlPath: `/${world.users.owner.urlId}/super-private-filename.png`,
          mimeType: 'image/png',
          size: 0.01,
          path: `uploads/${world.users.owner.urlId}/super-private-filename.png`,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
          searchIndexedAt: new Date(),
        },
      })
      currentSession = sessionFor(world.users.other, [
        ...DEFAULT_PERMISSIONS,
        'settings.read',
      ])
      const liveRedacted = await send('GET', '/api/settings/search-index/live')
      expect(liveRedacted.status).toBe(200)
      const liveBody = await liveRedacted.json()
      expect(liveBody.recent).toHaveLength(1)
      expect(liveBody.recent[0].name).toBeNull()
      expect(liveBody.recent[0].account).toBeNull()
      expect(liveBody.recent[0].id).not.toBe(indexedFile.id)

      // Setup lockout, closed registration, public health/storage/favicon/avatar traversal
      currentSession = null
      expect(await status('GET', '/api/setup/check')).toBe(200)
      expect(
        await status('POST', '/api/setup', {
          json: {
            admin: {
              name: 'Rogue',
              email: 'rogue@matrix.test',
              password: 'RoguePassword123!',
            },
            storage: { provider: 'local', s3: {} },
            registrations: { enabled: true },
          },
          origin: null,
        })
      ).toBe(400)
      expect(await status('GET', '/api/auth/registration-status')).toBe(200)
      expect(
        await status('POST', '/api/auth/register', {
          json: {
            name: 'Uninvited',
            email: 'uninvited@matrix.test',
            password: 'ValidPassword123!',
          },
          origin: null,
        })
      ).toBe(404)
      expect(await status('GET', '/api/health')).toBe(200)
      expect(await status('GET', '/api/storage/type')).toBe(200)
      expect(await status('GET', '/api/favicon')).toBe(404)
      expect(await status('GET', '/api/avatars/..%2Fetc%2Fpasswd')).toBe(400)
      expect(await status('GET', '/api/avatars/nonexistent.jpg')).toBe(404)
    })
  }
)
