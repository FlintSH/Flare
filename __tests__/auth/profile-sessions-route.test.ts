import { DELETE as revokeOne } from '@/app/api/profile/sessions/[id]/route'
import { DELETE, GET } from '@/app/api/profile/sessions/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  revoke: vi.fn(),
  revokeOthers: vi.fn(),
}))
vi.mock('@/lib/audit', async (original) => ({
  ...(await original<object>()),
  auditRequest: (
    _request: Request,
    _options: unknown,
    handle: () => Promise<Response>
  ) => handle(),
}))
vi.mock('@/lib/auth/security/http', async (original) => ({
  ...(await original<object>()),
  securitySession: async () => ({ session }),
}))
vi.mock('@/lib/auth/sessions', async (original) => ({
  ...(await original<object>()),
  listBrowserSessions: mocks.list,
  revokeBrowserSessions: mocks.revoke,
  revokeOtherBrowserSessions: mocks.revokeOthers,
}))

const session = { user: { id: 'account', sessionId: 'this-browser' } }
const address = 'https://flare.example/api/profile/sessions'
const remove = (query = '') =>
  DELETE(new Request(address + query, { method: 'DELETE' }))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.list.mockResolvedValue({ sessions: [] })
  mocks.revoke.mockResolvedValue({ revokedCount: 3, signedOut: true })
  mocks.revokeOthers.mockResolvedValue({ revokedCount: 2, signedOut: false })
})

describe('DELETE /api/profile/sessions', () => {
  it('ends every session, this one included, as it always has', async () => {
    const response = await remove()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ revokedCount: 3, signedOut: true })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.revoke).toHaveBeenCalledWith(session)
    expect(mocks.revokeOthers).not.toHaveBeenCalled()
  })

  it('keeps this session with ?except=current', async () => {
    const response = await remove('?except=current')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ revokedCount: 2, signedOut: false })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(mocks.revokeOthers).toHaveBeenCalledWith(session)
    expect(mocks.revoke).not.toHaveBeenCalled()
  })

  it.each([
    '?except=',
    '?except=Current',
    '?except=others',
    '?except=this-browser',
    '?except=current&except=current',
    '?except=current&except=all',
  ])('signs nobody out for %s', async (query) => {
    const response = await remove(query)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Invalid security request.',
    })
    expect(mocks.revoke).not.toHaveBeenCalled()
    expect(mocks.revokeOthers).not.toHaveBeenCalled()
  })

  it('ignores query values it does not know', async () => {
    expect((await remove('?source=profile')).status).toBe(200)
    expect(mocks.revoke).toHaveBeenCalledWith(session)
  })
})

describe('the other session routes', () => {
  it('lists sessions whatever the query says', async () => {
    const response = await GET(new Request(`${address}?except=current`))
    expect(await response.json()).toEqual({ sessions: [] })
    expect(mocks.revokeOthers).not.toHaveBeenCalled()
  })

  it('revokes one session by its ID, never a set of them', async () => {
    mocks.revoke.mockResolvedValue({ revokedCount: 1, signedOut: false })
    const response = await revokeOne(
      new Request(`${address}/others`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: 'others' }) }
    )
    expect(await response.json()).toEqual({
      revokedCount: 1,
      signedOut: false,
    })
    expect(mocks.revoke).toHaveBeenCalledWith(session, 'others')
    expect(mocks.revokeOthers).not.toHaveBeenCalled()
  })
})
