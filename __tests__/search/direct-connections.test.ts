import { describe, expect, it, vi } from 'vitest'

import type { AuthJWT } from '@/lib/auth/jwt'
import { fileListPage } from '@/lib/files/list'
import {
  findOwnContentJson,
  findOwnContentJsonWithSignIn,
} from '@/lib/search/service'

const { pool, none } = vi.hoisted(() => {
  process.env.DATABASE_URL = 'postgresql://flare:password@db.internal/flare'
  delete process.env.FLARE_PG_POOL_MAX
  return { pool: { busy: 0, finish: () => {} }, none: async () => [] }
})
// A connected pool of four connections whose queries wait for the database.
vi.mock('@/lib/database/pg', async (importOriginal) => {
  const finished = new Promise<void>((resolve) => (pool.finish = resolve))
  return {
    ...(await importOriginal<typeof import('@/lib/database/pg')>()),
    viaDirectPool: async (fast: (query: unknown) => Promise<unknown>) =>
      fast(async () => {
        pool.busy++
        await finished
        return [
          { total: 0, fileCount: 0, files: '[]', links: '[]', folders: '[]' },
        ]
      }),
  }
})
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { findMany: none },
    shortenedUrl: { findMany: none },
    vaultFolder: { findMany: none },
    $queryRaw: async () => [{ total: 0, files: '[]' }],
  },
}))
vi.mock('@/lib/files/expiry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/files/expiry')>()),
  getFilesExpirationInfo: async () => new Map(),
}))
vi.mock('@/lib/search/visual/search', () => ({
  visualMatches: none,
  visualMatchIds: none,
}))

const user = { id: 'account', permissions: ['files.read', 'links.read'] }
const token: AuthJWT = {
  id: 'account',
  sessionId: 'browser',
  sessionVersion: 0,
}

describe('searches and lists that wait for the database', () => {
  it('leave one direct connection to files, short links and sign-ins', async () => {
    let answered = 0
    const requests = Array.from({ length: 4 }, () => [
      fileListPage(user.id, new URLSearchParams('search=canyon')),
      findOwnContentJson(user, 'canyon'),
      findOwnContentJsonWithSignIn(token, 'canyon', async () => {}),
    ])
      .flat()
      .map((request) => request.finally(() => answered++))
    const settled = Promise.allSettled(requests)

    // The rest is answered through Prisma, without waiting for them.
    await vi.waitFor(() => expect(pool.busy + answered).toBe(12))
    expect(pool.busy).toBe(3)
    pool.finish()
    await settled
  })
})
