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

const authentication = vi.hoisted(() => ({ userId: 'timeline-owner' }))
vi.mock('@/lib/http/access', () => ({
  requireAccount: async () => ({ id: authentication.userId }),
}))

const databaseUrl = testDatabaseUrl('timeline')
const suite = databaseUrl ? describe : describe.skip

suite('file timeline against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let timeline: typeof import('@/app/api/files/timeline/route')
  let files: typeof import('@/app/api/files/route')
  let memberships: typeof import('@/app/api/files/tags/route')

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    timeline = await import('@/app/api/files/timeline/route')
    files = await import('@/app/api/files/route')
    memberships = await import('@/app/api/files/tags/route')
  })

  beforeEach(async () => {
    await prisma.event.deleteMany()
    await prisma.user.deleteMany()
    for (const id of ['timeline-owner', 'timeline-other'])
      await prisma.user.create({
        data: { id, name: id, urlId: id, uploadToken: id },
      })
    authentication.userId = 'timeline-owner'
  })

  afterAll(async () => {
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  async function file(
    uploadedAt: string,
    overrides: Record<string, unknown> = {}
  ) {
    const id = randomUUID()
    return prisma.file.create({
      data: {
        id,
        name: `${id}.png`,
        path: `uploads/${id}`,
        urlPath: `/timeline-owner/${id}`,
        userId: 'timeline-owner',
        mimeType: 'image/png',
        size: 1,
        uploadedAt: new Date(uploadedAt),
        ...overrides,
      },
    })
  }
  function request(path: string, params: Record<string, string> = {}) {
    return new Request(
      `http://localhost/api/files${path}?${new URLSearchParams(params)}`
    )
  }
  async function getTimeline(params: Record<string, string> = {}) {
    const response = await timeline.GET(request('/timeline', params))
    expect(response.status).toBe(200)
    return (await response.json())
      .data as import('@/lib/library/contract').FileTimeline
  }
  async function getFiles(params: Record<string, string>) {
    const response = await files.GET(request('', params))
    expect(response.status).toBe(200)
    return response.json()
  }

  it('refreshes selected metadata outside the viewport without exposing another account', async () => {
    const selected = await file('2018-07-05T12:00:00.000Z')
    const newest = await file('2025-03-05T12:00:00.000Z')
    const other = await file('2025-03-05T12:00:00.000Z', {
      userId: 'timeline-other',
    })
    const tag = await prisma.vaultTag.create({
      data: {
        userId: 'timeline-owner',
        name: 'Review',
        normalizedName: 'review',
      },
    })
    await prisma.vaultFileTag.create({
      data: { fileId: selected.id, tagId: tag.id },
    })
    const params = {
      ids: [selected.id, other.id, 'missing-id'].join(','),
      limit: '100',
    }
    const initial = await getFiles(params)
    expect(initial.data.map((row: { id: string }) => row.id)).toEqual([
      selected.id,
    ])
    expect(initial.data[0].tags).toEqual([{ id: tag.id, name: 'Review' }])
    await prisma.vaultFileTag.deleteMany({ where: { fileId: selected.id } })
    await prisma.file.update({
      where: { id: selected.id },
      data: { name: 'Updated selected file.png', size: 2 },
    })
    const refreshed = await getFiles(params)
    expect(refreshed.pagination.total).toBe(1)
    expect(refreshed.data[0]).toMatchObject({
      id: selected.id,
      name: 'Updated selected file.png',
      size: 2,
      tags: [],
    })
    expect((await getTimeline(params)).total).toBe(1)
    expect(
      (await getFiles({ ...params, dateFrom: newest.uploadedAt.toISOString() }))
        .data
    ).toEqual([])
    expect(
      (
        await getTimeline({
          ...params,
          dateFrom: newest.uploadedAt.toISOString(),
        })
      ).total
    ).toBe(0)
    expect(
      (
        await timeline.GET(
          request('/timeline', { ids: `${selected.id},${selected.id}` })
        )
      ).status
    ).toBe(400)
  })

  it('reads current tag memberships for the selected files after mutations, excluding removed and foreign tags', async () => {
    const first = await file('2025-01-01T00:00:00.000Z')
    const second = await file('2025-01-02T00:00:00.000Z')
    await prisma.vaultTag.createMany({
      data: [
        {
          id: 'alpha',
          userId: 'timeline-owner',
          name: 'Alpha',
          normalizedName: 'alpha',
        },
        {
          id: 'zulu',
          userId: 'timeline-owner',
          name: 'Zulu',
          normalizedName: 'zulu',
        },
        {
          id: 'excluded',
          userId: 'timeline-owner',
          name: 'Removed',
          normalizedName: 'removed',
        },
        {
          id: 'foreign',
          userId: 'timeline-other',
          name: 'Private tag',
          normalizedName: 'private tag',
        },
      ],
    })
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: first.id, tagId: 'zulu' },
        { fileId: first.id, tagId: 'alpha' },
        { fileId: first.id, tagId: 'excluded', excluded: true },
        { fileId: first.id, tagId: 'foreign' },
      ],
    })
    const read = () =>
      memberships.GET(
        request('/tags', {
          fileIds: `${second.id},${first.id},${first.id}`,
        })
      )
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect((await response.json()).data.files).toEqual([
      { id: second.id, tags: [] },
      {
        id: first.id,
        tags: [
          { id: 'alpha', name: 'Alpha' },
          { id: 'zulu', name: 'Zulu' },
        ],
      },
    ])
    await prisma.vaultFileTag.updateMany({
      where: { fileId: first.id, tagId: 'alpha' },
      data: { excluded: true },
    })
    await prisma.vaultFileTag.create({
      data: { fileId: second.id, tagId: 'alpha' },
    })
    expect((await (await read()).json()).data.files).toEqual([
      { id: second.id, tags: [{ id: 'alpha', name: 'Alpha' }] },
      { id: first.id, tags: [{ id: 'zulu', name: 'Zulu' }] },
    ])
  })

  it('rejects mixed-owner and deleted tag selections with the same unavailable response', async () => {
    const owned = await file('2025-01-01T00:00:00.000Z')
    const foreign = await file('2025-01-01T00:00:00.000Z', {
      userId: 'timeline-other',
    })
    const responses = []
    for (const unavailable of [foreign.id, 'missing']) {
      const response = await memberships.GET(
        request('/tags', {
          fileIds: `${owned.id},${unavailable}`,
        })
      )
      expect(response.status).toBe(404)
      responses.push(await response.json())
    }
    expect(responses[0]).toEqual(responses[1])
    expect(responses[0]).toMatchObject({
      error: 'One or more files are no longer available.',
    })
    await prisma.file.delete({ where: { id: owned.id } })
    expect(
      (await memberships.GET(request('/tags', { fileIds: owned.id }))).status
    ).toBe(404)
  })

  async function tagsForTwoAccounts() {
    await prisma.vaultTag.createMany({
      data: [
        {
          id: 'own',
          name: 'Own',
          normalizedName: 'own',
          userId: 'timeline-owner',
        },
        {
          id: 'other',
          name: 'Other',
          normalizedName: 'other',
          userId: 'timeline-other',
        },
      ],
    })
  }

  it('counts only active tags from the file owner when listing untagged files', async () => {
    const newest = await file('2025-02-04T00:00:00.000Z')
    const stale = await file('2025-02-03T00:00:00.000Z')
    const tagged = await file('2025-02-02T00:00:00.000Z')
    await tagsForTwoAccounts()
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: stale.id, tagId: 'other' },
        { fileId: stale.id, tagId: 'own', excluded: true },
        { fileId: tagged.id, tagId: 'own' },
      ],
    })
    const filters = { tag: 'untagged' }
    const page = await getFiles(filters)
    const monthly = await getTimeline(filters)
    const bySize = await getTimeline({ ...filters, sortBy: 'largest' })
    const next = await getFiles({
      ...filters,
      galleryAnchor: newest.id,
      galleryDirection: 'next',
    })
    expect({
      ids: page.data.map(({ id }: { id: string }) => id),
      monthly: monthly.total,
      bySize: bySize.total,
      next: next.data.map(({ id }: { id: string }) => id),
    }).toEqual({
      ids: [newest.id, stale.id],
      monthly: 2,
      bySize: 2,
      next: [stale.id],
    })
  })

  it('lists only the owner’s tags on cards, gallery neighbors and Find results', async () => {
    const { findOwnContent } = await import('@/lib/search/service')
    const anchor = await file('2025-02-02T00:00:00.000Z')
    const receipt = await file('2025-02-01T00:00:00.000Z', {
      name: 'receipt.png',
    })
    await tagsForTwoAccounts()
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: receipt.id, tagId: 'own' },
        { fileId: receipt.id, tagId: 'other' },
      ],
    })
    const page = await getFiles({ search: 'receipt' })
    const next = await getFiles({
      galleryAnchor: anchor.id,
      galleryDirection: 'next',
    })
    const found = await findOwnContent(
      { id: 'timeline-owner', permissions: ['files.read'] },
      'receipt'
    )
    const tags = [{ id: 'own', name: 'Own' }]
    expect([
      page.data[0].tags,
      next.data[0].tags,
      found.files?.[0].tags,
    ]).toEqual([tags, tags, tags])
  })

  it('counts all owned files by month without leaking other accounts and preserves stable page ties', async () => {
    const uploadedAt = '2025-03-05T12:00:00.000Z'
    const rows = await Promise.all(
      Array.from({ length: 109 }, () => file(uploadedAt))
    )
    await file('2025-02-01T00:00:00.000Z')
    await file(uploadedAt, { userId: 'timeline-other' })
    const result = await getTimeline()
    expect(result.total).toBe(110)
    expect(
      result.buckets.map((bucket) => [bucket.from, bucket.count, bucket.offset])
    ).toEqual([
      ['2025-03-01T00:00:00.000Z', 109, 0],
      ['2025-02-01T00:00:00.000Z', 1, 109],
    ])
    const params = {
      snapshot: result.snapshot,
      dateFrom: result.buckets[0].from!,
      dateTo: new Date(
        new Date(result.buckets[0].to!).getTime() - 1
      ).toISOString(),
      limit: '48',
    }
    const pages = await Promise.all(
      ['1', '2', '3'].map((page) => getFiles({ ...params, page }))
    )
    const ids = pages.flatMap((page) =>
      page.data.map((row: { id: string }) => row.id)
    )
    expect(ids).toEqual(rows.map((row) => row.id).sort())
    expect((await getTimeline({ sortBy: 'oldest' })).buckets[0].count).toBe(1)
  })

  it('treats a stale folder from another account as Unfiled in lists, both timelines and Find', async () => {
    const { findOwnContent } = await import('@/lib/search/service')
    await prisma.vaultFolder.createMany({
      data: ['owner', 'other'].map((id) => ({
        id,
        userId: `timeline-${id}`,
        name: id,
        normalizedName: id,
      })),
    })
    const name = 'receipt.png'
    const plain = await file('2025-02-04T00:00:00.000Z', { name })
    const stale = await file('2025-02-03T00:00:00.000Z', {
      name,
      folderId: 'other',
    })
    const filed = await file('2025-02-02T00:00:00.000Z', {
      name,
      folderId: 'owner',
    })
    const filters = { folder: 'unfiled' }
    const unfiled = await getFiles(filters)
    const monthly = await getTimeline(filters)
    const bySize = await getTimeline({ ...filters, sortBy: 'largest' })
    const next = await getFiles({
      ...filters,
      galleryAnchor: plain.id,
      galleryDirection: 'next',
    })
    const page = await getFiles({ search: 'receipt' })
    const found = await findOwnContent(
      { id: 'timeline-owner', permissions: ['files.read'] },
      'receipt'
    )
    const expected = [
      { id: plain.id, folderId: null },
      { id: stale.id, folderId: null },
      { id: filed.id, folderId: 'owner' },
    ]
    expect({
      all: page.data,
      hits: found.files,
      unfiled: unfiled.data,
      monthly: monthly.total,
      bySize: bySize.total,
      next: next.data,
    }).toMatchObject({
      all: expected,
      hits: expected,
      unfiled: expected.slice(0, 2),
      monthly: 2,
      bySize: 2,
      next: [expected[1]],
    })
    expect((await getFiles({ folder: 'other' })).data).toEqual([])
  })

  it('steps through images in both directions for every sort, breaking ties by ID', async () => {
    const images = [
      { uploadedAt: 1, size: 3, views: 2, downloads: 1, name: 'b' },
      { uploadedAt: 1, size: 1, views: 3, downloads: 2, name: 'a' },
      { uploadedAt: 2, size: 2, views: 1, downloads: 3, name: 'c' },
      { uploadedAt: 2, size: 1, views: 3, downloads: 3, name: 'b' },
      { uploadedAt: 3, size: 3, views: 1, downloads: 2, name: 'a' },
      { uploadedAt: 3, size: 2, views: 2, downloads: 1, name: 'c' },
    ]
    for (const [index, { uploadedAt, ...values }] of images.entries())
      await file(`2026-01-0${uploadedAt}T00:00:00.000Z`, {
        ...values,
        id: `image-${index}`,
      })
    const between = { size: 2, views: 2, downloads: 2, name: 'b' }
    await file('2026-01-02T00:00:00.000Z', {
      ...between,
      mimeType: 'text/plain',
    })
    await file('2026-01-02T00:00:00.000Z', {
      ...between,
      userId: 'timeline-other',
    })

    for (const [sortBy, field, direction] of [
      ['newest', 'uploadedAt', -1],
      ['oldest', 'uploadedAt', 1],
      ['largest', 'size', -1],
      ['smallest', 'size', 1],
      ['most-viewed', 'views', -1],
      ['least-viewed', 'views', 1],
      ['most-downloaded', 'downloads', -1],
      ['least-downloaded', 'downloads', 1],
      ['name', 'name', 1],
    ] as const) {
      const order = images
        .map((image, index) => ({ id: `image-${index}`, value: image[field] }))
        // Equal values stay in ID order: this sort is stable.
        .sort((a, b) =>
          a.value === b.value ? 0 : a.value > b.value ? direction : -direction
        )
        .map(({ id }) => id)
      for (const [rank, galleryAnchor] of order.entries())
        for (const [galleryDirection, start, end] of [
          ['next', rank + 1, rank + 3],
          ['previous', Math.max(rank - 2, 0), rank],
        ] as const) {
          const { data, pagination } = await getFiles({
            sortBy,
            galleryAnchor,
            galleryDirection,
            limit: '2',
            page: '99',
          })
          const neighbors = order.slice(start, end)
          const offset = neighbors.length ? start : rank
          expect(
            { ids: data.map((row: { id: string }) => row.id), pagination },
            `${galleryDirection} of ${galleryAnchor} by ${sortBy}`
          ).toEqual({
            ids: neighbors,
            pagination: {
              total: 6,
              page: Math.floor(offset / 2) + 1,
              pageCount: 3,
              limit: 2,
              offset,
            },
          })
        }
    }
  })

  it('uses local month/year boundaries and Monday weeks across daylight saving changes', async () => {
    await file('2025-03-01T07:30:00.000Z') // February in Los Angeles
    await file('2025-03-09T09:59:59.000Z')
    await file('2025-03-09T10:00:00.000Z')
    const months = await getTimeline({ timezone: 'America/Los_Angeles' })
    expect(
      months.buckets.map(({ from, to, count }) => [from, to, count])
    ).toEqual([
      ['2025-03-01T08:00:00.000Z', '2025-04-01T07:00:00.000Z', 2],
      ['2025-02-01T08:00:00.000Z', '2025-03-01T08:00:00.000Z', 1],
    ])
    const weeks = await getTimeline({
      timezone: 'America/Los_Angeles',
      groupBy: 'week',
    })
    expect(weeks.buckets[0]).toMatchObject({
      from: '2025-03-03T08:00:00.000Z',
      to: '2025-03-10T07:00:00.000Z',
      count: 2,
    })
    const years = await getTimeline({
      timezone: 'Pacific/Kiritimati',
      groupBy: 'year',
    })
    expect(years.buckets[0]).toMatchObject({
      from: '2024-12-31T10:00:00.000Z',
      to: '2025-12-31T10:00:00.000Z',
      count: 3,
    })
  })

  it('counts in UTC when PostgreSQL does not know the name of the time zone', async () => {
    await file('2025-03-01T07:30:00.000Z') // February in Los Angeles
    // An old name of Los Angeles: JavaScript knows it, PostgreSQL doesn't.
    const timezone = 'US/Pacific-New'
    for (const search of ['', 'png'])
      expect(
        await getTimeline({ timezone, search, groupBy: 'month' })
      ).toMatchObject({
        total: 1,
        timezone: 'UTC',
        groupBy: 'month',
        buckets: [
          {
            from: '2025-03-01T00:00:00.000Z',
            to: '2025-04-01T00:00:00.000Z',
            count: 1,
          },
        ],
      })
  })

  it('includes the last millisecond of a server-local date in lists and counts', async () => {
    const previous = process.env.TZ
    process.env.TZ = 'America/Los_Angeles'
    try {
      const last = await file('2026-03-09T06:59:59.999Z')
      await file('2026-03-09T07:00:00.000Z')
      const filters = { dateTo: '2026-03-08' }
      const page = await getFiles(filters)
      expect(page.data.map(({ id }: { id: string }) => id)).toEqual([last.id])
      expect((await getTimeline(filters)).total).toBe(1)
      expect((await getTimeline({ ...filters, sortBy: 'largest' })).total).toBe(
        1
      )
    } finally {
      if (previous === undefined) delete process.env.TZ
      else process.env.TZ = previous
    }
  })

  it('counts a month that starts with a repeated hour by the range it gives', async () => {
    // Havana sets its clocks back from 1:00 to 0:00 on November 1, 2020: this
    // is the first 0:30, before the midnight November is counted from. The
    // oldest file, so nothing earlier brings October in.
    await file('2020-11-01T04:30:00.000Z')
    await file('2020-11-01T05:30:00.000Z')
    const { buckets } = await getTimeline({ timezone: 'America/Havana' })
    expect(buckets.map(({ from, count }) => [from, count])).toEqual([
      ['2020-11-01T05:00:00.000Z', 1],
      ['2020-10-01T04:00:00.000Z', 1],
    ])
    for (const { from, to, count } of buckets) {
      const page = await getFiles({
        dateFrom: from!,
        dateTo: new Date(Date.parse(to!) - 1).toISOString(),
      })
      expect(page.pagination.total).toBe(count)
    }
  })

  it('ends a month that starts with a skipped midnight at the next local midnight', async () => {
    // Asunción jumped from September 30 at 23:59 to October 1 at 01:00.
    const october = await file('2017-10-01T04:30:00.000Z')
    await file('2017-11-01T03:30:00.000Z')
    const { buckets } = await getTimeline({ timezone: 'America/Asuncion' })
    expect(buckets.map(({ from, to, count }) => [from, to, count])).toEqual([
      ['2017-11-01T03:00:00.000Z', '2017-12-01T03:00:00.000Z', 1],
      ['2017-10-01T04:00:00.000Z', '2017-11-01T03:00:00.000Z', 1],
    ])
    const page = await getFiles({
      dateFrom: buckets[1].from!,
      dateTo: new Date(Date.parse(buckets[1].to!) - 1).toISOString(),
    })
    expect(page.data.map(({ id }: { id: string }) => id)).toEqual([october.id])
  })

  it('keeps SQL aggregates and metadata pages equivalent for every filter, including excluded tags and foreign IDs', async () => {
    await prisma.vaultFolder.createMany({
      data: [
        {
          id: 'own-folder',
          userId: 'timeline-owner',
          name: 'Own',
          normalizedName: 'own',
        },
        {
          id: 'other-folder',
          userId: 'timeline-other',
          name: 'Other',
          normalizedName: 'other',
        },
      ],
    })
    await prisma.vaultTag.createMany({
      data: [
        {
          id: 'own-tag',
          userId: 'timeline-owner',
          name: 'Own',
          normalizedName: 'own',
        },
        {
          id: 'other-tag',
          userId: 'timeline-other',
          name: 'Other',
          normalizedName: 'other',
        },
      ],
    })
    const own = await file('2025-03-15T12:00:00.000Z', {
      folderId: 'own-folder',
      visibility: 'PRIVATE',
      ocrText: 'Travel invoice',
    })
    const excluded = await file('2025-02-15T12:00:00.000Z', {
      name: 'invoice.jpg',
      mimeType: 'image/jpeg',
      password: 'hash',
    })
    await file('2025-01-15T12:00:00.000Z', { name: 'ÜBER_100% a\\bcd.png' })
    await file('2025-03-15T12:00:00.000Z', {
      userId: 'timeline-other',
      folderId: 'other-folder',
    })
    await prisma.vaultFileTag.createMany({
      data: [
        { fileId: own.id, tagId: 'own-tag' },
        { fileId: excluded.id, tagId: 'own-tag', excluded: true },
      ],
    })
    for (const params of [
      { search: 'INVOICE' },
      { search: 'über' },
      { search: 'BER_1' },
      { search: 'r%100' },
      { search: 'A\\\\BCD' },
      { search: 'a\\bcd' },
      { search: 'vo' },
      { search: "' OR true --" },
      { types: 'image/jpeg' },
      { types: 'image/png,image/jpeg', visibility: 'private,hasPassword' },
      { visibility: 'public' },
      { visibility: 'hasPassword' },
      { folder: 'unfiled' },
      { folder: 'own-folder' },
      { folder: 'other-folder' },
      { tag: 'own-tag' },
      { tag: 'other-tag' },
      { tag: 'untagged' },
      { dateFrom: '2025-02-15', dateTo: '2025-02-15' },
      {
        search: 'Travel',
        folder: 'own-folder',
        tag: 'own-tag',
        visibility: 'private',
        types: 'image/png',
      },
    ] as Record<string, string>[]) {
      const summary = await getTimeline(params)
      const page = await getFiles({ ...params, snapshot: summary.snapshot })
      expect(summary.total, JSON.stringify(params)).toBe(page.pagination.total)
      expect(
        summary.buckets.reduce((sum, bucket) => sum + bucket.count, 0)
      ).toBe(page.data.length)
    }
  })

  it('uses one undated bucket for non-date sorts and preserves the snapshot upload ceiling', async () => {
    await file('2025-01-01T00:00:00.000Z')
    const result = await getTimeline({ sortBy: 'name', groupBy: 'week' })
    expect(result.buckets).toEqual([
      { key: 'all', from: null, to: null, count: 1, offset: 0 },
    ])
    expect(result.groupBy).toBe('none')
    await file(
      new Date(new Date(result.snapshot).getTime() + 1000).toISOString()
    )
    expect(
      (await getFiles({ snapshot: result.snapshot })).pagination.total
    ).toBe(1)
    expect((await getFiles({})).pagination.total).toBe(2)
  })

  it('finds a file code in names and OCR text once per owned file', async () => {
    const name = 'IMG_4102.png'
    const ocrText = 'Photo reference img_4102'
    const both = await file('2025-03-02T00:00:00.000Z', { name, ocrText })
    const named = await file('2025-03-01T00:00:00.000Z', { name })
    const read = await file('2025-02-28T00:00:00.000Z', { ocrText })
    await file('2025-03-01T00:00:00.000Z', { name: 'IMG_4103.png' })
    await file('2025-03-01T00:00:00.000Z', {
      userId: 'timeline-other',
      ocrText,
    })

    const search = 'IMG_4102'
    const timeline = await getTimeline({ search })
    expect(
      timeline.buckets.map(({ count, offset }) => [count, offset])
    ).toEqual([
      [2, 0],
      [1, 2],
    ])
    const query = { search, snapshot: timeline.snapshot, limit: '2' }
    const pages = await Promise.all(
      ['1', '2'].map((page) => getFiles({ ...query, page }))
    )
    expect(pages.map(({ pagination }) => pagination)).toEqual([
      { total: 3, limit: 2, page: 1, pageCount: 2 },
      { total: 3, limit: 2, page: 2, pageCount: 2 },
    ])
    const hits = pages.flatMap(({ data }) => data)
    expect(hits.map(({ id }) => id)).toEqual([both.id, named.id, read.id])
    for (const hit of hits) expect(hit).not.toHaveProperty('ocrText')
  })

  it.each([
    ['a%b', 'axb'],
    ['IMG_4102', 'IMGx4102'],
    ['a\\b', 'ab'],
  ])(
    'searches for %j literally in lists, both timelines and Find',
    async (search, near) => {
      const { findOwnContent } = await import('@/lib/search/service')
      const matched = await file('2025-01-03T00:00:00.000Z', {
        name: `${search}.png`,
      })
      const read = await file('2025-01-02T00:00:00.000Z', {
        ocrText: `Read ${search} here`,
      })
      await file('2025-01-01T00:00:00.000Z', { name: near, ocrText: near })
      await prisma.vaultFolder.createMany({
        data: [search, near].map((name) => ({
          userId: 'timeline-owner',
          name,
          normalizedName: name.toLowerCase(),
        })),
      })
      const page = await getFiles({ search })
      const monthly = await getTimeline({ search })
      const bySize = await getTimeline({ search, sortBy: 'largest' })
      const found = await findOwnContent(
        { id: 'timeline-owner', permissions: ['files.read'] },
        search
      )
      expect({
        ids: page.data.map(({ id }: { id: string }) => id),
        monthly: monthly.total,
        bySize: bySize.total,
        files: found.files?.map(({ id }) => id),
        folders: found.folders?.map(({ name }) => name),
      }).toEqual({
        ids: [matched.id, read.id],
        monthly: 2,
        bySize: 2,
        files: [matched.id, read.id],
        folders: [search],
      })
      const next = await getFiles({
        search,
        galleryAnchor: matched.id,
        galleryDirection: 'next',
      })
      expect(next.data.map(({ id }: { id: string }) => id)).toEqual([read.id])
    }
  )

  it('returns empty buckets for an empty result and 400 for invalid input', async () => {
    expect((await getTimeline()).buckets).toEqual([])
    for (const params of [
      { timezone: 'Unknown/Nowhere' },
      { timezone: '+01:00' },
      { groupBy: 'day' },
      { dateFrom: 'not-a-date' },
      { visibility: 'hidden' },
    ] as Record<string, string>[])
      expect((await timeline.GET(request('/timeline', params))).status).toBe(
        400
      )
    expect(
      (await files.GET(request('', { snapshot: 'not-a-date' }))).status
    ).toBe(400)
  })

  it('takes dates further away than PostgreSQL or Prisma can store', async () => {
    const photo = await file('2025-01-01T00:00:00.000Z')
    const [first, last] = [
      '-271821-04-20T00:00:00.000Z',
      '+275760-09-13T00:00:00.000Z',
    ]
    const gallery = { galleryAnchor: photo.id, galleryDirection: 'next' }
    for (const [range, total] of [
      [{ dateFrom: first, dateTo: last, snapshot: last }, 1],
      [{ dateFrom: last }, 0],
      [{ dateTo: first }, 0],
    ] as const) {
      for (const sortBy of ['newest', 'largest'])
        expect((await getTimeline({ ...range, sortBy })).total).toBe(total)
      expect((await getFiles(range)).pagination.total).toBe(total)
      const neighbors = await files.GET(request('', { ...range, ...gallery }))
      expect(neighbors.status).toBe(total ? 200 : 404)
    }
  })

  it('uses the upload database clock even when the application clock is behind', async () => {
    await prisma.file.create({
      data: {
        name: 'new-upload.png',
        path: 'uploads/new-upload.png',
        urlPath: '/timeline-owner/new-upload.png',
        userId: 'timeline-owner',
        mimeType: 'image/png',
        size: 1,
      },
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2000-01-01T00:00:00.000Z'))
    try {
      const result = await getTimeline()
      expect(result.total).toBe(1)
      expect(Date.parse(result.snapshot)).toBeGreaterThan(Date.now())
    } finally {
      vi.useRealTimers()
    }
  })

  it('retains only the earliest active expiration per file in a bounded metadata page', async () => {
    const row = await file('2025-01-01T00:00:00.000Z')
    const earlier = new Date('2030-01-01T00:00:00.000Z')
    await prisma.event.createMany({
      data: [
        {
          type: 'file.expired',
          status: 'PENDING',
          scheduledAt: earlier,
          payload: { fileId: row.id },
        },
        {
          type: 'file.schedule-expiration',
          status: 'SCHEDULED',
          scheduledAt: new Date('2031-01-01T00:00:00.000Z'),
          payload: { fileId: row.id },
        },
        {
          type: 'file.expired',
          status: 'COMPLETED',
          scheduledAt: new Date('2029-01-01T00:00:00.000Z'),
          payload: { fileId: row.id },
        },
      ],
    })
    expect((await getFiles({})).data[0].expiresAt).toBe(earlier.toISOString())
  })
})
