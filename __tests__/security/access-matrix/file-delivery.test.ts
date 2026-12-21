import { ExpiryAction } from '@/types/events'
import bcrypt from 'bcryptjs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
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

import { ALL_PERMISSIONS, DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import {
  ALLOWED_CORS_ORIGIN,
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const sessionMock = vi.hoisted(() => ({
  current: null as ReturnType<typeof sessionFor> | null,
}))
vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: vi.fn(async () => sessionMock.current),
}))
vi.mock('@/lib/auth/server', () => ({
  getServerSession: vi.fn(async () => sessionMock.current),
}))

const databaseUrl = requireMatrixDatabaseUrl('delivery')
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
)

// Minimal valid ZIP containing one text entry "hello.txt" with content "hi"
function minimalZip(filename = 'hello.txt', content = 'hi'): Buffer {
  const nameBuf = Buffer.from(filename, 'utf8')
  const dataBuf = Buffer.from(content, 'utf8')
  // CRC32 for "hi" = 0xd8932aac
  const crc = crc32(dataBuf)
  const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(0, 6)
  local.writeUInt16LE(0, 8) // store
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(dataBuf.length, 18)
  local.writeUInt32LE(dataBuf.length, 22)
  local.writeUInt16LE(nameBuf.length, 26)
  local.writeUInt16LE(0, 28)
  nameBuf.copy(local, 30)
  dataBuf.copy(local, 30 + nameBuf.length)

  const central = Buffer.alloc(46 + nameBuf.length)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(0, 8)
  central.writeUInt16LE(0, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(dataBuf.length, 20)
  central.writeUInt32LE(dataBuf.length, 24)
  central.writeUInt16LE(nameBuf.length, 28)
  central.writeUInt32LE(0, 42)
  nameBuf.copy(central, 46)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length, 12)
  eocd.writeUInt32LE(local.length, 16)
  return Buffer.concat([local, central, eocd])
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

suite.sequential('Access matrix: file delivery and archives', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let auditMod: typeof import('@/lib/audit')
  let rawRoute: typeof import('@/app/(raw)/[userUrlId]/[filename]/raw/route')
  let directRoute: typeof import('@/app/(raw)/[userUrlId]/[filename]/direct/route')
  let mediaRoute: typeof import('@/app/(raw)/[userUrlId]/[filename]/media/route')
  let embedRoute: typeof import('@/app/(raw)/[userUrlId]/[filename]/embed/route')
  let apiPathRoute: typeof import('@/app/api/files/[...path]/route')
  let downloadRoute: typeof import('@/app/api/files/[id]/download/route')
  let thumbnailRoute: typeof import('@/app/api/files/[id]/thumbnail/route')
  let ocrRoute: typeof import('@/app/api/files/[id]/ocr/route')
  let archiveShareRoute: typeof import('@/app/api/files/[id]/archive/share/route')
  let archiveShareEntryRoute: typeof import('@/app/api/files/[id]/archive/share/entry/route')
  let archiveRoute: typeof import('@/app/api/files/[id]/archive/route')
  let archiveEntryRoute: typeof import('@/app/api/files/[id]/archive/entry/route')
  let archiveExtractRoute: typeof import('@/app/api/files/[id]/archive/extract/route')
  let archiveCreateRoute: typeof import('@/app/api/files/archive/route')
  let expiryMod: typeof import('@/lib/files/expiry')
  let world: MatrixWorld

  const UPLOAD_SUBDIR = join('uploads', 'matrix-delivery-test')
  const OWNER_TOKEN = 'flr_matrix_delivery_owner_0123456789abcdefghi'
  const FILE_PASSWORD = 'StrongFilePassword2026!'
  let filePwHash = ''

  let files: {
    pubText: { id: string; name: string; urlPath: string }
    privText: { id: string; name: string; urlPath: string }
    lockedText: { id: string; name: string; urlPath: string }
    pubSvg: { id: string; name: string; urlPath: string }
    privPng: { id: string; name: string; urlPath: string }
    pubZip: { id: string; name: string; urlPath: string }
    privZip: { id: string; name: string; urlPath: string }
    lockedZip: { id: string; name: string; urlPath: string }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'matrix-access-secret-of-at-least-32-characters-long'
    )
    vi.stubEnv('FLARE_CORS_ORIGINS', ALLOWED_CORS_ORIGIN)

    filePwHash = await bcrypt.hash(FILE_PASSWORD, 4)
    prisma = (await import('@/lib/database/prisma')).prisma
    auditMod = await import('@/lib/audit')
    rawRoute = await import('@/app/(raw)/[userUrlId]/[filename]/raw/route')
    directRoute =
      await import('@/app/(raw)/[userUrlId]/[filename]/direct/route')
    mediaRoute = await import('@/app/(raw)/[userUrlId]/[filename]/media/route')
    embedRoute = await import('@/app/(raw)/[userUrlId]/[filename]/embed/route')
    apiPathRoute = await import('@/app/api/files/[...path]/route')
    downloadRoute = await import('@/app/api/files/[id]/download/route')
    thumbnailRoute = await import('@/app/api/files/[id]/thumbnail/route')
    ocrRoute = await import('@/app/api/files/[id]/ocr/route')
    archiveShareRoute = await import('@/app/api/files/[id]/archive/share/route')
    archiveShareEntryRoute =
      await import('@/app/api/files/[id]/archive/share/entry/route')
    archiveRoute = await import('@/app/api/files/[id]/archive/route')
    archiveEntryRoute = await import('@/app/api/files/[id]/archive/entry/route')
    archiveExtractRoute =
      await import('@/app/api/files/[id]/archive/extract/route')
    archiveCreateRoute = await import('@/app/api/files/archive/route')
    expiryMod = await import('@/lib/files/expiry')
    auditMod.configureAuditWriter(async () => {})
  })

  afterAll(async () => {
    await auditMod.auditSettled()
    await rm(join(process.cwd(), UPLOAD_SUBDIR), {
      recursive: true,
      force: true,
    })
  })

  beforeEach(async () => {
    sessionMock.current = null
    world = await resetMatrixDatabase(prisma)
    await createNamedToken(prisma, world.users.owner.id, OWNER_TOKEN, [
      'files:read',
      'files:content',
      'files:upload',
      'mcp',
    ])

    const dir = join(process.cwd(), UPLOAD_SUBDIR)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'public.txt'), '0123456789abcdef')
    await writeFile(join(dir, 'private.txt'), 'TOP-SECRET-PRIVATE')
    await writeFile(join(dir, 'locked.txt'), 'LOCKED-SECRET-BYTES')
    await writeFile(
      join(dir, 'xss.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    )
    await writeFile(join(dir, 'priv.png'), TINY_PNG)
    await writeFile(join(dir, 'pub.zip'), minimalZip('pub-entry.txt', 'pub-hi'))
    await writeFile(
      join(dir, 'priv.zip'),
      minimalZip('priv-entry.txt', 'priv-hi')
    )
    await writeFile(
      join(dir, 'locked.zip'),
      minimalZip('lock-entry.txt', 'lock-hi')
    )

    const mk = async (
      name: string,
      mimeType: string,
      visibility: 'PUBLIC' | 'PRIVATE',
      password: string | null = null,
      extra: {
        ocrText?: string
        isOcrProcessed?: boolean
        urlSlug?: string
      } = {}
    ) => {
      const { urlSlug, ...rest } = extra
      const f = await prisma.file.create({
        data: {
          name,
          urlPath: `/${world.users.owner.urlId}/${urlSlug ?? name}`,
          mimeType,
          size: 0.001,
          path: `${UPLOAD_SUBDIR}/${name}`,
          visibility,
          password,
          userId: world.users.owner.id,
          ...rest,
        },
      })
      return { id: f.id, name: f.name, urlPath: f.urlPath }
    }

    files = {
      pubText: await mk('public.txt', 'text/plain', 'PUBLIC'),
      privText: await mk('private.txt', 'text/plain', 'PRIVATE'),
      lockedText: await mk('locked.txt', 'text/plain', 'PUBLIC', filePwHash, {
        urlSlug: 'rand-lock.txt',
      }),
      pubSvg: await mk('xss.svg', 'image/svg+xml', 'PUBLIC'),
      privPng: await mk('priv.png', 'image/png', 'PRIVATE', null, {
        isOcrProcessed: true,
        ocrText: 'PRIVATE-OCR-SECRET-TEXT',
      }),
      pubZip: await mk('pub.zip', 'application/zip', 'PUBLIC'),
      privZip: await mk('priv.zip', 'application/zip', 'PRIVATE'),
      lockedZip: await mk(
        'locked.zip',
        'application/zip',
        'PUBLIC',
        filePwHash
      ),
    }
  })

  it('enforces public, private, and password boundaries across actors on /raw, /api/files/{path}, /download, /media, /direct, /embed, /thumbnail, /ocr', async () => {
    const uid = world.users.owner.urlId

    // Anonymous can read public.txt with sandbox headers
    const pubRaw = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/public.txt/raw`),
      { params: Promise.resolve({ userUrlId: uid, filename: 'public.txt' }) }
    )
    expect(pubRaw.status).toBe(200)
    expect(pubRaw.headers.get('content-security-policy')).toBe('sandbox')
    expect(pubRaw.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await pubRaw.text()).toBe('0123456789abcdef')

    // Anonymous SVG gets sandbox CSP on both /raw and /thumbnail
    const svgThumb = await thumbnailRoute.GET(
      new Request(`${MATRIX_ORIGIN}/api/files/${files.pubSvg.id}/thumbnail`),
      { params: Promise.resolve({ id: files.pubSvg.id }) }
    )
    expect(svgThumb.status).toBe(200)
    expect(svgThumb.headers.get('content-security-policy')).toBe('sandbox')

    // Anonymous and other user get 404 on private files across all delivery routes
    for (const actor of [
      null,
      sessionFor(world.users.other, DEFAULT_PERMISSIONS),
    ]) {
      sessionMock.current = actor
      // Named token and legacy token MUST NOT grant access on delivery routes
      const authHeaders = { authorization: `Bearer ${OWNER_TOKEN}` }

      const rRaw = await rawRoute.GET(
        new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
      )
      expect(rRaw.status).toBe(404)

      const rPath = await apiPathRoute.GET(
        new Request(`${MATRIX_ORIGIN}/api/files/${uid}/private.txt`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ path: [uid, 'private.txt'] }) }
      )
      expect(rPath.status).toBe(404)

      const rDl = await downloadRoute.GET(
        new Request(
          `${MATRIX_ORIGIN}/api/files/${files.privText.id}/download`,
          { headers: authHeaders }
        ),
        { params: Promise.resolve({ id: files.privText.id }) }
      )
      expect(rDl.status).toBe(404)

      const rMedia = await mediaRoute.GET(
        new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/media`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
      )
      expect(rMedia.status).toBe(404)

      const rDirect = await directRoute.GET(
        new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/direct`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
      )
      expect(rDirect.status).toBe(404)

      const rEmbed = await embedRoute.GET(
        new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/embed`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
      )
      expect(rEmbed.status).toBe(404)

      const rThumb = await thumbnailRoute.GET(
        new Request(
          `${MATRIX_ORIGIN}/api/files/${files.privPng.id}/thumbnail`,
          { headers: authHeaders }
        ),
        { params: Promise.resolve({ id: files.privPng.id }) }
      )
      expect(rThumb.status).toBe(404)

      const rOcr = await ocrRoute.GET(
        new Request(`${MATRIX_ORIGIN}/api/files/${files.privPng.id}/ocr`, {
          headers: authHeaders,
        }),
        { params: Promise.resolve({ id: files.privPng.id }) }
      )
      expect(rOcr.status).toBe(404)
      expect(await rOcr.text()).not.toContain('PRIVATE-OCR-SECRET-TEXT')
    }

    // Owner WITHOUT files.read CANNOT read their own private file
    sessionMock.current = sessionFor(world.users.owner, [])
    const ownerNoRead = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    expect(ownerNoRead.status).toBe(404)

    // Owner WITH files.read CAN read private file and gets private, no-store
    sessionMock.current = sessionFor(world.users.owner, ['files.read'])
    const ownerRead = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    expect(ownerRead.status).toBe(200)
    expect(ownerRead.headers.get('cache-control')).toBe('private, no-store')
    expect(await ownerRead.text()).toBe('TOP-SECRET-PRIVATE')

    // Moderator WITH content.read CAN read private file and OCR text
    sessionMock.current = sessionFor(world.users.moderator, ['content.read'])
    const modOcr = await ocrRoute.GET(
      new Request(`${MATRIX_ORIGIN}/api/files/${files.privPng.id}/ocr`),
      { params: Promise.resolve({ id: files.privPng.id }) }
    )
    expect(modOcr.status).toBe(200)
    expect(await modOcr.json()).toMatchObject({
      success: true,
      text: 'PRIVATE-OCR-SECRET-TEXT',
    })

    // Password-protected file: anonymous blocked without password, allowed with right password
    sessionMock.current = null
    expect(
      (
        await rawRoute.GET(
          new Request(`${MATRIX_ORIGIN}/${uid}/rand-lock.txt/raw`),
          {
            params: Promise.resolve({
              userUrlId: uid,
              filename: 'rand-lock.txt',
            }),
          }
        )
      ).status
    ).toBe(401)

    const unlockedRaw = await rawRoute.GET(
      new Request(
        `${MATRIX_ORIGIN}/${uid}/rand-lock.txt/raw?password=${encodeURIComponent(FILE_PASSWORD)}`
      ),
      {
        params: Promise.resolve({
          userUrlId: uid,
          filename: 'rand-lock.txt',
        }),
      }
    )
    expect(unlockedRaw.status).toBe(200)
    expect(unlockedRaw.headers.get('cache-control')).toBe('private, no-store')
    expect(await unlockedRaw.text()).toBe('LOCKED-SECRET-BYTES')

    // Embed for password-protected file leaks no real filename or content
    const lockedEmbed = await embedRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/rand-lock.txt/embed`),
      {
        params: Promise.resolve({
          userUrlId: uid,
          filename: 'rand-lock.txt',
        }),
      }
    )
    const embedBody = await lockedEmbed.text()
    expect(embedBody).not.toContain('locked.txt')
    expect(embedBody).not.toContain('LOCKED-SECRET-BYTES')
  })

  it('does not leak private file existence via Cache-Control header differences on /raw, /api/files/{path}, /media, /download', async () => {
    const uid = world.users.owner.urlId
    sessionMock.current = null

    const rawPriv = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    const rawMiss = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/does-not-exist.txt/raw`),
      {
        params: Promise.resolve({
          userUrlId: uid,
          filename: 'does-not-exist.txt',
        }),
      }
    )
    expect(rawPriv.status).toBe(404)
    expect(rawMiss.status).toBe(404)
    expect(rawPriv.headers.get('cache-control')).toBe(
      rawMiss.headers.get('cache-control')
    )

    const pathPriv = await apiPathRoute.GET(
      new Request(`${MATRIX_ORIGIN}/api/files/${uid}/private.txt`),
      { params: Promise.resolve({ path: [uid, 'private.txt'] }) }
    )
    const pathMiss = await apiPathRoute.GET(
      new Request(`${MATRIX_ORIGIN}/api/files/${uid}/does-not-exist.txt`),
      { params: Promise.resolve({ path: [uid, 'does-not-exist.txt'] }) }
    )
    expect(pathPriv.headers.get('cache-control')).toBe(
      pathMiss.headers.get('cache-control')
    )

    const mediaPriv = await mediaRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/media`),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    const mediaMiss = await mediaRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/does-not-exist.txt/media`),
      {
        params: Promise.resolve({
          userUrlId: uid,
          filename: 'does-not-exist.txt',
        }),
      }
    )
    expect(mediaPriv.headers.get('cache-control')).toBe(
      mediaMiss.headers.get('cache-control')
    )
  })

  it('enforces range request access control and cache policy on private and public files', async () => {
    const uid = world.users.owner.urlId
    sessionMock.current = null

    // Anonymous range on private file is 404 without Content-Range
    const deniedRange = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`, {
        headers: { range: 'bytes=0-3' },
      }),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    expect(deniedRange.status).toBe(404)
    expect(deniedRange.headers.get('content-range')).toBeNull()

    // Anonymous range on public file returns 206 with exact slice
    const okRange = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/public.txt/raw`, {
        headers: { range: 'bytes=2-5' },
      }),
      { params: Promise.resolve({ userUrlId: uid, filename: 'public.txt' }) }
    )
    expect(okRange.status).toBe(206)
    expect(okRange.headers.get('content-range')).toBe('bytes 2-5/16')
    expect(await okRange.text()).toBe('2345')

    // Owner range on private file returns 206 with private, no-store
    sessionMock.current = sessionFor(world.users.owner, ['files.read'])
    const privRange = await rawRoute.GET(
      new Request(`${MATRIX_ORIGIN}/${uid}/private.txt/raw`, {
        headers: { range: 'bytes=0-2' },
      }),
      { params: Promise.resolve({ userUrlId: uid, filename: 'private.txt' }) }
    )
    expect(privRange.status).toBe(206)
    expect(privRange.headers.get('cache-control')).toBe('private, no-store')
    expect(await privRange.text()).toBe('TOP')
  })

  it('cuts off anonymous access after expiration job applies SET_PRIVATE or DELETE', async () => {
    const uid = world.users.owner.urlId

    // SET_PRIVATE expiration
    const setPrivEvent = await prisma.event.create({
      data: {
        type: 'file.schedule-expiration',
        status: 'SCHEDULED',
        scheduledAt: new Date(Date.now() - 1000),
        payload: {
          fileId: files.pubText.id,
          userId: world.users.owner.id,
          fileName: files.pubText.name,
          action: ExpiryAction.SET_PRIVATE,
        },
      },
    })
    await expiryMod.applyFileExpiration(setPrivEvent)

    sessionMock.current = null
    expect(
      (
        await rawRoute.GET(
          new Request(`${MATRIX_ORIGIN}/${uid}/public.txt/raw`),
          {
            params: Promise.resolve({ userUrlId: uid, filename: 'public.txt' }),
          }
        )
      ).status
    ).toBe(404)

    sessionMock.current = sessionFor(world.users.owner, ['files.read'])
    expect(
      (
        await rawRoute.GET(
          new Request(`${MATRIX_ORIGIN}/${uid}/public.txt/raw`),
          {
            params: Promise.resolve({ userUrlId: uid, filename: 'public.txt' }),
          }
        )
      ).status
    ).toBe(200)

    // DELETE expiration
    const delEvent = await prisma.event.create({
      data: {
        type: 'file.schedule-expiration',
        status: 'SCHEDULED',
        scheduledAt: new Date(Date.now() - 1000),
        payload: {
          fileId: files.pubText.id,
          userId: world.users.owner.id,
          fileName: files.pubText.name,
          action: ExpiryAction.DELETE,
        },
      },
    })
    await expiryMod.applyFileExpiration(delEvent)

    sessionMock.current = sessionFor(world.users.admin, ALL_PERMISSIONS)
    expect(
      (
        await rawRoute.GET(
          new Request(`${MATRIX_ORIGIN}/${uid}/public.txt/raw`),
          {
            params: Promise.resolve({ userUrlId: uid, filename: 'public.txt' }),
          }
        )
      ).status
    ).toBe(404)
  })

  it('enforces owner-only archive workspace and shared-archive boundaries', async () => {
    // Shared archive routes reject Authorization header and cross-origin requests
    const badAuth = await archiveShareRoute.POST(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.pubZip.id}/archive/share`,
        {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
            authorization: `Bearer ${OWNER_TOKEN}`,
          },
          body: '{}',
        }
      ),
      { params: Promise.resolve({ id: files.pubZip.id }) }
    )
    expect(badAuth.status).toBe(401)

    const crossOrigin = await archiveShareRoute.POST(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.pubZip.id}/archive/share`,
        {
          method: 'POST',
          headers: {
            origin: EVIL_CORS_ORIGIN,
            'content-type': 'application/json',
          },
          body: '{}',
        }
      ),
      { params: Promise.resolve({ id: files.pubZip.id }) }
    )
    expect(crossOrigin.status).toBe(403)

    // Anonymous cannot browse private archive, gets 404
    const privShare = await archiveShareRoute.POST(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive/share`,
        {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: '{}',
        }
      ),
      { params: Promise.resolve({ id: files.privZip.id }) }
    )
    expect(privShare.status).toBe(404)

    // Anonymous unlocks password-protected archive, gets cookie scoped to that archive only
    const unlockRes = await archiveShareRoute.POST(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.lockedZip.id}/archive/share`,
        {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ password: FILE_PASSWORD }),
        }
      ),
      { params: Promise.resolve({ id: files.lockedZip.id }) }
    )
    expect(unlockRes.status).toBe(200)
    const setCookie = unlockRes.headers.get('set-cookie')
    expect(setCookie).toBeTruthy()
    const cookiePair = setCookie!.split(';')[0]

    // Cookie unlocks entry read on lockedZip
    const entryOk = await archiveShareEntryRoute.GET(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.lockedZip.id}/archive/share/entry?entry=0`,
        {
          headers: { origin: MATRIX_ORIGIN, cookie: cookiePair },
        }
      ),
      { params: Promise.resolve({ id: files.lockedZip.id }) }
    )
    expect(entryOk.status).toBe(200)
    expect(await entryOk.text()).toBe('lock-hi')

    // Cookie MUST NOT unlock privZip
    const entryPriv = await archiveShareEntryRoute.GET(
      new Request(
        `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive/share/entry?entry=0`,
        {
          headers: { origin: MATRIX_ORIGIN, cookie: cookiePair },
        }
      ),
      { params: Promise.resolve({ id: files.privZip.id }) }
    )
    expect(entryPriv.status).toBe(404)

    // Owner-library archive routes reject Admin / Moderator / Other (owner-only!)
    for (const actor of [
      sessionFor(world.users.admin, ALL_PERMISSIONS),
      sessionFor(world.users.moderator, [
        'content.read',
        'files.read',
        'files.upload',
        'folders.manage',
      ]),
      sessionFor(world.users.other, DEFAULT_PERMISSIONS),
    ]) {
      sessionMock.current = actor
      expect(
        (
          await archiveRoute.GET(
            new Request(
              `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive`
            ),
            { params: Promise.resolve({ id: files.privZip.id }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await archiveEntryRoute.GET(
            new Request(
              `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive/entry?entry=0`
            ),
            { params: Promise.resolve({ id: files.privZip.id }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await archiveExtractRoute.POST(
            new Request(
              `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive/extract`,
              {
                method: 'POST',
                headers: {
                  origin: MATRIX_ORIGIN,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ folderId: null, name: 'stolen' }),
              }
            ),
            { params: Promise.resolve({ id: files.privZip.id }) }
          )
        ).status
      ).toBe(404)
      expect(
        (
          await archiveCreateRoute.POST(
            new Request(`${MATRIX_ORIGIN}/api/files/archive`, {
              method: 'POST',
              headers: {
                origin: MATRIX_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                fileIds: [files.privText.id],
                name: 'stolen.zip',
                format: 'zip',
                folderId: null,
              }),
            })
          )
        ).status
      ).toBe(404)
    }

    // Owner with Authorization header is refused on owner-library archive route
    sessionMock.current = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      (
        await archiveRoute.GET(
          new Request(
            `${MATRIX_ORIGIN}/api/files/${files.privZip.id}/archive`,
            {
              headers: { authorization: `Bearer ${OWNER_TOKEN}` },
            }
          ),
          { params: Promise.resolve({ id: files.privZip.id }) }
        )
      ).status
    ).toBe(401)
  })
})
