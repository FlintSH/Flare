import { type Prisma, PrismaClient } from '@prisma/client'
import { Readable } from 'node:stream'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { auditSettled } from '@/lib/audit'
import { auditContext } from '@/lib/audit/context'
import { auditPage } from '@/lib/audit/page'
import { type AuditedClient, withPrismaAudit } from '@/lib/audit/prisma'
import { auditQuerySchema } from '@/lib/audit/query'
import { pruneAuditEvents } from '@/lib/audit/retention'

import { testDatabaseUrl } from '../helpers/database'

// Request-level cases run real routes against this suite's audited client.
const routes = vi.hoisted(() => ({ prisma: undefined as unknown }))
vi.mock('@/lib/database/prisma', () => ({
  get prisma() {
    return routes.prisma
  },
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileSize: async () => 4,
    getFileStream: async (
      _path: string,
      range?: { start?: number; end?: number }
    ) =>
      Readable.from([
        Buffer.from('test').subarray(range?.start ?? 0, (range?.end ?? 3) + 1),
      ]),
  }),
}))

const databaseUrl = testDatabaseUrl('audit')
const suite = databaseUrl ? describe : describe.skip

suite.sequential('audit against disposable PostgreSQL', () => {
  let base: PrismaClient
  let prisma: AuditedClient
  beforeAll(() => {
    base = new PrismaClient({ datasources: { db: { url: databaseUrl! } } })
    prisma = withPrismaAudit(base)
    routes.prisma = prisma
  })
  beforeEach(async () => {
    await base.user.deleteMany()
    await base.role.deleteMany()
    await base.config.deleteMany()
    await base.auditEvent.deleteMany()
    await base.user.create({
      data: {
        id: 'audit-actor',
        name: 'Alex',
        urlId: 'audit-actor',
        uploadToken: 'fixture-secret',
      },
    })
  })
  afterAll(async () => {
    await base?.$disconnect()
  })

  describe('retention', () => {
    const day = 86_400_000
    async function seed(count: number, ageDays: number, action: string) {
      await base.auditEvent.createMany({
        data: Array.from({ length: count }, () => ({
          action,
          category: 'files',
          outcome: 'success',
          createdAt: new Date(Date.now() - ageDays * day),
        })),
      })
    }
    const summaries = () =>
      base.auditEvent.findMany({
        where: { action: 'audit.retention.applied' },
      })

    it('deletes every event older than the cutoff, more than one batch of them, and says so', async () => {
      await seed(5_003, 40, 'old.event')
      await seed(3, 29, 'recent.event')
      const { cutoff, deleted } = await pruneAuditEvents(30)
      expect(deleted).toBe(5_003)
      expect(Math.abs(Date.now() - 30 * day - cutoff.getTime())).toBeLessThan(
        60_000
      )
      // Deleting audit rows records no change events, only the summary.
      expect(await base.auditEvent.count()).toBe(4)
      expect(
        await base.auditEvent.count({ where: { action: 'recent.event' } })
      ).toBe(3)
      expect(await summaries()).toEqual([
        expect.objectContaining({
          category: 'system',
          outcome: 'success',
          actorId: null,
          actorName: 'System',
          details: {
            retentionDays: 30,
            cutoff: cutoff.toISOString(),
            count: 5_003,
            complete: true,
          },
        }),
      ])
    })

    it('records nothing when no event is old enough', async () => {
      await seed(4, 10, 'recent.event')
      expect(await pruneAuditEvents(30)).toMatchObject({ deleted: 0 })
      expect(await base.auditEvent.count()).toBe(4)
    })

    it('counts every row once when two processes prune at the same time', async () => {
      await seed(12_000, 40, 'old.event')
      const runs = await Promise.all([
        pruneAuditEvents(30),
        pruneAuditEvents(30),
      ])
      expect(runs.reduce((total, run) => total + run.deleted, 0)).toBe(12_000)
      expect(
        await base.auditEvent.count({ where: { action: 'old.event' } })
      ).toBe(0)
      expect(
        (await summaries()).reduce(
          (total, event) =>
            total + Number((event.details as { count: number }).count),
          0
        )
      ).toBe(12_000)
    })
  })

  it('uses the transaction connection, captures uncommitted role assignments, and persists only after commit', async () => {
    await auditContext.run(
      { actorId: 'audit-actor', actorName: 'Alex', requestId: 'request-roles' },
      () =>
        prisma.$transaction(async (tx) => {
          const role = await tx.role.create({
            data: {
              id: 'role-audit',
              name: 'Reviewer',
              permissions: ['audit.read'],
            },
          })
          await tx.user.update({
            where: { id: 'audit-actor' },
            data: { roles: { set: [{ id: role.id }] } },
            select: { id: true },
          })
          expect(await tx.auditEvent.count()).toBe(0)
        })
    )
    const event = await base.auditEvent.findFirstOrThrow({
      where: { action: 'user.update' },
    })
    expect(event).toMatchObject({
      actorId: 'audit-actor',
      actorName: 'Alex',
      targetName: 'Alex',
      requestId: 'request-roles',
    })
    expect(event.details).toMatchObject({
      before: { roleIds: [] },
      after: { roleIds: ['role-audit'] },
      changedFields: ['roles'],
    })
  })

  it('records what a transaction changed in one write with its request', async () => {
    const { auditRequest } = await import('@/lib/audit')
    const batches = vi.spyOn(base.auditEvent, 'createMany')
    await auditRequest(
      new Request('http://localhost/api/files', { method: 'POST' }),
      { route: '/api/files', joinChanges: true },
      async () => {
        await prisma.$transaction((tx) =>
          tx.role.create({ data: { name: 'Reviewer', permissions: [] } })
        )
        expect(await base.auditEvent.count()).toBe(0)
        return new Response()
      }
    )
    expect(batches).toHaveBeenCalledOnce()
    batches.mockRestore()
    const events = await base.auditEvent.findMany({ orderBy: { id: 'asc' } })
    expect(events.map(({ action }) => action)).toEqual([
      'role.create',
      'http.post',
    ])
    expect(new Set(events.map(({ requestId }) => requestId)).size).toBe(1)
  })

  it('drops successful mutations that rolled back and retains explicit mutation failures', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.role.create({ data: { name: 'Rolled back', permissions: [] } })
        throw new Error('abort')
      })
    ).rejects.toThrow('abort')
    expect(await base.auditEvent.count()).toBe(0)
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: 'missing' },
          data: { name: 'Missing' },
        })
      })
    ).rejects.toThrow()
    expect(
      await base.auditEvent.count({
        where: { outcome: 'failure', action: 'user.update' },
      })
    ).toBe(1)
  })

  it('retains every bulk filename and exact before/after visibility including batches larger than 1000', async () => {
    await base.file.createMany({
      data: Array.from({ length: 1005 }, (_, index) => ({
        id: `file-${index}`,
        name: `invoice-${index}.pdf`,
        userId: 'audit-actor',
        urlPath: `file-${index}`,
        path: `fixture/file-${index}`,
        mimeType: 'application/pdf',
        size: 12,
      })),
    })
    const auditBatches = vi.spyOn(base.auditEvent, 'createMany')
    const auditSingles = vi.spyOn(base.auditEvent, 'create')
    await prisma.$transaction(
      async (tx) => {
        await tx.file.updateMany({
          where: { userId: 'audit-actor', visibility: 'PUBLIC' },
          data: { visibility: 'PRIVATE' },
        })
      },
      { timeout: 30000 }
    )
    expect(
      auditBatches.mock.calls.map(([args]) => (args!.data as unknown[]).length)
    ).toEqual([500, 500, 5])
    expect(auditSingles).not.toHaveBeenCalled()
    auditBatches.mockClear()
    expect(
      await base.auditEvent.count({ where: { action: 'file.updateMany' } })
    ).toBe(1005)
    const updated = await base.auditEvent.findFirstOrThrow({
      where: { action: 'file.updateMany', targetId: 'file-1004' },
    })
    expect(updated).toMatchObject({
      targetName: 'invoice-1004.pdf',
      details: {
        before: { visibility: 'PUBLIC' },
        after: { visibility: 'PRIVATE' },
      },
    })
    await prisma.file.deleteMany({
      where: {
        id: { in: Array.from({ length: 1005 }, (_, i) => `file-${i}`) },
      },
    })
    expect(
      auditBatches.mock.calls.map(([args]) => (args!.data as unknown[]).length)
    ).toEqual([500, 500, 5])
    expect(auditSingles).not.toHaveBeenCalled()
    expect(
      await base.auditEvent.count({ where: { action: 'file.deleteMany' } })
    ).toBe(1005)
    expect(
      await base.auditEvent.findFirstOrThrow({
        where: { action: 'file.deleteMany', targetId: 'file-1004' },
      })
    ).toMatchObject({ targetName: 'invoice-1004.pdf' })
  })

  it('records rows a cascade will delete in the caller’s transaction, with the request’s context', async () => {
    const { recordCascadedDeletes } = await import('@/lib/audit')
    const long = `${'x'.repeat(520)}.pdf`
    await fixtureFile('cascaded-file', 'PUBLIC', long)
    await base.invite.create({
      data: {
        id: 'cascaded-invite',
        creatorId: 'audit-actor',
        tokenHash: 'cascaded-invite-digest',
        token: 'encrypted-fixture',
        uses: 2,
      },
    })
    const deletion = {
      actorId: 'operator',
      actorName: 'Olive',
      reason: 'Account deleted',
    }
    async function write(tx: Prisma.TransactionClient) {
      await recordCascadedDeletes(tx, 'File', {
        ...deletion,
        where: { userId: 'audit-actor' },
        name: 'name',
        copy: { ownerId: 'userId' },
      })
      await recordCascadedDeletes(tx, 'Invite', {
        ...deletion,
        where: { creatorId: 'audit-actor' },
        name: 'note',
        copy: { creatorId: 'creatorId', uses: 'uses' },
      })
    }
    // A rolled-back deletion leaves no events behind.
    await expect(
      prisma.$transaction(async (tx) => {
        await write(tx)
        throw new Error('deletion refused')
      })
    ).rejects.toThrow('deletion refused')
    expect(await base.auditEvent.count()).toBe(0)
    await auditContext.run(
      {
        requestId: 'request-1',
        method: 'DELETE',
        route: '/api/users/[id]',
        tokenId: 'token-1',
      },
      () => prisma.$transaction(write)
    )
    expect(
      await base.auditEvent.findFirstOrThrow({
        where: { targetId: 'cascaded-file' },
      })
    ).toMatchObject({
      action: 'file.delete',
      category: 'files',
      outcome: 'success',
      actorId: 'operator',
      actorName: 'Olive',
      targetType: 'file',
      targetName: long.slice(0, 500),
      requestId: 'request-1',
      method: 'DELETE',
      route: '/api/users/[id]',
      status: null,
      details: {
        reason: 'Account deleted',
        ownerId: 'audit-actor',
        tokenId: 'token-1',
      },
    })
    expect(
      await base.auditEvent.findFirstOrThrow({
        where: { targetId: 'cascaded-invite' },
      })
    ).toMatchObject({
      action: 'invite.delete',
      category: 'invites',
      targetType: 'invite',
      // An invite without a note names nothing.
      targetName: null,
      details: { creatorId: 'audit-actor', uses: 2 },
    })
    // Only the model's audited fields can be copied into an event.
    await expect(
      prisma.$transaction((tx) =>
        recordCascadedDeletes(tx, 'Invite', {
          ...deletion,
          where: { creatorId: 'audit-actor' },
          name: 'note',
          copy: { token: 'token' },
        })
      )
    ).rejects.toThrow('Invite.token is not an audited field')
  })

  async function fixtureFile(
    id: string,
    visibility: 'PUBLIC' | 'PRIVATE' = 'PUBLIC',
    name = `${id}.pdf`
  ) {
    return base.file.create({
      data: {
        id,
        name,
        userId: 'audit-actor',
        urlPath: id,
        path: `fixture/${id}`,
        mimeType: 'application/pdf',
        size: 12,
        visibility,
      },
    })
  }

  it('uses the actual mutation result when another writer changes visibility immediately afterwards, including partial projections', async () => {
    await fixtureFile('interleaved')
    const raced = prisma.$extends({
      query: {
        file: {
          async update({ args, query }) {
            const result = await query(args)
            await base.file.update({
              where: { id: 'interleaved' },
              data: { visibility: 'PRIVATE' },
            })
            return result
          },
        },
      },
    })
    const result = await raced.file.update({
      where: { id: 'interleaved' },
      data: { name: 'renamed.pdf' },
      select: { id: true },
    })
    expect(result).toEqual({ id: 'interleaved' })
    const event = await base.auditEvent.findFirstOrThrow({
      where: { action: 'file.update' },
    })
    expect(event).toMatchObject({
      targetName: 'renamed.pdf',
      details: {
        changedFields: ['name'],
        beforeObserved: true,
        before: { name: 'interleaved.pdf', visibility: 'PUBLIC' },
        after: { name: 'renamed.pdf', visibility: 'PUBLIC' },
      },
    })
    expect(
      (await base.file.findUniqueOrThrow({ where: { id: 'interleaved' } }))
        .visibility
    ).toBe('PRIVATE')
  })

  it('labels preliminary context when another writer changes the row before our update and preserves atomic increments', async () => {
    await fixtureFile('before-race')
    const findUnique = base.file.findUnique.bind(base.file)
    vi.spyOn(base.file, 'findUnique').mockImplementationOnce((async (
      args: Prisma.FileFindUniqueArgs
    ) => {
      const observed = await findUnique(args)
      await base.file.update({
        where: { id: 'before-race' },
        data: { visibility: 'PRIVATE', views: 10 },
      })
      return observed
    }) as unknown as typeof base.file.findUnique)
    await prisma.file.update({
      where: { id: 'before-race' },
      data: { name: 'owner.pdf', views: { increment: 1 } },
      select: { name: true },
    })
    const event = await base.auditEvent.findFirstOrThrow({
      where: { action: 'file.update' },
    })
    expect(event.details).toMatchObject({
      changedFields: ['name', 'views'],
      beforeObserved: true,
      before: { visibility: 'PUBLIC', views: 0 },
      after: { name: 'owner.pdf', visibility: 'PRIVATE', views: 11 },
    })
  })

  it('returns the exact caller projection for nested select, include, and default scalar results', async () => {
    const role = await base.role.create({
      data: { name: 'Reviewer', permissions: [] },
    })
    const selected = await prisma.user.update({
      where: { id: 'audit-actor' },
      data: { roles: { set: [{ id: role.id }] } },
      select: { roles: { select: { name: true } } },
    })
    expect(selected).toEqual({ roles: [{ name: 'Reviewer' }] })
    const included = await prisma.user.update({
      where: { id: 'audit-actor' },
      data: { name: 'Alex included' },
      include: { roles: { select: { name: true } } },
    })
    expect(included).toEqual(
      await base.user.findUniqueOrThrow({
        where: { id: 'audit-actor' },
        include: { roles: { select: { name: true } } },
      })
    )
    const scalars = await prisma.user.update({
      where: { id: 'audit-actor' },
      data: { name: 'Alex final' },
    })
    expect(scalars).toEqual(
      await base.user.findUniqueOrThrow({ where: { id: 'audit-actor' } })
    )
    expect(scalars).not.toHaveProperty('roles')
    const events = await base.auditEvent.findMany({
      where: { action: 'user.update' },
    })
    expect(events).toHaveLength(3)
    for (const event of events)
      expect(event.details).toMatchObject({ after: { roleIds: [role.id] } })
  })

  it('identifies the rows a bulk mutation actually changed when its membership races, without observing a later writer', async () => {
    await fixtureFile('left')
    await fixtureFile('joined', 'PRIVATE')
    const findMany = base.file.findMany.bind(base.file)
    vi.spyOn(base.file, 'findMany').mockImplementationOnce((async (
      args?: Prisma.FileFindManyArgs
    ) => {
      const observed = await findMany(args)
      await base.file.update({
        where: { id: 'left' },
        data: { visibility: 'PRIVATE' },
      })
      await base.file.update({
        where: { id: 'joined' },
        data: { visibility: 'PUBLIC', size: 10 },
      })
      return observed
    }) as unknown as typeof base.file.findMany)
    const updateReturning = base.file.updateManyAndReturn.bind(base.file)
    vi.spyOn(base.file, 'updateManyAndReturn').mockImplementationOnce((async (
      args: Prisma.FileUpdateManyAndReturnArgs
    ) => {
      const actual = await updateReturning(args)
      await base.file.update({
        where: { id: 'joined' },
        data: { name: 'later.pdf', size: 100 },
      })
      return actual
    }) as unknown as typeof base.file.updateManyAndReturn)
    expect(
      await prisma.file.updateMany({
        where: { visibility: 'PUBLIC' },
        data: { size: { increment: 1 } },
      })
    ).toEqual({ count: 1 })
    const events = await base.auditEvent.findMany({
      where: { action: 'file.updateMany' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      targetId: 'joined',
      targetName: 'joined.pdf',
      details: {
        changedFields: ['size'],
        before: {},
        after: { name: 'joined.pdf', size: 11 },
        count: 1,
      },
    })
  })

  it('runs view, download, and click increments as one statement without a change event', async () => {
    await fixtureFile('counted')
    await base.shortenedUrl.create({
      data: {
        id: 'counted-link',
        shortCode: 'counted',
        targetUrl: 'https://example.test/',
        userId: 'audit-actor',
      },
    })
    const fileSnapshot = vi.spyOn(base.file, 'findUnique')
    const bulkSnapshot = vi.spyOn(base.file, 'findMany')
    const linkSnapshot = vi.spyOn(base.shortenedUrl, 'findUnique')
    await prisma.file.update({
      where: { id: 'counted' },
      data: { views: { increment: 1 } },
    })
    await prisma.file.update({
      where: { id: 'counted' },
      data: { downloads: { increment: 1 } },
    })
    await prisma.file.updateMany({
      where: { id: 'counted' },
      data: { views: { increment: 1 }, downloads: { increment: 1 } },
    })
    await prisma.shortenedUrl.update({
      where: { id: 'counted-link' },
      data: { clicks: { increment: 1 } },
    })
    expect(fileSnapshot).not.toHaveBeenCalled()
    expect(bulkSnapshot).not.toHaveBeenCalled()
    expect(linkSnapshot).not.toHaveBeenCalled()
    expect(await base.auditEvent.count()).toBe(0)
    expect(
      await base.file.findUniqueOrThrow({ where: { id: 'counted' } })
    ).toMatchObject({ views: 2, downloads: 2 })
    expect(
      await base.shortenedUrl.findUniqueOrThrow({
        where: { id: 'counted-link' },
      })
    ).toMatchObject({ clicks: 1 })
  })

  it('still records counters changed alongside other fields, and invite uses', async () => {
    await fixtureFile('mixed')
    await prisma.file.update({
      where: { id: 'mixed' },
      data: { visibility: 'PRIVATE', downloads: { increment: 1 } },
    })
    expect(
      (
        await base.auditEvent.findFirstOrThrow({
          where: { action: 'file.update' },
        })
      ).details
    ).toMatchObject({
      changedFields: ['visibility', 'downloads'],
      before: { visibility: 'PUBLIC', downloads: 0 },
      after: { visibility: 'PRIVATE', downloads: 1 },
    })
    await base.invite.create({
      data: {
        id: 'invite-uses',
        creatorId: 'audit-actor',
        tokenHash: 'fixture-invite-digest',
        token: 'fixture-invite-token',
      },
    })
    await prisma.invite.update({
      where: { id: 'invite-uses' },
      data: { uses: { increment: 1 } },
    })
    const invite = await base.auditEvent.findFirstOrThrow({
      where: { action: 'invite.update' },
    })
    expect(invite).toMatchObject({
      targetId: 'invite-uses',
      // An invite is known by its note, and this one has none.
      targetName: null,
      details: {
        changedFields: ['uses'],
        before: { uses: 0 },
        after: { uses: 1 },
      },
    })
    expect(JSON.stringify(invite)).not.toMatch(/fixture-invite/)
  })

  it('records one request event for an anonymous raw view, link click, or legacy download', async () => {
    const { GET: raw } =
      await import('@/app/(raw)/[userUrlId]/[filename]/raw/route')
    const { GET: openLink } =
      await import('@/app/(shorturl)/u/[shortCode]/route')
    const { GET: files } = await import('@/app/api/files/[...path]/route')
    await base.file.create({
      data: {
        id: 'shared',
        name: 'shared.txt',
        userId: 'audit-actor',
        urlPath: '/audit-actor/shared.txt',
        path: 'uploads/audit-actor/shared.txt',
        mimeType: 'text/plain',
        size: 0.001,
      },
    })
    await base.shortenedUrl.create({
      data: {
        id: 'shared-link',
        shortCode: 'shared',
        targetUrl: 'https://example.test/',
        userId: 'audit-actor',
      },
    })
    const eventsFor = async (response: Response) => {
      await response.arrayBuffer()
      // A read that succeeded is recorded after its response.
      await auditSettled()
      const events = await base.auditEvent.findMany({
        select: {
          action: true,
          outcome: true,
          actorName: true,
          targetType: true,
          targetId: true,
          targetName: true,
          route: true,
          status: true,
        },
      })
      await base.auditEvent.deleteMany()
      return events
    }

    const view = await raw(
      new Request('https://flare.test/audit-actor/shared.txt/raw', {
        headers: { range: 'bytes=0-1' },
      }),
      {
        params: Promise.resolve({
          userUrlId: 'audit-actor',
          filename: 'shared.txt',
        }),
      }
    )
    expect(view.status).toBe(206)
    expect(await eventsFor(view)).toEqual([
      {
        action: 'file.read',
        outcome: 'success',
        actorName: 'Anonymous',
        targetType: 'file',
        targetId: 'shared',
        targetName: 'shared.txt',
        route: '/[userUrlId]/[filename]/raw',
        status: 206,
      },
    ])

    const click = await openLink(new Request('https://flare.test/u/shared'), {
      params: Promise.resolve({ shortCode: 'shared' }),
    })
    expect(click.status).toBe(307)
    expect(await eventsFor(click)).toEqual([
      {
        action: 'http.get',
        outcome: 'success',
        actorName: 'Anonymous',
        targetType: 'link',
        targetId: 'shared-link',
        targetName: 'shared',
        route: '/u/[shortCode]',
        status: 307,
      },
    ])

    const download = await files(
      new Request(
        'https://flare.test/api/files/audit-actor/shared.txt?download=true'
      ),
      { params: Promise.resolve({ path: ['audit-actor', 'shared.txt'] }) }
    )
    expect(download.status).toBe(200)
    expect(await eventsFor(download)).toEqual([
      {
        action: 'file.download',
        outcome: 'success',
        actorName: 'Anonymous',
        targetType: 'file',
        targetId: 'shared',
        targetName: 'shared.txt',
        route: '/api/files/[...path]',
        status: 200,
      },
    ])
    expect(
      await base.file.findUniqueOrThrow({ where: { id: 'shared' } })
    ).toMatchObject({ views: 1, downloads: 1 })
    expect(
      await base.shortenedUrl.findUniqueOrThrow({
        where: { id: 'shared-link' },
      })
    ).toMatchObject({ clicks: 1 })
  })

  it('performs the original bulk deletion with aggregate evidence if its optional snapshot lookup fails', async () => {
    await fixtureFile('lookup-failed-first')
    await fixtureFile('lookup-failed-second')
    vi.spyOn(base.file, 'findMany').mockRejectedValueOnce(
      new Error('snapshot unavailable')
    )
    expect(
      await prisma.file.deleteMany({
        where: { id: { in: ['lookup-failed-first', 'lookup-failed-second'] } },
      })
    ).toEqual({ count: 2 })
    expect(await base.file.count()).toBe(0)
    const events = await base.auditEvent.findMany({
      where: { action: 'file.deleteMany' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      targetId: null,
      targetName: null,
      details: { count: 2, before: {} },
    })
  })

  it('names the rows of a bulk deletion only when every listed id is gone', async () => {
    const events = async () => {
      const recorded = await base.auditEvent.findMany({
        where: { action: 'file.deleteMany' },
        select: { targetId: true, details: true },
      })
      await base.auditEvent.deleteMany()
      return recorded
    }
    const onlyCount = (count: number) => [
      {
        targetId: null,
        details: expect.objectContaining({ count, before: {} }),
      },
    ]
    await fixtureFile('one')
    await prisma.file.deleteMany({
      where: { id: 'one', userId: 'audit-actor' },
    })
    expect(await events()).toMatchObject([{ targetId: 'one' }])

    await fixtureFile('two')
    await prisma.file.deleteMany({ where: { id: { in: ['two', 'missing'] } } })
    expect(await events()).toEqual(onlyCount(1))

    // The same number of rows can match a condition before and after a change.
    await fixtureFile('three')
    await prisma.file.deleteMany({ where: { visibility: 'PUBLIC' } })
    expect(await events()).toEqual(onlyCount(1))
  })

  it('records exactly the new rows from standalone bulk creation and preserves RETURNING projections', async () => {
    await fixtureFile('existing')
    const data = ['existing', 'inserted'].map((id) => ({
      id,
      name: `${id}.pdf`,
      userId: 'audit-actor',
      urlPath: id,
      path: `fixture/${id}`,
      mimeType: 'application/pdf',
      size: 12,
    }))
    expect(
      await prisma.file.createMany({ data, skipDuplicates: true })
    ).toEqual({ count: 1 })
    expect(
      await base.auditEvent.findMany({
        where: { action: 'file.createMany' },
        select: { targetId: true, targetName: true },
      })
    ).toEqual([{ targetId: 'inserted', targetName: 'inserted.pdf' }])
    expect(
      await prisma.file.updateManyAndReturn({
        where: { id: 'inserted' },
        data: { name: 'returning.pdf' },
        select: { id: true },
      })
    ).toEqual([{ id: 'inserted' }])
    const event = await base.auditEvent.findFirstOrThrow({
      where: { action: 'file.updateManyAndReturn' },
    })
    expect(event).toMatchObject({
      targetName: 'returning.pdf',
      details: { after: { name: 'returning.pdf' } },
    })
  })

  it('records settings paths and password changes without storing values or secrets', async () => {
    await base.config.create({
      data: {
        key: 'flare_config',
        value: {
          settings: {
            email: { password: 'old-secret' },
            general: { name: 'Original' },
          },
        },
      },
    })
    await prisma.$transaction(async (tx) => {
      await tx.config.update({
        where: { key: 'flare_config' },
        data: {
          value: {
            settings: {
              email: { password: 'new-secret' },
              general: { name: 'Original' },
            },
          },
        },
      })
      await tx.user.update({
        where: { id: 'audit-actor' },
        data: { password: 'password-secret', uploadToken: 'token-secret' },
      })
    })
    const events = await base.auditEvent.findMany()
    expect(JSON.stringify(events)).not.toMatch(
      /old-secret|new-secret|password-secret|token-secret|fixture-secret/
    )
    expect(
      events.find((event) => event.action === 'setting.update')
    ).toMatchObject({
      targetName: 'flare_config',
      details: { settingsKeys: ['settings.email.password'] },
    })
    expect(
      events.find((event) => event.action === 'user.update')?.details
    ).toMatchObject({ changedFields: ['password', 'uploadToken'] })
  })

  it('retains filenames on tag changes and failure outcomes for failed email delivery', async () => {
    const file = await fixtureFile('receipt')
    const tag = await base.vaultTag.create({
      data: {
        name: 'Receipts',
        normalizedName: 'receipts',
        userId: 'audit-actor',
      },
    })
    await prisma.vaultFileTag.create({
      data: { fileId: file.id, tagId: tag.id },
    })
    const mail = await base.mailOutbox.create({
      data: {
        purpose: 'verify',
        recipient: 'private@example.test',
        payload: 'private-link',
        status: 'pending',
      },
    })
    await prisma.mailOutbox.update({
      where: { id: mail.id },
      data: { status: 'failed', lastError: 'secret SMTP details' },
    })
    const events = await base.auditEvent.findMany()
    expect(
      events.find((event) => event.action === 'file_tag.create')
    ).toMatchObject({ targetName: 'receipt.pdf', targetId: file.id })
    expect(
      events.find((event) => event.action === 'mail.update')?.outcome
    ).toBe('failure')
    expect(JSON.stringify(events)).not.toMatch(
      /private@example|private-link|secret SMTP/
    )
  })

  it('records batch tag filenames and tag names without reporting skipped duplicates as new assignments', async () => {
    const first = await fixtureFile('first')
    const second = await fixtureFile('second')
    const tag = await base.vaultTag.create({
      data: {
        name: 'Receipts',
        normalizedName: 'receipts',
        userId: 'audit-actor',
      },
    })
    await base.vaultFileTag.create({
      data: { fileId: first.id, tagId: tag.id },
    })
    await prisma.$transaction(async (tx) => {
      await tx.vaultFileTag.createMany({
        data: [
          { fileId: first.id, tagId: tag.id },
          { fileId: second.id, tagId: tag.id },
        ],
        skipDuplicates: true,
      })
    })
    const events = await base.auditEvent.findMany({
      where: { action: 'file_tag.createMany' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      targetId: second.id,
      targetName: 'second.pdf',
      details: {
        tagName: 'Receipts',
        before: {},
        after: { fileId: second.id, tagId: tag.id, excluded: false },
      },
    })
  })

  it('lists each category and action once to filter by, whatever the filters', async () => {
    await base.auditEvent.createMany({
      data: [
        ['files', 'file.delete'],
        ['tags', 'tag.create'],
        ['files', 'file.create'],
        ['files', 'file.create'],
      ].map(([category, action]) => ({ category, action, outcome: 'success' })),
    })
    expect(
      await auditPage(auditQuerySchema.parse({ category: 'tags' }))
    ).toMatchObject({
      total: 1,
      filters: {
        categories: ['files', 'tags'],
        actions: ['file.create', 'file.delete', 'tag.create'],
      },
    })
  })

  it('returns empty audit and search results when filters contain a null byte', async () => {
    const { findOwnContent } = await import('@/lib/search/service')
    await base.auditEvent.create({
      data: { category: 'files', action: 'file.create', outcome: 'success' },
    })
    for (const key of [
      'q',
      'category',
      'action',
      'actorId',
      'targetId',
      'requestId',
    ]) {
      expect(
        await auditPage(auditQuerySchema.parse({ [key]: 'a\0b' })),
        key
      ).toMatchObject({
        events: [],
        total: 0,
        pages: 1,
        filters: { categories: ['files'], actions: ['file.create'] },
      })
    }
    expect(
      await findOwnContent(
        { id: 'member', permissions: ['files.read', 'links.read'] },
        'a\0b'
      )
    ).toEqual({ files: [], links: [], folders: [] })
    expect(
      await findOwnContent({ id: 'member', permissions: [] }, 'a\0b')
    ).toEqual({ files: null, links: null, folders: null })
  })

  it('skips zero-row worker polling and audit reads/writes do not recursively audit themselves', async () => {
    await prisma.mailOutbox.updateMany({
      where: { id: 'missing' },
      data: { status: 'pending' },
    })
    expect(
      await prisma.file.updateManyAndReturn({
        where: { id: 'missing' },
        data: { name: 'no-op' },
      })
    ).toEqual([])
    await prisma.auditEvent.create({
      data: { action: 'fixture', category: 'system', outcome: 'success' },
    })
    await prisma.auditEvent.findMany()
    expect(await base.auditEvent.count()).toBe(1)
  })

  it('retries the recorded object after a storage outage during individual deletion', async () => {
    const { deleteFile } = await import('@/lib/files/manage')
    const storage = await import('@/lib/storage')
    const targets = await import('@/lib/storage/target-provider')
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    const { claimStorageDeletions, processStorageDeletion } =
      await import('@/lib/storage/deletion')
    const { loggers } = await import('@/lib/logger')
    const provider = new LocalStorageProvider()
    const path = 'uploads/audit-actor/retry.txt'
    const remove = vi
      .spyOn(provider, 'deleteFile')
      .mockRejectedValueOnce(new Error('volume unavailable'))
      .mockResolvedValue(undefined)
    const active = vi
      .spyOn(storage, 'getStorageProvider')
      .mockResolvedValue(provider)
    const recorded = vi
      .spyOn(targets, 'getStorageProviderForTarget')
      .mockResolvedValue(provider)
    const logged = vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    try {
      await base.user.update({
        where: { id: 'audit-actor' },
        data: { storageUsed: 2 },
      })
      await base.file.create({
        data: {
          id: 'retry',
          name: 'retry.txt',
          userId: 'audit-actor',
          urlPath: '/actor/retry',
          path,
          mimeType: 'text/plain',
          size: 2,
          storageTarget: { provider: 'local' },
        },
      })
      await deleteFile({ as: 'owner', userId: 'audit-actor' }, 'retry')
      expect(await base.file.findUnique({ where: { id: 'retry' } })).toBeNull()
      expect(
        await base.user.findUniqueOrThrow({ where: { id: 'audit-actor' } })
      ).toMatchObject({ storageUsed: 0 })
      const queued = await base.storageDeletion.findFirstOrThrow({
        where: { path },
      })
      expect(queued).toMatchObject({
        ownerId: 'audit-actor',
        provider: 'local',
        status: 'pending',
        attempts: 0,
      })
      await base.storageDeletion.update({
        where: { id: queued.id },
        data: { availableAt: new Date(0) },
      })
      const job = (await claimStorageDeletions()).find(
        ({ id }) => id === queued.id
      )
      expect(job).toBeDefined()
      expect(await processStorageDeletion(job!)).toBe(true)
      expect(recorded).toHaveBeenCalledWith({ provider: 'local' })
      expect(remove.mock.calls.map(([key]) => key)).toEqual([path, path])
      expect(await base.storageDeletion.count({ where: { path } })).toBe(0)
    } finally {
      active.mockRestore()
      recorded.mockRestore()
      logged.mockRestore()
    }
  })

  it("moderates a file only through its owner's account and keeps the deletion evidence", async () => {
    const { deleteFile, updateFileSettings } =
      await import('@/lib/files/manage')
    const { loggers } = await import('@/lib/logger')
    const logged = vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    await base.user.create({
      data: {
        id: 'file-owner',
        name: 'Sam',
        urlId: 'file-owner',
        uploadToken: 'owner-fixture-secret',
        storageUsed: 5,
      },
    })
    await base.file.create({
      data: {
        id: 'moderated-file',
        name: 'notes.txt',
        userId: 'file-owner',
        urlPath: 'moderated-file',
        path: 'fixture/moderated-file',
        mimeType: 'text/plain',
        size: 2,
      },
    })
    const moderating = (accountId: string) =>
      ({ as: 'moderator', accountId }) as const

    // Through another account the file is missing: no update is attempted,
    // so no failed mutation is recorded either.
    await expect(
      updateFileSettings(moderating('audit-actor'), 'moderated-file', {
        visibility: 'PRIVATE',
      })
    ).rejects.toMatchObject({ status: 404, message: 'File not found' })
    await expect(
      deleteFile(moderating('audit-actor'), 'moderated-file')
    ).rejects.toMatchObject({ status: 404 })
    expect(await base.auditEvent.count()).toBe(0)

    const changed = await updateFileSettings(
      moderating('file-owner'),
      'moderated-file',
      { visibility: 'PRIVATE', password: 'correct horse battery' }
    )
    expect(changed).toMatchObject({ visibility: 'PRIVATE', hasPassword: true })
    expect(changed).not.toHaveProperty('password')

    // This suite's storage stub cannot delete, so the record goes anyway.
    await deleteFile(moderating('file-owner'), 'moderated-file')
    expect(await base.file.count()).toBe(0)
    expect(
      await base.storageDeletion.findMany({
        where: { ownerId: 'file-owner', path: 'fixture/moderated-file' },
        select: { provider: true, status: true, target: true },
      })
    ).toEqual([{ provider: 'unknown', status: 'pending', target: {} }])
    expect(
      await base.user.findUniqueOrThrow({
        where: { id: 'file-owner' },
        select: { storageUsed: true },
      })
    ).toEqual({ storageUsed: 3 })
    expect(logged).toHaveBeenCalledWith(
      'Error deleting file from storage',
      expect.any(Error),
      { fileId: 'moderated-file', filePath: 'fixture/moderated-file' }
    )
    const events = await base.auditEvent.findMany({
      select: { action: true, outcome: true, targetId: true, details: true },
    })
    expect(events).toHaveLength(3)
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'file.update',
          outcome: 'success',
          targetId: 'moderated-file',
          details: expect.objectContaining({
            changedFields: ['visibility', 'password'],
          }),
        }),
        expect.objectContaining({
          action: 'storage.delete_failed',
          outcome: 'failure',
          targetId: 'moderated-file',
          details: expect.objectContaining({ ownerId: 'file-owner' }),
        }),
        expect.objectContaining({
          action: 'file.delete',
          outcome: 'success',
          targetId: 'moderated-file',
        }),
      ])
    )
  })
})
