import type { Prisma } from '@prisma/client'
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

const databaseUrl = testDatabaseUrl('time_zones')
const suite = databaseUrl ? describe : describe.skip

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const fromNow = (ms: number) => new Date(Date.now() + ms)
/** What a stored time may differ by: the time the test took, not a zone. */
const SLACK = 30_000

// Timestamp columns hold UTC without a zone. Raw SQL reads and writes them in
// the session's zone unless it says otherwise, so one is behind UTC and the
// other ahead of it.
suite.each(['America/New_York', 'Asia/Tokyo'])(
  'times in raw SQL with PostgreSQL in %s',
  (zone) => {
    let prisma: typeof import('@/lib/database/prisma').prisma
    let storage: typeof import('@/lib/storage/deletion')
    let mail: typeof import('@/lib/email/outbox')
    let webhooks: typeof import('@/lib/integrations/webhooks')
    let exports: typeof import('@/lib/users/export-jobs')
    const userId = 'time-zone-owner'

    const expectTime = (actual: Date | null, expected: number) =>
      expect(Math.abs(actual!.getTime() - expected)).toBeLessThan(SLACK)

    const file = (data: Partial<Prisma.FileUncheckedCreateInput> = {}) => {
      const id = randomUUID()
      return prisma.file.create({
        data: {
          id,
          userId,
          name: `${id}.txt`,
          path: `uploads/${userId}/${id}.txt`,
          urlPath: `/${userId}/${id}.txt`,
          mimeType: 'text/plain',
          size: 1,
          storageTarget: { provider: 'local' },
          ...data,
        },
      })
    }

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', databaseUrl!)
      vi.stubEnv('NEXTAUTH_SECRET', 'time-zone-test-secret-of-enough-length')
      prisma = (await import('@/lib/database/prisma')).prisma
      await prisma.$executeRawUnsafe(
        `ALTER DATABASE flare_test_time_zones SET timezone TO '${zone}'`
      )
      await prisma.$disconnect()
      storage = await import('@/lib/storage/deletion')
      mail = await import('@/lib/email/outbox')
      webhooks = await import('@/lib/integrations/webhooks')
      exports = await import('@/lib/users/export-jobs')
    })

    beforeEach(async () => {
      await prisma.user.deleteMany()
      await prisma.storageDeletion.deleteMany()
      await prisma.mailOutbox.deleteMany()
      await prisma.emailRateLimit.deleteMany()
      await prisma.auditEvent.deleteMany()
      await prisma.user.create({
        data: {
          id: userId,
          name: userId,
          urlId: 'zone1',
          uploadToken: randomUUID(),
        },
      })
    })

    afterAll(async () => {
      await prisma?.$executeRawUnsafe(
        'ALTER DATABASE flare_test_time_zones RESET timezone'
      )
      await prisma?.$disconnect()
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    })

    /** A queue's jobs, by what a worker has to do with them. */
    const claimable = [
      { id: 'due', status: 'pending', availableAt: fromNow(-MINUTE) },
      {
        id: 'abandoned',
        status: 'processing',
        attempts: 1,
        leaseUntil: fromNow(-MINUTE),
      },
    ]
    const waiting = [
      { id: 'later', status: 'pending', availableAt: fromNow(90 * MINUTE) },
      {
        id: 'running',
        status: 'processing',
        attempts: 1,
        leaseUntil: fromNow(90 * MINUTE),
      },
    ]
    type Job = { id: string; status: string }

    describe.each([
      {
        queue: 'storage deletions',
        lease: 2 * MINUTE,
        add: (jobs: Job[]) =>
          prisma.storageDeletion.createMany({
            data: jobs.map((job) => ({
              ...job,
              ownerId: userId,
              path: `uploads/${userId}/${job.id}`,
              provider: 'local',
              target: { provider: 'local' },
            })),
          }),
        claim: () => storage.claimStorageDeletions(),
      },
      {
        queue: 'emails',
        lease: 2 * MINUTE,
        add: (jobs: Job[]) =>
          prisma.mailOutbox.createMany({
            data: jobs.map((job) => ({
              ...job,
              purpose: 'verify',
              recipient: 'member@example.test',
              payload: 'x',
              expiresAt: fromNow(90 * MINUTE),
            })),
          }),
        claim: () => mail.claimMail(),
      },
      {
        queue: 'webhook deliveries',
        lease: MINUTE,
        add: async (jobs: Job[]) => {
          const { id } = await prisma.webhook.create({
            data: {
              userId,
              name: 'x',
              url: 'https://example.test/',
              secret: 'x',
            },
          })
          await prisma.webhookDelivery.createMany({
            data: jobs.map((job) => ({
              ...job,
              webhookId: id,
              eventId: job.id,
              payload: {},
            })),
          })
        },
        claim: () => webhooks.claimWebhookDeliveries(),
      },
    ])('$queue', ({ add, claim, lease }) => {
      it('claims the ones that are due', async () => {
        await add(claimable)
        const claimed = await claim()
        expect(claimed.map(({ id }) => id).sort()).toEqual(['abandoned', 'due'])
        for (const job of claimed) {
          expectTime(job.leaseUntil, Date.now() + lease)
          expectTime(job.updatedAt, Date.now())
        }
      })

      it('leaves the ones that wait or run', async () => {
        await add(waiting)
        expect(await claim()).toEqual([])
      })
    })

    it('claims only a due data export', async () => {
      const claim = async (
        data: Omit<Prisma.DataExportUncheckedCreateInput, 'userId'>
      ) => {
        await prisma.dataExport.deleteMany()
        await prisma.dataExport.create({ data: { userId, ...data } })
        return exports.claimExport(null)
      }
      for (const status of ['queued', 'running']) {
        expect(
          await claim({ status, leaseUntil: fromNow(90 * MINUTE) })
        ).toBeNull()
        const job = await claim({ status, leaseUntil: fromNow(-MINUTE) })
        expectTime(job!.leaseUntil, Date.now() + exports.EXPORT_LEASE_MS)
        expectTime(job!.startedAt, Date.now())
        expectTime(job!.updatedAt, Date.now())
      }
    })

    it('deletes the files of an account and of a folder right away', async () => {
      const { deleteAssociatedFiles } =
        await import('@/lib/library/delete-files')
      const { recordCascadedDeletes } = await import('@/lib/audit')
      const folder = await prisma.vaultFolder.create({
        data: { userId, name: 'Folder', normalizedName: 'folder' },
      })
      await file({ folderId: folder.id })
      await file()
      await prisma.dataExport.create({
        data: {
          userId,
          status: 'running',
          path: 'uploads/.exports/running.zip',
          storageTarget: { provider: 'local' },
          leaseUntil: fromNow(MINUTE),
        },
      })
      await prisma.$transaction(async (tx) => {
        await deleteAssociatedFiles(tx, userId, { folderIds: [folder.id] }, 1)
        await recordCascadedDeletes(tx, 'File', {
          where: { userId },
          name: 'name',
          copy: {},
          actorId: userId,
          actorName: userId,
          reason: 'account deleted',
        })
        await storage.queueAccountFileDeletions(tx, userId)
      })
      const queued = await prisma.storageDeletion.findMany()
      expect(queued).toHaveLength(3)
      for (const job of queued) {
        const wait = job.path.endsWith('.zip') ? MINUTE + 15_000 : 0
        expectTime(job.availableAt, Date.now() + wait)
        expectTime(job.createdAt, Date.now())
        expectTime(job.updatedAt, Date.now())
      }
      const event = await prisma.auditEvent.findFirstOrThrow({
        where: { actorId: userId, action: 'file.delete' },
      })
      expectTime(event.createdAt, Date.now())

      const claimed = await storage.claimStorageDeletions()
      expect(claimed).toHaveLength(2)
      for (const job of claimed)
        expect(await storage.processStorageDeletion(job)).toBe(true)
      expect(await prisma.storageDeletion.count()).toBe(1)
    })

    it('fails only the emails whose last attempt was abandoned', async () => {
      await prisma.mailOutbox.createMany({
        data: [claimable[1], waiting[1]].map((job) => ({
          ...job,
          attempts: 3,
          purpose: 'test',
          recipient: 'member@example.test',
          payload: 'x',
        })),
      })
      await mail.cleanupMail()
      const [failed, ...others] = await prisma.mailOutbox.findMany({
        where: { status: 'failed' },
      })
      expect(failed.id).toBe('abandoned')
      expect(others).toEqual([])
      expectTime(failed.updatedAt, Date.now())
    })

    it('keeps an email limit until its window ends', async () => {
      const { consumeLimit } = await import('@/lib/security/database-limit')
      const request = () => consumeLimit('EmailRateLimit', 'member', 1, 3600)
      expect((await request()).allowed).toBe(true)
      await mail.cleanupMail()
      expect((await request()).allowed).toBe(false)
    })

    it('ends the sign-in history after 90 days', async () => {
      const { cleanupSessionHistory } = await import('@/lib/auth/sessions')
      for (const [id, at] of [
        ['kept', fromNow(-90 * DAY + 2 * HOUR)],
        ['ended', fromNow(-90 * DAY - 2 * HOUR)],
      ] as const) {
        await prisma.loginAttempt.create({
          data: {
            id,
            userId,
            authMethod: 'password',
            outcome: 'success',
            createdAt: at,
          },
        })
        await prisma.browserSession.create({
          data: {
            id,
            userId,
            sessionVersion: 1,
            authMethod: 'password',
            expiresAt: at,
          },
        })
      }
      await cleanupSessionHistory()
      const select = { id: true }
      expect(await prisma.loginAttempt.findMany({ select })).toEqual([
        { id: 'kept' },
      ])
      expect(await prisma.browserSession.findMany({ select })).toEqual([
        { id: 'kept' },
      ])
    })

    it('finds timeline files by the time they were uploaded', async () => {
      const { fileTimeline } = await import('@/lib/files/timeline')
      const uploadedAt = fromNow(-3 * DAY)
      await file({ uploadedAt })
      await file()
      const total = async (params: Record<string, Date> = {}) =>
        (
          await fileTimeline(
            userId,
            new URLSearchParams(
              Object.entries(params).map(([key, at]) => [key, at.toISOString()])
            )
          )
        ).total
      const around = (ms: number) => new Date(uploadedAt.getTime() + ms)
      expect(await total()).toBe(2)
      expect(
        await total({ dateFrom: around(-HOUR), dateTo: around(HOUR) })
      ).toBe(1)
      expect(
        await total({ dateFrom: around(HOUR), dateTo: around(2 * HOUR) })
      ).toBe(0)
    })

    it('reports a stuck write after an hour', async () => {
      const { ADMINISTRATOR_VIEWER, getMaintenanceSnapshot } =
        await import('@/lib/maintenance/health')
      vi.stubGlobal('Bun', { version: 'test' })
      await prisma.storageDeletion.createMany({
        data: [30, 90].map((minutes) => ({
          id: `${minutes} minutes`,
          ownerId: userId,
          path: `uploads/${userId}/${minutes}`,
          provider: 'local',
          target: { provider: 'local' },
          writePending: true,
          createdAt: fromNow(-minutes * MINUTE),
        })),
      })
      const { queues, blockedStorageDeletions } =
        await getMaintenanceSnapshot(ADMINISTRATOR_VIEWER)
      expect(queues.find(({ id }) => id === 'storage-deletion')!.blocked).toBe(
        1
      )
      expect(blockedStorageDeletions.map(({ id }) => id)).toEqual([
        '90 minutes',
      ])
    })
  }
)
