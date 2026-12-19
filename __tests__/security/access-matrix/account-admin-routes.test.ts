import { NextRequest } from 'next/server'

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
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('account')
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

      const prismaMod = await import('@/lib/database/prisma')
      prisma = prismaMod.prisma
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

    const jsonPost = (
      path: string,
      body: unknown,
      opts: { method?: string; origin?: string; bearer?: string } = {}
    ) =>
      new NextRequest(`${MATRIX_ORIGIN}${path}`, {
        method: opts.method ?? 'POST',
        headers: {
          'content-type': 'application/json',
          ...(opts.origin ? { origin: opts.origin } : {}),
          ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
        },
        body: JSON.stringify(body),
      })

    it('enforces boundaries on integrations, upload profiles, customization, profile, and uploader config routes', async () => {
      const integrations = await import('@/app/api/integrations/route')
      const profiles = await import('@/app/api/upload-profiles/route')
      const profileId = await import('@/app/api/upload-profiles/[id]/route')
      const profileExport =
        await import('@/app/api/upload-profiles/[id]/export/route')
      const profileDefault =
        await import('@/app/api/upload-profiles/default/route')
      const customization = await import('@/app/api/customization/route')
      const customPrefs =
        await import('@/app/api/customization/preferences/route')
      const customAssets = await import('@/app/api/customization/assets/route')
      const profile = await import('@/app/api/profile/route')
      const profileEmbed = await import('@/app/api/profile/embed/route')
      const profileTips = await import('@/app/api/profile/tips/route')
      const profileAvatar = await import('@/app/api/profile/avatar/route')
      const profileToken = await import('@/app/api/profile/upload-token/route')
      const sharex = await import('@/app/api/profile/sharex/route')
      const itake = await import('@/app/api/profile/itake/route')
      const bash = await import('@/app/api/profile/bash/route')
      const flameshot = await import('@/app/api/profile/flameshot/route')
      const spectacle = await import('@/app/api/profile/spectacle/route')

      // 1. Integrations: owner creates a token, other cannot revoke/delete/update it; SSRF private IP blocked
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const createdTok = await integrations.POST(
        jsonPost(
          '/api/integrations',
          { action: 'create-token', name: 'MyTok', scopes: ['files:read'] },
          { origin: MATRIX_ORIGIN }
        )
      )
      expect(createdTok.status).toBe(200)
      const tokId = (await createdTok.json()).token.id as string

      // Webhook to loopback IP is refused
      const ssrfRes = await integrations.POST(
        jsonPost(
          '/api/integrations',
          {
            action: 'create-webhook',
            name: 'Local',
            url: 'https://127.0.0.1/hook',
          },
          { origin: MATRIX_ORIGIN }
        )
      )
      expect(ssrfRes.status).toBe(400)

      // Other user cannot revoke/delete/rotate owner's token
      currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      expect(
        (
          await integrations.POST(
            jsonPost(
              '/api/integrations',
              { action: 'revoke-token', id: tokId },
              { origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(400)
      expect(
        (
          await integrations.POST(
            jsonPost(
              '/api/integrations',
              { action: 'delete-token', id: tokId },
              { origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(400)

      // 2. Upload profiles: owner creates, other cannot update/delete/export/set-default
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const profRes = await profiles.POST(
        jsonPost(
          '/api/upload-profiles',
          { name: 'OwnerProf', options: { visibility: 'PRIVATE' } },
          { origin: MATRIX_ORIGIN }
        )
      )
      expect(profRes.status).toBe(201)
      const prof = (await profRes.json()).data as {
        id: string
        updatedAt: string
      }

      currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      expect([404, 409]).toContain(
        (
          await profileId.PUT(
            jsonPost(
              `/api/upload-profiles/${prof.id}`,
              {
                name: 'Hijack',
                options: {},
                revision: prof.updatedAt,
              },
              { method: 'PUT', origin: MATRIX_ORIGIN }
            ),
            { params: Promise.resolve({ id: prof.id }) }
          )
        ).status
      )
      expect(
        (await prisma.uploadProfile.findUnique({ where: { id: prof.id } }))
          ?.name
      ).toBe('OwnerProf')
      // Idempotent delete: returns 200 without revealing existence, and owner's profile remains intact
      expect(
        (
          await profileId.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/upload-profiles/${prof.id}`, {
              method: 'DELETE',
              headers: { origin: MATRIX_ORIGIN },
            }),
            { params: Promise.resolve({ id: prof.id }) }
          )
        ).status
      ).toBe(200)
      expect(
        await prisma.uploadProfile.findUnique({ where: { id: prof.id } })
      ).not.toBeNull()
      expect(
        (
          await profileExport.GET(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/upload-profiles/${prof.id}/export`
            ),
            { params: Promise.resolve({ id: prof.id }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await profileDefault.PUT(
            jsonPost(
              '/api/upload-profiles/default',
              { profileId: prof.id },
              { method: 'PUT', origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(404)

      // Uploader config routes reject foreign profileId and carry private, no-store
      for (const [label, fn] of [
        [
          'sharex',
          () =>
            sharex.GET(
              new NextRequest(
                `${MATRIX_ORIGIN}/api/profile/sharex?profileId=${prof.id}`
              )
            ),
        ],
        [
          'itake',
          () =>
            itake.GET(
              new NextRequest(
                `${MATRIX_ORIGIN}/api/profile/itake?profileId=${prof.id}`
              )
            ),
        ],
        [
          'bash',
          () =>
            bash.GET(
              new NextRequest(
                `${MATRIX_ORIGIN}/api/profile/bash?profileId=${prof.id}`
              )
            ),
        ],
        [
          'flameshot',
          () =>
            flameshot.POST(
              jsonPost(
                '/api/profile/flameshot',
                { profileId: prof.id, useWayland: false, useCompositor: false },
                { origin: MATRIX_ORIGIN }
              )
            ),
        ],
        [
          'spectacle',
          () =>
            spectacle.POST(
              jsonPost(
                '/api/profile/spectacle',
                {
                  profileId: prof.id,
                  scriptType: 'screenshot',
                  useWayland: false,
                  includePointer: false,
                  captureMode: 'region',
                  recordingMode: 'region',
                },
                { origin: MATRIX_ORIGIN }
              )
            ),
        ],
      ] as const) {
        expect((await fn()).status, `${label} foreign profile`).toBe(404)
      }

      // Owner sharex succeeds with private, no-store
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const sharexOk = await sharex.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/profile/sharex`)
      )
      expect(sharexOk.status).toBe(200)
      expect(sharexOk.headers.get('cache-control')).toBe('private, no-store')

      // 3. Customization: regular user gets only published state and 403 on writes/assets
      const custGet = await customization.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/customization`)
      )
      expect(custGet.status).toBe(200)
      expect((await custGet.json()).data.draft).toBeUndefined()
      expect(
        (
          await customization.POST(
            jsonPost('/api/customization', {}, { origin: MATRIX_ORIGIN })
          )
        ).status
      ).toBe(403)
      expect(
        (
          await customAssets.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/customization/assets`, {
              method: 'POST',
              headers: { origin: MATRIX_ORIGIN },
            })
          )
        ).status
      ).toBe(403)
      expect(
        (
          await customPrefs.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/customization/preferences`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await customPrefs.PATCH(
            jsonPost(
              '/api/customization/preferences',
              { themeMode: 'dark' },
              { method: 'PATCH', origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(200)

      // 4. Profile embed, tips, avatar, upload-token, profile PUT/DELETE
      expect(
        (
          await profileEmbed.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile/embed`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await profileEmbed.PATCH(
            jsonPost(
              '/api/profile/embed',
              { mode: 'minimal' },
              { method: 'PATCH', origin: EVIL_CORS_ORIGIN }
            )
          )
        ).status
      ).toBe(403)
      expect(
        (
          await profileTips.POST(
            jsonPost(
              '/api/profile/tips',
              { hide: 'upload' },
              { origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(200)
      expect(
        (
          await profileToken.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile/upload-token`, {
              headers: { authorization: `Bearer ${ownerToken}` },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await profileToken.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile/upload-token`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await profile.PUT(
            jsonPost(
              '/api/profile',
              { name: 'Updated' },
              { method: 'PUT', bearer: ownerToken }
            )
          )
        ).status
      ).toBe(401)
      expect(
        (
          await profile.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile`, {
              method: 'DELETE',
              headers: { authorization: `Bearer ${ownerToken}` },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await profileAvatar.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile/avatar`, {
              method: 'POST',
              headers: { origin: EVIL_CORS_ORIGIN },
            })
          )
        ).status
      ).toBe(403)
    })

    it('enforces session-only, fresh-proof, and anti-IDOR rules on sessions, login-history, auth/email, and auth/security routes', async () => {
      const sessions = await import('@/app/api/profile/sessions/route')
      const sessionId = await import('@/app/api/profile/sessions/[id]/route')
      const loginHistory = await import('@/app/api/profile/login-history/route')
      const emailStatus = await import('@/app/api/auth/email/status/route')
      const emailEnroll = await import('@/app/api/auth/email/enroll/route')
      const emailChange = await import('@/app/api/auth/email/change/route')
      const emailResend = await import('@/app/api/auth/email/resend/route')
      const emailCancel =
        await import('@/app/api/auth/email/cancel-change/route')
      const emailReqReset =
        await import('@/app/api/auth/email/request-reset/route')
      const emailReset = await import('@/app/api/auth/email/reset/route')
      const emailVerify = await import('@/app/api/auth/email/verify/route')
      const emailCaps = await import('@/app/api/auth/email/capabilities/route')
      const secGet = await import('@/app/api/auth/security/route')
      const totpSetup = await import('@/app/api/auth/security/totp/setup/route')
      const totpEnable =
        await import('@/app/api/auth/security/totp/enable/route')
      const totpDisable =
        await import('@/app/api/auth/security/totp/disable/route')
      const recCodes =
        await import('@/app/api/auth/security/recovery-codes/route')
      const pkOpts =
        await import('@/app/api/auth/security/passkeys/options/route')
      const pkVerify =
        await import('@/app/api/auth/security/passkeys/verify/route')
      const pkRequire =
        await import('@/app/api/auth/security/passkeys/require/route')
      const pkRec =
        await import('@/app/api/auth/security/passkeys/recovery-codes/route')
      const pkId = await import('@/app/api/auth/security/passkeys/[id]/route')
      const pubPkOpts = await import('@/app/api/auth/passkeys/options/route')

      // Anonymous rejected on all authenticated security & email routes
      for (const res of await Promise.all([
        sessions.GET(new NextRequest(`${MATRIX_ORIGIN}/api/profile/sessions`)),
        loginHistory.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/profile/login-history`)
        ),
        emailStatus.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/auth/email/status`)
        ),
        emailEnroll.POST(
          jsonPost('/api/auth/email/enroll', {}, { origin: MATRIX_ORIGIN })
        ),
        emailChange.POST(
          jsonPost(
            '/api/auth/email/change',
            { email: 'a@b.test' },
            { origin: MATRIX_ORIGIN }
          )
        ),
        emailResend.POST(
          jsonPost('/api/auth/email/resend', {}, { origin: MATRIX_ORIGIN })
        ),
        emailCancel.POST(
          jsonPost(
            '/api/auth/email/cancel-change',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        secGet.GET(new NextRequest(`${MATRIX_ORIGIN}/api/auth/security`)),
        totpSetup.POST(
          jsonPost(
            '/api/auth/security/totp/setup',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        totpEnable.POST(
          jsonPost(
            '/api/auth/security/totp/enable',
            { code: '123456', challengeId: 'c'.repeat(24) },
            { origin: MATRIX_ORIGIN }
          )
        ),
        totpDisable.POST(
          jsonPost(
            '/api/auth/security/totp/disable',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        recCodes.POST(
          jsonPost(
            '/api/auth/security/recovery-codes',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        pkOpts.POST(
          jsonPost(
            '/api/auth/security/passkeys/options',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        pkVerify.POST(
          jsonPost(
            '/api/auth/security/passkeys/verify',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
        pkRequire.POST(
          jsonPost(
            '/api/auth/security/passkeys/require',
            { required: true },
            { origin: MATRIX_ORIGIN }
          )
        ),
        pkRec.POST(
          jsonPost(
            '/api/auth/security/passkeys/recovery-codes',
            {},
            { origin: MATRIX_ORIGIN }
          )
        ),
      ])) {
        expect(res.status).toBe(401)
      }

      // Security routes refuse Authorization header even WITH a valid session
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        (
          await secGet.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/security`, {
              headers: { authorization: `Bearer ${ownerToken}` },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await sessions.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/profile/sessions`, {
              headers: { authorization: `Bearer ${ownerToken}` },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await pubPkOpts.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/passkeys/options`, {
              method: 'POST',
              headers: {
                origin: MATRIX_ORIGIN,
                authorization: `Bearer ${ownerToken}`,
              },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await pubPkOpts.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/passkeys/options`, {
              method: 'POST',
              headers: { origin: EVIL_CORS_ORIGIN },
            })
          )
        ).status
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
      const delOtherSess = await sessionId.DELETE(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/profile/sessions/${ownerSess.id}`,
          { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
        ),
        { params: Promise.resolve({ id: ownerSess.id }) }
      )
      expect([200, 404]).toContain(delOtherSess.status)
      expect(
        (
          await prisma.browserSession.findUnique({
            where: { id: ownerSess.id },
          })
        )?.revokedAt
      ).toBeNull()

      const patchOtherPk = await pkId.PATCH(
        jsonPost(
          `/api/auth/security/passkeys/${ownerPk.id}`,
          { name: 'Stolen', password: 'Matrix-demo-only-2026!' },
          { method: 'PATCH', origin: MATRIX_ORIGIN }
        ),
        { params: Promise.resolve({ id: ownerPk.id }) }
      )
      expect([400, 404]).toContain(patchOtherPk.status)
      expect(
        (await prisma.passkey.findUnique({ where: { id: ownerPk.id } }))?.name
      ).toBe('OwnerKey')

      // Public email routes: capabilities 200, request-reset generic 200, reset/verify invalid token 400
      currentSession = null
      expect(
        (
          await emailCaps.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/email/capabilities`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await emailReqReset.POST(
            jsonPost('/api/auth/email/request-reset', {
              email: 'nobody@matrix.test',
            })
          )
        ).status
      ).toBe(200)
      expect(
        (
          await emailReset.POST(
            jsonPost('/api/auth/email/reset', {
              token: 'invalid-token',
              password: 'NewValidPassword123!',
            })
          )
        ).status
      ).toBe(400)
      expect(
        (
          await emailVerify.POST(
            jsonPost('/api/auth/email/verify', { token: 'invalid-token' })
          )
        ).status
      ).toBe(400)
    })

    it('enforces invite, audit, role, user hierarchy, and moderation boundaries', async () => {
      const invites = await import('@/app/api/invites/route')
      const inviteId = await import('@/app/api/invites/[id]/route')
      const settingsInvites = await import('@/app/api/settings/invites/route')
      const audit = await import('@/app/api/audit/route')
      const roles = await import('@/app/api/roles/route')
      const roleId = await import('@/app/api/roles/[id]/route')
      const users = await import('@/app/api/users/route')
      const userId = await import('@/app/api/users/[id]/route')
      const userAvatar = await import('@/app/api/users/[id]/avatar/route')
      const userSessions = await import('@/app/api/users/[id]/sessions/route')
      const userEmail = await import('@/app/api/users/[id]/email/route')
      const userFiles = await import('@/app/api/users/[id]/files/route')
      const userFileId =
        await import('@/app/api/users/[id]/files/[fileId]/route')
      const userUrls = await import('@/app/api/users/[id]/urls/route')
      const userUrlId = await import('@/app/api/users/[id]/urls/[urlId]/route')
      const userLogin = await import('@/app/api/users/[id]/login/route')

      // Regular owner gets 403 on all admin/invite routes
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      for (const res of await Promise.all([
        invites.GET(new NextRequest(`${MATRIX_ORIGIN}/api/invites`)),
        settingsInvites.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/invites`)
        ),
        audit.GET(new NextRequest(`${MATRIX_ORIGIN}/api/audit`)),
        roles.GET(new NextRequest(`${MATRIX_ORIGIN}/api/roles`)),
        users.GET(new NextRequest(`${MATRIX_ORIGIN}/api/users`)),
        userFiles.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/users/${world.users.other.id}/files`
          ),
          { params: Promise.resolve({ id: world.users.other.id }) }
        ),
        userUrls.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/users/${world.users.other.id}/urls`
          ),
          { params: Promise.resolve({ id: world.users.other.id }) }
        ),
        userEmail.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/users/${world.users.other.id}/email`
          ),
          { params: Promise.resolve({ id: world.users.other.id }) }
        ),
        userLogin.POST(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/users/${world.users.other.id}/login`,
            { method: 'POST', headers: { origin: MATRIX_ORIGIN } }
          ),
          { params: Promise.resolve({ id: world.users.other.id }) }
        ),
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
      expect(
        (
          await userId.DELETE(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/users/${world.users.admin.id}`,
              { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
            ),
            { params: Promise.resolve({ id: world.users.admin.id }) }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await userAvatar.DELETE(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/users/${world.users.admin.id}/avatar`,
              { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
            ),
            { params: Promise.resolve({ id: world.users.admin.id }) }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await userSessions.DELETE(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/users/${world.users.admin.id}/sessions`,
              { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
            ),
            { params: Promise.resolve({ id: world.users.admin.id }) }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await roleId.PATCH(
            jsonPost(
              `/api/roles/${world.roles.admin.id}`,
              { name: 'HijackedAdmin' },
              { method: 'PATCH', origin: MATRIX_ORIGIN }
            ),
            { params: Promise.resolve({ id: world.roles.admin.id }) }
          )
        ).status
      ).toBe(403)
      expect(
        (
          await settingsInvites.PUT(
            jsonPost(
              '/api/settings/invites',
              { everyoneCanInvite: true },
              { method: 'PUT', origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(403)

      // Admin creates invite; member with only invites.create cannot view scope=all or revoke admin's invite
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      const invRes = await invites.POST(
        jsonPost(
          '/api/invites',
          { maxUses: 1, note: 'AdminInvite' },
          { origin: MATRIX_ORIGIN }
        )
      )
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
      expect(
        (
          await invites.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/invites?scope=all`)
          )
        ).status
      ).toBe(403)
      expect(
        (
          await inviteId.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/invites/${invId}`, {
              method: 'DELETE',
              headers: { origin: MATRIX_ORIGIN },
            }),
            { params: Promise.resolve({ id: invId }) }
          )
        ).status
      ).toBe(404)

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
        (
          await userFileId.PATCH(
            jsonPost(
              `/api/users/${world.users.other.id}/files/${ownerFile.id}`,
              { visibility: 'PRIVATE' },
              { method: 'PATCH', origin: MATRIX_ORIGIN }
            ),
            {
              params: Promise.resolve({
                id: world.users.other.id,
                fileId: ownerFile.id,
              }),
            }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await userUrlId.DELETE(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/users/${world.users.other.id}/urls/${ownerUrl.id}`,
              { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
            ),
            {
              params: Promise.resolve({
                id: world.users.other.id,
                urlId: ownerUrl.id,
              }),
            }
          )
        ).status
      ).toBe(404)
    })

    it('blocks saved and env-managed SMTP password redirection (FINDING-003) and enforces settings, search-index redaction, setup, register, and public routes', async () => {
      const settings = await import('@/app/api/settings/route')
      const settingsFavicon = await import('@/app/api/settings/favicon/route')
      const settingsEmail = await import('@/app/api/settings/email/route')
      const settingsEmailImpact =
        await import('@/app/api/settings/email/impact/route')
      const settingsEmailTest =
        await import('@/app/api/settings/email/test/route')
      const settingsEmailRetry =
        await import('@/app/api/settings/email/retry/route')
      const searchIndex = await import('@/app/api/settings/search-index/route')
      const searchIndexLive =
        await import('@/app/api/settings/search-index/live/route')
      const updatesCheck = await import('@/app/api/updates/check/route')
      const setupCheck = await import('@/app/api/setup/check/route')
      const setupPost = await import('@/app/api/setup/route')
      const regStatus = await import('@/app/api/auth/registration-status/route')
      const register = await import('@/app/api/auth/register/route')
      const health = await import('@/app/api/health/route')
      const storageType = await import('@/app/api/storage/type/route')
      const favicon = await import('@/app/api/favicon/route')
      const avatars = await import('@/app/api/avatars/[filename]/route')

      // 1. Seed saved secrets in config and verify GET /api/settings redacts every credential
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
      const adminSettingsRes = await settings.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/settings`)
      )
      expect(adminSettingsRes.status).toBe(200)
      const adminSettingsText = await adminSettingsRes.text()
      expect(adminSettingsText).not.toContain('S3_SECRET_VALUE')
      expect(adminSettingsText).not.toContain('AKIA_SECRET_KEY')
      expect(adminSettingsText).not.toContain('OIDC_SECRET_VALUE')
      expect(adminSettingsText).not.toContain('SAVED_SMTP_SECRET_CANARY')

      // FINDING-003 regression: changing smtp.host, port, security, or username with blank password is REFUSED on both /test and PUT /email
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
        const testRes = await settingsEmailTest.POST(
          jsonPost('/api/settings/email/test', payload, {
            origin: MATRIX_ORIGIN,
          })
        )
        expect(testRes.status, JSON.stringify(mutatedSmtp)).toBe(400)
        expect((await testRes.json()).error).toContain('Re-enter or clear')

        const putRes = await settingsEmail.PUT(
          jsonPost(
            '/api/settings/email',
            { config: payload.config },
            { method: 'PUT', origin: MATRIX_ORIGIN }
          )
        )
        expect(putRes.status, `PUT ${JSON.stringify(mutatedSmtp)}`).toBe(400)
      }

      // FINDING-003 regression (env-managed password): redirecting host while FLARE_EMAIL_SMTP_PASSWORD is env-managed is REFUSED
      vi.stubEnv('FLARE_EMAIL_SMTP_PASSWORD', 'ENV_SMTP_SECRET_CANARY')
      const envRedirectRes = await settingsEmailTest.POST(
        jsonPost(
          '/api/settings/email/test',
          {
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
          { origin: MATRIX_ORIGIN }
        )
      )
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
        (
          await settingsEmailImpact.POST(
            jsonPost(
              '/api/settings/email/impact',
              {
                config: {
                  enabled: true,
                  smtp: { host: '127.0.0.1', port: 2525, security: 'none' },
                },
              },
              { origin: MATRIX_ORIGIN }
            )
          )
        ).status
      ).toBe(200)

      // 2. Permission checks on settings subroutes (regular user -> 403)
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      for (const res of await Promise.all([
        settingsFavicon.DELETE(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/favicon`, {
            method: 'DELETE',
            headers: { origin: MATRIX_ORIGIN },
          })
        ),
        settingsEmail.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/email`)
        ),
        settingsEmailImpact.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/email/impact`)
        ),
        settingsEmailRetry.POST(
          jsonPost(
            '/api/settings/email/retry',
            { id: 'fake-id' },
            { origin: MATRIX_ORIGIN }
          )
        ),
        searchIndex.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/search-index`)
        ),
        searchIndex.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/search-index`, {
            method: 'POST',
            headers: { origin: MATRIX_ORIGIN },
          })
        ),
        searchIndex.DELETE(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/search-index`, {
            method: 'DELETE',
            headers: { origin: MATRIX_ORIGIN },
          })
        ),
        searchIndexLive.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/settings/search-index/live`)
        ),
        updatesCheck.GET(new NextRequest(`${MATRIX_ORIGIN}/api/updates/check`)),
      ])) {
        expect(res.status).toBe(403)
      }

      // 3. Search index live redaction: settings.read WITHOUT users.read or content.read hides file IDs, names, and accounts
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
      const liveRedacted = await searchIndexLive.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/settings/search-index/live`)
      )
      expect(liveRedacted.status).toBe(200)
      const liveBody = await liveRedacted.json()
      expect(liveBody.recent).toHaveLength(1)
      expect(liveBody.recent[0].name).toBeNull()
      expect(liveBody.recent[0].account).toBeNull()
      expect(liveBody.recent[0].id).not.toBe(indexedFile.id)

      // 4. Setup lockout, closed registration, public health/storage/favicon/avatar traversal
      currentSession = null
      expect(
        (
          await setupCheck.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/setup/check`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await setupPost.POST(
            jsonPost('/api/setup', {
              admin: {
                name: 'Rogue',
                email: 'rogue@matrix.test',
                password: 'RoguePassword123!',
              },
              storage: { provider: 'local', s3: {} },
              registrations: { enabled: true },
            })
          )
        ).status
      ).toBe(400)
      expect(
        (
          await regStatus.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/registration-status`)
          )
        ).status
      ).toBe(200)
      expect(
        (
          await register.POST(
            jsonPost('/api/auth/register', {
              name: 'Uninvited',
              email: 'uninvited@matrix.test',
              password: 'ValidPassword123!',
            })
          )
        ).status
      ).toBe(404)
      expect((await health.GET()).status).toBe(200)
      expect(
        (
          await storageType.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/storage/type`)
          )
        ).status
      ).toBe(200)
      expect(
        (await favicon.GET(new NextRequest(`${MATRIX_ORIGIN}/api/favicon`)))
          .status
      ).toBe(404)
      expect(
        (
          await avatars.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/avatars/..%2Fetc%2Fpasswd`),
            { params: Promise.resolve({ filename: '../etc/passwd' }) }
          )
        ).status
      ).toBe(400)
      expect(
        (
          await avatars.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/avatars/nonexistent.jpg`),
            { params: Promise.resolve({ filename: 'nonexistent.jpg' }) }
          )
        ).status
      ).toBe(404)
    })
  }
)
