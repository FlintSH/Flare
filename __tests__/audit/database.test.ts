import { type Prisma, PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { auditSettled } from '@/lib/audit'
import { auditContext } from '@/lib/audit/context'
import { withPrismaAudit } from '@/lib/audit/prisma'
import { pruneAuditEvents } from '@/lib/audit/retention'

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

const databaseUrl = process.env.FLARE_AUDIT_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

suite.sequential('audit against disposable PostgreSQL', () => {
  let base: PrismaClient
  let prisma: PrismaClient
  beforeAll(() => {
    const url = new URL(databaseUrl!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/flare_audit_test' ||
      [...url.searchParams.keys()].some(
        (key) => !['schema', 'connection_limit'].includes(key)
      ) ||
      (url.searchParams.has('schema') &&
        url.searchParams.get('schema') !== 'public')
    )
      throw new Error('Use the disposable local flare_audit_test database')
    base = new PrismaClient({ datasources: { db: { url: url.toString() } } })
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
  afterEach(() => vi.restoreAllMocks())
  afterAll(async () => {
    await base?.$disconnect()
  })

  describe('retention', () => {
    const now = new Date('2026-10-25T12:00:00.000Z')
    const day = 86_400_000
    async function seed(count: number, ageDays: number, action: string) {
      await base.auditEvent.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          action,
          category: 'files',
          outcome: 'success',
          // Distinct timestamps make the oldest-first order observable.
          createdAt: new Date(now.getTime() - ageDays * day - index * 1000),
        })),
      })
    }

    it('deletes only events older than the cutoff, oldest first, in bounded batches', async () => {
      await seed(12, 40, 'old.event')
      await seed(3, 29, 'recent.event')
      const oldest = await base.auditEvent.findMany({
        where: { action: 'old.event' },
        orderBy: { createdAt: 'asc' },
        take: 5,
        select: { id: true },
      })

      // One batch removes exactly the five oldest events.
      expect(
        await pruneAuditEvents(30, {
          client: prisma,
          now,
          batchSize: 5,
          maxBatches: 1,
        })
      ).toMatchObject({ deleted: 5, complete: false })
      expect(
        await base.auditEvent.count({
          where: { id: { in: oldest.map((event) => event.id) } },
        })
      ).toBe(0)

      const result = await pruneAuditEvents(30, {
        client: prisma,
        now,
        batchSize: 5,
      })
      expect(result).toEqual({
        cutoff: new Date(now.getTime() - 30 * day),
        deleted: 7,
        complete: true,
        contended: false,
      })
      expect(
        await base.auditEvent.count({ where: { action: 'old.event' } })
      ).toBe(0)
      expect(
        await base.auditEvent.count({ where: { action: 'recent.event' } })
      ).toBe(3)
      // Deleting audit rows records no change events, only the summaries.
      const events = await base.auditEvent.findMany({
        where: { action: { notIn: ['recent.event'] } },
        orderBy: { createdAt: 'asc' },
      })
      expect(events).toHaveLength(2)
      expect(events[1]).toMatchObject({
        action: 'audit.retention.applied',
        category: 'system',
        outcome: 'success',
        actorId: null,
        actorName: 'System',
        details: {
          retentionDays: 30,
          cutoff: '2026-09-25T12:00:00.000Z',
          count: 7,
          complete: true,
        },
      })
    })

    it('stops at the batch limit and leaves the rest for the next run', async () => {
      await seed(12, 40, 'old.event')
      const first = await pruneAuditEvents(30, {
        client: prisma,
        now,
        batchSize: 5,
        maxBatches: 2,
      })
      expect(first).toMatchObject({ deleted: 10, complete: false })
      expect(
        await base.auditEvent.count({ where: { action: 'old.event' } })
      ).toBe(2)
      const second = await pruneAuditEvents(30, {
        client: prisma,
        now,
        batchSize: 5,
        maxBatches: 2,
      })
      expect(second).toMatchObject({ deleted: 2, complete: true })
      const summaries = await base.auditEvent.findMany({
        where: { action: 'audit.retention.applied' },
        orderBy: { createdAt: 'asc' },
      })
      expect(summaries.map((event) => event.details)).toEqual([
        expect.objectContaining({ count: 10, complete: false }),
        expect.objectContaining({ count: 2, complete: true }),
      ])
    })

    it('records nothing when no event is old enough', async () => {
      await seed(4, 10, 'recent.event')
      expect(
        await pruneAuditEvents(30, { client: prisma, now, batchSize: 5 })
      ).toMatchObject({ deleted: 0, complete: true, contended: false })
      expect(await base.auditEvent.count()).toBe(4)
    })

    it('lets one process delete at a time without losing or repeating rows', async () => {
      await seed(53, 40, 'old.event')
      await seed(2, 1, 'recent.event')
      // A second client has its own connections, like another replica.
      // Unextended, so the suite's audit writer stays on its own client.
      const replica = new PrismaClient({
        datasources: { db: { url: new URL(databaseUrl!).toString() } },
      })
      try {
        const runs = await Promise.all([
          pruneAuditEvents(30, { client: prisma, now, batchSize: 5 }),
          pruneAuditEvents(30, { client: replica, now, batchSize: 5 }),
        ])
        expect(runs.reduce((total, run) => total + run.deleted, 0)).toBe(53)
        // Whichever run lost the lock stopped; the other finished the job.
        expect(runs.some((run) => run.complete)).toBe(true)
        for (const run of runs) expect(run.complete || run.contended).toBe(true)
        expect(
          await base.auditEvent.count({ where: { action: 'old.event' } })
        ).toBe(0)
        expect(
          await base.auditEvent.count({ where: { action: 'recent.event' } })
        ).toBe(2)
        const summaries = await base.auditEvent.findMany({
          where: { action: 'audit.retention.applied' },
        })
        expect(
          summaries.reduce(
            (total, event) =>
              total + Number((event.details as { count: number }).count),
            0
          )
        ).toBe(53)
      } finally {
        await replica.$disconnect()
      }
    })

    it('waits for a batch holding the lock instead of deleting alongside it', async () => {
      await seed(3, 40, 'old.event')
      let release!: () => void
      const held = new Promise<void>((resolve) => (release = resolve))
      let locked!: () => void
      const acquired = new Promise<void>((resolve) => (locked = resolve))
      const holder = base.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(712347214)`
          locked()
          await held
        },
        { timeout: 30_000 }
      )
      await acquired
      const blocked = await pruneAuditEvents(30, {
        client: prisma,
        now,
        batchSize: 5,
      })
      release()
      await holder
      expect(blocked).toMatchObject({
        deleted: 0,
        complete: false,
        contended: true,
      })
      expect(
        await base.auditEvent.count({ where: { action: 'old.event' } })
      ).toBe(3)
      expect(
        await pruneAuditEvents(30, { client: prisma, now, batchSize: 5 })
      ).toMatchObject({ deleted: 3, complete: true })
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
    await prisma.file.deleteMany({ where: { userId: 'audit-actor' } })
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
    await base.file.create({
      data: {
        id: 'cascaded-file',
        name: long,
        userId: 'audit-actor',
        urlPath: 'cascaded-file',
        path: 'fixture/cascaded-file',
        mimeType: 'application/pdf',
        size: 12,
      },
    })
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
        via: 'mcp',
        agent: 'Claude Code',
        tool: 'delete_user',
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
      via: 'mcp',
      details: {
        reason: 'Account deleted',
        ownerId: 'audit-actor',
        tokenId: 'token-1',
        agent: 'Claude Code',
        tool: 'delete_user',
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

  it('finds every change an AI agent made, or one agent’s, apart from what people did', async () => {
    const { auditPage } = await import('@/lib/audit/page')
    const { auditQuerySchema } = await import('@/lib/audit/query')
    const { recordAudit } = await import('@/lib/audit')
    async function rename(name: string) {
      await prisma.user.update({ where: { id: 'audit-actor' }, data: { name } })
    }
    const as = (agent: string | undefined, work: () => Promise<void>) =>
      auditContext.run(
        {
          requestId: `request-${agent ?? 'nameless'}`,
          actorId: 'audit-actor',
          actorName: 'Alex',
          via: 'mcp',
          agent,
          tool: 'update_profile',
        },
        work
      )
    await rename('By hand')
    await as('Claude Code', () => rename('By Claude Code'))
    await as('Codex', () => rename('By Codex'))
    await as(undefined, () =>
      recordAudit({ action: 'mcp.request', category: 'mcp' })
    )

    const found = async (query: Record<string, string>) => {
      const page = await auditPage(auditQuerySchema.parse(query))
      expect(page.total).toBe(page.events.length)
      return page.events
        .map((event) => [event.action, event.via, event.details])
        .reverse()
    }
    const claude = [
      'user.update',
      'mcp',
      expect.objectContaining({ agent: 'Claude Code', tool: 'update_profile' }),
    ]
    expect(await found({ agent: 'Claude Code' })).toEqual([claude])
    // A name is matched whole: another agent's may start the same way.
    expect(await found({ agent: 'Claude' })).toEqual([])
    expect(await found({ via: 'mcp' })).toEqual([
      claude,
      ['user.update', 'mcp', expect.objectContaining({ agent: 'Codex' })],
      ['mcp.request', 'mcp', { tool: 'update_profile' }],
    ])
    const [byHand] = await found({})
    expect(byHand.slice(0, 2)).toEqual(['user.update', null])
    expect(byHand[2]).not.toHaveProperty('agent')
  })

  async function fixtureFile(
    id: string,
    visibility: 'PUBLIC' | 'PRIVATE' = 'PUBLIC'
  ) {
    return base.file.create({
      data: {
        id,
        name: `${id}.pdf`,
        userId: 'audit-actor',
        urlPath: id,
        path: `fixture/${id}`,
        mimeType: 'application/pdf',
        size: 12,
        visibility,
      },
    })
  }

  it('marks what agents did before events said so, and nothing a person did', async () => {
    const migration = await readFile(
      'prisma/migrations/20261223000000_agent_uploads/migration.sql',
      'utf8'
    )
    const schema = `flare_audit_test_agents_${randomUUID().replaceAll('-', '')}`
    await base.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`)
    try {
      await base.$transaction(async (tx) => {
        for (const statement of [
          `SET LOCAL search_path TO "${schema}"`,
          'CREATE TABLE "AuditEvent" (id TEXT PRIMARY KEY, action TEXT, category TEXT, "requestId" TEXT, "targetId" TEXT, "createdAt" TIMESTAMP(3) DEFAULT now())',
          'CREATE TABLE "File" (id TEXT PRIMARY KEY)',
          'CREATE TABLE "AgentTransfer" (id TEXT PRIMARY KEY)',
          `INSERT INTO "File" VALUES ('sent'), ('dragged'), ('forgotten')`,
          `INSERT INTO "AgentTransfer" VALUES ('made-before')`,
          `INSERT INTO "AuditEvent" (id, action, category, "requestId", "targetId") VALUES
            ('call', 'mcp.upload_file', 'mcp', 'agent-1', 'sent'),
            ('its-file', 'file.create', 'files', 'agent-1', 'sent'),
            ('call-without-request', 'mcp.get_account', 'mcp', NULL, NULL),
            ('in-the-browser', 'mcp.administration.scopesRemoved', 'mcp', 'person-1', NULL),
            ('its-settings', 'settings.update', 'settings', 'person-1', NULL),
            ('a-drop', 'file.create', 'files', 'person-2', 'dragged'),
            ('a-job', 'file.expire', 'files', NULL, 'dragged')`,
          ...migration.split(';').flatMap((part) => part.trim() || []),
        ])
          await tx.$executeRawUnsafe(statement)
        expect(
          await tx.$queryRawUnsafe(
            'SELECT id, via FROM "AuditEvent" WHERE via IS NOT NULL ORDER BY id'
          )
        ).toEqual([
          { id: 'call', via: 'mcp' },
          { id: 'call-without-request', via: 'mcp' },
          { id: 'its-file', via: 'mcp' },
        ])
        expect(
          await tx.$queryRawUnsafe(
            'SELECT id FROM "File" WHERE "uploadedByAgent"'
          )
        ).toEqual([{ id: 'sent' }])
        // An upload URL that is out there takes the one file it was made for.
        expect(
          await tx.$queryRawUnsafe('SELECT "filesLeft" FROM "AgentTransfer"')
        ).toEqual([{ filesLeft: 1 }])
      })
    } finally {
      await base.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`)
    }
  })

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

  it('returns the exact caller projection for nested select, include, omit, and default scalar results', async () => {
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
    const omitted = await prisma.user.update({
      where: { id: 'audit-actor' },
      data: { name: 'Alex omitted' },
      omit: { name: true },
    })
    expect(omitted).toEqual(
      await base.user.findUniqueOrThrow({
        where: { id: 'audit-actor' },
        omit: { name: true },
      })
    )
    expect(omitted).not.toHaveProperty('roles')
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
    expect(events).toHaveLength(4)
    for (const event of events)
      expect(event.details).toMatchObject({ after: { roleIds: [role.id] } })
    expect(
      events.find((event) => event.targetName === 'Alex omitted')?.details
    ).toMatchObject({ after: { name: 'Alex omitted' } })
    const filtered = await prisma.user.update({
      where: { id: 'audit-actor' },
      data: { name: 'Alex filtered' },
      select: {
        roles: { where: { name: 'Missing' }, take: 1, select: { name: true } },
      },
    })
    expect(filtered).toEqual({ roles: [] })
    const filteredEvent = await base.auditEvent.findFirstOrThrow({
      where: { targetName: 'Alex filtered' },
    })
    expect(
      (filteredEvent.details as { after: object }).after
    ).not.toHaveProperty('roleIds')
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

  it('locks and rechecks bulk deletions so concurrent predicate changes cannot blame the wrong filename', async () => {
    await fixtureFile('no-longer-matches')
    await fixtureFile('deleted')
    const findMany = base.file.findMany.bind(base.file)
    vi.spyOn(base.file, 'findMany').mockImplementationOnce((async (
      args?: Prisma.FileFindManyArgs
    ) => {
      const candidates = await findMany(args)
      await base.file.update({
        where: { id: 'no-longer-matches' },
        data: { visibility: 'PRIVATE' },
      })
      await base.file.update({
        where: { id: 'deleted' },
        data: { name: 'final-name.pdf' },
      })
      await fixtureFile('new-arrival')
      return candidates
    }) as unknown as typeof base.file.findMany)
    expect(
      await prisma.file.deleteMany({ where: { visibility: 'PUBLIC' } })
    ).toEqual({ count: 1 })
    expect(
      await base.file.findMany({ orderBy: { id: 'asc' }, select: { id: true } })
    ).toEqual([{ id: 'new-arrival' }, { id: 'no-longer-matches' }])
    const events = await base.auditEvent.findMany({
      where: { action: 'file.deleteMany' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      targetId: 'deleted',
      targetName: 'final-name.pdf',
      details: {
        count: 1,
        before: { name: 'final-name.pdf', visibility: 'PUBLIC' },
      },
    })
    expect(events[0].details).not.toHaveProperty('beforeObserved')
  })

  it('deletes selected parent and child folders in one statement across lock chunks', async () => {
    await base.vaultFolder.createMany({
      data: Array.from({ length: 501 }, (_, index) => ({
        id: `folder-${String(index).padStart(4, '0')}`,
        name: `Folder ${index}`,
        normalizedName: `folder-${index}`,
        userId: 'audit-actor',
        parentId: index === 500 ? 'folder-0000' : null,
      })),
    })
    expect(
      await prisma.vaultFolder.deleteMany({ where: { userId: 'audit-actor' } })
    ).toEqual({ count: 501 })
    expect(await base.vaultFolder.count()).toBe(0)
    expect(
      await base.auditEvent.count({ where: { action: 'folder.deleteMany' } })
    ).toBe(501)
    expect(
      await base.auditEvent.findFirstOrThrow({
        where: { action: 'folder.deleteMany', targetId: 'folder-0500' },
      })
    ).toMatchObject({
      targetName: 'Folder 500',
      details: { before: { parentId: 'folder-0000' } },
    })
  })

  it('performs the original bulk deletion with aggregate evidence if its optional snapshot lookup fails', async () => {
    await fixtureFile('lookup-failed-first')
    await fixtureFile('lookup-failed-second')
    vi.spyOn(base.file, 'findMany').mockRejectedValueOnce(
      new Error('snapshot unavailable')
    )
    expect(
      await prisma.file.deleteMany({ where: { visibility: 'PUBLIC' } })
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

  it('honors a global deletion limit, reuses the callback connection, and handles compound tag identities', async () => {
    const first = await fixtureFile('delete-limited-first')
    const second = await fixtureFile('delete-limited-second')
    const tag = await base.vaultTag.create({
      data: {
        name: 'Receipts',
        normalizedName: 'receipts',
        userId: 'audit-actor',
      },
    })
    await base.vaultFileTag.createMany({
      data: [first, second].map((file) => ({ fileId: file.id, tagId: tag.id })),
    })
    await prisma.$transaction(async (tx) => {
      expect(
        await tx.vaultFileTag.deleteMany({ where: { tagId: tag.id }, limit: 1 })
      ).toEqual({ count: 1 })
      expect(await tx.auditEvent.count()).toBe(0)
    })
    expect(await base.vaultFileTag.count()).toBe(1)
    const events = await base.auditEvent.findMany({
      where: { action: 'file_tag.deleteMany' },
    })
    expect(events).toHaveLength(1)
    expect(events[0].targetName).toMatch(/^delete-limited-(first|second)\.pdf$/)
    expect(events[0].details).toMatchObject({
      count: 1,
      before: { tagId: tag.id },
      tagName: 'Receipts',
    })
    for (const limit of [-1, Number.NaN]) {
      await expect(prisma.file.deleteMany({ limit })).rejects.toThrow()
    }
    await expect(
      prisma.file.deleteMany({
        unknown: true,
      } as unknown as Prisma.FileDeleteManyArgs)
    ).rejects.toThrow()
    expect(await prisma.file.deleteMany({ limit: 0.5 })).toEqual({ count: 0 })
    expect(await base.file.count()).toBe(2)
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

  it('keeps count-only bulk writes inside array transactions and drops their rolled-back successes', async () => {
    await fixtureFile('array-transaction')
    await expect(
      prisma.$transaction([
        prisma.file.updateMany({
          where: { id: 'array-transaction' },
          data: { visibility: 'PRIVATE' },
        }),
        prisma.file.update({
          where: { id: 'missing' },
          data: { name: 'missing.pdf' },
        }),
      ])
    ).rejects.toThrow()
    expect(
      (
        await base.file.findUniqueOrThrow({
          where: { id: 'array-transaction' },
        })
      ).visibility
    ).toBe('PUBLIC')
    expect(await base.auditEvent.count({ where: { outcome: 'success' } })).toBe(
      0
    )
    await prisma.$transaction([
      prisma.file.updateMany({
        where: { id: 'array-transaction' },
        data: { visibility: 'PRIVATE' },
      }),
    ])
    const events = await base.auditEvent.findMany({
      where: { action: 'file.updateMany', outcome: 'success' },
    })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      targetId: 'array-transaction',
      details: { count: 1, before: {}, after: {} },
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
    const file = await base.file.create({
      data: {
        name: 'receipt.pdf',
        userId: 'audit-actor',
        urlPath: 'receipt',
        path: 'fixture/receipt',
        mimeType: 'application/pdf',
        size: 12,
      },
    })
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
    const first = await base.file.create({
      data: {
        name: 'first.pdf',
        userId: 'audit-actor',
        urlPath: 'first',
        path: 'fixture/first',
        mimeType: 'application/pdf',
        size: 12,
      },
    })
    const second = await base.file.create({
      data: {
        name: 'second.pdf',
        userId: 'audit-actor',
        urlPath: 'second',
        path: 'fixture/second',
        mimeType: 'application/pdf',
        size: 12,
      },
    })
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

  it.each(['mail', 'webhook'] as const)(
    'records deliberate %s cancellation as success while retaining the cancelled status',
    async (kind) => {
      let id: string
      if (kind === 'mail') {
        const item = await base.mailOutbox.create({
          data: {
            purpose: 'verify',
            recipient: 'fixture@example.test',
            payload: 'private-message',
            status: 'pending',
          },
        })
        id = item.id
        await prisma.mailOutbox.update({
          where: { id },
          data: {
            status: 'cancelled',
            lastError: 'Email delivery was disabled.',
          },
        })
      } else {
        const webhook = await base.webhook.create({
          data: {
            userId: 'audit-actor',
            name: 'Fixture webhook',
            url: 'https://example.test',
            secret: 'fixture-secret',
          },
        })
        const item = await base.webhookDelivery.create({
          data: {
            webhookId: webhook.id,
            eventId: 'fixture-event',
            payload: {},
          },
        })
        id = item.id
        await prisma.webhookDelivery.update({
          where: { id },
          data: {
            status: 'cancelled',
            lastError: 'Webhook disabled by administrator.',
          },
        })
      }
      const audit = await base.auditEvent.findFirstOrThrow({
        where: { targetId: id },
      })
      expect(audit).toMatchObject({
        outcome: 'success',
        details: {
          before: { status: 'pending' },
          after: { status: 'cancelled' },
        },
      })
      expect(JSON.stringify(audit)).not.toMatch(
        /private-message|fixture-secret|fixture@example/
      )
    }
  )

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
