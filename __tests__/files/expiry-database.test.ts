import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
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

import { testDatabaseUrl } from '../helpers/database'

const databaseUrl = testDatabaseUrl('expiry')
const suite = databaseUrl ? describe : describe.skip

suite('file expiry against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let expiry: typeof import('@/lib/files/expiry')
  let uploads: typeof import('@/lib/uploads/finalize')
  let schema: typeof import('@/lib/uploads/schema')
  let storage: import('@/lib/storage').LocalStorageProvider
  const prefix = `uploads/expiry-test-${randomUUID()}`
  const owner = 'expiry-owner'
  const minute = 60_000

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    expiry = await import('@/lib/files/expiry')
    uploads = await import('@/lib/uploads/finalize')
    schema = await import('@/lib/uploads/schema')
    storage = new (
      await import('@/lib/storage/providers/local')
    ).LocalStorageProvider()
  })

  beforeEach(async () => {
    await prisma.event.deleteMany()
    await prisma.auditEvent.deleteMany()
    await prisma.storageDeletion.deleteMany()
    await prisma.user.deleteMany()
    await prisma.user.create({
      data: { id: owner, name: owner, urlId: owner, uploadToken: owner },
    })
  })

  afterAll(async () => {
    await prisma?.$disconnect()
    await rm(join(process.cwd(), prefix), { recursive: true, force: true })
    vi.unstubAllEnvs()
  })

  const at = (time: Date | number) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(time)
  }

  async function file(uploadOptions?: Record<string, unknown>) {
    const id = randomUUID()
    return prisma.file.create({
      data: {
        id,
        name: `${id}.txt`,
        path: `${prefix}/${id}.txt`,
        urlPath: `/${owner}/${id}.txt`,
        userId: owner,
        mimeType: 'text/plain',
        size: 1,
        uploadOptions: uploadOptions as never,
      },
    })
  }

  // A row as an earlier version wrote it.
  async function job(
    fileId: string,
    scheduledAt: Date,
    action: string,
    overrides: Record<string, unknown> = {}
  ) {
    return prisma.event.create({
      data: {
        type: 'file.schedule-expiration',
        status: 'SCHEDULED',
        scheduledAt,
        payload: { fileId, userId: owner, fileName: 'notes.txt', action },
        ...overrides,
      },
    })
  }

  const audits = (action: string) =>
    prisma.auditEvent.count({ where: { action } })

  it('applies an upload whose deadline was sent with an offset and no seconds', async () => {
    const deadline = new Date(Date.now() + 60 * minute)
    deadline.setUTCSeconds(0, 0)
    const local = new Date(deadline.getTime() + 2 * 60 * minute)
    const offsetForm = `${local.toISOString().slice(0, 16)}+0200`
    const filePath = `${prefix}/${randomUUID()}.txt`
    await storage.uploadFile(Buffer.from('expiring'), filePath, 'text/plain')
    const { getUserAccess } = await import('@/lib/permissions/server')
    const user = await prisma.user.findUniqueOrThrow({ where: { id: owner } })
    const uploaded = await uploads.finalizeUpload({
      user: {
        ...user,
        ...(await getUserAccess(owner)),
        credential: 'session',
      },
      storage,
      filePath,
      urlPath: `/${owner}/${randomUUID()}.txt`,
      displayName: 'notes.txt',
      mimeType: 'text/plain',
      size: 8,
      options: schema.mergeUploadOptions(
        {},
        {},
        { expiresAt: offsetForm, expiryAction: 'DELETE' }
      ),
    })
    expect(uploaded.uploadOptions).toMatchObject({
      expiresAt: deadline.toISOString(),
    })
    const scheduled = await prisma.event.findFirstOrThrow()
    expect(scheduled.scheduledAt).toEqual(deadline)
    expect(scheduled.payload).toMatchObject({
      expiresAt: deadline.toISOString(),
    })
    expect(
      (await prisma.auditEvent.findFirstOrThrow({
        where: { action: 'file.expiration.scheduled' },
      }))!.details
    ).toMatchObject({ ownerId: owner, expiresAt: deadline.toISOString() })

    await expiry.processDueExpirations()
    expect(await prisma.file.count()).toBe(1)
    at(deadline.getTime() + 1000)
    await expiry.processDueExpirations()
    expect(await prisma.file.count()).toBe(0)
    await expect(stat(join(process.cwd(), filePath))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: owner } }))
        .storageUsed
    ).toBe(0)
    expect(await audits('file.expiration.applied')).toBe(1)
  })

  it('refuses a time that its offset carries past the year 9999', async () => {
    const expiresAt = '9999-12-31T23:59:59-23:59'
    const row = await file()
    await expect(
      expiry.scheduleFileExpiration(
        { id: owner, permissions: ['files.share'] },
        row.id,
        { expiresAt, action: 'SET_PRIVATE' }
      )
    ).rejects.toMatchObject({ status: 400 })
    expect(() => expiry.fileExpiry(expiresAt, 'SET_PRIVATE')).toThrow(
      'before the year 10000'
    )
  })

  it('applies jobs older versions wrote, including non-canonical deadlines and file.expired rows', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const shifted = await file({
      expiresAt: '2030-01-01T12:00+02:00',
      expiryAction: 'SET_PRIVATE',
    })
    await job(shifted.id, deadline, 'SET_PRIVATE')
    const withoutOptions = await file()
    await prisma.event.create({
      data: {
        type: 'file.expired',
        status: 'PENDING',
        scheduledAt: deadline,
        payload: {
          fileId: withoutOptions.id,
          userId: owner,
          fileName: withoutOptions.name,
          filePath: '',
          size: 0,
          action: 'DELETE',
        },
      },
    })
    at(deadline.getTime() + 1000)
    await expiry.processDueExpirations()
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: shifted.id } }))
        .visibility
    ).toBe('PRIVATE')
    expect(
      await prisma.file.findUnique({ where: { id: withoutOptions.id } })
    ).toBeNull()
    expect(await prisma.event.count({ where: { status: 'COMPLETED' } })).toBe(2)
    expect(await audits('file.expiration.applied')).toBe(2)
  })

  it('applies each due job once when two pollers run together', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    for (let index = 0; index < 8; index++) {
      const row = await file({
        expiresAt: deadline.toISOString(),
        expiryAction: 'SET_PRIVATE',
      })
      await job(row.id, deadline, 'SET_PRIVATE')
    }
    at(deadline.getTime() + 1000)
    await Promise.all([
      expiry.processDueExpirations(),
      expiry.processDueExpirations(),
    ])
    expect(await prisma.file.count({ where: { visibility: 'PRIVATE' } })).toBe(
      8
    )
    expect(await audits('file.expiration.applied')).toBe(8)
    expect(await prisma.event.count({ where: { status: 'COMPLETED' } })).toBe(8)
  })

  it('retries a failed job after 1, 5 and 30 minutes, then marks it failed', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({ expiresAt: deadline.toISOString() })
    const { id } = await job(row.id, deadline, 'ARCHIVE')
    let now = deadline.getTime() + 1000
    const poll = async (advance: number) => {
      now += advance
      at(now)
      await expiry.processDueExpirations()
      return prisma.event.findUniqueOrThrow({ where: { id } })
    }
    expect(await poll(0)).toMatchObject({
      status: 'PENDING',
      retryCount: 1,
      error: 'Invalid file expiration action.',
    })
    for (const [wait, retryCount] of [
      [minute, 2],
      [5 * minute, 3],
    ]) {
      expect(await poll(wait - 1000)).toMatchObject({
        retryCount: retryCount - 1,
      })
      expect(await poll(1000)).toMatchObject({ status: 'PENDING', retryCount })
    }
    expect(await poll(30 * minute - 1000)).toMatchObject({ status: 'PENDING' })
    const failed = await poll(1000)
    expect(failed).toMatchObject({ status: 'FAILED', retryCount: 3 })
    expect(failed.failedAt).toEqual(new Date(now))
    expect(await poll(24 * 60 * minute)).toMatchObject({ status: 'FAILED' })
    expect(
      (await prisma.auditEvent.findMany({ where: { action: 'event.failed' } }))
        .map((event) => (event.details as { retry: boolean }).retry)
        .sort()
    ).toEqual([false, true, true, true])
    expect(await expiry.getFilesExpirationInfo([row.id])).toEqual(new Map())
  })

  it('leaves a file whose expiry failed private until its owner shares it again', async () => {
    const { updateFileSettings } = await import('@/lib/files/manage')
    const { expiryPassed } = await import('@/lib/files/expiry-notice')
    const share = (id: string) =>
      updateFileSettings({ as: 'owner', userId: owner }, id, {
        visibility: 'PUBLIC',
      })
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({
      expiresAt: deadline.toISOString(),
      shareStyle: 'minimal',
    })
    const pending = await job(row.id, deadline, 'ARCHIVE', { retryCount: 2 })
    at(deadline.getTime() + 1000)

    // One attempt is left: sharing the file doesn't call off its expiry.
    await expiry.processDueExpirations()
    expect(expiryPassed((await share(row.id)).uploadOptions)).toBe(true)

    at(deadline.getTime() + 31 * minute)
    await expiry.processDueExpirations()
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: pending.id } })
    ).toMatchObject({ status: 'FAILED' })
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: row.id } })
    ).toMatchObject({ visibility: 'PRIVATE' })

    const shared = await share(row.id)
    expect(shared.visibility).toBe('PUBLIC')
    expect(shared.uploadOptions).toEqual({
      expiresAt: null,
      shareStyle: 'minimal',
    })
  })

  it('does not touch a file whose expiry was replaced while its last attempt failed', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({ expiresAt: '2030-01-02T10:00:00.000Z' })
    const { id } = await job(row.id, deadline, 'DELETE', {
      retryCount: 3,
      payload: { fileId: row.id },
    })
    at(deadline.getTime() + 1000)
    await expiry.processDueExpirations()
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id } })
    ).toMatchObject({ status: 'FAILED' })
    expect(
      await prisma.file.findUniqueOrThrow({ where: { id: row.id } })
    ).toMatchObject({ visibility: 'PUBLIC' })
  })

  it('counts a new expiry of a file that expired before', async () => {
    const { expiryPassed } = await import('@/lib/files/expiry-notice')
    const deadline = new Date(Date.now() + 60 * minute)
    const row = await file({
      expiresAt: '2026-01-01T10:00:00.000Z',
      lastAppliedExpiryEvent: 'event-1',
    })
    await expiry.scheduleFileExpiration(
      { id: owner, permissions: ['files.share'] },
      row.id,
      { expiresAt: deadline.toISOString(), action: 'SET_PRIVATE' }
    )
    const { uploadOptions } = await prisma.file.findUniqueOrThrow({
      where: { id: row.id },
    })
    expect(uploadOptions).toEqual({
      expiresAt: deadline.toISOString(),
      expiryAction: 'SET_PRIVATE',
    })
    at(deadline)
    expect(expiryPassed(uploadOptions)).toBe(true)
  })

  it('deletes the bytes from the storage a file was saved in, not the active one', async () => {
    const storages = await import('@/lib/storage')
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({ expiresAt: deadline.toISOString() })
    await prisma.file.update({
      where: { id: row.id },
      data: { storageTarget: { provider: 'local' } },
    })
    await storage.uploadFile(Buffer.from('expiring'), row.path, 'text/plain')
    await job(row.id, deadline, 'DELETE')
    at(deadline.getTime() + 1000)
    const bucket = { deleteFile: vi.fn() }
    const active = vi
      .spyOn(storages, 'getStorageProvider')
      .mockResolvedValue(bucket as never)
    await expiry.processDueExpirations()
    active.mockRestore()
    expect(await prisma.file.count()).toBe(0)
    expect(bucket.deleteFile).not.toHaveBeenCalled()
    await expect(stat(join(process.cwd(), row.path))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('deletes an expired file whose bucket the settings no longer reach, and queues its bytes', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({ expiresAt: deadline.toISOString() })
    const target = {
      provider: 's3',
      bucket: 'original',
      region: 'us-west-2',
      endpoint: '',
      forcePathStyle: false,
    }
    await prisma.file.update({
      where: { id: row.id },
      data: { storageTarget: target },
    })
    await prisma.user.update({ where: { id: owner }, data: { storageUsed: 1 } })
    const { id } = await job(row.id, deadline, 'DELETE')
    at(deadline.getTime() + 1000)
    await expiry.processDueExpirations()
    // As when its owner deletes it: gone from the library and the quota, and
    // the bytes are deleted once the settings reach that bucket again.
    expect(await prisma.file.count()).toBe(0)
    expect(
      await prisma.user.findUniqueOrThrow({ where: { id: owner } })
    ).toMatchObject({ storageUsed: 0 })
    expect(await prisma.storageDeletion.findMany()).toMatchObject([
      { ownerId: owner, path: row.path, provider: 's3', target },
    ])
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id } })
    ).toMatchObject({ status: 'COMPLETED', retryCount: 0 })
  })

  it('lists the earliest pending expiry of every file on a page in one read', async () => {
    const soon = new Date('2031-01-01T10:00:00.000Z')
    const later = new Date('2031-02-01T10:00:00.000Z')
    const twice = await file()
    const once = await file()
    const legacy = await file()
    const claimed = await file()
    const untimed = await file()
    const none = await file()
    const finished = await file()
    const unlisted = await file()
    // Two pending jobs: the earlier one counts, whichever was written first.
    await job(twice.id, later, 'DELETE')
    await job(twice.id, soon, 'SET_PRIVATE')
    await job(once.id, later, 'DELETE')
    await job(legacy.id, soon, 'DELETE', {
      type: 'file.expired',
      status: 'PENDING',
    })
    await job(claimed.id, later, 'SET_PRIVATE', { status: 'PROCESSING' })
    await job(untimed.id, soon, 'DELETE', { scheduledAt: null })
    // Jobs that are over, of a file that isn't asked for, or of another kind.
    await job(finished.id, soon, 'DELETE', { status: 'COMPLETED' })
    await job(finished.id, soon, 'DELETE', { status: 'FAILED' })
    await job(unlisted.id, soon, 'DELETE')
    await job(none.id, soon, 'DELETE', { type: 'webhook.delivery' })
    // Jobs whose payload doesn't name a file with a string are ignored, even
    // one whose number reads like the ID of a file on the page.
    const numbered = await prisma.file.create({
      data: {
        id: '42',
        name: 'numbered.txt',
        path: `${prefix}/numbered.txt`,
        urlPath: `/${owner}/numbered.txt`,
        userId: owner,
        mimeType: 'text/plain',
        size: 1,
      },
    })
    for (const payload of [
      { fileId: 42, action: 'DELETE' },
      { fileId: [once.id], action: 'DELETE' },
      { fileId: { id: none.id }, action: 'DELETE' },
      { fileId: null },
      { action: 'DELETE' },
      [none.id],
      none.id,
    ])
      await prisma.event.create({
        data: {
          type: 'file.schedule-expiration',
          status: 'SCHEDULED',
          // Earlier than every real job, so it would win if it counted.
          scheduledAt: new Date('2030-01-01T00:00:00.000Z'),
          payload,
        },
      })

    expect(
      await expiry.getFilesExpirationInfo([
        none.id,
        twice.id,
        numbered.id,
        once.id,
        legacy.id,
        finished.id,
        claimed.id,
        untimed.id,
        'no-such-file',
      ])
    ).toEqual(
      new Map<string, unknown>([
        [twice.id, { expiresAt: soon, action: 'SET_PRIVATE' }],
        [once.id, { expiresAt: later, action: 'DELETE' }],
        [legacy.id, { expiresAt: soon, action: 'DELETE' }],
        [claimed.id, { expiresAt: later, action: 'SET_PRIVATE' }],
        // A pending job without a time.
        [untimed.id, null],
      ])
    )
    expect(await expiry.getFilesExpirationInfo([none.id, numbered.id])).toEqual(
      new Map()
    )
    expect(await expiry.getFilesExpirationInfo([])).toEqual(new Map())
    // A job with a time counts before one without.
    await job(untimed.id, later, 'SET_PRIVATE')
    expect(await expiry.getFilesExpirationInfo([untimed.id])).toEqual(
      new Map([[untimed.id, { expiresAt: later, action: 'SET_PRIVATE' }]])
    )
  })

  it('reclaims a job a stopped process left claimed after 5 minutes', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({
      expiresAt: deadline.toISOString(),
      expiryAction: 'SET_PRIVATE',
    })
    const claimedAt = new Date(deadline.getTime() + 1000)
    const { id } = await job(row.id, deadline, 'SET_PRIVATE', {
      status: 'PROCESSING',
      updatedAt: claimedAt,
    })
    at(claimedAt.getTime() + 5 * minute - 1000)
    await expiry.processDueExpirations()
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id } })
    ).toMatchObject({ status: 'PROCESSING' })
    at(claimedAt.getTime() + 5 * minute)
    await expiry.processDueExpirations()
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id } })
    ).toMatchObject({ status: 'COMPLETED' })
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: row.id } }))
        .visibility
    ).toBe('PRIVATE')
  })

  it('answers 404 for a file that is gone by the time its owner’s row is locked', async () => {
    const row = await file()
    await prisma.file.delete({ where: { id: row.id } })
    const actor = { id: owner, permissions: ['files.delete'] }
    const expiresAt = new Date(Date.now() + 60 * minute).toISOString()
    await expect(
      expiry.scheduleFileExpiration(actor, row.id, { expiresAt })
    ).rejects.toMatchObject({ status: 404, message: 'File not found' })
    await expect(
      expiry.cancelFileExpiration(owner, row.id)
    ).rejects.toMatchObject({ status: 404, message: 'File not found' })
    expect(await prisma.event.count()).toBe(0)
  })

  it('leaves a file alone when its owner cancels while a poller holds the job', async () => {
    const deadline = new Date(Date.now() + 60 * minute)
    const row = await file({ expiryAction: 'DELETE' })
    await expiry.scheduleFileExpiration(
      { id: owner, permissions: ['files.delete'] },
      row.id,
      { expiresAt: deadline.toISOString() }
    )
    expect((await expiry.getFilesExpirationInfo([row.id])).get(row.id)).toEqual(
      { expiresAt: deadline, action: 'DELETE' }
    )
    const claimed = await prisma.event.update({
      where: { id: (await prisma.event.findFirstOrThrow()).id },
      data: { status: 'PROCESSING' },
    })
    expect(await expiry.cancelFileExpiration(owner, row.id)).toBe(true)
    await expiry.applyFileExpiration(claimed)
    expect(
      await prisma.file.findUnique({ where: { id: row.id } })
    ).not.toBeNull()
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: row.id } }))
        .uploadOptions
    ).toEqual({ expiryAction: 'DELETE', expiresAt: null })
    expect(await expiry.getFilesExpirationInfo([row.id])).toEqual(new Map())
    expect(await audits('file.expiration.applied')).toBe(0)
  })

  it('does not undo a later visibility change when a job is delivered again', async () => {
    const deadline = new Date('2030-01-01T10:00:00.000Z')
    const row = await file({
      expiresAt: deadline.toISOString(),
      expiryAction: 'SET_PRIVATE',
    })
    const { id } = await job(row.id, deadline, 'SET_PRIVATE')
    at(deadline.getTime() + 1000)
    await expiry.processDueExpirations()
    await prisma.file.update({
      where: { id: row.id },
      data: { visibility: 'PUBLIC' },
    })
    // An older version overwrote the status of a job it had read earlier.
    const redelivered = await prisma.event.update({
      where: { id },
      data: { status: 'PROCESSING' },
    })
    await expiry.applyFileExpiration(redelivered)
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: row.id } }))
        .visibility
    ).toBe('PUBLIC')
    expect(await audits('file.expiration.applied')).toBe(1)
  })

  it('deletes finished jobs 30 days after they finish and keeps everything else', async () => {
    const now = new Date('2030-03-01T00:00:00.000Z')
    const old = new Date(now.getTime() - 30 * 24 * 60 * minute - 1000)
    const recent = new Date(now.getTime() - 29 * 24 * 60 * minute)
    const row = await file()
    const kept = [
      await job(row.id, old, 'DELETE', {
        status: 'COMPLETED',
        updatedAt: recent,
      }),
      await job(row.id, old, 'DELETE', { status: 'SCHEDULED', updatedAt: old }),
      await job(row.id, old, 'DELETE', {
        type: 'some.other-event',
        status: 'COMPLETED',
        updatedAt: old,
      }),
    ]
    for (const status of ['COMPLETED', 'FAILED'] as const)
      await job(row.id, old, 'DELETE', { status, updatedAt: old })
    at(now)
    expect(await expiry.pruneFinishedExpirations()).toBe(false)
    expect(
      (await prisma.event.findMany()).map((event) => event.id).sort()
    ).toEqual(kept.map((event) => event.id).sort())
  })
})
