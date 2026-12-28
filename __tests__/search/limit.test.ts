import { POST } from '@/app/api/search/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { loggers } from '@/lib/logger'

const mocks = vi.hoisted(() => ({
  account: { id: '', live: true },
  /** Each search PostgreSQL would run, whichever way it is reached. */
  search: vi.fn(async () => '{"data":{}}'),
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/auth', () => ({
  getAccessSession: async () =>
    mocks.account.live
      ? { user: { id: mocks.account.id, permissions: ['files.read'] } }
      : null,
}))
vi.mock('@/lib/auth/jwt', () => ({
  getToken: async () => ({ id: mocks.account.id, sessionId: 'browser' }),
}))
vi.mock('@/lib/search/service', async () => {
  const { AccessError } = await import('@/lib/http/errors')
  return {
    findOwnContentJson: mocks.search,
    // Answers with the sign-in it read, as the direct pool does.
    findOwnContentJsonWithSignIn: async (
      token: { id: string },
      _query: string,
      afterSession: (session: { user: { id: string } }) => Promise<void>
    ) => {
      const answer = await mocks.search()
      if (!mocks.account.live)
        throw new AccessError(401, 'Authentication required')
      await afterSession({ user: { id: token.id } })
      return answer
    },
  }
})

const find = async () => {
  const response = await POST(
    new Request('https://flare.test/api/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://flare.test',
        Cookie: 'session=1',
      },
      body: JSON.stringify({ q: 'canyon' }),
    })
  )
  return response.status
}

let account = 0
beforeEach(() => {
  vi.stubEnv('NEXTAUTH_URL', 'https://flare.test')
  mocks.search.mockReset().mockResolvedValue('{"data":{}}')
  mocks.account = { id: `searcher-${++account}`, live: true }
})

describe('POST /api/search over the limit', () => {
  it('refuses before it searches', async () => {
    for (let sent = 0; sent < 120; sent++) expect(await find()).toBe(200)
    expect(mocks.search).toHaveBeenCalledTimes(120)
    expect([await find(), await find()]).toEqual([429, 429])
    expect(mocks.search).toHaveBeenCalledTimes(120)
  })

  it('counts searches still under way', async () => {
    const answers = await Promise.all(Array.from({ length: 600 }, find))
    expect(answers.filter((status) => status === 200)).toHaveLength(120)
    expect(mocks.search.mock.calls.length).toBeLessThanOrEqual(240)
  })

  it('counts a search that PostgreSQL cancelled', async () => {
    const logged = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    mocks.search.mockRejectedValue(
      Object.assign(new Error('canceling statement due to statement timeout'), {
        errno: '57014',
      })
    )
    for (let sent = 0; sent < 120; sent++) expect(await find()).toBe(500)
    expect(await find()).toBe(429)
    expect(mocks.search).toHaveBeenCalledTimes(120)
    logged.mockRestore()
  })

  it('leaves the limit alone for a session that has ended', async () => {
    mocks.account.live = false
    for (let sent = 0; sent < 130; sent++) expect(await find()).toBe(401)
    mocks.account.live = true
    expect(await find()).toBe(200)
  })
})
