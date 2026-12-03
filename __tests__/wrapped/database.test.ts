import { PrismaClient } from '@prisma/client'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const state = vi.hoisted(() => ({
  prisma: undefined as unknown,
  session: null as null | { user: { id: string } },
}))
vi.mock('@/lib/database/prisma', () => ({
  get prisma() {
    return state.prisma
  },
}))
vi.mock('@/lib/config', () => ({
  getConfig: async () => ({
    settings: { customization: { published: { brand: { name: 'Flare' } } } },
  }),
}))
vi.mock('@/lib/http/access', () => ({
  requireSession: async () => {
    if (!state.session) {
      const { AccessError } = await import('@/lib/http/errors')
      throw new AccessError(401, 'Unauthorized')
    }
    return { session: state.session, user: state.session.user }
  },
}))

const databaseUrl = process.env.FLARE_WRAPPED_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

const NOW = new Date('2026-12-03T12:00:00Z')

suite.sequential('Wrapped against disposable PostgreSQL', () => {
  let prisma: PrismaClient
  let files = 0

  async function file(
    userId: string,
    name: string,
    mimeType: string,
    uploadedAt: string,
    extra: Record<string, unknown> = {}
  ) {
    files += 1
    await prisma.file.create({
      data: {
        name,
        mimeType,
        size: 1,
        urlPath: `/${userId}/${files}-${name}`,
        path: `uploads/${userId}/${files}`,
        uploadedAt: new Date(uploadedAt),
        userId,
        ...extra,
      },
    })
  }

  beforeAll(() => {
    const url = new URL(databaseUrl!)
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.pathname !== '/flare_wrapped_test'
    )
      throw new Error('Use the disposable local flare_wrapped_test database')
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } })
    state.prisma = prisma
  })

  afterAll(async () => {
    await prisma?.$disconnect()
  })

  beforeEach(async () => {
    await prisma.user.deleteMany()
    for (const id of ['alex', 'sam', 'jo', 'kim', 'lee', 'max'])
      await prisma.user.create({
        data: {
          id,
          name: id === 'alex' ? 'Alex' : null,
          urlId: id,
          uploadToken: `token-${id}`,
          createdAt: new Date('2025-03-01T00:00:00Z'),
        },
      })
    state.session = { user: { id: 'alex' } }
  })

  it('counts days and hours in the account’s own time zone', async () => {
    const { collectWrapped } = await import('@/lib/wrapped/collect')
    // 03:30 UTC on Jan 1 is still New Year's Eve in New York.
    await file('alex', 'eve.png', 'image/png', '2026-01-01T03:30:00Z')
    await file('alex', 'late.png', 'image/png', '2026-03-10T04:10:00Z')
    await file('alex', 'later.png', 'image/png', '2026-03-11T04:20:00Z')
    await file('alex', 'last.png', 'image/png', '2026-03-12T03:50:00Z')
    await file('alex', 'next-year.png', 'image/png', '2027-01-01T06:00:00Z')

    const utc = await collectWrapped('alex', 2026, 'UTC', NOW)
    expect(utc.totals.uploads).toBe(4)
    expect(utc.days[0]).toBe(1)

    const ny = await collectWrapped('alex', 2026, 'America/New_York', NOW)
    expect(ny.totals.uploads).toBe(3)
    expect(ny.days[0]).toBe(0)
    // Daylight saving began on March 8: these are 00:10, 00:20 and 23:50
    // Eastern Daylight Time, not an hour earlier.
    expect(ny.hours[0]).toBe(2)
    expect(ny.hours[23]).toBe(1)
    expect(ny.streak).toEqual({
      days: 2,
      start: '2026-03-10',
      end: '2026-03-11',
    })
    expect(ny.clock?.persona).toBe('night-owl')
    expect(ny.first?.name).toBe('late.png')
    expect(ny.partial).toBe(true)
    expect(ny.years).toEqual([2026, 2025])
  })

  it('tells the mix, hits, words, links, privacy and rank', async () => {
    const { collectWrapped } = await import('@/lib/wrapped/collect')
    const day = (n: number) =>
      new Date(Date.UTC(2026, 4, 1 + n, 14)).toISOString()
    await file('alex', 'deploy-1.png', 'image/png', day(0), {
      views: 40,
      downloads: 2,
      ocrText: 'Deploy failed with error 42',
    })
    await file('alex', 'deploy-2.png', 'image/png', day(0), {
      views: 5,
      ocrText: 'Retry the deploy after the error',
      visibility: 'PRIVATE',
    })
    await file('alex', 'deploy-3.png', 'image/png', day(1), {
      ocrText: 'deploy green',
      password: 'hash',
    })
    await file('alex', 'notes.ts', 'text/plain', day(2), {
      isPaste: true,
      uploadOptions: { expiresAt: '2026-06-01T00:00:00.000Z' },
    })
    await file('alex', 'clip.mp4', 'video/mp4', day(3))
    await prisma.shortenedUrl.createMany({
      data: [
        {
          shortCode: 'gh1',
          targetUrl: 'https://github.com/a',
          clicks: 9,
          userId: 'alex',
          createdAt: new Date(day(0)),
        },
        {
          shortCode: 'gh2',
          targetUrl: 'https://www.github.com/b',
          clicks: 1,
          userId: 'alex',
          createdAt: new Date(day(1)),
        },
        {
          shortCode: 'doc',
          targetUrl: 'https://docs.example.org/x',
          clicks: 0,
          userId: 'alex',
          createdAt: new Date(day(2)),
        },
        {
          shortCode: 'old',
          targetUrl: 'https://old.example.org',
          clicks: 50,
          userId: 'alex',
          createdAt: new Date('2025-06-01T00:00:00Z'),
        },
      ],
    })
    const tag = await prisma.vaultTag.create({
      data: {
        userId: 'alex',
        name: 'work',
        normalizedName: 'work',
        createdAt: new Date(day(0)),
      },
    })
    for (const file of await prisma.file.findMany({
      where: { userId: 'alex', mimeType: 'image/png' },
    }))
      await prisma.vaultFileTag.create({
        data: { fileId: file.id, tagId: tag.id },
      })
    // Others' counts: 1, 2, 2, 3 and 0 against Alex's 5.
    await file('sam', 'a.png', 'image/png', day(0))
    for (const user of ['jo', 'kim']) {
      await file(user, 'a.png', 'image/png', day(0))
      await file(user, 'b.png', 'image/png', day(0))
    }
    for (const n of [0, 1, 2])
      await file('lee', `${n}.png`, 'image/png', day(0))

    const report = await collectWrapped('alex', 2026, 'UTC', NOW)
    expect(report.totals).toMatchObject({
      uploads: 5,
      pastes: 1,
      activeDays: 4,
      views: 45,
      downloads: 2,
      links: 3,
      linkClicks: 10,
      tags: 1,
    })
    expect(report.mix[0]).toMatchObject({ kind: 'image', uploads: 3 })
    // Three images of eight uploads and links is no single kind's year.
    expect(report.archetype).toBe('all-rounder')
    expect(report.language).toEqual({ name: 'TypeScript', files: 1 })
    expect(report.hits.map((hit) => hit.name)).toEqual([
      'deploy-1.png',
      'deploy-2.png',
    ])
    expect(report.unopened).toBe(3)
    expect(report.busiestDay).toEqual({
      date: '2026-05-01',
      uploads: 2,
      kind: 'image',
    })
    expect(report.words).toEqual([
      { word: 'deploy', files: 3 },
      { word: 'error', files: 2 },
    ])
    expect(report.links.domains[0]).toEqual({
      domain: 'github.com',
      links: 2,
      clicks: 10,
    })
    expect(report.links.top).toEqual({
      code: 'gh1',
      domain: 'github.com',
      clicks: 9,
    })
    expect(report.privacy).toEqual({ private: 1, protected: 1, expiring: 1 })
    expect(report.topTag).toEqual({ name: 'work', files: 3 })
    expect(report.rank).toEqual({ top: 25 })
  })

  it('answers the signed-in account only, in a zone both sides know', async () => {
    const { GET } = await import('@/app/api/profile/wrapped/route')
    await file('alex', 'a.png', 'image/png', '2026-02-01T10:00:00Z')
    await file('sam', 'secret.png', 'image/png', '2026-02-01T10:00:00Z')

    const ok = await GET(
      new Request(
        'http://localhost/api/profile/wrapped?year=2026&timeZone=Europe/London'
      )
    )
    expect(ok.status).toBe(200)
    const body = await ok.json()
    expect(body.data.totals.uploads).toBe(1)
    expect(body.data.first.name).toBe('a.png')

    const zone = await GET(
      new Request('http://localhost/api/profile/wrapped?timeZone=Mars/Olympus')
    )
    expect(zone.status).toBe(400)

    const year = await GET(
      new Request('http://localhost/api/profile/wrapped?year=1999&timeZone=UTC')
    )
    expect(year.status).toBe(400)

    state.session = null
    const anonymous = await GET(
      new Request('http://localhost/api/profile/wrapped?timeZone=UTC')
    )
    expect(anonymous.status).toBe(401)
  })
})
