import { NextRequest } from 'next/server'

import type { PrismaClient } from '@prisma/client'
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

import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { VISUAL_MODEL } from '@/lib/search/visual/model'

import {
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const matrixDbUrl = requireMatrixDatabaseUrl('export')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('next-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next-auth')>()
  return {
    ...actual,
    getServerSession: vi.fn(async () => currentSession),
  }
})

describeMatrix('access matrix: export, search, tags, and folders', () => {
  let prisma: PrismaClient
  let world: MatrixWorld
  const tempPaths: string[] = []

  let exportRoute: typeof import('@/app/api/profile/export/route')
  let preparedRoute: typeof import('@/app/api/profile/export/prepared/route')
  let preparedDownloadRoute: typeof import('@/app/api/profile/export/prepared/download/route')
  let searchRoute: typeof import('@/app/api/search/route')
  let filesRoute: typeof import('@/app/api/files/route')
  let timelineRoute: typeof import('@/app/api/files/timeline/route')
  let foldersRoute: typeof import('@/app/api/folders/route')
  let foldersEnsureRoute: typeof import('@/app/api/folders/ensure/route')
  let folderIdRoute: typeof import('@/app/api/folders/[id]/route')
  let fileFoldersRoute: typeof import('@/app/api/files/folders/route')
  let tagsRoute: typeof import('@/app/api/tags/route')
  let tagIdRoute: typeof import('@/app/api/tags/[id]/route')
  let tagApplyRoute: typeof import('@/app/api/tags/[id]/apply/route')
  let fileTagsRoute: typeof import('@/app/api/files/tags/route')
  let visualStore: typeof import('@/lib/search/visual/store')

  const ownerToken = 'flr_matrix_step4_owner_token_0123456789'

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', matrixDbUrl!)
    vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
    vi.stubEnv('NEXTAUTH_SECRET', 'matrix-test-secret-do-not-use-outside-tests')

    const prismaMod = await import('@/lib/database/prisma')
    prisma = prismaMod.prisma

    exportRoute = await import('@/app/api/profile/export/route')
    preparedRoute = await import('@/app/api/profile/export/prepared/route')
    preparedDownloadRoute =
      await import('@/app/api/profile/export/prepared/download/route')
    searchRoute = await import('@/app/api/search/route')
    filesRoute = await import('@/app/api/files/route')
    timelineRoute = await import('@/app/api/files/timeline/route')
    foldersRoute = await import('@/app/api/folders/route')
    foldersEnsureRoute = await import('@/app/api/folders/ensure/route')
    folderIdRoute = await import('@/app/api/folders/[id]/route')
    fileFoldersRoute = await import('@/app/api/files/folders/route')
    tagsRoute = await import('@/app/api/tags/route')
    tagIdRoute = await import('@/app/api/tags/[id]/route')
    tagApplyRoute = await import('@/app/api/tags/[id]/apply/route')
    fileTagsRoute = await import('@/app/api/files/tags/route')
    visualStore = await import('@/lib/search/visual/store')
  })

  beforeEach(async () => {
    currentSession = null
    visualStore.forgetVectors()
    world = await resetMatrixDatabase(prisma)
    await createNamedToken(prisma, world.users.owner.id, ownerToken, [
      'files:read',
      'files:upload',
      'files:organize',
      'files:share',
      'files:delete',
      'urls:read',
      'urls:write',
      'account:write',
    ])
  })

  afterAll(async () => {
    for (const p of tempPaths) {
      await rm(p, { recursive: true, force: true }).catch(() => {})
    }
    if (prisma) await prisma.$disconnect()
  })

  async function seedUpload(
    userId: string,
    urlId: string,
    name: string,
    content: string,
    opts: { ocrText?: string; visibility?: 'PUBLIC' | 'PRIVATE' } = {}
  ) {
    const dir = join(process.cwd(), 'uploads', urlId)
    await mkdir(dir, { recursive: true })
    if (!tempPaths.includes(dir)) tempPaths.push(dir)
    const relPath = `uploads/${urlId}/${name}`
    await writeFile(join(process.cwd(), relPath), content)
    return prisma.file.create({
      data: {
        name,
        urlPath: `/${urlId}/${name}`,
        mimeType: 'text/plain',
        size: content.length / (1024 * 1024),
        path: relPath,
        visibility: opts.visibility ?? 'PRIVATE',
        ocrText: opts.ocrText ?? null,
        isOcrProcessed: Boolean(opts.ocrText),
        userId,
      },
    })
  }

  it('enforces export permissions, credential boundaries, and cross-user isolation on /api/profile/export and /prepared/*', async () => {
    await seedUpload(
      world.users.owner.id,
      world.users.owner.urlId,
      'owner-secret.txt',
      'OWNER_EXPORT_BODY_ALPHA',
      { ocrText: 'OWNER_OCR_EXPORT_CANARY' }
    )
    await seedUpload(
      world.users.other.id,
      world.users.other.urlId,
      'other-secret.txt',
      'OTHER_EXPORT_BODY_BETA',
      { ocrText: 'OTHER_OCR_EXPORT_CANARY' }
    )

    // 1. Live streaming export: anonymous & named token rejected
    expect(
      (
        await exportRoute.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/profile/export`)
        )
      ).status
    ).toBe(401)
    expect(
      (
        await exportRoute.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/profile/export`, {
            headers: { authorization: `Bearer ${ownerToken}` },
          })
        )
      ).status
    ).toBe(401)

    // Missing any of profile.export / files.read / links.read -> 403
    for (const missingPerm of [
      'profile.export',
      'files.read',
      'links.read',
    ] as const) {
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== missingPerm),
        },
      })
      currentSession = sessionFor(
        world.users.owner,
        DEFAULT_PERMISSIONS.filter((p) => p !== missingPerm)
      )
      const headRes = await exportRoute.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/profile/export`, {
          method: 'HEAD',
        })
      )
      expect(headRes.status).toBe(403)
      const prepGet = await preparedRoute.GET(
        new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`)
      )
      expect(prepGet.status).toBe(403)
    }

    // Restore permissions
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: { permissions: [...DEFAULT_PERMISSIONS] },
    })

    // Owner HEAD and GET live export succeed and contain only owner data
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    const headOk = await exportRoute.GET(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export`, { method: 'HEAD' })
    )
    expect(headOk.status).toBe(200)
    expect(headOk.headers.get('content-type')).toBe('application/zip')

    const zipRes = await exportRoute.GET(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export`)
    )
    expect(zipRes.status).toBe(200)
    const zipBytes = Buffer.from(await zipRes.arrayBuffer()).toString('latin1')
    expect(zipBytes).toContain('owner-secret.txt')
    expect(zipBytes).not.toContain('other-secret.txt')
    expect(zipBytes).not.toContain('OTHER_EXPORT_BODY_BETA')
    expect(zipBytes).not.toContain('OTHER_OCR_EXPORT_CANARY')

    // 2. Prepared export: refuses API credentials EVEN WITH a valid browser session
    const prepWithNamed = await preparedRoute.GET(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    )
    expect(prepWithNamed.status).toBe(401)
    const prepWithLegacy = await preparedRoute.GET(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`, {
        headers: {
          authorization: `Bearer ${world.users.owner.uploadToken}`,
        },
      })
    )
    expect(prepWithLegacy.status).toBe(401)

    // Cross-origin POST rejected
    const evilPrepPost = await preparedRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`, {
        method: 'POST',
        headers: {
          origin: EVIL_CORS_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ replaces: null }),
      })
    )
    expect(evilPrepPost.status).toBe(403)

    // Owner creates a prepared export, then mark it ready with a real file on disk
    const startRes = await preparedRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ replaces: null }),
      })
    )
    expect(startRes.status).toBe(202)
    const ownerExportId = (await startRes.json()).export.id as string

    const exportDir = join(process.cwd(), 'uploads', '.exports')
    await mkdir(exportDir, { recursive: true })
    if (!tempPaths.includes(exportDir)) tempPaths.push(exportDir)
    const exportRelPath = `uploads/.exports/${ownerExportId}-matrix.zip`
    await writeFile(
      join(process.cwd(), exportRelPath),
      'PK\x05\x06' + '\x00'.repeat(18)
    )

    await prisma.dataExport.update({
      where: { id: ownerExportId },
      data: {
        status: 'ready',
        path: exportRelPath,
        storageTarget: { provider: 'local' },
        size: BigInt(22),
        finishedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    })

    // Other user cannot see, delete, or download owner's prepared export
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    const otherGet = await preparedRoute.GET(
      new NextRequest(`${MATRIX_ORIGIN}/api/profile/export/prepared`)
    )
    expect(otherGet.status).toBe(200)
    expect((await otherGet.json()).export).toBeNull()

    const otherDelete = await preparedRoute.DELETE(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared?id=${ownerExportId}`,
        { method: 'DELETE', headers: { origin: MATRIX_ORIGIN } }
      )
    )
    expect(otherDelete.status).toBe(200)
    expect(
      await prisma.dataExport.findUnique({ where: { id: ownerExportId } })
    ).not.toBeNull()

    const otherDownload = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    )
    expect(otherDownload.status).toBe(404)

    // Owner CAN download with exact id, gets private no-store, and 404 with wrong id or API header
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    const dlWithBearer = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=${ownerExportId}`,
        { headers: { authorization: `Bearer ${ownerToken}` } }
      )
    )
    expect(dlWithBearer.status).toBe(401)

    const dlWrongId = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=wrong-id`
      )
    )
    expect(dlWrongId.status).toBe(404)

    const dlOk = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    )
    expect(dlOk.status).toBe(200)
    expect(dlOk.headers.get('cache-control')).toBe('private, no-store')

    const dlHead = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=${ownerExportId}`,
        { method: 'HEAD' }
      )
    )
    expect(dlHead.status).toBe(200)

    // Expired prepared export returns 404
    await prisma.dataExport.update({
      where: { id: ownerExportId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    const dlExpired = await preparedDownloadRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    )
    expect(dlExpired.status).toBe(404)
  })

  it('prevents cross-user OCR, filename, folder, link, and visual-index leakage in /api/search, /api/files, and visual store', async () => {
    const ownerFile = await seedUpload(
      world.users.owner.id,
      world.users.owner.urlId,
      'canary-owner-invoice-991.txt',
      'confidential',
      { ocrText: 'TOPSECRET_OCR_TOKEN_XYZ777' }
    )
    const otherFile = await seedUpload(
      world.users.other.id,
      world.users.other.urlId,
      'other-plain.txt',
      'ordinary',
      { ocrText: 'OTHER_PUBLIC_WORDS_111' }
    )
    await prisma.vaultFolder.create({
      data: {
        userId: world.users.owner.id,
        name: 'OwnerSecretVaultFolder',
        normalizedName: 'ownersecretvaultfolder',
      },
    })
    await prisma.shortenedUrl.create({
      data: {
        userId: world.users.owner.id,
        shortCode: 'ownsec99',
        targetUrl: 'https://internal.owner-canary.example/secret-doc',
      },
    })

    // Seed visual search vectors for both accounts
    const ownerVec = new Int8Array(VISUAL_MODEL.dimensions)
    ownerVec[0] = 127
    const otherVec = new Int8Array(VISUAL_MODEL.dimensions)
    otherVec[1] = 127
    await prisma.fileVisualIndex.createMany({
      data: [
        {
          fileId: ownerFile.id,
          userId: world.users.owner.id,
          model: VISUAL_MODEL.id,
          frames: 1,
          vectors: Buffer.from(ownerVec.buffer),
        },
        {
          fileId: otherFile.id,
          userId: world.users.other.id,
          model: VISUAL_MODEL.id,
          frames: 1,
          vectors: Buffer.from(otherVec.buffer),
        },
      ],
    })

    // Visual store must strictly isolate cached account vectors
    const query = new Float32Array(VISUAL_MODEL.dimensions)
    query[0] = 1
    const ownerScored = await visualStore.scoreAccount(
      world.users.owner.id,
      query
    )
    expect(ownerScored.map((s) => s.fileId)).toEqual([ownerFile.id])
    const otherScored = await visualStore.scoreAccount(
      world.users.other.id,
      query
    )
    expect(otherScored.map((s) => s.fileId)).toEqual([otherFile.id])
    expect(otherScored.map((s) => s.fileId)).not.toContain(ownerFile.id)

    // /api/search rejects anonymous, named token, legacy token, and cross-origin
    expect(
      (
        await searchRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ q: 'canary' }),
          })
        )
      ).status
    ).toBe(401)
    expect(
      (
        await searchRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${ownerToken}`,
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ q: 'canary' }),
          })
        )
      ).status
    ).toBe(401)

    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      (
        await searchRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
            method: 'POST',
            headers: {
              origin: EVIL_CORS_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ q: 'canary' }),
          })
        )
      ).status
    ).toBe(403)

    // Owner finds own filename, OCR text, folder, and link
    const ownerOcrSearch = await searchRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ q: 'TOPSECRET_OCR_TOKEN_XYZ777' }),
      })
    )
    expect(ownerOcrSearch.status).toBe(200)
    expect((await ownerOcrSearch.json()).data.files).toHaveLength(1)

    // Other user searches for owner's filename, OCR text, folder, and link -> zero leaks
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    for (const q of [
      'canary-owner-invoice-991',
      'TOPSECRET_OCR_TOKEN_XYZ777',
      'OwnerSecretVaultFolder',
      'owner-canary.example',
      'ownsec99',
    ]) {
      const res = await searchRoute.POST(
        new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ q }),
        })
      )
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.data.files).toEqual([])
      expect(body.data.links).toEqual([])
      expect(body.data.folders).toEqual([])
    }

    // Other user searching via /api/files and /api/files/timeline with owner's OCR text -> zero leaks
    const filesSearch = await filesRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/files?search=TOPSECRET_OCR_TOKEN_XYZ777`
      )
    )
    expect(filesSearch.status).toBe(200)
    expect((await filesSearch.json()).data).toEqual([])

    const timelineSearch = await timelineRoute.GET(
      new NextRequest(
        `${MATRIX_ORIGIN}/api/files/timeline?search=TOPSECRET_OCR_TOKEN_XYZ777`
      )
    )
    expect(timelineSearch.status).toBe(200)
    expect((await timelineSearch.json()).data.total).toBe(0)

    // Permission gating in /api/search: missing files.read -> files & folders null, links still array
    currentSession = sessionFor(
      world.users.owner,
      DEFAULT_PERMISSIONS.filter((p) => p !== 'files.read')
    )
    const noFilesRead = await searchRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/search`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ q: 'ownsec99' }),
      })
    )
    expect(noFilesRead.status).toBe(200)
    const noFilesBody = await noFilesRead.json()
    expect(noFilesBody.data.files).toBeNull()
    expect(noFilesBody.data.folders).toBeNull()
    expect(noFilesBody.data.links).toHaveLength(1)
  })

  it('enforces ownership, permissions, cycle prevention, and credential boundaries on folder routes', async () => {
    const ownerFile = await seedUpload(
      world.users.owner.id,
      world.users.owner.urlId,
      'folder-item.txt',
      'hello'
    )
    const otherFile = await seedUpload(
      world.users.other.id,
      world.users.other.urlId,
      'other-item.txt',
      'world'
    )

    // Named tokens rejected on all folder routes (absent from named-token allowlist)
    expect(
      (
        await foldersRoute.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
            headers: { authorization: `Bearer ${ownerToken}` },
          })
        )
      ).status
    ).toBe(401)
    expect(
      (
        await foldersRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${ownerToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'ViaToken' }),
          })
        )
      ).status
    ).toBe(401)
    expect(
      (
        await foldersEnsureRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/ensure`, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${ownerToken}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ paths: [['A']] }),
          })
        )
      ).status
    ).toBe(401)

    // Owner creates parent & child folders; cross-origin browser write rejected
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      (
        await foldersRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
            method: 'POST',
            headers: {
              origin: EVIL_CORS_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'CrossOrigin' }),
          })
        )
      ).status
    ).toBe(403)

    const parentRes = await foldersRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Parent' }),
      })
    )
    expect(parentRes.status).toBe(200)
    const parentId = (await parentRes.json()).data.id as string

    const childRes = await foldersRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ name: 'Child', parentId }),
      })
    )
    expect(childRes.status).toBe(200)
    const childId = (await childRes.json()).data.id as string

    // Cycle prevention: moving parent into itself or its child -> 400
    expect(
      (
        await folderIdRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/${parentId}`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ parentId: childId }),
          }),
          { params: Promise.resolve({ id: parentId }) }
        )
      ).status
    ).toBe(400)

    // /api/folders/ensure sanitizes traversal segments
    const ensureRes = await foldersEnsureRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/folders/ensure`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ paths: [['..', 'safe-leaf']] }),
      })
    )
    expect(ensureRes.status).toBe(200)
    const ensureData = (await ensureRes.json()).data.folders
    expect(ensureData['..'].name).toBe('Folder')

    // Sharing toggle requires folders.share
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: {
        permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'folders.share'),
      },
    })
    expect(
      (
        await folderIdRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/${parentId}`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ sharing: true }),
          }),
          { params: Promise.resolve({ id: parentId }) }
        )
      ).status
    ).toBe(403)
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: { permissions: [...DEFAULT_PERMISSIONS] },
    })

    // Cross-user IDOR checks as other user
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    expect(
      (
        await foldersRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders`, {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'Hijack', parentId }),
          })
        )
      ).status
    ).toBe(404)

    expect(
      (
        await foldersEnsureRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/ensure`, {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ parentId, paths: [['Sneak']] }),
          })
        )
      ).status
    ).toBe(404)

    expect(
      (
        await folderIdRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/${parentId}`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'Stolen' }),
          }),
          { params: Promise.resolve({ id: parentId }) }
        )
      ).status
    ).toBe(404)

    expect(
      (
        await folderIdRoute.DELETE(
          new NextRequest(`${MATRIX_ORIGIN}/api/folders/${parentId}`, {
            method: 'DELETE',
            headers: { origin: MATRIX_ORIGIN },
          }),
          { params: Promise.resolve({ id: parentId }) }
        )
      ).status
    ).toBe(404)

    // Cannot move owner's file into null/other folder, nor other's file into owner's folder
    expect(
      (
        await fileFoldersRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/files/folders`, {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ fileIds: [ownerFile.id], folderId: null }),
          })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await fileFoldersRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/files/folders`, {
            method: 'POST',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              fileIds: [otherFile.id],
              folderId: parentId,
            }),
          })
        )
      ).status
    ).toBe(404)
  })

  it('enforces ownership, permissions, and credential boundaries on tag routes', async () => {
    const ownerFile = await seedUpload(
      world.users.owner.id,
      world.users.owner.urlId,
      'invoice-owner.txt',
      'hello',
      { ocrText: 'SECRET_TAG_RULE_MATCH' }
    )
    const otherFile = await seedUpload(
      world.users.other.id,
      world.users.other.urlId,
      'other-note.txt',
      'world'
    )

    // Named tokens rejected on tag routes
    expect(
      (
        await tagsRoute.GET(
          new NextRequest(`${MATRIX_ORIGIN}/api/tags`, {
            headers: { authorization: `Bearer ${ownerToken}` },
          })
        )
      ).status
    ).toBe(401)
    expect(
      (
        await fileTagsRoute.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/files/tags?fileIds=${ownerFile.id}`,
            {
              headers: { authorization: `Bearer ${ownerToken}` },
            }
          )
        )
      ).status
    ).toBe(401)

    // Owner creates a tag with an OCR rule and applies it
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    const tagRes = await tagsRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/tags`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Invoices',
          ruleSource: 'ocr',
          ruleText: 'SECRET_TAG_RULE_MATCH',
        }),
      })
    )
    expect(tagRes.status).toBe(200)
    const ownerTagId = (await tagRes.json()).data.id as string

    // Other user cannot edit, delete, apply, or read membership of owner's tag/file
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    expect(
      (
        await tagIdRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/tags/${ownerTagId}`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ name: 'Hijacked' }),
          }),
          { params: Promise.resolve({ id: ownerTagId }) }
        )
      ).status
    ).toBe(404)

    expect(
      (
        await tagIdRoute.DELETE(
          new NextRequest(`${MATRIX_ORIGIN}/api/tags/${ownerTagId}`, {
            method: 'DELETE',
            headers: { origin: MATRIX_ORIGIN },
          }),
          { params: Promise.resolve({ id: ownerTagId }) }
        )
      ).status
    ).toBe(404)

    expect(
      (
        await tagApplyRoute.POST(
          new NextRequest(`${MATRIX_ORIGIN}/api/tags/${ownerTagId}/apply`, {
            method: 'POST',
            headers: { origin: MATRIX_ORIGIN },
          }),
          { params: Promise.resolve({ id: ownerTagId }) }
        )
      ).status
    ).toBe(404)

    // Other user creates their own tag matching owner's OCR text -> apply affects 0 files
    const otherTagRes = await tagsRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/tags`, {
        method: 'POST',
        headers: {
          origin: MATRIX_ORIGIN,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Probe',
          ruleSource: 'ocr',
          ruleText: 'SECRET_TAG_RULE_MATCH',
        }),
      })
    )
    const otherTagId = (await otherTagRes.json()).data.id as string
    const otherApply = await tagApplyRoute.POST(
      new NextRequest(`${MATRIX_ORIGIN}/api/tags/${otherTagId}/apply`, {
        method: 'POST',
        headers: { origin: MATRIX_ORIGIN },
      }),
      { params: Promise.resolve({ id: otherTagId }) }
    )
    expect(otherApply.status).toBe(200)
    expect((await otherApply.json()).data.count).toBe(0)

    // GET /api/files/tags with owner's file ID or mixed IDs -> 404
    expect(
      (
        await fileTagsRoute.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/files/tags?fileIds=${ownerFile.id}`
          )
        )
      ).status
    ).toBe(404)
    expect(
      (
        await fileTagsRoute.GET(
          new NextRequest(
            `${MATRIX_ORIGIN}/api/files/tags?fileIds=${otherFile.id},${ownerFile.id}`
          )
        )
      ).status
    ).toBe(404)

    // PATCH /api/files/tags with owner's fileId or owner's tagId -> 404
    expect(
      (
        await fileTagsRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/files/tags`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              fileIds: [ownerFile.id],
              tagId: otherTagId,
              action: 'add',
            }),
          })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await fileTagsRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/files/tags`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              fileIds: [otherFile.id],
              tagId: ownerTagId,
              action: 'add',
            }),
          })
        )
      ).status
    ).toBe(404)

    // Permission checks: removing tags.manage or files.update returns 403
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: {
        permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'tags.manage'),
      },
    })
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      (
        await fileTagsRoute.PATCH(
          new NextRequest(`${MATRIX_ORIGIN}/api/files/tags`, {
            method: 'PATCH',
            headers: {
              origin: MATRIX_ORIGIN,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              fileIds: [ownerFile.id],
              tagId: ownerTagId,
              action: 'add',
            }),
          })
        )
      ).status
    ).toBe(403)
  })
})
