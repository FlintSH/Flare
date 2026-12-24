import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = { id: string } & Record<string, number>

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { $queryRawUnsafe: mocks.query },
}))
vi.mock('@/lib/logger', () => {
  const logger = { error: mocks.error, warn: mocks.warn }
  return { loggers: new Proxy({}, { get: () => logger }) }
})

let counts: typeof import('@/lib/database/counts')

/** The rows each write sent, in order. */
const writes = () =>
  mocks.query.mock.calls.map(([, rows]) => JSON.parse(rows) as Row[])

/** Holds the next write until the returned function answers it. */
function holdNextWrite() {
  let answer!: (locked: { id: string }[]) => void
  mocks.query.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve))
  )
  return (...locked: string[]) => answer(locked.map((id) => ({ id })))
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.resetAllMocks()
  mocks.query.mockResolvedValue([])
  counts = await import('@/lib/database/counts')
})
afterEach(() => vi.useRealTimers())

describe('grouped counts', () => {
  it('writes what arrives during a write together in the next one', async () => {
    const finish = holdNextWrite()
    const first = counts.countFile('a', 'views')
    const rest = Promise.all([
      counts.countFile('a', 'views'),
      counts.countFile('b', 'downloads'),
      counts.countFile('a', 'downloads'),
      counts.countFile('b', 'downloads'),
    ])
    finish()
    await Promise.all([first, rest])
    expect(writes()).toEqual([
      [{ id: 'a', views: 1, downloads: 0 }],
      [
        { id: 'a', views: 1, downloads: 1 },
        { id: 'b', views: 0, downloads: 2 },
      ],
    ])
  })

  it('answers only after the write that holds the visit', async () => {
    const finish = holdNextWrite()
    const done = vi.fn()
    const visit = counts.countClick('link').then(done)
    await vi.advanceTimersByTimeAsync(500)
    expect(done).not.toHaveBeenCalled()
    finish()
    await visit
    expect(writes()).toEqual([[{ id: 'link', clicks: 1 }]])
  })

  it('tries a locked row again without holding its visitor or other files', async () => {
    mocks.query.mockResolvedValueOnce([{ id: 'locked' }])
    await counts.countFile('locked', 'views')
    mocks.query.mockResolvedValueOnce([{ id: 'locked' }])
    await counts.countFile('free', 'views')
    await vi.advanceTimersByTimeAsync(100)
    expect(writes()).toEqual([
      [{ id: 'locked', views: 1, downloads: 0 }],
      [
        { id: 'locked', views: 1, downloads: 0 },
        { id: 'free', views: 1, downloads: 0 },
      ],
      [{ id: 'locked', views: 1, downloads: 0 }],
    ])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.query).toHaveBeenCalledTimes(3)
  })

  it('keeps the counts of a failed write and lets the visitor go on', async () => {
    mocks.query.mockRejectedValueOnce(new Error('database is starting up'))
    await counts.countFile('a', 'views')
    expect(mocks.error).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(writes()).toEqual([
      [{ id: 'a', views: 1, downloads: 0 }],
      [{ id: 'a', views: 1, downloads: 0 }],
    ])
  })

  it('pauses after a failed write without holding the visitors that come', async () => {
    let fail!: (error: Error) => void
    mocks.query.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    )
    const during = [
      counts.countFile('a', 'views'),
      counts.countFile('b', 'views'),
    ]
    fail(new Error('database is starting up'))
    await Promise.all(during)
    await counts.countFile('a', 'views')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(mocks.query).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(writes()[1]).toEqual([
      { id: 'b', views: 1, downloads: 0 },
      { id: 'a', views: 2, downloads: 0 },
    ])
    // The pause ended with that write.
    await counts.countFile('a', 'views')
    expect(mocks.query).toHaveBeenCalledTimes(3)
    expect(mocks.error).toHaveBeenCalledOnce()
  })

  it.each([
    ['the connection broke', { code: 'P1017' }],
    ['socket_timeout ran out', { code: 'P2010', meta: { code: 'N/A' } }],
  ])('counts nothing twice when %s', async (_, error) => {
    mocks.query.mockRejectedValueOnce(Object.assign(new Error('lost'), error))
    await counts.countFile('a', 'views')
    await counts.countFile('a', 'views')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(writes()).toEqual([
      [{ id: 'a', views: 1, downloads: 0 }],
      [{ id: 'a', views: 1, downloads: 0 }],
    ])
    expect(mocks.warn).toHaveBeenCalledOnce()
  })

  it('stops waiting for a slow write after a second', async () => {
    const finish = holdNextWrite()
    const done = vi.fn()
    void counts.countFile('a', 'views').then(done)
    await vi.advanceTimersByTimeAsync(999)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalled()
    finish()
  })

  it('saves what is left when the server stops', async () => {
    mocks.query.mockResolvedValueOnce([{ id: 'a' }])
    await counts.countFile('a', 'views')
    const settled = counts.countsSettled()
    await vi.advanceTimersByTimeAsync(100)
    await settled
    expect(writes()).toHaveLength(2)
  })

  it('gives up on a row that stays locked while the server stops', async () => {
    mocks.query.mockResolvedValue([{ id: 'a' }])
    await counts.countFile('a', 'views')
    const settled = vi.fn()
    void counts.countsSettled().then(settled)
    await vi.advanceTimersByTimeAsync(4_900)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(settled).toHaveBeenCalled()
  })
})
