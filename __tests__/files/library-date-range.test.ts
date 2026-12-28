import { GET } from '@/app/api/files/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAccount: vi.fn(),
  queryRaw: vi.fn(),
}))

vi.mock('@/lib/http/access', () => ({ requireAccount: mocks.requireAccount }))
// Visual search is off in these tests; its own suites cover it.
vi.mock('@/lib/search/visual/search', () => ({
  visualMatchIds: async () => [],
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $queryRaw: mocks.queryRaw },
}))
vi.mock('@/lib/logger', () => ({ loggers: { api: { error: vi.fn() } } }))
vi.mock('@/lib/config', () => ({ getConfig: vi.fn() }))
vi.mock('@/lib/files/expiry', () => ({}))
vi.mock('@/lib/uploads/direct', () => ({}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.requireAccount.mockResolvedValue({ id: 'library-owner' })
  mocks.queryRaw.mockResolvedValue([{ total: 0, files: '[]' }])
})

/** The one statement a request sent, with its values. */
function statement(): { text: string; values: unknown[] } {
  expect(mocks.queryRaw).toHaveBeenCalledTimes(1)
  return mocks.queryRaw.mock.calls[0][0]
}

describe('file library date boundaries', () => {
  it('keeps date-only API requests inclusive of the final day', async () => {
    const response = await GET(
      new Request('https://flare.example/api/files?dateTo=2026-09-13')
    )
    const end = new Date('2026-09-13T23:59:59.999')
    expect(response.status).toBe(200)
    expect(statement().values).toContainEqual(end)
  })
  it('uses the requested calendar day for a date-only end west of UTC', async () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      const response = await GET(
        new Request('https://flare.example/api/files?dateTo=2026-03-08')
      )
      expect(response.status).toBe(200)
      // The switch to daylight time leaves March 8 ending at UTC-7.
      expect(statement().values).toContainEqual(
        new Date('2026-03-09T06:59:59.999Z')
      )
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it.each([
    ['UTC', '2026-09-13T00:00:00.000Z', '2026-09-13T23:59:59.999Z'],
    ['UTC+14', '2026-09-12T10:00:00.000Z', '2026-09-13T09:59:59.999Z'],
    ['UTC-7', '2026-09-13T07:00:00.000Z', '2026-09-14T06:59:59.999Z'],
  ])(
    'preserves the selected local day for a user in %s',
    async (_timezone, start, end) => {
      const query = new URLSearchParams({ dateFrom: start, dateTo: end })
      const response = await GET(
        new Request(`https://flare.example/api/files?${query}`)
      )
      expect(response.status).toBe(200)
      const { text, values } = statement()
      // The page and the total use the same bounds.
      expect(
        text.match(
          /f\."uploadedAt" >= \S+ AT TIME ZONE 'UTC'\) AND f\."uploadedAt" <= /g
        )
      ).toHaveLength(2)
      for (const bound of [new Date(start), new Date(end)])
        expect(
          values.filter(
            (value) =>
              value instanceof Date && value.getTime() === bound.getTime()
          )
        ).toHaveLength(2)
    }
  )
})

describe('file library filtering and gallery order', () => {
  it('restricts selected-ID refreshes to the account and other requested filters', async () => {
    const query = new URLSearchParams({
      ids: 'selected-a,selected-b',
      folder: 'unfiled',
      limit: '100',
    })
    const response = await GET(
      new Request(`https://flare.example/api/files?${query}`)
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const { text, values } = statement()
    // Counted and listed with the same filters.
    expect(
      text.match(
        /f\."userId" = \$\d+ AND f\.id = ANY\(\$\d+::text\[\]\) AND NOT EXISTS \(SELECT 1 FROM "VaultFolder" folder\s+WHERE folder\.id = f\."vaultFolderId" AND folder\."userId" = \$\d+\)/g
      )
    ).toHaveLength(2)
    expect(values).toEqual(
      expect.arrayContaining([
        'library-owner',
        ['selected-a', 'selected-b'],
        100,
      ])
    )
  })

  it.each([
    '',
    'file-a,',
    ',file-a',
    'file-a,,file-b',
    'file-a,file-a',
    ' file-a',
    'file-a\n',
    'file-a\u0000',
    'x'.repeat(129),
    Array.from({ length: 101 }, (_, index) => `file-${index}`).join(','),
  ])(
    'rejects invalid selected-ID filters before querying files: %j',
    async (ids) => {
      const response = await GET(
        new Request(
          `https://flare.example/api/files?${new URLSearchParams({ ids })}`
        )
      )
      expect(response.status).toBe(400)
      expect(mocks.queryRaw).not.toHaveBeenCalled()
    }
  )

  it('rejects repeated ids parameters rather than ignoring a selection', async () => {
    const response = await GET(
      new Request('https://flare.example/api/files?ids=file-a&ids=file-b')
    )
    expect(response.status).toBe(400)
    expect(mocks.queryRaw).not.toHaveBeenCalled()
  })

  it('accepts the full 100-file selection without truncation', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `file-${index}`)
    const response = await GET(
      new Request(
        `https://flare.example/api/files?${new URLSearchParams({ ids: ids.join(','), limit: '100' })}`
      )
    )
    expect(response.status).toBe(200)
    expect(statement().values).toEqual(expect.arrayContaining([ids, 100]))
  })

  it('combines MIME type with search, dates, and visibility in a stable page order', async () => {
    const query = new URLSearchParams({
      search: 'holiday',
      types: 'image/jpeg',
      dateFrom: '2026-01-01T00:00:00.000Z',
      visibility: 'private,hasPassword',
      sortBy: 'oldest',
      page: '2',
      limit: '24',
    })
    const response = await GET(
      new Request(`https://flare.example/api/files?${query}`)
    )
    expect(response.status).toBe(200)
    const { text, values } = statement()
    expect(text).toContain('ORDER BY f."uploadedAt" asc, f.id')
    // One pass over the files finds the matches, their number and the page.
    expect(text.match(/I?LIKE/g)).toHaveLength(2)
    expect(values.filter((value) => value !== 'library-owner')).toEqual([
      true,
      '%holiday%',
      '%holiday%',
      ['image/jpeg'],
      new Date('2026-01-01T00:00:00.000Z'),
      'PRIVATE',
      24,
      24,
    ])
  })

  it('uses a stable tie-breaker when sorting by size', async () => {
    await GET(new Request('https://flare.example/api/files?sortBy=largest'))
    expect(statement().text).toMatch(/ORDER BY f\."size" desc, f\.id LIMIT/)
  })
})
