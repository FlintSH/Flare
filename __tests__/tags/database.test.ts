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

import { testDatabaseUrl } from '../helpers/database'

const authentication = vi.hoisted(() => ({ userId: 'tag-owner' }))
vi.mock('@/lib/http/access', () => ({
  requireAccount: async () => ({
    id: authentication.userId,
    credential: 'session',
    permissions: ['administrator'],
  }),
}))

const databaseUrl = testDatabaseUrl('tags')
const suite = databaseUrl ? describe : describe.skip

suite('vault tags against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let service: typeof import('@/lib/tags/service')
  let tags: typeof import('@/app/api/tags/route')
  let tag: typeof import('@/app/api/tags/[id]/route')
  let bulk: typeof import('@/app/api/files/tags/route')
  let ocr: typeof import('@/lib/tags/ocr')
  let worker: typeof import('@/lib/tags/worker')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    service = await import('@/lib/tags/service')
    tags = await import('@/app/api/tags/route')
    tag = await import('@/app/api/tags/[id]/route')
    bulk = await import('@/app/api/files/tags/route')
    ocr = await import('@/lib/tags/ocr')
    worker = await import('@/lib/tags/worker')
  })

  beforeEach(async () => {
    await prisma.user.deleteMany()
    for (const id of ['tag-owner', 'tag-other']) {
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: id },
      })
    }
    authentication.userId = 'tag-owner'
  })

  afterAll(async () => {
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  function request(path = '/api/tags', method = 'GET', data?: unknown) {
    return new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
  }

  async function newTag(input: {
    name: string
    ruleSource?: string
    ruleText?: string
  }) {
    const response = await tags.POST(request('/api/tags', 'POST', input))
    expect(response.status).toBe(200)
    return (await response.json()).data as {
      id: string
      name: string
      fileCount: number
    }
  }

  async function file(userId = 'tag-owner', name = 'Invoice.png') {
    return prisma.file.create({
      data: {
        userId,
        name,
        urlPath: `/${randomUUID()}`,
        path: 'unused-fixture-path',
        mimeType: 'image/png',
        size: 100,
        ocrText: 'Invoice from Acme',
      },
    })
  }

  it('deletes actively tagged files even with another tag, preserving exclusions', async () => {
    const label = await newTag({ name: 'Temporary' })
    const second = await newTag({ name: 'Photos' })
    const active = await file()
    const excluded = await file()
    const foreign = await file('tag-other')
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: active.id, tagId: label.id },
        { fileId: active.id, tagId: second.id },
        { fileId: excluded.id, tagId: label.id, excluded: true },
        { fileId: foreign.id, tagId: label.id },
      ],
    })
    const response = await tag.DELETE(
      request(`/api/tags/${label.id}?deleteFiles=1`, 'DELETE'),
      { params: Promise.resolve({ id: label.id }) }
    )
    expect(response.status).toBe(200)
    expect(
      await prisma.auditEvent.findFirst({
        where: { action: 'file.delete', targetId: active.id },
      })
    ).toMatchObject({ actorId: 'tag-owner', targetName: active.name })
    expect(
      await prisma.file.findUnique({ where: { id: active.id } })
    ).toBeNull()
    expect(
      await prisma.file.findUnique({ where: { id: excluded.id } })
    ).not.toBeNull()
    expect(
      await prisma.file.findUnique({ where: { id: foreign.id } })
    ).not.toBeNull()
    expect(
      await prisma.vaultTag.findUnique({ where: { id: second.id } })
    ).not.toBeNull()
  })

  it('normalizes duplicate names per owner and scopes private tag lists', async () => {
    const saved = await newTag({ name: '  Ｗork   docs ' })
    expect(saved.name).toBe('Work docs')
    expect(
      (await tags.POST(request('/api/tags', 'POST', { name: 'work DOCS' })))
        .status
    ).toBe(409)
    // A rename takes its new name in any letter case too.
    const other = await newTag({ name: 'Other' })
    const rename = (id: string, name: string) =>
      tag.PATCH(request(`/api/tags/${id}`, 'PATCH', { name }), {
        params: Promise.resolve({ id }),
      })
    expect((await rename(saved.id, 'Reports')).status).toBe(200)
    expect((await rename(other.id, 'REPORTS')).status).toBe(409)
    authentication.userId = 'tag-other'
    expect((await (await tags.GET(request())).json()).data).toEqual([])
    await newTag({ name: 'reports' })
    expect(await prisma.vaultTag.count()).toBe(3)
  })

  it('counts the files each tag labels, never an excluded link or another account’s files', async () => {
    const list = async () => (await (await tags.GET(request())).json()).data
    const work = await newTag({
      name: 'Work',
      ruleSource: 'filename',
      ruleText: 'quarterly',
    })
    const unused = await newTag({ name: 'archive' })
    const invoices = await newTag({ name: 'beta' })
    const [first, second, removed] = [await file(), await file(), await file()]
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: first.id, tagId: work.id },
        { fileId: second.id, tagId: work.id },
        // A tag taken off a file stays as an excluded link.
        { fileId: removed.id, tagId: work.id, excluded: true },
        { fileId: first.id, tagId: invoices.id },
        { fileId: removed.id, tagId: invoices.id, excluded: true },
      ],
    })

    // Another account has a tag of the same name on more files.
    authentication.userId = 'tag-other'
    const theirs = await newTag({ name: 'work' })
    const foreign = await Promise.all(
      Array.from({ length: 5 }, () => file('tag-other'))
    )
    await prisma.vaultFileTag.createMany({
      data: foreign.map((entry) => ({ fileId: entry.id, tagId: theirs.id })),
    })
    // As in the deletion case, a stale link can name another account's file.
    await prisma.vaultFileTag.create({
      data: { fileId: foreign[0].id, tagId: work.id },
    })
    expect(await list()).toEqual([
      {
        id: theirs.id,
        name: 'work',
        ruleSource: null,
        ruleText: null,
        fileCount: 5,
      },
    ])

    authentication.userId = 'tag-owner'
    // Ordered by name without regard to case.
    expect(await list()).toEqual([
      {
        id: unused.id,
        name: 'archive',
        ruleSource: null,
        ruleText: null,
        fileCount: 0,
      },
      {
        id: invoices.id,
        name: 'beta',
        ruleSource: null,
        ruleText: null,
        fileCount: 1,
      },
      {
        id: work.id,
        name: 'Work',
        ruleSource: 'filename',
        ruleText: 'quarterly',
        fileCount: 2,
      },
    ])
    // Putting the tag back on the file counts it again.
    await prisma.vaultFileTag.update({
      where: { fileId_tagId: { fileId: removed.id, tagId: work.id } },
      data: { excluded: false },
    })
    expect(
      (await list()).map((entry: { fileCount: number }) => entry.fileCount)
    ).toEqual([0, 1, 3])
  })

  it('returns only active labels on the owner’s files after a rename', async () => {
    const { id } = await newTag({ name: 'Work' })
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: (await file()).id, tagId: id },
        { fileId: (await file()).id, tagId: id, excluded: true },
        { fileId: (await file('tag-other')).id, tagId: id },
      ],
    })
    const response = await tag.PATCH(
      request(`/api/tags/${id}`, 'PATCH', { name: 'Invoices' }),
      {
        params: Promise.resolve({ id }),
      }
    )
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({
      id,
      name: 'Invoices',
      fileCount: 1,
    })
  })

  it('rejects cross-account CRUD and mixed file selection, even for administrators', async () => {
    const saved = await newTag({ name: 'Work' })
    const ownFile = await file()
    const foreignFile = await file('tag-other')
    const changed = await bulk.PATCH(
      request('/api/files/tags', 'PATCH', {
        fileIds: [ownFile.id, foreignFile.id],
        tagId: saved.id,
        action: 'add',
      })
    )
    expect(changed.status).toBe(404)
    expect(await prisma.vaultFileTag.count()).toBe(0)
    authentication.userId = 'tag-other'
    const context = { params: Promise.resolve({ id: saved.id }) }
    expect(
      (
        await tag.PATCH(
          request(`/api/tags/${saved.id}`, 'PATCH', { name: 'Hijacked' }),
          context
        )
      ).status
    ).toBe(404)
    expect(
      (await tag.DELETE(request(`/api/tags/${saved.id}`, 'DELETE'), context))
        .status
    ).toBe(404)
    await expect(
      service.applyTagToExistingFiles('tag-other', saved.id)
    ).rejects.toMatchObject({ status: 404 })
    expect(
      await prisma.vaultTag.findUniqueOrThrow({ where: { id: saved.id } })
    ).toMatchObject({ name: 'Work', userId: 'tag-owner' })
  })

  it('keeps manual removals through automatic OCR retries and explicit rule backfills', async () => {
    const saved = await newTag({
      name: 'Receipts',
      ruleSource: 'ocr',
      ruleText: 'acme',
    })
    const ownFile = await file()
    await file('tag-other')
    expect(await service.applyAutomaticTags(ownFile.id, 'filename')).toBe(0)
    expect(await service.applyAutomaticTags(ownFile.id, 'ocr')).toBe(1)
    expect(await service.applyAutomaticTags(ownFile.id, 'ocr')).toBe(0)
    await service.changeFileTags('tag-owner', {
      fileIds: [ownFile.id, ownFile.id],
      tagId: saved.id,
      action: 'remove',
    })
    expect(await service.applyAutomaticTags(ownFile.id, 'ocr')).toBe(0)
    expect(await service.applyTagToExistingFiles('tag-owner', saved.id)).toBe(0)
    expect((await (await tags.GET(request())).json()).data[0].fileCount).toBe(0)
    expect(
      await prisma.file.count({
        where: { userId: 'tag-owner', tags: { none: { excluded: false } } },
      })
    ).toBe(1)
    await service.changeFileTags('tag-owner', {
      fileIds: [ownFile.id],
      tagId: saved.id,
      action: 'add',
    })
    expect((await (await tags.GET(request())).json()).data[0].fileCount).toBe(1)
    expect(
      await prisma.file.count({
        where: {
          userId: 'tag-owner',
          tags: { some: { tagId: saved.id, excluded: false } },
        },
      })
    ).toBe(1)
  })

  it('continues an OCR backfill past 500 nonmatches and counts only new labels', async () => {
    const saved = await newTag({
      name: 'Invoices',
      ruleSource: 'ocr',
      ruleText: 'invoice',
    })
    // The first page matches by filename only. The next has one new match
    // and one the owner excluded. The last file is beyond the scan cutoff.
    await prisma.file.createMany({
      data: Array.from({ length: 503 }, (_, index) => ({
        id: `scan-${1000 + index}`,
        userId: 'tag-owner',
        name: 'Invoice.png',
        urlPath: `/scan/${index}`,
        path: `scan/${index}`,
        mimeType: 'image/png',
        size: 1,
        ocrText: index >= 500 ? 'Invoice from Acme' : null,
        uploadedAt: new Date(index === 502 ? '9999-01-01' : '2020-01-01'),
      })),
    })
    await service.changeFileTags('tag-owner', {
      fileIds: ['scan-1501'],
      tagId: saved.id,
      action: 'remove',
    })
    const { POST } = await import('@/app/api/tags/[id]/apply/route')
    const apply = () =>
      POST(request(`/api/tags/${saved.id}/apply`, 'POST'), {
        params: Promise.resolve({ id: saved.id }),
      })
    for (const count of [1, 0]) {
      const response = await apply()
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ success: true, data: { count } })
    }
    expect(
      await prisma.vaultFileTag.findMany({ orderBy: { fileId: 'asc' } })
    ).toEqual([
      { fileId: 'scan-1500', tagId: saved.id, excluded: false },
      { fileId: 'scan-1501', tagId: saved.id, excluded: true },
    ])
  })

  it('applies literal filenames only on request and leaves existing assignments after a rule edit', async () => {
    const saved = await newTag({
      name: 'Discounts',
      ruleSource: 'filename',
      ruleText: '20%_',
    })
    const match = await file('tag-owner', '20%_sale.png')
    await file('tag-owner', '2000_sale.png')
    await file('tag-other', '20%_sale.png')
    expect(await prisma.vaultFileTag.count()).toBe(0)
    expect(await service.applyTagToExistingFiles('tag-owner', saved.id)).toBe(1)
    expect(await prisma.vaultFileTag.findMany()).toMatchObject([
      { fileId: match.id, tagId: saved.id, excluded: false },
    ])
    await tag.PATCH(
      request(`/api/tags/${saved.id}`, 'PATCH', {
        name: 'Discounts',
        ruleSource: 'filename',
        ruleText: 'something-else',
      }),
      { params: Promise.resolve({ id: saved.id }) }
    )
    expect(await service.applyTagToExistingFiles('tag-owner', saved.id)).toBe(0)
    expect(
      await prisma.vaultFileTag.count({ where: { excluded: false } })
    ).toBe(1)
  })

  it('removes only the tag and its profile references, preserving files and other defaults', async () => {
    const saved = await newTag({ name: 'Work' })
    const retained = await newTag({ name: 'Other' })
    const ownFile = await file()
    await service.changeFileTags('tag-owner', {
      fileIds: [ownFile.id],
      tagId: saved.id,
      action: 'add',
    })
    const loaded = new Date('2026-09-18T00:00:00.000Z')
    const profile = await prisma.uploadProfile.create({
      data: {
        name: 'Screenshot',
        userId: 'tag-owner',
        options: {
          tagIds: [saved.id, retained.id],
          visibility: 'PRIVATE',
          shareStyle: 'minimal',
        },
        updatedAt: loaded,
      },
    })
    const untouched = await prisma.uploadProfile.create({
      data: {
        name: 'Other only',
        userId: 'tag-owner',
        options: { tagIds: [retained.id] },
        updatedAt: loaded,
      },
    })
    expect(
      (
        await tag.DELETE(request(`/api/tags/${saved.id}`, 'DELETE'), {
          params: Promise.resolve({ id: saved.id }),
        })
      ).status
    ).toBe(200)
    expect(await prisma.file.count()).toBe(1)
    expect(await prisma.vaultFileTag.count()).toBe(0)
    const changed = await prisma.uploadProfile.findUniqueOrThrow({
      where: { id: profile.id },
    })
    expect(changed.options).toEqual({
      tagIds: [retained.id],
      visibility: 'PRIVATE',
      shareStyle: 'minimal',
    })
    // A new revision makes an editor still open on the old one reload first.
    expect(changed.updatedAt.getTime()).toBeGreaterThan(loaded.getTime())
    expect(
      await prisma.uploadProfile.findUniqueOrThrow({
        where: { id: untouched.id },
      })
    ).toEqual(untouched)
  })

  it('takes a deleted tag out of the tokens that select it, and out of no other account’s', async () => {
    const saved = await newTag({ name: 'Work' })
    const retained = await newTag({ name: 'Other' })
    const token = (
      name: string,
      uploadOptions?: object,
      userId = 'tag-owner'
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
    const both = await token('Both', {
      tagIds: [saved.id, retained.id],
      visibility: 'PRIVATE',
    })
    const only = await token('Only', { tagIds: [saved.id] })
    const other = await token('Other', { tagIds: [retained.id] })
    const plain = await token('Plain')
    const foreign = await token('Foreign', { tagIds: [saved.id] }, 'tag-other')
    expect(
      (
        await tag.DELETE(request(`/api/tags/${saved.id}`, 'DELETE'), {
          params: Promise.resolve({ id: saved.id }),
        })
      ).status
    ).toBe(200)
    const options = async (id: string) =>
      (await prisma.apiToken.findUniqueOrThrow({ where: { id } })).uploadOptions
    expect(await options(both.id)).toEqual({
      tagIds: [retained.id],
      visibility: 'PRIVATE',
    })
    // Still settings of its own, so its uploads stay fixed.
    expect(await options(only.id)).toEqual({ tagIds: [] })
    expect(await options(other.id)).toEqual({ tagIds: [retained.id] })
    expect(await options(plain.id)).toBeNull()
    expect(await options(foreign.id)).toEqual({ tagIds: [saved.id] })
  })

  it('rejects foreign profile tags before applying any association', async () => {
    const saved = await newTag({ name: 'Work' })
    const foreignFile = await file('tag-other')
    await expect(
      prisma.$transaction((tx) =>
        service.applyProfileTags(tx, foreignFile, [saved.id])
      )
    ).rejects.toMatchObject({ status: 400 })
    expect(await prisma.vaultFileTag.count()).toBe(0)
  })

  it('rolls back incomplete OCR tagging and retries the saved text when due', async () => {
    const saved = await newTag({
      name: 'Invoices',
      ruleSource: 'ocr',
      ruleText: 'Invoice',
    })
    const ownFile = await file()
    const pendingAt = new Date(Date.now() - 60_000)
    await prisma.file.update({
      where: { id: ownFile.id },
      data: { isOcrProcessed: true, ocrTagsPendingAt: pendingAt },
    })
    const apply = service.applyAutomaticTags
    const attempts = vi
      .spyOn(service, 'applyAutomaticTags')
      .mockImplementationOnce(async (...args) => {
        await apply(...args)
        throw new Error('Transient failure after inserting tags')
      })

    await ocr.applyPendingOcrTags(ownFile.id)
    const failed = await prisma.file.findUniqueOrThrow({
      where: { id: ownFile.id },
    })
    expect(failed.ocrText).toBe('Invoice from Acme')
    expect(failed.isOcrProcessed).toBe(true)
    expect(failed.ocrTagsPendingAt!.getTime()).toBeGreaterThan(Date.now())
    expect(await prisma.vaultFileTag.count()).toBe(0)
    await worker.retryPendingOcrTags()
    expect(attempts).toHaveBeenCalledTimes(1)

    // The durable marker alone is enough for a fresh worker to finish the job.
    await prisma.file.update({
      where: { id: ownFile.id },
      data: { ocrTagsPendingAt: pendingAt },
    })
    await worker.retryPendingOcrTags()
    expect(attempts).toHaveBeenCalledTimes(2)
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: ownFile.id } })
    ).toMatchObject({
      ocrText: 'Invoice from Acme',
      isOcrProcessed: true,
      ocrTagsPendingAt: null,
    })
    expect(await prisma.vaultFileTag.findMany()).toMatchObject([
      { fileId: ownFile.id, tagId: saved.id, excluded: false },
    ])
  })

  it('serializes concurrent OCR retries and preserves manually removed tags', async () => {
    const saved = await newTag({
      name: 'Invoices',
      ruleSource: 'ocr',
      ruleText: 'Invoice',
    })
    const ownFile = await file()
    await service.changeFileTags('tag-owner', {
      fileIds: [ownFile.id],
      tagId: saved.id,
      action: 'remove',
    })
    await prisma.file.update({
      where: { id: ownFile.id },
      data: { ocrTagsPendingAt: new Date() },
    })
    const attempts = vi.spyOn(service, 'applyAutomaticTags')
    await Promise.all([
      ocr.applyPendingOcrTags(ownFile.id),
      ocr.applyPendingOcrTags(ownFile.id),
    ])
    expect(attempts).toHaveBeenCalledTimes(1)
    expect(await prisma.vaultFileTag.findMany()).toMatchObject([
      { fileId: ownFile.id, tagId: saved.id, excluded: true },
    ])
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: ownFile.id } }))
        .ocrTagsPendingAt
    ).toBeNull()
  })

  it('does not backfill old OCR or retry deleted and completed files', async () => {
    await newTag({ name: 'Invoices', ruleSource: 'ocr', ruleText: 'Invoice' })
    const ownFile = await file()
    const attempts = vi.spyOn(service, 'applyAutomaticTags')
    await worker.retryPendingOcrTags()
    await ocr.applyPendingOcrTags(ownFile.id)
    await prisma.file.delete({ where: { id: ownFile.id } })
    await ocr.applyPendingOcrTags(ownFile.id)
    expect(attempts).not.toHaveBeenCalled()
  })
})
