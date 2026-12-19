import { NextRequest } from 'next/server'

import type { Prisma, PrismaClient } from '@prisma/client'
import archiver from 'archiver'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { exportEntryNamer } from '@/lib/files/export-entry-names'
import { ALL_PERMISSIONS, DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import {
  ALLOWED_CORS_ORIGIN,
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  matrixOwnerUrlId,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('round_a')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('next-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-auth')>()
  return {
    ...actual,
    getServerSession: vi.fn(async () => currentSession),
  }
})

async function buildZipBuffer(
  entries: Array<{ name: string; content: string }>
) {
  return new Promise<Buffer>((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 1 } })
    const chunks: Buffer[] = []
    archive.on('data', (chunk: Buffer) => chunks.push(chunk))
    archive.on('end', () => resolve(Buffer.concat(chunks)))
    archive.on('error', reject)
    for (const entry of entries) {
      archive.append(entry.content, { name: entry.name })
    }
    void archive.finalize()
  })
}

async function buildJpegWithExifCanary(canary: string): Promise<Buffer> {
  const base = await sharp({
    create: {
      width: 120,
      height: 120,
      channels: 3,
      background: { r: 20, g: 80, b: 160 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer()
  // Insert a JPEG COM (0xFFFE) + APP1 EXIF-like metadata segment right after SOI (0xFFD8)
  const payload = Buffer.from(`Exif\0\0${canary}`, 'utf8')
  const segLen = payload.length + 2
  const seg = Buffer.alloc(4 + payload.length)
  seg[0] = 0xff
  seg[1] = 0xe1
  seg.writeUInt16BE(segLen, 2)
  payload.copy(seg, 4)
  return Buffer.concat([base.subarray(0, 2), seg, base.subarray(2)])
}

describeMatrix(
  'creative attacks round A: races, traversal, stale access, cache/CORS, EXIF',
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
      vi.stubEnv('FLARE_CORS_ORIGINS', ALLOWED_CORS_ORIGIN)

      const prismaMod = await import('@/lib/database/prisma')
      prisma = prismaMod.prisma
    })

    beforeEach(async () => {
      currentSession = null
      vi.stubEnv('FLARE_CORS_ORIGINS', ALLOWED_CORS_ORIGIN)
      world = await resetMatrixDatabase(prisma, {
        mcpEnabled: true,
        mcpAdministration: true,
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

    it('prevents race-condition oversubscription on single-use invites, single-use MCP transfers, quotas, and password brute-force limits', async () => {
      const invites = await import('@/app/api/invites/route')
      const register = await import('@/app/api/auth/register/route')
      const transfer = await import('@/app/api/mcp/transfer/[ticket]/route')
      const filesRoute = await import('@/app/api/files/route')
      const rawRoute =
        await import('@/app/(raw)/[userUrlId]/[filename]/raw/route')

      // 1. Parallel single-use invite redemption: 8 concurrent signups -> strictly 1 succeeds
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      const invRes = await invites.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/invites`, {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ maxUses: 1, note: 'SingleUseRace' }),
        })
      )
      expect(invRes.status).toBe(201)
      const invJson = await invRes.json()
      const inviteToken = invJson.invite.token as string
      const inviteId = invJson.invite.id as string

      currentSession = null
      const regResults = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          register.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/register`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-forwarded-for': `198.51.100.${i + 1}`,
              },
              body: JSON.stringify({
                name: `Racer ${i}`,
                email: `racer${i}@matrix.test`,
                password: 'ValidRacePassword123!',
                invite: inviteToken,
              }),
            })
          )
        )
      )
      const regStatuses = regResults.map((r) => r.status)
      expect(regStatuses.filter((s) => s === 200)).toHaveLength(1)
      expect(regStatuses.filter((s) => s !== 200)).toHaveLength(7)
      const updatedInvite = await prisma.invite.findUniqueOrThrow({
        where: { id: inviteId },
      })
      expect(updatedInvite.uses).toBe(1)

      // 2. Parallel MCP single-use upload transfer URL: 5 concurrent uploads -> strictly 1 publishes
      const tok = await createNamedToken(
        prisma,
        world.users.owner.id,
        'flr_race_upload_tok_0123456789',
        ['mcp', 'files:upload']
      )
      const ticket = randomBytes(32).toString('base64url')
      const ticketHash = createHash('sha256').update(ticket).digest('hex')
      await prisma.agentTransfer.create({
        data: {
          secretHash: ticketHash,
          kind: 'upload',
          userId: world.users.owner.id,
          credential: `token:${tok.id}`,
          options: {
            filename: 'single.txt',
            options: { visibility: 'PRIVATE' },
          },
          expiresAt: new Date(Date.now() + 300_000),
        },
      })

      const transferResults = await Promise.all(
        Array.from({ length: 5 }, (_, i) => {
          const fd = new FormData()
          fd.append(
            'file',
            new File([`payload-${i}`], 'single.txt', { type: 'text/plain' })
          )
          return transfer.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/mcp/transfer/${ticket}`, {
              method: 'POST',
              body: fd,
            }),
            { params: Promise.resolve({ ticket }) }
          )
        })
      )
      expect(transferResults.filter((r) => r.status === 200)).toHaveLength(1)
      expect(
        await prisma.file.count({
          where: { userId: world.users.owner.id, name: 'single.txt' },
        })
      ).toBe(1)

      // 3. Parallel storage quota race: quota = 0.01 MB (~10 KiB); 6 parallel uploads of 7 KiB -> at most 1 succeeds
      const cfgRow = await prisma.config.findUniqueOrThrow({
        where: { key: 'flare_config' },
      })
      const cfg = structuredClone(cfgRow.value) as Record<string, unknown>
      const storageCfg = (
        (cfg.settings as Record<string, unknown>).general as Record<
          string,
          unknown
        >
      ).storage as Record<string, unknown>
      storageCfg.quotas = {
        enabled: true,
        default: { value: 0.01, unit: 'MB' },
      }
      await prisma.config.update({
        where: { key: 'flare_config' },
        data: { value: cfg as Prisma.InputJsonValue },
      })

      const uploadTok = 'flr_race_quota_tok_0123456789'
      await createNamedToken(prisma, world.users.other.id, uploadTok, [
        'files:upload',
      ])
      const chunk7k = 'A'.repeat(7 * 1024)
      const quotaResults = await Promise.all(
        Array.from({ length: 6 }, (_, i) => {
          const fd = new FormData()
          fd.append(
            'file',
            new File([chunk7k], `quota-${i}.txt`, { type: 'text/plain' })
          )
          return filesRoute.POST(
            new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
              method: 'POST',
              headers: { authorization: `Bearer ${uploadTok}` },
              body: fd,
            })
          )
        })
      )
      expect(
        quotaResults.filter((r) => r.status === 200).length
      ).toBeLessThanOrEqual(1)
      const otherAfter = await prisma.user.findUniqueOrThrow({
        where: { id: world.users.other.id },
        select: { storageUsed: true },
      })
      expect(otherAfter.storageUsed).toBeLessThanOrEqual(0.0101)

      // 4. Parallel password brute-force around the 10-guess limit
      const dir = join(process.cwd(), 'uploads', world.users.owner.urlId)
      await mkdir(dir, { recursive: true })
      tempPaths.push(dir)
      const rel = `uploads/${world.users.owner.urlId}/pw-race.txt`
      await writeFile(join(process.cwd(), rel), 'SECRET_PW_BODY')
      const { hashFilePassword } = await import('@/lib/files/password-hash')
      await prisma.file.create({
        data: {
          name: 'pw-race.txt',
          urlPath: `/${world.users.owner.urlId}/pw-race.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: rel,
          visibility: 'PUBLIC',
          password: await hashFilePassword('CorrectPass99!'),
          userId: world.users.owner.id,
        },
      })

      const guesses = await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          rawRoute.GET(
            new NextRequest(
              `${MATRIX_ORIGIN}/${world.users.owner.urlId}/pw-race.txt/raw?password=wrong-guess-${i}`,
              { headers: { 'x-forwarded-for': '203.0.113.55' } }
            ),
            {
              params: Promise.resolve({
                userUrlId: world.users.owner.urlId,
                filename: 'pw-race.txt',
              }),
            }
          )
        )
      )
      expect(guesses.some((r) => r.status === 429)).toBe(true)
      const afterLockout = await rawRoute.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/${world.users.owner.urlId}/pw-race.txt/raw?password=CorrectPass99!`,
          { headers: { 'x-forwarded-for': '203.0.113.55' } }
        ),
        {
          params: Promise.resolve({
            userUrlId: world.users.owner.urlId,
            filename: 'pw-race.txt',
          }),
        }
      )
      expect(afterLockout.status).toBe(429)
      expect(afterLockout.headers.get('retry-after')).toBeTruthy()
    })

    it('blocks path traversal in archive extraction, upload filenames, and export entry naming', async () => {
      const extractRoute =
        await import('@/app/api/files/[id]/archive/extract/route')
      const filesRoute = await import('@/app/api/files/route')

      // 1. Archive with ZipSlip `../escape.txt` entry -> rejected (400), nothing extracted
      const dir = join(process.cwd(), 'uploads', world.users.owner.urlId)
      await mkdir(dir, { recursive: true })
      if (!tempPaths.includes(dir)) tempPaths.push(dir)
      const zipBytes = await buildZipBuffer([
        { name: '../escape.txt', content: 'pwned' },
      ])
      const zipRel = `uploads/${world.users.owner.urlId}/slip.zip`
      await writeFile(join(process.cwd(), zipRel), zipBytes)
      const zipFile = await prisma.file.create({
        data: {
          name: 'slip.zip',
          urlPath: `/${world.users.owner.urlId}/slip.zip`,
          mimeType: 'application/zip',
          size: zipBytes.length / (1024 * 1024),
          path: zipRel,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
        },
      })

      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const extractRes = await extractRoute.POST(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${zipFile.id}/archive/extract`,
          {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({}),
          }
        ),
        { params: Promise.resolve({ id: zipFile.id }) }
      )
      expect(extractRes.status).toBe(400)
      expect(
        await prisma.file.count({
          where: { userId: world.users.owner.id, name: 'escape.txt' },
        })
      ).toBe(0)

      // 2. Direct upload with traversal filename strips directory segments
      const fd = new FormData()
      fd.append(
        'file',
        new File(['safe-bytes'], '../../../etc/passwd', { type: 'text/plain' })
      )
      const upRes = await filesRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: { origin: MATRIX_ORIGIN },
          body: fd,
        })
      )
      expect(upRes.status).toBe(200)
      const upFile = await prisma.file.findFirst({
        where: { userId: world.users.owner.id, NOT: { id: zipFile.id } },
      })
      expect(upFile?.name).toBe('passwd')
      expect(
        upFile?.path.startsWith(`uploads/${world.users.owner.urlId}/`)
      ).toBe(true)

      // 3. Export entry namer neutralizes historical path-traversal filenames
      const namer = exportEntryNamer()
      const entry = namer({
        name: '../../evil/secret.txt',
        uploadedAt: new Date('2026-01-01T00:00:00Z'),
      })
      expect(entry).toBe('files/2026-01-01/secret.txt')
      expect(entry).not.toContain('..')
    })

    it('immediately revokes stale access after file password change, folder unshare, session invalidation, and file deletion', async () => {
      const shareArchive =
        await import('@/app/api/files/[id]/archive/share/route')
      const shareEntry =
        await import('@/app/api/files/[id]/archive/share/entry/route')
      const fileIdRoute = await import('@/app/api/files/[id]/route')
      const folderIdRoute = await import('@/app/api/folders/[id]/route')
      const sharedFolderLib = await import('@/lib/folders/shared')
      const userSessions = await import('@/app/api/users/[id]/sessions/route')
      const secGet = await import('@/app/api/auth/security/route')
      const rawRoute =
        await import('@/app/(raw)/[userUrlId]/[filename]/raw/route')

      // 1. Shared archive unlock cookie invalidated immediately when file password changes
      const dir = join(process.cwd(), 'uploads', world.users.owner.urlId)
      await mkdir(dir, { recursive: true })
      if (!tempPaths.includes(dir)) tempPaths.push(dir)
      const zipBytes = await buildZipBuffer([
        { name: 'note.txt', content: 'ARCHIVE_SECRET_MEMBER' },
      ])
      const zipRel = `uploads/${world.users.owner.urlId}/locked-arch.zip`
      await writeFile(join(process.cwd(), zipRel), zipBytes)
      const { hashFilePassword } = await import('@/lib/files/password-hash')
      const archFile = await prisma.file.create({
        data: {
          name: 'locked-arch.zip',
          urlPath: `/${world.users.owner.urlId}/locked-arch.zip`,
          mimeType: 'application/zip',
          size: zipBytes.length / (1024 * 1024),
          path: zipRel,
          visibility: 'PUBLIC',
          password: await hashFilePassword('OldArchivePass1!'),
          userId: world.users.owner.id,
        },
      })

      // Anonymous visitor unlocks with OldArchivePass1! and captures unlock cookie
      const unlockRes = await shareArchive.POST(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${archFile.id}/archive/share`,
          {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ password: 'OldArchivePass1!' }),
          }
        ),
        { params: Promise.resolve({ id: archFile.id }) }
      )
      expect(unlockRes.status).toBe(200)
      const cookieHeader = unlockRes.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ')
      expect(cookieHeader).toContain('=')

      // Cookie works before password change
      const entryBefore = await shareEntry.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${archFile.id}/archive/share/entry?path=note.txt`,
          { headers: { cookie: cookieHeader } }
        ),
        { params: Promise.resolve({ id: archFile.id }) }
      )
      expect(entryBefore.status).toBe(200)

      // Owner changes file password -> old unlock cookie MUST immediately fail!
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const changePw = await fileIdRoute.PATCH(
        new NextRequest(`${MATRIX_ORIGIN}/api/files/${archFile.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ password: 'NewArchivePass2!' }),
        }),
        { params: Promise.resolve({ id: archFile.id }) }
      )
      expect(changePw.status).toBe(200)

      currentSession = null
      const entryAfter = await shareEntry.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${archFile.id}/archive/share/entry?path=note.txt`,
          { headers: { cookie: cookieHeader } }
        ),
        { params: Promise.resolve({ id: archFile.id }) }
      )
      expect([401, 403]).toContain(entryAfter.status)

      // 2. Folder unshare immediately invalidates share token
      const folder = await prisma.vaultFolder.create({
        data: {
          userId: world.users.owner.id,
          name: 'UnshareTest',
          normalizedName: 'unsharetest',
        },
      })
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const shareOn = await folderIdRoute.PATCH(
        new NextRequest(`${MATRIX_ORIGIN}/api/folders/${folder.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ sharing: true }),
        }),
        { params: Promise.resolve({ id: folder.id }) }
      )
      expect(shareOn.status).toBe(200)
      const shareToken = (await shareOn.json()).data.shareToken as string
      expect(await sharedFolderLib.getSharedFolder(shareToken)).not.toBeNull()
      expect(
        (
          await folderIdRoute.PATCH(
            new NextRequest(`${MATRIX_ORIGIN}/api/folders/${folder.id}`, {
              method: 'PATCH',
              headers: {
                origin: MATRIX_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ sharing: false }),
            }),
            { params: Promise.resolve({ id: folder.id }) }
          )
        ).status
      ).toBe(200)
      expect(await sharedFolderLib.getSharedFolder(shareToken)).toBeNull()

      // 3. Admin signs out owner everywhere -> stale sessionVersion immediately rejected (401)
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      expect(
        (
          await userSessions.DELETE(
            new NextRequest(
              `${MATRIX_ORIGIN}/api/users/${world.users.owner.id}/sessions`,
              { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
            ),
            { params: Promise.resolve({ id: world.users.owner.id }) }
          )
        ).status
      ).toBe(204)

      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS, {
        sessionVersion: 1,
      })
      expect(
        (
          await secGet.GET(
            new NextRequest(`${MATRIX_ORIGIN}/api/auth/security`)
          )
        ).status
      ).toBe(401)

      // 4. File deletion immediately blocks /raw
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS, {
        sessionVersion: 2,
      })
      expect(
        (
          await fileIdRoute.DELETE(
            new NextRequest(`${MATRIX_ORIGIN}/api/files/${archFile.id}`, {
              method: 'DELETE',
              headers: { origin: MATRIX_ORIGIN },
            }),
            { params: Promise.resolve({ id: archFile.id }) }
          )
        ).status
      ).toBe(200)

      currentSession = null
      expect(
        (
          await rawRoute.GET(
            new NextRequest(
              `${MATRIX_ORIGIN}/${world.users.owner.urlId}/locked-arch.zip/raw`
            ),
            {
              params: Promise.resolve({
                userUrlId: world.users.owner.urlId,
                filename: 'locked-arch.zip',
              }),
            }
          )
        ).status
      ).toBe(404)
    })

    it('enforces CORS without credentials, cache isolation, and EXIF stripping on resized thumbnails', async () => {
      const filesRoute = await import('@/app/api/files/route')
      const rawRoute =
        await import('@/app/(raw)/[userUrlId]/[filename]/raw/route')
      const thumbRoute = await import('@/app/api/files/[id]/thumbnail/route')
      const usersRoute = await import('@/app/api/users/route')

      const dir = join(process.cwd(), 'uploads', world.users.owner.urlId)
      await mkdir(dir, { recursive: true })
      if (!tempPaths.includes(dir)) tempPaths.push(dir)

      // Seed a JPEG containing an EXIF/GPS canary
      const exifCanary = 'GPS_EXIF_CANARY_37_7749_N'
      const jpegWithExif = await buildJpegWithExifCanary(exifCanary)
      const imgRel = `uploads/${world.users.owner.urlId}/photo.jpg`
      await writeFile(join(process.cwd(), imgRel), jpegWithExif)
      const pubImg = await prisma.file.create({
        data: {
          name: 'photo.jpg',
          urlPath: `/${world.users.owner.urlId}/photo.jpg`,
          mimeType: 'image/jpeg',
          size: jpegWithExif.length / (1024 * 1024),
          path: imgRel,
          visibility: 'PUBLIC',
          userId: world.users.owner.id,
        },
      })
      const privRel = `uploads/${world.users.owner.urlId}/priv-cache.txt`
      await writeFile(join(process.cwd(), privRel), 'PRIVATE_CACHE_BODY')
      await prisma.file.create({
        data: {
          name: 'priv-cache.txt',
          urlPath: `/${world.users.owner.urlId}/priv-cache.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: privRel,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
        },
      })

      // 1. CORS with FLARE_CORS_ORIGINS: never sets Access-Control-Allow-Credentials, blocks evil origin, sets Vary: Origin
      const tokRead = 'flr_cors_test_tok_0123456789'
      await createNamedToken(prisma, world.users.owner.id, tokRead, [
        'files:read',
      ])

      const allowedApi = await filesRoute.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          headers: {
            origin: ALLOWED_CORS_ORIGIN,
            authorization: `Bearer ${tokRead}`,
          },
        })
      )
      expect(allowedApi.status).toBe(200)
      expect(allowedApi.headers.get('access-control-allow-origin')).toBe(
        ALLOWED_CORS_ORIGIN
      )
      expect(
        allowedApi.headers.get('access-control-allow-credentials')
      ).toBeNull()
      expect(allowedApi.headers.get('vary')?.toLowerCase()).toContain('origin')

      const evilApi = await filesRoute.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          headers: {
            origin: EVIL_CORS_ORIGIN,
            authorization: `Bearer ${tokRead}`,
          },
        })
      )
      expect(evilApi.headers.get('access-control-allow-origin')).toBeNull()
      expect(evilApi.headers.get('access-control-allow-credentials')).toBeNull()

      // Preflight on /api/files allows only GET, POST (not DELETE)
      const preflightOk = await filesRoute.OPTIONS(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'OPTIONS',
          headers: {
            origin: ALLOWED_CORS_ORIGIN,
            'access-control-request-method': 'GET',
          },
        })
      )
      expect(preflightOk.headers.get('access-control-allow-origin')).toBe(
        ALLOWED_CORS_ORIGIN
      )
      expect(
        preflightOk.headers.get('access-control-allow-credentials')
      ).toBeNull()
      expect(preflightOk.headers.get('access-control-allow-methods')).toBe(
        'GET, POST'
      )

      const preflightDisallowedMethod = await filesRoute.OPTIONS(
        new NextRequest(`${MATRIX_ORIGIN}/api/files`, {
          method: 'OPTIONS',
          headers: {
            origin: ALLOWED_CORS_ORIGIN,
            'access-control-request-method': 'DELETE',
          },
        })
      )
      expect(
        preflightDisallowedMethod.headers.get('access-control-allow-origin')
      ).toBeNull()

      // Non-CORS admin route NEVER receives ACAO even for an allowed origin
      currentSession = sessionFor(world.users.admin, ALL_PERMISSIONS)
      const adminCors = await usersRoute.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/users`, {
          headers: { origin: ALLOWED_CORS_ORIGIN },
        })
      )
      expect(adminCors.status).toBe(200)
      expect(adminCors.headers.get('access-control-allow-origin')).toBeNull()

      // Private file served to owner NEVER receives public Cache-Control and NEVER receives ACAC
      currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const ownerPriv = await rawRoute.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/${world.users.owner.urlId}/priv-cache.txt/raw`,
          { headers: { origin: ALLOWED_CORS_ORIGIN } }
        ),
        {
          params: Promise.resolve({
            userUrlId: world.users.owner.urlId,
            filename: 'priv-cache.txt',
          }),
        }
      )
      expect(ownerPriv.status).toBe(200)
      expect(ownerPriv.headers.get('cache-control')).toBe('private, no-store')
      expect(
        ownerPriv.headers.get('access-control-allow-credentials')
      ).toBeNull()

      // 2. Resized thumbnail (?w=64) strips EXIF/GPS metadata; /raw preserves original bytes verbatim by design
      currentSession = null
      const thumbRes = await thumbRoute.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/api/files/${pubImg.id}/thumbnail?w=64`
        ),
        { params: Promise.resolve({ id: pubImg.id }) }
      )
      expect(thumbRes.status).toBe(200)
      const thumbBytes = Buffer.from(await thumbRes.arrayBuffer()).toString(
        'latin1'
      )
      expect(thumbBytes).not.toContain(exifCanary)

      const rawRes = await rawRoute.GET(
        new NextRequest(
          `${MATRIX_ORIGIN}/${world.users.owner.urlId}/photo.jpg/raw`
        ),
        {
          params: Promise.resolve({
            userUrlId: world.users.owner.urlId,
            filename: 'photo.jpg',
          }),
        }
      )
      expect(rawRes.status).toBe(200)
      const rawBytes = Buffer.from(await rawRes.arrayBuffer()).toString(
        'latin1'
      )
      expect(rawBytes).toContain(exifCanary)
    })
  }
)
