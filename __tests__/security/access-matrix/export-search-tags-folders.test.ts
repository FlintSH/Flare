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

import type { AuditedClient } from '@/lib/audit/prisma'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { VISUAL_MODEL } from '@/lib/search/visual/model'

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

const matrixDbUrl = requireMatrixDatabaseUrl('export')
const describeMatrix = matrixDbUrl ? describe : describe.skip

let currentSession: ReturnType<typeof sessionFor> | null = null

vi.mock('@/lib/auth/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/server')>()
  return {
    ...actual,
    getServerSession: vi.fn(async () => currentSession),
  }
})

describeMatrix('access matrix: export, search, tags, and folders', () => {
  let prisma: AuditedClient
  let world: MatrixWorld
  const tempPaths: string[] = []
  let visualStore: typeof import('@/lib/search/visual/store')

  const ownerToken = 'flr_matrix_export_owner_token_0123456789'

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', matrixDbUrl!)
    vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
    vi.stubEnv('NEXTAUTH_SECRET', 'matrix-test-secret-do-not-use-outside-tests')

    prisma = (await import('@/lib/database/prisma')).prisma
    await loadMatrixApp()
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

    // Live streaming export: anonymous & named token rejected
    expect(await status('GET', '/api/profile/export')).toBe(401)
    expect(
      await status('GET', '/api/profile/export', { token: ownerToken })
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
      expect(await status('HEAD', '/api/profile/export')).toBe(403)
      expect(await status('GET', '/api/profile/export/prepared')).toBe(403)
    }

    // Restore permissions
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: { permissions: [...DEFAULT_PERMISSIONS] },
    })

    // Owner HEAD and GET live export succeed and contain only owner data
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    const headOk = await send('HEAD', '/api/profile/export')
    expect(headOk.status).toBe(200)
    expect(headOk.headers.get('content-type')).toBe('application/zip')

    const zipRes = await send('GET', '/api/profile/export')
    expect(zipRes.status).toBe(200)
    const zipBytes = Buffer.from(await zipRes.arrayBuffer()).toString('latin1')
    expect(zipBytes).toContain('owner-secret.txt')
    expect(zipBytes).not.toContain('other-secret.txt')
    expect(zipBytes).not.toContain('OTHER_EXPORT_BODY_BETA')
    expect(zipBytes).not.toContain('OTHER_OCR_EXPORT_CANARY')

    // Prepared export: refuses API credentials EVEN WITH a valid browser session
    expect(
      await status('GET', '/api/profile/export/prepared', { token: ownerToken })
    ).toBe(401)

    expect(
      await status('GET', '/api/profile/export/prepared', {
        token: world.users.owner.uploadToken,
      })
    ).toBe(401)

    // Cross-origin POST rejected
    expect(
      await status('POST', '/api/profile/export/prepared', {
        json: { replaces: null },
        origin: EVIL_CORS_ORIGIN,
      })
    ).toBe(403)

    // Owner creates a prepared export, then mark it ready with a real file on disk
    const startRes = await send('POST', '/api/profile/export/prepared', {
      json: { replaces: null },
    })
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
    const otherGet = await send('GET', '/api/profile/export/prepared')
    expect(otherGet.status).toBe(200)
    expect((await otherGet.json()).export).toBeNull()
    expect(
      await status('DELETE', `/api/profile/export/prepared?id=${ownerExportId}`)
    ).toBe(200)
    expect(
      await prisma.dataExport.findUnique({ where: { id: ownerExportId } })
    ).not.toBeNull()

    expect(
      await status(
        'GET',
        `/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    ).toBe(404)

    // Owner CAN download with exact id, gets private no-store, and 404 with wrong id or API header
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      await status(
        'GET',
        `/api/profile/export/prepared/download?id=${ownerExportId}`,
        { token: ownerToken }
      )
    ).toBe(401)

    expect(
      await status('GET', '/api/profile/export/prepared/download?id=wrong-id')
    ).toBe(404)

    const dlOk = await send(
      'GET',
      `/api/profile/export/prepared/download?id=${ownerExportId}`
    )
    expect(dlOk.status).toBe(200)
    expect(dlOk.headers.get('cache-control')).toBe('private, no-store')

    expect(
      await status(
        'HEAD',
        `/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    ).toBe(200)

    // Expired prepared export returns 404
    await prisma.dataExport.update({
      where: { id: ownerExportId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    })
    expect(
      await status(
        'GET',
        `/api/profile/export/prepared/download?id=${ownerExportId}`
      )
    ).toBe(404)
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

    // /api/search rejects anonymous, named token, legacy token, and cross-origin
    expect(await status('POST', '/api/search', { json: { q: 'canary' } })).toBe(
      401
    )
    expect(
      await status('POST', '/api/search', {
        json: { q: 'canary' },
        token: ownerToken,
        origin: MATRIX_ORIGIN,
      })
    ).toBe(401)

    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      await status('POST', '/api/search', {
        json: { q: 'canary' },
        origin: EVIL_CORS_ORIGIN,
      })
    ).toBe(403)

    // Owner finds own filename, OCR text, folder, and link
    const ownerOcrSearch = await send('POST', '/api/search', {
      json: { q: 'TOPSECRET_OCR_TOKEN_XYZ777' },
    })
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
      const res = await send('POST', '/api/search', { json: { q } })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body.data.files).toEqual([])
      expect(body.data.links).toEqual([])
      expect(body.data.folders).toEqual([])
    }

    // Other user searching via /api/files and /api/files/timeline with owner's OCR text -> zero leaks
    const filesSearch = await send(
      'GET',
      '/api/files?search=TOPSECRET_OCR_TOKEN_XYZ777'
    )
    expect(filesSearch.status).toBe(200)
    expect((await filesSearch.json()).data).toEqual([])

    const timelineSearch = await send(
      'GET',
      '/api/files/timeline?search=TOPSECRET_OCR_TOKEN_XYZ777'
    )
    expect(timelineSearch.status).toBe(200)
    expect((await timelineSearch.json()).data.total).toBe(0)

    // Permission gating in /api/search: missing files.read -> files & folders null, links still array
    currentSession = sessionFor(
      world.users.owner,
      DEFAULT_PERMISSIONS.filter((p) => p !== 'files.read')
    )
    const noFilesRead = await send('POST', '/api/search', {
      json: { q: 'ownsec99' },
    })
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
    expect(await status('GET', '/api/folders', { token: ownerToken })).toBe(401)
    expect(
      await status('POST', '/api/folders', {
        json: { name: 'ViaToken' },
        token: ownerToken,
      })
    ).toBe(401)
    expect(
      await status('POST', '/api/folders/ensure', {
        json: { paths: [['A']] },
        token: ownerToken,
      })
    ).toBe(401)

    // Owner creates parent & child folders; cross-origin browser write rejected
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    expect(
      await status('POST', '/api/folders', {
        json: { name: 'CrossOrigin' },
        origin: EVIL_CORS_ORIGIN,
      })
    ).toBe(403)

    const parentRes = await send('POST', '/api/folders', {
      json: { name: 'Parent' },
    })
    expect(parentRes.status).toBe(200)
    const parentId = (await parentRes.json()).data.id as string

    const childRes = await send('POST', '/api/folders', {
      json: { name: 'Child', parentId },
    })
    expect(childRes.status).toBe(200)
    const childId = (await childRes.json()).data.id as string

    // Cycle prevention: moving parent into itself or its child -> 400
    expect(
      await status('PATCH', `/api/folders/${parentId}`, {
        json: { parentId: childId },
      })
    ).toBe(400)

    // /api/folders/ensure sanitizes traversal segments
    const ensureRes = await send('POST', '/api/folders/ensure', {
      json: { paths: [['..', 'safe-leaf']] },
    })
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
      await status('PATCH', `/api/folders/${parentId}`, {
        json: { sharing: true },
      })
    ).toBe(403)
    await prisma.role.update({
      where: { id: world.roles.everyone.id },
      data: { permissions: [...DEFAULT_PERMISSIONS] },
    })

    // Cross-user IDOR checks as other user
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    expect(
      await status('POST', '/api/folders', {
        json: { name: 'Hijack', parentId },
      })
    ).toBe(404)

    expect(
      await status('POST', '/api/folders/ensure', {
        json: { parentId, paths: [['Sneak']] },
      })
    ).toBe(404)

    expect(
      await status('PATCH', `/api/folders/${parentId}`, {
        json: { name: 'Stolen' },
      })
    ).toBe(404)

    expect(await status('DELETE', `/api/folders/${parentId}`)).toBe(404)

    // Cannot move owner's file into null/other folder, nor other's file into owner's folder
    expect(
      await status('POST', '/api/files/folders', {
        json: { fileIds: [ownerFile.id], folderId: null },
      })
    ).toBe(404)
    expect(
      await status('POST', '/api/files/folders', {
        json: { fileIds: [otherFile.id], folderId: parentId },
      })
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
    expect(await status('GET', '/api/tags', { token: ownerToken })).toBe(401)
    expect(
      await status('GET', `/api/files/tags?fileIds=${ownerFile.id}`, {
        token: ownerToken,
      })
    ).toBe(401)

    // Owner creates a tag with an OCR rule and applies it
    currentSession = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
    const tagRes = await send('POST', '/api/tags', {
      json: {
        name: 'Invoices',
        ruleSource: 'ocr',
        ruleText: 'SECRET_TAG_RULE_MATCH',
      },
    })
    expect(tagRes.status).toBe(200)
    const ownerTagId = (await tagRes.json()).data.id as string

    // Other user cannot edit, delete, apply, or read membership of owner's tag/file
    currentSession = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
    expect(
      await status('PATCH', `/api/tags/${ownerTagId}`, {
        json: { name: 'Hijacked' },
      })
    ).toBe(404)

    expect(await status('DELETE', `/api/tags/${ownerTagId}`)).toBe(404)

    expect(await status('POST', `/api/tags/${ownerTagId}/apply`)).toBe(404)

    // Other user creates their own tag matching owner's OCR text -> apply affects 0 files
    const otherTagRes = await send('POST', '/api/tags', {
      json: {
        name: 'Probe',
        ruleSource: 'ocr',
        ruleText: 'SECRET_TAG_RULE_MATCH',
      },
    })
    const otherTagId = (await otherTagRes.json()).data.id as string
    const otherApply = await send('POST', `/api/tags/${otherTagId}/apply`)
    expect(otherApply.status).toBe(200)
    expect((await otherApply.json()).data.count).toBe(0)

    // GET /api/files/tags with owner's file ID or mixed IDs -> 404
    expect(await status('GET', `/api/files/tags?fileIds=${ownerFile.id}`)).toBe(
      404
    )
    expect(
      await status(
        'GET',
        `/api/files/tags?fileIds=${otherFile.id},${ownerFile.id}`
      )
    ).toBe(404)

    // PATCH /api/files/tags with owner's fileId or owner's tagId -> 404
    expect(
      await status('PATCH', '/api/files/tags', {
        json: { fileIds: [ownerFile.id], tagId: otherTagId, action: 'add' },
      })
    ).toBe(404)
    expect(
      await status('PATCH', '/api/files/tags', {
        json: { fileIds: [otherFile.id], tagId: ownerTagId, action: 'add' },
      })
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
      await status('PATCH', '/api/files/tags', {
        json: { fileIds: [ownerFile.id], tagId: ownerTagId, action: 'add' },
      })
    ).toBe(403)
  })

  it('deletes several files in one request: only the account’s own, with files.delete and a session', async () => {
    const { owner, other } = world.users
    const names = ['one.txt', 'two.txt', 'three.txt']
    const own = await Promise.all(
      names.map((name) => seedUpload(owner.id, owner.urlId, name, 'x'))
    )
    const kept = await seedUpload(owner.id, owner.urlId, 'kept.txt', 'x')
    const theirs = await seedUpload(other.id, other.urlId, 'theirs.txt', 'x')
    const bucket = {
      provider: 's3',
      bucket: 'older-bucket',
      region: 'us-east-1',
      endpoint: '',
      forcePathStyle: false,
    }
    await prisma.file.update({
      where: { id: own[0].id },
      data: { storageTarget: bucket },
    })
    await prisma.user.update({
      where: { id: owner.id },
      data: { storageUsed: 4 * own[0].size },
    })
    await prisma.storageDeletion.deleteMany()
    const ids = own.map((file) => file.id)
    const remove = (
      fileIds: string[],
      options: Parameters<typeof send>[2] = {}
    ) => send('POST', '/api/files/delete', { json: { fileIds }, ...options })

    expect((await remove(ids)).status).toBe(401)
    expect((await remove(ids, { token: ownerToken })).status).toBe(401)
    expect((await remove(ids, { token: owner.uploadToken })).status).toBe(401)
    currentSession = sessionFor(
      owner,
      DEFAULT_PERMISSIONS.filter((permission) => permission !== 'files.delete')
    )
    expect((await remove(ids)).status).toBe(403)
    currentSession = sessionFor(owner, DEFAULT_PERMISSIONS)
    expect((await remove(ids, { origin: EVIL_CORS_ORIGIN })).status).toBe(403)
    expect((await remove([])).status).toBe(400)
    expect((await remove(Array(101).fill('id'))).status).toBe(400)
    expect(await prisma.file.count()).toBe(5)

    const response = await remove([...ids, ids[0], theirs.id, 'made-up'])
    expect(response.status).toBe(200)
    const { data } = await response.json()
    expect(data.deleted.toSorted()).toEqual(ids.toSorted())
    expect(
      (await prisma.file.findMany({ select: { id: true } })).map(({ id }) => id)
    ).toEqual(expect.arrayContaining([kept.id, theirs.id]))
    expect(await prisma.file.count()).toBe(2)
    const account = await prisma.user.findUniqueOrThrow({
      where: { id: owner.id },
    })
    expect(account.storageUsed).toBeCloseTo(kept.size, 10)

    // The bytes go through the queue, each where its file was stored. Files
    // that never recorded it are taken to be in the storage in use.
    const queued = await prisma.storageDeletion.findMany({
      select: { path: true, provider: true, target: true, ownerId: true },
    })
    expect(queued).toHaveLength(3)
    expect(queued).toEqual(
      expect.arrayContaining(
        own.map(({ path }, index) => ({
          path,
          ownerId: owner.id,
          ...(index === 0
            ? { provider: 's3', target: bucket }
            : { provider: 'local', target: { provider: 'local' } }),
        }))
      )
    )
    const recorded = await prisma.auditEvent.findMany({
      where: { action: 'file.delete' },
      select: { actorId: true, targetId: true, targetName: true },
    })
    expect(recorded).toHaveLength(3)
    expect(recorded).toEqual(
      expect.arrayContaining(
        own.map(({ id, name }) => ({
          actorId: owner.id,
          targetId: id,
          targetName: name,
        }))
      )
    )

    // Deleting them again changes nothing.
    expect((await (await remove(ids)).json()).data).toEqual({ deleted: [] })
    expect(await prisma.storageDeletion.count()).toBe(3)
  })
})
