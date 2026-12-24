import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { findBrowserSession, noteSessionActivity } from '@/lib/auth/sessions'

const db = vi.hoisted(() => ({
  browserSession: { findFirst: vi.fn(), updateMany: vi.fn() },
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: db }))

const now = new Date('2026-11-12T12:00:00.000Z')
const secondsAgo = (seconds: number) => new Date(now.getTime() - seconds * 1000)
/** A signed-in browser session, last seen this long ago. */
const session = (lastSeenSecondsAgo = 5) => ({
  id: 'browser-1',
  userId: 'owner',
  sessionVersion: 2,
  authMethod: 'credentials',
  ipAddress: null,
  userAgent: null,
  createdAt: secondsAgo(3600),
  lastSeenAt: secondsAgo(lastSeenSecondsAgo),
  expiresAt: new Date(now.getTime() + 86_400_000),
  revokedAt: null,
})
const signedIn = {
  id: 'browser-1',
  userId: 'owner',
  sessionVersion: 2,
  revokedAt: null,
  expiresAt: { gt: now },
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  db.browserSession.findFirst.mockResolvedValue(session())
  db.browserSession.updateMany.mockResolvedValue({ count: 1 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('finding a browser session', () => {
  it('finds only a session of this account and version that is neither revoked nor expired', async () => {
    expect(await findBrowserSession('owner', 'browser-1', 2)).toEqual(session())
    expect(db.browserSession.findFirst).toHaveBeenCalledExactlyOnceWith({
      where: signedIn,
    })
  })

  it('answers null without asking the database when the token names no session', async () => {
    expect(await findBrowserSession('owner', undefined, 2)).toBeNull()
    expect(db.browserSession.findFirst).not.toHaveBeenCalled()
  })
})

describe('noting the activity of a session', () => {
  it('writes at most once a minute', async () => {
    await noteSessionActivity(session(0))
    await noteSessionActivity(session(59.999))
    expect(db.browserSession.updateMany).not.toHaveBeenCalled()

    await noteSessionActivity(session(60))
    expect(db.browserSession.updateMany).toHaveBeenCalledExactlyOnceWith({
      // Never a session revoked meanwhile, or one another request just noted.
      where: {
        id: 'browser-1',
        userId: 'owner',
        revokedAt: null,
        lastSeenAt: { lt: secondsAgo(60) },
      },
      data: { lastSeenAt: now },
    })
  })
})
