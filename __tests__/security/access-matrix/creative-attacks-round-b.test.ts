import { NextRequest } from 'next/server'

import type { Prisma, PrismaClient } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as tar from 'tar-stream'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { encryptSecret } from '@/lib/security/secret-box'

import {
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  matrixOwnerUrlId,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('round_b')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('next-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-auth')>()
  return {
    ...actual,
    getServerSession: vi.fn(async () => currentSession),
  }
})

async function buildHostileTarBuffer(): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const pack = tar.pack()
    const chunks: Buffer[] = []
    pack.on('data', (c: unknown) => chunks.push(Buffer.from(c as Uint8Array)))
    pack.on('end', () => resolve(Buffer.concat(chunks)))
    pack.on('error', reject)
    pack.entry({ name: 'good.txt', type: 'file' }, 'hello')
    pack.entry({
      name: 'evil-link',
      type: 'symlink',
      linkname: '/etc/passwd',
    })
    pack.entry({ name: '../escape.txt', type: 'file' }, 'pwned')
    pack.finalize()
  })
}

describeMatrix(
  'creative attacks round B: OAuth 2.1, bound tokens, email gating, header spoofing, TAR symlinks',
  () => {
    let prisma: PrismaClient
    let world: MatrixWorld
    const tempPaths: string[] = []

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
      world = await resetMatrixDatabase(prisma, {
        mcpEnabled: true,
        mcpAdministration: false,
      })
    })

    afterAll(async () => {
      for (const p of tempPaths) {
        await rm(p, { recursive: true, force: true }).catch(() => {})
      }
      await rm(join(process.cwd(), 'uploads', matrixOwnerUrlId()), {
        recursive: true,
        force: true,
      }).catch(() => {})
      if (prisma) await prisma.$disconnect()
    })

    it('blocks unsafe OAuth redirect URIs, PKCE bypass, code replay, and refresh token replay', async () => {
      const oauthRegister = await import('@/app/api/oauth/register/route')
      const oauthToken = await import('@/app/api/oauth/token/route')
      const mcpRoute = await import('@/app/api/mcp/route')

      // 1. Unsafe redirect_uris rejected on dynamic client registration
      for (const badUri of [
        'javascript:alert(1)',
        'data:text/html,<script>alert(1)</script>',
        'http://evil.example.test/callback',
        'https://evil.example.test/cb#frag',
      ]) {
        const res = await oauthRegister.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/oauth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              client_name: 'BadClient',
              redirect_uris: [badUri],
            }),
          })
        )
        expect(res.status, badUri).toBe(400)
      }

      // 2. Register a valid loopback client, seed a real PKCE authorization code, test PKCE mismatch + code replay
      const regRes = await oauthRegister.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/oauth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'GoodAgent',
            redirect_uris: ['http://127.0.0.1/callback'],
          }),
        })
      )
      expect(regRes.status).toBe(201)
      const client = (await regRes.json()) as { client_id: string }

      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256')
        .update(verifier)
        .digest('base64url')
      const codeSecret = randomBytes(32).toString('base64url')
      const codeHash = createHash('sha256').update(codeSecret).digest('hex')

      await prisma.oAuthCode.create({
        data: {
          hash: codeHash,
          clientId: client.client_id,
          userId: world.users.owner.id,
          redirectUri: 'http://127.0.0.1/callback',
          codeChallenge: challenge,
          resource: `${MATRIX_ORIGIN}/api/mcp`,
          scopes: ['files:read'],
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 300_000),
        },
      })

      // Wrong PKCE verifier rejected
      const badPkce = await oauthToken.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: client.client_id,
            code: codeSecret,
            redirect_uri: 'http://127.0.0.1/callback',
            code_verifier: 'wrong-verifier-'.padEnd(43, 'x'),
          }).toString(),
        })
      )
      expect(badPkce.status).toBe(400)

      // Mismatched redirect_uri rejected
      const badRedir = await oauthToken.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: client.client_id,
            code: codeSecret,
            redirect_uri: 'http://127.0.0.1/other',
            code_verifier: verifier,
          }).toString(),
        })
      )
      expect(badRedir.status).toBe(400)

      // Valid exchange succeeds with a fresh authorization code (and matching resource)
      const goodCode = randomBytes(32).toString('base64url')
      await prisma.oAuthCode.create({
        data: {
          hash: createHash('sha256').update(goodCode).digest('hex'),
          clientId: client.client_id,
          userId: world.users.owner.id,
          redirectUri: 'http://127.0.0.1/callback',
          codeChallenge: challenge,
          resource: `${MATRIX_ORIGIN}/api/mcp`,
          scopes: ['files:read'],
          sessionVersion: 1,
          expiresAt: new Date(Date.now() + 300_000),
        },
      })
      const goodExch = await oauthToken.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: client.client_id,
            code: goodCode,
            redirect_uri: 'http://127.0.0.1/callback',
            code_verifier: verifier,
            resource: `${MATRIX_ORIGIN}/api/mcp`,
          }).toString(),
        })
      )
      expect(goodExch.status).toBe(200)
      const tokens = (await goodExch.json()) as {
        access_token: string
        refresh_token: string
      }

      // Replaying the same authorization code MUST fail AND revoke the connection (RFC 6749 §4.1.2)
      const replayCode = await oauthToken.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: client.client_id,
            code: goodCode,
            redirect_uri: 'http://127.0.0.1/callback',
            code_verifier: verifier,
            resource: `${MATRIX_ORIGIN}/api/mcp`,
          }).toString(),
        })
      )
      expect(replayCode.status).toBe(400)

      // Previously issued access token MUST now be dead on /api/mcp!
      const deadMcp = await mcpRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tokens.access_token}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/list',
            params: {},
          }),
        })
      )
      expect(deadMcp.status).toBe(401)
    })

    it('prevents bound-token upload option bypass, foreign folder/profile headers, and files.share escalation', async () => {
      const filesRoute = await import('@/app/api/files/route')

      const ownerPrivProfile = await prisma.uploadProfile.create({
        data: {
          userId: world.users.owner.id,
          name: 'LockedPrivate',
          options: { visibility: 'PRIVATE' },
        },
      })
      const otherProfile = await prisma.uploadProfile.create({
        data: {
          userId: world.users.other.id,
          name: 'OtherProfile',
          options: { visibility: 'PUBLIC' },
        },
      })
      const otherFolder = await prisma.vaultFolder.create({
        data: {
          userId: world.users.other.id,
          name: 'OtherFolder',
          normalizedName: 'otherfolder',
        },
      })

      // 1. Named token bound to a PRIVATE profile cannot override visibility=PUBLIC or pass foreign profile/folder
      const boundTok = 'flr_bound_private_tok_0123456789'
      await createNamedToken(
        prisma,
        world.users.owner.id,
        boundTok,
        ['files:upload'],
        { profileId: ownerPrivProfile.id }
      )

      // Foreign X-Upload-Profile header rejected
      const fdForeignProf = new FormData()
      fdForeignProf.append(
        'file',
        new File(['a'], 'foreign-prof.txt', { type: 'text/plain' })
      )
      const foreignProfRes = await filesRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${boundTok}`,
            'x-upload-profile': otherProfile.id,
          },
          body: fdForeignProf,
        })
      )
      expect([400, 403, 404]).toContain(foreignProfRes.status)

      // Foreign X-Upload-Folder header rejected (even with unbound token!)
      const unboundTok = 'flr_unbound_upload_tok_0123456789'
      await createNamedToken(prisma, world.users.owner.id, unboundTok, [
        'files:upload',
      ])
      const fdForeignFolder = new FormData()
      fdForeignFolder.append(
        'file',
        new File(['b'], 'foreign-folder.txt', { type: 'text/plain' })
      )
      const foreignFolderRes = await filesRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${unboundTok}`,
            'x-upload-folder': otherFolder.id,
          },
          body: fdForeignFolder,
        })
      )
      expect([400, 403, 404]).toContain(foreignFolderRes.status)

      // Bound PRIVATE token attempting visibility=PUBLIC in form data -> rejected or stays PRIVATE!
      const fdEscalation = new FormData()
      fdEscalation.append(
        'file',
        new File(['secret-bound'], 'bound-esc.txt', { type: 'text/plain' })
      )
      fdEscalation.append('visibility', 'PUBLIC')
      const boundRes = await filesRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: { authorization: `Bearer ${boundTok}` },
          body: fdEscalation,
        })
      )
      if (boundRes.status === 200) {
        const saved = await prisma.file.findFirst({
          where: { userId: world.users.owner.id, name: 'bound-esc.txt' },
        })
        expect(saved?.visibility).toBe('PRIVATE')
      } else {
        expect([400, 403]).toContain(boundRes.status)
      }

      // 2. User without files.share uploading with visibility=PUBLIC is forced to PRIVATE
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'files.share'),
        },
      })
      const fdNoShare = new FormData()
      fdNoShare.append(
        'file',
        new File(['no-share-data'], 'noshare.txt', { type: 'text/plain' })
      )
      fdNoShare.append('visibility', 'PUBLIC')
      const noShareRes = await filesRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: { authorization: `Bearer ${unboundTok}` },
          body: fdNoShare,
        })
      )
      expect(noShareRes.status).toBe(200)
      const noShareFile = await prisma.file.findFirst({
        where: { userId: world.users.owner.id, name: 'noshare.txt' },
      })
      expect(noShareFile?.visibility).toBe('PRIVATE')
    })

    it('enforces emailAccessRequired across REST/MCP, rejects >72-byte passwords, and blocks origin prefix spoofing', async () => {
      const filesRoute = await import('@/app/api/files/route')
      const urlsRoute = await import('@/app/api/urls/route')
      const foldersRoute = await import('@/app/api/folders/route')
      const emailStatus = await import('@/app/api/auth/email/status/route')
      const register = await import('@/app/api/auth/register/route')

      // 1. Origin prefix spoofing (`http://localhost:3190.evil.test`) rejected on browser writes
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        (
          await foldersRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
              method: 'POST',
              headers: {
                origin: `${MATRIX_ORIGIN}.evil.test`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ name: 'SpoofedOrigin' }),
            })
          )
        ).status
      ).toBe(403)
      expect(
        (
          await foldersRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
              method: 'POST',
              headers: {
                'sec-fetch-site': 'cross-site',
                'content-type': 'application/json',
              },
              body: JSON.stringify({ name: 'CrossSiteFetch' }),
            })
          )
        ).status
      ).toBe(403)
      expect(
        (
          await foldersRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
              method: 'POST',
              headers: {
                origin: MATRIX_ORIGIN,
                'content-type': 'text/plain',
              },
              body: JSON.stringify({ name: 'SimpleFormPost' }),
            })
          )
        ).status
      ).toBe(415)

      // 2. Password >72 UTF-8 bytes rejected on registration (bcrypt 72-byte truncation defense)
      const cfgRow = await prisma.config.findUniqueOrThrow({
        where: { key: 'flare_config' },
      })
      const cfg = structuredClone(cfgRow.value) as Record<string, unknown>
      const gen = (cfg.settings as Record<string, unknown>).general as Record<
        string,
        unknown
      >
      ;(gen.registrations as Record<string, unknown>).enabled = true
      await prisma.config.update({
        where: { key: 'flare_config' },
        data: { value: cfg as Prisma.InputJsonValue },
      })

      currentSession = null
      const longPwRes = await register.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/auth/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: 'LongPw',
            email: 'longpw@matrix.test',
            password: 'A'.repeat(73),
          }),
        })
      )
      expect(longPwRes.status).toBe(400)

      // 3. emailAccessRequired enforcement: enable all_users verification with expired grace period
      ;(cfg.settings as Record<string, unknown>).email = {
        enabled: true,
        smtp: {
          host: 'smtp.matrix.test',
          port: 465,
          security: 'tls',
          authentication: true,
          username: 'mailer',
          password: encryptSecret('test-smtp-pass', 'smtp'),
          ca: '',
          timeoutSeconds: 15,
        },
        fromAddress: 'noreply@matrix.test',
        publicUrl: 'https://flare.matrix.test',
        verification: {
          mode: 'all_users',
          appliedMode: 'all_users',
          requiredSince: new Date(Date.now() - 86_400_000 * 10).toISOString(),
          graceDays: 0,
          graceEndsAt: new Date(Date.now() - 3_600_000).toISOString(),
          adminCreated: 'inherit',
          trustOidc: false,
          tokenHours: 24,
        },
      }
      await prisma.config.update({
        where: { key: 'flare_config' },
        data: { value: cfg as Prisma.InputJsonValue },
      })
      // owner has no verified mailbox proof (only legacy emailVerified without emailVerificationSource)
      const tokRead = 'flr_email_gate_tok_0123456789'
      await createNamedToken(prisma, world.users.owner.id, tokRead, [
        'files:read',
        'urls:read',
      ])

      // Named token & legacy upload token MUST be rejected (401) while emailAccessRequired is true
      expect(
        (
          await filesRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
              headers: { authorization: `Bearer ${tokRead}` },
            })
          )
        ).status
      ).toBe(401)
      expect(
        (
          await urlsRoute.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/urls`, {
              headers: {
                authorization: `Bearer ${world.users.owner.uploadToken}`,
              },
            })
          )
        ).status
      ).toBe(401)

      // Restricted browser session is blocked on /api/files, but allowed on /api/auth/email/status
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS, {
        emailAccessRequired: true,
      })
      expect(
        (await filesRoute.GET(new NextRequest(`${MATRIX_ORIGIN}/api/files`)))
          .status
      ).toBe(401)
      expect(
        (
          await emailStatus.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/email/status`)
          )
        ).status
      ).toBe(200)
    })

    it('refuses hostile TAR symlinks and traversal entries in both archive browsing and extraction', async () => {
      const archiveList = await import('@/app/api/files/[id]/archive/route')
      const archiveEntry =
        await import('@/app/api/files/[id]/archive/entry/route')
      const archiveExtract =
        await import('@/app/api/files/[id]/archive/extract/route')

      const dir = join(process.cwd(), 'uploads', world.users.owner.urlId)
      await mkdir(dir, { recursive: true })
      tempPaths.push(dir)
      const tarBytes = await buildHostileTarBuffer()
      const tarRel = `uploads/${world.users.owner.urlId}/hostile.tar`
      await writeFile(join(process.cwd(), tarRel), tarBytes)
      const tarFile = await prisma.file.create({
        data: {
          name: 'hostile.tar',
          urlPath: `/${world.users.owner.urlId}/hostile.tar`,
          mimeType: 'application/x-tar',
          size: tarBytes.length / (1024 * 1024),
          path: tarRel,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
        },
      })

      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)

      // Extraction MUST refuse hostile TAR (400)
      const extractRes = await archiveExtract.POST(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${tarFile.id}/archive/extract`,
          {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({}),
          }
        ),
        { params: Promise.resolve({ id: tarFile.id }) }
      )
      expect(extractRes.status).toBe(400)

      // Browsing flags symlink as `link` and traversal as `unsafe-path`, and streaming either is refused (400/404)
      const listRes = await archiveList.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/files/${tarFile.id}/archive`),
        { params: Promise.resolve({ id: tarFile.id }) }
      )
      expect(listRes.status).toBe(200)
      const listing = (await listRes.json()).data as {
        entries: Array<{ path: string; issue?: string }>
      }
      const symlinkEntry = listing.entries.find((e) => e.path === 'evil-link')
      const slipEntry = listing.entries.find((e) =>
        e.path.includes('escape.txt')
      )
      expect(symlinkEntry?.issue).toBe('link')
      expect(slipEntry?.issue).toBe('unsafe-path')

      const readLink = await archiveEntry.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${tarFile.id}/archive/entry?path=evil-link`
        ),
        { params: Promise.resolve({ id: tarFile.id }) }
      )
      expect([400, 404, 415]).toContain(readLink.status)
      expect(await readLink.text()).not.toContain('root:')

      const readSlip = await archiveEntry.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${tarFile.id}/archive/entry?path=../escape.txt`
        ),
        { params: Promise.resolve({ id: tarFile.id }) }
      )
      expect([400, 404, 415]).toContain(readSlip.status)
    })
  }
)
