import { randomUUID } from 'node:crypto'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { sharedFolderUrl } from '@/lib/files/urls'

import { testDatabaseUrl } from '../helpers/database'

const authentication = vi.hoisted(() => ({ userId: 'folder-owner' }))
vi.mock('@/lib/http/access', () => ({
  requireAccount: async () => ({
    id: authentication.userId,
    credential: 'session',
    permissions: ['administrator'],
  }),
}))
vi.mock('@/lib/files/expiry', () => ({
  getFilesExpirationInfo: async () => new Map(),
}))

const databaseUrl = testDatabaseUrl('folders')
const suite = databaseUrl ? describe : describe.skip

suite('vault folders against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let service: typeof import('@/lib/folders/service')
  let shared: typeof import('@/lib/folders/shared')
  let folders: typeof import('@/app/api/folders/route')
  let ensureFolders: typeof import('@/app/api/folders/ensure/route')
  let folder: typeof import('@/app/api/folders/[id]/route')
  let files: typeof import('@/app/api/files/route')
  let bulk: typeof import('@/app/api/files/folders/route')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    service = await import('@/lib/folders/service')
    shared = await import('@/lib/folders/shared')
    folders = await import('@/app/api/folders/route')
    ensureFolders = await import('@/app/api/folders/ensure/route')
    folder = await import('@/app/api/folders/[id]/route')
    files = await import('@/app/api/files/route')
    bulk = await import('@/app/api/files/folders/route')
  })

  beforeEach(async () => {
    await prisma.user.deleteMany()
    for (const id of ['folder-owner', 'folder-other']) {
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: id },
      })
    }
    authentication.userId = 'folder-owner'
  })

  afterAll(async () => {
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  function request(path = '/api/folders', method = 'GET', data?: unknown) {
    return new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
  }

  async function newFolder(name: string, parentId: string | null = null) {
    const response = await folders.POST(
      request('/api/folders', 'POST', { name, parentId })
    )
    expect(response.status).toBe(200)
    return (await response.json())
      .data as import('@/lib/folders/constants').FolderView
  }

  async function file(
    input: {
      userId?: string
      folderId?: string
      visibility?: 'PUBLIC' | 'PRIVATE'
      password?: string
      name?: string
      urlPath?: string
      mimeType?: string
    } = {}
  ) {
    return prisma.file.create({
      data: {
        userId: 'folder-owner',
        name: 'Photo.png',
        urlPath: `/${randomUUID()}`,
        path: 'unchanged-storage-path',
        mimeType: 'image/png',
        size: 100,
        ...input,
      },
    })
  }

  it('deletes the confirmed tree and its files, leaving siblings and other owners alone', async () => {
    const parent = await newFolder('Photos')
    const child = await newFolder('Travel', parent.id)
    const direct = await file({ folderId: parent.id, visibility: 'PRIVATE' })
    const deep = await newFolder('Hiking', child.id)
    const sibling = await newFolder('Travel')
    const nested = await file({ folderId: deep.id })
    const userId = 'folder-owner'
    const profile = await prisma.uploadProfile.create({
      data: {
        userId,
        name: 'Hikes',
        options: { folderId: deep.id, visibility: 'PRIVATE' },
      },
    })
    const token = await prisma.apiToken.create({
      data: {
        userId,
        name: 'Travel',
        hash: 'travel-token',
        scopes: ['files:upload'],
        uploadOptions: { folderId: child.id },
      },
    })
    const other = await file({ userId: 'folder-other' })
    await prisma.user.update({
      where: { id: 'folder-owner' },
      data: { storageUsed: 200 },
    })
    const jobs = await prisma.storageDeletion.count()
    const remove = (count: number, subfolders = 2) =>
      folder.DELETE(
        request(
          `/api/folders/${parent.id}?deleteFiles=${count}&deleteSubfolders=${subfolders}`,
          'DELETE'
        ),
        { params: Promise.resolve({ id: parent.id }) }
      )
    expect((await remove(2, 1)).status).toBe(409)
    expect((await remove(1)).status).toBe(409)
    expect(await prisma.file.count()).toBe(3)
    expect(await prisma.storageDeletion.count()).toBe(jobs)
    const history = () =>
      prisma.auditEvent.findMany({
        where: {
          action: { in: ['file.delete', 'folder.delete'] },
          targetId: { in: [direct.id, nested.id, deep.id] },
        },
      })
    expect(await history()).toHaveLength(0)
    expect((await remove(2)).status).toBe(200)
    expect(await history()).toEqual(
      expect.arrayContaining(
        [direct, nested, deep].map((row) =>
          expect.objectContaining({
            actorId: userId,
            targetId: row.id,
            targetName: row.name,
          })
        )
      )
    )
    expect(
      await prisma.file.findUnique({ where: { id: direct.id } })
    ).toBeNull()
    expect(
      await prisma.file.findUnique({ where: { id: nested.id } })
    ).toBeNull()
    expect(
      await prisma.file.findUnique({ where: { id: other.id } })
    ).not.toBeNull()
    expect(
      await prisma.vaultFolder.findUnique({ where: { id: child.id } })
    ).toBeNull()
    expect(await prisma.vaultFolder.findMany({ select: { id: true } })).toEqual(
      [{ id: sibling.id }]
    )
    expect(
      (
        await prisma.uploadProfile.findUniqueOrThrow({
          where: { id: profile.id },
        })
      ).options
    ).toEqual({ visibility: 'PRIVATE' })
    expect(
      (await prisma.apiToken.findUniqueOrThrow({ where: { id: token.id } }))
        .uploadOptions
    ).toEqual({})
    expect(await prisma.storageDeletion.count()).toBe(jobs + 2)
    expect(
      await prisma.user.findUnique({ where: { id: 'folder-owner' } })
    ).toMatchObject({ storageUsed: 0 })
  })

  it('can remove an entire tree of empty folders', async () => {
    const parent = await newFolder('Empty')
    await newFolder('Child', parent.id)
    const response = await folder.DELETE(
      request(
        `/api/folders/${parent.id}?deleteFiles=0&deleteSubfolders=1`,
        'DELETE'
      ),
      { params: Promise.resolve({ id: parent.id }) }
    )
    expect(response.status).toBe(200)
    expect(await prisma.vaultFolder.count()).toBe(0)
  })

  it('enforces normalized sibling names including root folders, while allowing separate parents and owners', async () => {
    const photos = await newFolder('  Ｐhotos  ')
    expect(photos).toMatchObject({
      name: 'Photos',
      parentId: null,
      shareToken: null,
      fileCount: 0,
    })
    expect(
      (await folders.POST(request('/api/folders', 'POST', { name: 'pHOTOS' })))
        .status
    ).toBe(409)
    await newFolder('Week 1', photos.id)
    expect(
      (
        await folders.POST(
          request('/api/folders', 'POST', {
            name: 'WEEK 1',
            parentId: photos.id,
          })
        )
      ).status
    ).toBe(409)
    await newFolder('Week 1')
    authentication.userId = 'folder-other'
    expect((await (await folders.GET(request())).json()).data).toEqual([])
    await newFolder('Photos')
  })

  it('counts the files directly in each folder, never another account’s', async () => {
    const list = async () => (await (await folders.GET(request())).json()).data
    const photos = await newFolder('Photos')
    const week = await newFolder('Week 1', photos.id)
    const empty = await newFolder('archive')
    await file({ folderId: photos.id })
    await file({ folderId: photos.id })
    await file({ folderId: week.id })
    await file()

    // Another account has a folder of the same name with more files.
    authentication.userId = 'folder-other'
    const theirs = await newFolder('Photos')
    for (let count = 0; count < 3; count++)
      await file({ userId: 'folder-other', folderId: theirs.id })
    await file({ userId: 'folder-other' })
    // No route puts a file in another account's folder. Even if the database
    // held one there, it would not be one of that account's files.
    await file({ userId: 'folder-other', folderId: photos.id })
    expect(await list()).toEqual([
      {
        id: theirs.id,
        name: 'Photos',
        parentId: null,
        shareToken: null,
        fileCount: 3,
      },
    ])

    authentication.userId = 'folder-owner'
    expect(await list()).toEqual([
      {
        id: empty.id,
        name: 'archive',
        parentId: null,
        shareToken: null,
        fileCount: 0,
      },
      {
        id: photos.id,
        name: 'Photos',
        parentId: null,
        shareToken: null,
        fileCount: 2,
      },
      {
        id: week.id,
        name: 'Week 1',
        parentId: photos.id,
        shareToken: null,
        fileCount: 1,
      },
    ])
    const renamed = await service.updateFolder('folder-owner', photos.id, {
      name: 'Spring',
    })
    expect(renamed).toMatchObject({ name: 'Spring', fileCount: 2 })
  })

  it('lists the types of each account’s own files, each once and in order', async () => {
    const types = await import('@/app/api/files/types/route')
    const list = async () => {
      const response = await types.GET(request('/api/files/types'))
      expect(response.status).toBe(200)
      return (await response.json()).data.types as string[]
    }
    expect(await list()).toEqual([])

    const generated = Array.from(
      { length: 12 },
      (_, index) => `application/x-fixture-${index}`
    )
    const own = [
      'video/mp4',
      'image/png',
      'application/pdf',
      'text/plain; charset=utf-8',
      'Image/HEIC',
      ...generated,
    ]
    // Several files of one type, in a folder and outside one.
    const photos = await newFolder('Photos')
    for (const mimeType of [...own, 'image/png', 'image/png', 'video/mp4'])
      await file({ mimeType })
    await file({ mimeType: 'image/png', folderId: photos.id })
    for (const mimeType of ['audio/mpeg', 'image/png', 'application/zip'])
      await file({ userId: 'folder-other', mimeType })

    expect(await list()).toEqual([...own].sort())
    authentication.userId = 'folder-other'
    expect(await list()).toEqual(['application/zip', 'audio/mpeg', 'image/png'])
  })

  it('rejects cross-owner nesting, edits, deletion and mixed-file moves even for admins', async () => {
    const own = await newFolder('Own')
    const ownFile = await file()
    const foreignFile = await file({ userId: 'folder-other' })
    expect(
      (
        await bulk.POST(
          request('/api/files/folders', 'POST', {
            fileIds: [ownFile.id, foreignFile.id],
            folderId: own.id,
          })
        )
      ).status
    ).toBe(404)
    expect(
      await prisma.file.count({ where: { folderId: { not: null } } })
    ).toBe(0)
    authentication.userId = 'folder-other'
    const context = { params: Promise.resolve({ id: own.id }) }
    expect(
      (
        await folders.POST(
          request('/api/folders', 'POST', { name: 'Child', parentId: own.id })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await folder.PATCH(
          request(`/api/folders/${own.id}`, 'PATCH', {
            name: 'Hijacked',
            sharing: true,
          }),
          context
        )
      ).status
    ).toBe(404)
    expect(
      (
        await folder.DELETE(
          request(`/api/folders/${own.id}`, 'DELETE'),
          context
        )
      ).status
    ).toBe(404)
    expect(
      (
        await bulk.POST(
          request('/api/files/folders', 'POST', {
            fileIds: [foreignFile.id],
            folderId: own.id,
          })
        )
      ).status
    ).toBe(404)
    expect(
      await prisma.vaultFolder.findUniqueOrThrow({ where: { id: own.id } })
    ).toMatchObject({ name: 'Own', shareToken: null })
  })

  describe('moving a folder into another', () => {
    const patch = (id: string, data: unknown) =>
      folder.PATCH(request(`/api/folders/${id}`, 'PATCH', data), {
        params: Promise.resolve({ id }),
      })
    const parentOf = async (id: string) =>
      (await prisma.vaultFolder.findUniqueOrThrow({ where: { id } })).parentId

    it('takes its files, its subfolders and its public link along', async () => {
      const work = await newFolder('Work')
      const reports = await newFolder('Reports', work.id)
      const year = await newFolder('2026', reports.id)
      const archive = await newFolder('Archive')
      const inside = await file({ folderId: reports.id })
      const shared = await (await patch(reports.id, { sharing: true })).json()

      const moved = await patch(reports.id, { parentId: archive.id })
      expect(moved.status).toBe(200)
      expect((await moved.json()).data).toEqual({
        id: reports.id,
        name: 'Reports',
        parentId: archive.id,
        fileCount: 1,
        shareToken: shared.data.shareToken,
      })
      expect(await parentOf(year.id)).toBe(reports.id)
      expect(
        await prisma.file.findUniqueOrThrow({ where: { id: inside.id } })
      ).toMatchObject({
        folderId: reports.id,
        urlPath: inside.urlPath,
        path: inside.path,
      })

      // To the top level, renamed in the same request.
      const top = await patch(reports.id, { parentId: null, name: 'Yearly' })
      expect((await top.json()).data).toMatchObject({
        name: 'Yearly',
        parentId: null,
        shareToken: shared.data.shareToken,
      })
      // The new name is taken from then on, in any letter case.
      expect((await patch(archive.id, { name: 'YEARLY' })).status).toBe(409)
      // Naming the parent it already has changes nothing.
      expect((await patch(year.id, { parentId: reports.id })).status).toBe(200)
      expect(await parentOf(year.id)).toBe(reports.id)
    })

    it('refuses a move into itself or anything below it', async () => {
      const work = await newFolder('Work')
      const reports = await newFolder('Reports', work.id)
      const year = await newFolder('2026', reports.id)
      for (const [id, parentId] of [
        [work.id, work.id],
        [work.id, reports.id],
        [work.id, year.id],
        [reports.id, year.id],
      ]) {
        const refused = await patch(id, { parentId })
        expect(refused.status).toBe(400)
        expect(await refused.json()).toMatchObject({
          error:
            'A folder cannot be moved into itself or one of its subfolders.',
        })
      }
      expect(await parentOf(work.id)).toBeNull()
      expect(await parentOf(reports.id)).toBe(work.id)
      expect(await parentOf(year.id)).toBe(reports.id)
    })

    it('refuses a parent of another account and a name already taken there', async () => {
      const work = await newFolder('Work')
      const reports = await newFolder('Reports', work.id)
      await newFolder('reports')
      const archive = await newFolder('Archive')
      await newFolder('REPORTS', archive.id)
      const foreign = await prisma.vaultFolder.create({
        data: {
          userId: 'folder-other',
          name: 'Theirs',
          normalizedName: 'theirs',
        },
      })

      const theirs = await patch(reports.id, { parentId: foreign.id })
      expect(theirs.status).toBe(404)
      expect(await theirs.json()).toMatchObject({ error: 'Folder not found.' })
      // The top level and a folder each refuse a second "Reports".
      for (const parentId of [null, archive.id]) {
        const taken = await patch(reports.id, { parentId })
        expect(taken.status).toBe(409)
        expect(await taken.json()).toMatchObject({
          error: 'A folder with that name already exists here.',
        })
      }
      expect(await parentOf(reports.id)).toBe(work.id)
      // A new name in the same request settles it.
      expect(
        (await patch(reports.id, { parentId: null, name: 'Reports 2' })).status
      ).toBe(200)

      // Another account cannot move this one's folders, nor into them.
      authentication.userId = 'folder-other'
      expect((await patch(reports.id, { parentId: null })).status).toBe(404)
      expect((await patch(foreign.id, { parentId: work.id })).status).toBe(404)
      expect(await parentOf(foreign.id)).toBeNull()
    })

    it('holds two moves that would close a loop to one', async () => {
      const left = await newFolder('Left')
      const right = await newFolder('Right')
      const results = await Promise.all([
        patch(left.id, { parentId: right.id }),
        patch(right.id, { parentId: left.id }),
      ])
      expect(results.map((result) => result.status).sort()).toEqual([200, 400])
      const parents = [await parentOf(left.id), await parentOf(right.id)]
      expect(parents.filter((parent) => parent === null)).toHaveLength(1)
    })
  })

  it('takes a deleted folder out of the upload profiles and tokens that saved it', async () => {
    const captures = await newFolder('Captures')
    const other = await newFolder('Other')
    const loaded = new Date('2026-09-18T00:00:00.000Z')
    const profile = (name: string, options: object, userId = 'folder-owner') =>
      prisma.uploadProfile.create({
        data: { userId, name, options, updatedAt: loaded },
      })
    const token = (
      name: string,
      uploadOptions?: object,
      userId = 'folder-owner'
    ) =>
      prisma.apiToken.create({
        data: {
          userId,
          name,
          hash: `${userId}-${name}`,
          scopes: ['files:upload'],
          ...(uploadOptions && { uploadOptions }),
        },
      })
    const filed = await profile('Filed', {
      folderId: captures.id,
      visibility: 'PRIVATE',
    })
    const elsewhere = await profile('Elsewhere', { folderId: other.id })
    const tool = await token('Tool', {
      folderId: captures.id,
      expiration: 'DAY',
    })
    const onlyFolder = await token('Only folder', { folderId: captures.id })
    const revoked = await prisma.apiToken.update({
      where: { id: (await token('Revoked', { folderId: captures.id })).id },
      data: { revokedAt: new Date() },
    })
    const plain = await token('Plain')
    // Another account's settings are never rewritten, whatever they hold.
    const foreignProfile = await profile(
      'Foreign',
      { folderId: captures.id },
      'folder-other'
    )
    const foreignToken = await token(
      'Foreign',
      { folderId: captures.id },
      'folder-other'
    )

    expect(
      (
        await folder.DELETE(request(`/api/folders/${captures.id}`, 'DELETE'), {
          params: Promise.resolve({ id: captures.id }),
        })
      ).status
    ).toBe(200)

    const savedProfile = (id: string) =>
      prisma.uploadProfile.findUniqueOrThrow({ where: { id } })
    const savedToken = (id: string) =>
      prisma.apiToken.findUniqueOrThrow({ where: { id } })
    const changed = await savedProfile(filed.id)
    expect(changed.options).toEqual({ visibility: 'PRIVATE' })
    // A new revision makes an editor still open on the old one reload first.
    expect(changed.updatedAt.getTime()).toBeGreaterThan(loaded.getTime())
    expect(await savedProfile(elsewhere.id)).toEqual(elsewhere)
    expect((await savedToken(tool.id)).uploadOptions).toEqual({
      expiration: 'DAY',
    })
    // Settings with nothing left in them stay settings: the token is still
    // held to the default and cannot choose.
    expect((await savedToken(onlyFolder.id)).uploadOptions).toEqual({})
    expect((await savedToken(revoked.id)).uploadOptions).toEqual({})
    expect((await savedToken(plain.id)).uploadOptions).toBeNull()
    expect((await savedProfile(foreignProfile.id)).options).toEqual({
      folderId: captures.id,
    })
    expect((await savedToken(foreignToken.id)).uploadOptions).toEqual({
      folderId: captures.id,
    })
  })

  it('preserves stored URLs, paths, privacy and tags through a move and return to unfiled', async () => {
    const photos = await newFolder('Photos')
    const ownFile = await file({
      visibility: 'PRIVATE',
      password: 'existing-hash',
    })
    const tag = await prisma.vaultTag.create({
      data: {
        userId: 'folder-owner',
        name: 'Favorite',
        normalizedName: 'favorite',
      },
    })
    await prisma.vaultFileTag.create({
      data: { fileId: ownFile.id, tagId: tag.id },
    })
    for (const folderId of [photos.id, null]) {
      await service.moveFilesToFolder('folder-owner', {
        fileIds: [ownFile.id, ownFile.id],
        folderId,
      })
      const moved = await prisma.file.findUniqueOrThrow({
        where: { id: ownFile.id },
        include: { tags: true },
      })
      expect(moved).toMatchObject({
        ...ownFile,
        folderId,
        tags: [{ tagId: tag.id, excluded: false }],
      })
    }
  })

  it('dissolves a folder to its parent and allows a same-name child to take its place', async () => {
    const parent = await newFolder('Photos')
    const deleted = await newFolder('Week 1', parent.id)
    const child = await newFolder('Week 1', deleted.id)
    const direct = await file({ folderId: deleted.id })
    const nested = await file({ folderId: child.id })
    await service.deleteFolder('folder-owner', deleted.id)
    expect(
      await prisma.vaultFolder.findUnique({ where: { id: deleted.id } })
    ).toBeNull()
    expect(
      await prisma.vaultFolder.findUniqueOrThrow({ where: { id: child.id } })
    ).toMatchObject({ name: 'Week 1', parentId: parent.id })
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: direct.id } })
    ).toMatchObject({ ...direct, folderId: parent.id })
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: nested.id } })
    ).toEqual(nested)
    await service.deleteFolder('folder-owner', parent.id)
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: direct.id } })
    ).toMatchObject({ folderId: null })
    expect(
      await prisma.vaultFolder.findUniqueOrThrow({ where: { id: child.id } })
    ).toMatchObject({ parentId: null })
  })

  it('rolls back dissolution when a child would collide with an existing sibling', async () => {
    const deleted = await newFolder('Photos')
    const child = await newFolder('Week 1', deleted.id)
    await newFolder('Week 1')
    const ownFile = await file({ folderId: deleted.id })
    await expect(
      service.deleteFolder('folder-owner', deleted.id)
    ).rejects.toMatchObject({ status: 409 })
    expect(
      await prisma.vaultFolder.findUniqueOrThrow({ where: { id: child.id } })
    ).toMatchObject({ parentId: deleted.id })
    expect(
      await prisma.vaultFolder.findUniqueOrThrow({ where: { id: deleted.id } })
    ).toMatchObject({ name: 'Photos', normalizedName: 'photos' })
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: ownFile.id } })
    ).toEqual(ownFile)
  })

  it('serializes concurrent create and destination-delete races without dangling membership', async () => {
    const results = await Promise.allSettled([
      service.createFolder('folder-owner', { name: 'Photos', parentId: null }),
      service.createFolder('folder-owner', { name: 'Photos', parentId: null }),
    ])
    expect(
      results.filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1)
    expect(await prisma.vaultFolder.count()).toBe(1)
    const destination = await prisma.vaultFolder.findFirstOrThrow()
    const ownFile = await file()
    await Promise.allSettled([
      service.moveFilesToFolder('folder-owner', {
        fileIds: [ownFile.id],
        folderId: destination.id,
      }),
      service.deleteFolder('folder-owner', destination.id),
    ])
    expect(await prisma.vaultFolder.count()).toBe(0)
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: ownFile.id } })
    ).toEqual(ownFile)
  })

  it('keeps all-files default and ANDs direct folder membership with tags for lists and galleries', async () => {
    const photos = await newFolder('Photos')
    const child = await newFolder('Week 1', photos.id)
    const first = await file({ folderId: photos.id })
    const second = await file({ folderId: photos.id })
    await file({ folderId: child.id })
    await file()
    await file({ userId: 'folder-other' })
    const tag = await prisma.vaultTag.create({
      data: {
        userId: 'folder-owner',
        name: 'Favorite',
        normalizedName: 'favorite',
      },
    })
    await prisma.vaultFileTag.createMany({
      data: [first, second].map((entry) => ({
        fileId: entry.id,
        tagId: tag.id,
      })),
    })
    const all = await (await files.GET(request('/api/files'))).json()
    expect(all.pagination.total).toBe(4)
    const unfiled = await (
      await files.GET(request('/api/files?folder=unfiled'))
    ).json()
    expect(unfiled.pagination.total).toBe(1)
    const path = `/api/files?folder=${photos.id}&tag=${tag.id}&sortBy=oldest`
    const list = await (await files.GET(request(path))).json()
    expect(list.data.map((entry: { id: string }) => entry.id)).toEqual([
      first.id,
      second.id,
    ])
    const gallery = await (
      await files.GET(
        request(`${path}&galleryAnchor=${first.id}&galleryDirection=next`)
      )
    ).json()
    expect(gallery.data.map((entry: { id: string }) => entry.id)).toEqual([
      second.id,
    ])
    authentication.userId = 'folder-other'
    expect(
      (await (await files.GET(request(path))).json()).pagination.total
    ).toBe(0)
    expect(
      (
        await files.GET(
          request(`${path}&galleryAnchor=${first.id}&galleryDirection=next`)
        )
      ).status
    ).toBe(404)
  })

  it('keeps the 48-file boundary stable for shared files uploaded together', async () => {
    const userId = 'folder-owner'
    const { id: folderId } = await newFolder('Batch')
    const { shareToken } = await service.updateFolder(userId, folderId, {
      sharing: true,
    })
    const read = (page: number) => shared.getSharedFolder(shareToken!, page)
    expect(await read(1)).toMatchObject({ total: 0, pageCount: 0, files: [] })
    const ids = Array.from({ length: 49 }, () => randomUUID()).sort()
    await prisma.file.createMany({
      data: ids.toReversed().map((id) => ({
        id,
        userId,
        folderId,
        name: id,
        path: id,
        urlPath: '/' + id,
        size: 1,
        mimeType: 'text/plain',
        uploadedAt: new Date('2026-01-01'),
      })),
    })
    const first = await read(1)
    expect(first).toMatchObject({ page: 1, total: 49, pageCount: 2 })
    expect(first!.files.map(({ id }) => id)).toEqual(ids.slice(0, 48))
    expect(await read(2)).toMatchObject({
      page: 2,
      total: 49,
      pageCount: 2,
      files: [{ id: ids[48] }],
    })
    await prisma.file.delete({ where: { id: ids[0] } })
    expect(await read(2)).toMatchObject({ total: 48, pageCount: 1, files: [] })
    expect((await read(1))!.files.map(({ id }) => id)).toEqual(ids.slice(1))
  })

  it.each(['directory', 'shared page'])(
    'keeps the %s on one revision when a link is revoked and a file arrives',
    async (surface) => {
      const database = await import('@/lib/database/prisma')
      const userId = 'folder-owner'
      const folder = await newFolder('Before')
      const original = await file({ folderId: folder.id })
      const { shareToken } = await service.updateFolder(userId, folder.id, {
        sharing: true,
      })
      const changed = Promise.withResolvers<void>()
      let first = true
      const reader = prisma.$extends({
        query: {
          async $allOperations({ operation, args, query }) {
            // Hold a parallel count until the second connection has committed.
            if (operation === 'groupBy') await changed.promise
            const result = await query(args)
            if (first) {
              first = false
              try {
                await prisma.$transaction(async (tx) => {
                  await tx.vaultFolder.update({
                    where: { id: folder.id },
                    data: {
                      name: 'After',
                      normalizedName: 'after',
                      shareToken: null,
                    },
                  })
                  await tx.file.create({
                    data: {
                      userId,
                      folderId: folder.id,
                      visibility: 'PUBLIC',
                      name: 'Never shared',
                      path: 'later',
                      urlPath: '/later',
                      mimeType: 'text/plain',
                      size: 1,
                    },
                  })
                })
              } finally {
                changed.resolve()
              }
            }
            return result
          },
        },
      })
      const useReader = vi.spyOn(database, 'prisma', 'get')
      useReader.mockReturnValue(reader as unknown as typeof prisma)
      try {
        if (surface === 'directory') {
          expect(await service.listFolders(userId)).toEqual([
            { ...folder, fileCount: 1, shareToken },
          ])
        } else {
          expect(await shared.getSharedFolder(shareToken!)).toMatchObject({
            name: 'Before',
            total: 1,
            files: [{ id: original.id }],
          })
        }
      } finally {
        useReader.mockRestore()
      }
      expect(await shared.getSharedFolder(shareToken!)).toBeNull()
      expect(await service.listFolders(userId)).toEqual([
        { ...folder, name: 'After', fileCount: 2, shareToken: null },
      ])
    }
  )

  it('shares only direct public files, keeps protected metadata hidden, and revokes old tokens', async () => {
    const photos = await newFolder('Photos')
    const child = await newFolder('Hidden child', photos.id)
    const publicFile = await file({ folderId: photos.id, name: 'Logo.png' })
    await file({
      folderId: photos.id,
      visibility: 'PRIVATE',
      name: 'Private plans.png',
    })
    const protectedFile = await file({
      folderId: photos.id,
      password: 'never-expose-this-hash',
      name: 'Protected secret.png',
      urlPath: '/folder-owner/Protected-secret.png',
    })
    await file({ folderId: child.id, name: 'Nested.png' })
    await file({
      folderId: photos.id,
      userId: 'folder-other',
      name: 'Unrelated.png',
    })
    const enabled = await service.updateFolder('folder-owner', photos.id, {
      sharing: true,
    })
    const repeated = await service.updateFolder('folder-owner', photos.id, {
      sharing: true,
    })
    expect(repeated.shareToken).toBe(enabled.shareToken)
    const result = await shared.getSharedFolder(enabled.shareToken!)
    expect(result).toMatchObject({ name: 'Photos', total: 2 })
    expect(result!.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: publicFile.id,
          name: 'Logo.png',
          hasPassword: false,
        }),
        expect.objectContaining({
          name: 'Password-protected file',
          href: `/s/folders/${enabled.shareToken}/files/${protectedFile.id}`,
          thumbnail: null,
          mimeType: null,
          size: null,
          hasPassword: true,
        }),
      ])
    )
    const serialized = JSON.stringify(result)
    for (const secret of [
      'Private plans',
      'Protected secret',
      'Protected-secret',
      'never-expose-this-hash',
      'Hidden child',
      'Nested.png',
      'Unrelated.png',
      'userId',
      'folder-owner',
      'storage-path',
    ]) {
      expect(serialized).not.toContain(secret)
    }
    await service.updateFolder('folder-owner', photos.id, { sharing: false })
    expect(await shared.getSharedFolder(enabled.shareToken!)).toBeNull()
    const reenabled = await service.updateFolder('folder-owner', photos.id, {
      sharing: true,
    })
    expect(reenabled.shareToken).not.toBe(enabled.shareToken)
    expect(await shared.getSharedFolder(enabled.shareToken!)).toBeNull()
  })

  it.each(['Prisma', 'direct SQL'])(
    'requires the folder owner to own the shared file via %s',
    async (reader) => {
      const { findFile } = await import('@/lib/files/delivery')
      const pool = await import('@/lib/database/pg')
      const read = vi.spyOn(pool, 'viaDirectPool')
      if (reader === 'direct SQL') {
        read.mockImplementation((fast) =>
          fast((text, values) => prisma.$queryRawUnsafe(text, ...values))
        )
      }
      try {
        const { id } = await newFolder('Photos')
        const folder = await service.updateFolder('folder-owner', id, {
          sharing: true,
        })
        const own = await file({ folderId: id })
        const other = await file({ folderId: id, userId: 'folder-other' })
        const lookup = (fileId: string) =>
          findFile(
            { id: fileId, sharedFolder: folder.shareToken! },
            { id: true }
          )
        expect(await lookup(own.id)).toEqual({ id: own.id })
        expect(await lookup(other.id)).toBeNull()
        expect(read).toHaveBeenCalledTimes(2)
      } finally {
        read.mockRestore()
      }
    }
  )

  it('omits a folder back link for a file owned by another account', async () => {
    const { id } = await newFolder('Photos')
    const folder = await service.updateFolder('folder-owner', id, {
      sharing: true,
    })
    const other = await file({ folderId: id, userId: 'folder-other' })
    const url = sharedFolderUrl(folder.shareToken!, {
      origin: 'https://flare.test',
    })
    expect(await shared.sharedFolderBackLink(other, url)).toBeNull()
  })

  it('keeps short links to shared folders distinct when an ending contains an underscore', async () => {
    const links = await import('@/lib/links/service')
    async function share(name: string) {
      const owner = authentication.userId
      const { id } = await newFolder(name)
      const { shareToken } = await service.updateFolder(owner, id, {
        sharing: true,
      })
      const url = sharedFolderUrl(shareToken!, { origin: 'https://flare.test' })
      await links.createShortLink(owner, url, name)
      return url
    }

    const first = await share('Work-2026')
    authentication.userId = 'folder-other'
    const second = await share('Work_2026')
    expect(await links.followShortLink('Work-2026')).toBe(first)
    expect(await links.followShortLink('Work_2026')).toBe(second)
    expect(await links.followShortLink('work_2026')).toBeNull()
    await expect(
      links.createShortLink('folder-owner', first, 'work_2026')
    ).rejects.toMatchObject({
      status: 409,
      message: 'That ending is already taken. Choose another.',
    })
  })

  it('allows account deletion with nested duplicate names without violating root uniqueness', async () => {
    const root = await newFolder('Photos')
    const child = await newFolder('Photos', root.id)
    await file({ folderId: child.id })
    await prisma.user.delete({ where: { id: 'folder-owner' } })
    expect(await prisma.vaultFolder.count()).toBe(0)
    expect(await prisma.file.count()).toBe(0)
  })

  it('returns every path prefix for a folder named __proto__', async () => {
    const response = await ensureFolders.POST(
      request('/api/folders/ensure', 'POST', {
        paths: [['__proto__', 'Drafts']],
      })
    )
    expect(response.status).toBe(200)
    const { folders } = (await response.json()).data
    expect(Object.keys(folders).sort()).toEqual([
      '__proto__',
      '__proto__/Drafts',
    ])
    expect(folders['__proto__']).toMatchObject({
      id: expect.any(String),
      name: '__proto__',
      parentId: null,
    })
    expect(folders['__proto__/Drafts']).toMatchObject({
      name: 'Drafts',
      parentId: folders['__proto__'].id,
    })
  })

  it('shortens a long folder name without splitting a Unicode character', async () => {
    const fitting = `${'a'.repeat(78)}𠮷`
    const trimmed = 'a'.repeat(79)
    const overflow = `${trimmed}𠮷extra`
    const response = await ensureFolders.POST(
      request('/api/folders/ensure', 'POST', {
        paths: [[overflow], [trimmed], [`${fitting}extra`], [fitting]],
      })
    )
    expect(response.status).toBe(200)
    const { folders } = (await response.json()).data
    expect(folders[overflow]).toEqual({
      id: expect.any(String),
      name: trimmed,
      parentId: null,
    })
    expect(folders[trimmed]).toEqual(folders[overflow])
    expect(folders[`${fitting}extra`]).toEqual({
      id: expect.any(String),
      name: fitting,
      parentId: null,
    })
    expect(folders[fitting]).toEqual(folders[`${fitting}extra`])
  })

  it('ensures nested folder trees idempotently, reuses existing folders, and survives concurrent calls', async () => {
    const existingRoot = await newFolder('Photos')
    const response = await ensureFolders.POST(
      request('/api/folders/ensure', 'POST', {
        parentId: null,
        paths: [
          ['photos', '2026', 'Summer'],
          ['Photos', '2026', 'Winter'],
          ['Docs', 'Invoices'],
        ],
      })
    )
    expect(response.status).toBe(200)
    const body = (await response.json()).data as {
      folders: Record<
        string,
        { id: string; name: string; parentId: string | null }
      >
    }

    expect(body.folders['photos']?.id).toBe(existingRoot.id)
    const year2026 = body.folders['photos/2026']
    expect(year2026?.parentId).toBe(existingRoot.id)
    expect(body.folders['photos/2026/Summer']?.parentId).toBe(year2026?.id)
    expect(body.folders['Photos/2026/Winter']?.parentId).toBe(year2026?.id)
    expect(body.folders['Docs/Invoices']?.parentId).toBe(
      body.folders['Docs']?.id
    )

    // Concurrent calls for overlapping trees resolve to identical IDs without duplicates.
    const [r1, r2] = await Promise.all([
      ensureFolders.POST(
        request('/api/folders/ensure', 'POST', {
          parentId: existingRoot.id,
          paths: [['2026', 'Autumn', 'RAW']],
        })
      ),
      ensureFolders.POST(
        request('/api/folders/ensure', 'POST', {
          parentId: existingRoot.id,
          paths: [['2026', 'Autumn', 'JPG']],
        })
      ),
    ])
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    const d1 = (await r1.json()).data.folders
    const d2 = (await r2.json()).data.folders
    expect(d1['2026/Autumn'].id).toBe(d2['2026/Autumn'].id)

    // Rejects parentId owned by another user.
    authentication.userId = 'folder-other'
    const foreign = await ensureFolders.POST(
      request('/api/folders/ensure', 'POST', {
        parentId: existingRoot.id,
        paths: [['Stolen']],
      })
    )
    expect(foreign.status).toBe(404)
  })
})
