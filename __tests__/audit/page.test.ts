import { GET } from '@/app/api/audit/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { auditPage } from '@/lib/audit/page'
import { auditQuerySchema } from '@/lib/audit/query'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  queryRaw: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: async () => ({
    user: { id: 'auditor', permissions: ['audit.read'] },
  }),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    auditEvent: {
      findMany: mocks.findMany,
      count: mocks.count,
    },
    $queryRaw: mocks.queryRaw,
  },
}))

const event = { id: 'event-1', action: 'file.create', category: 'files' }

function rawSql(call: unknown[]) {
  const first = call[0] as TemplateStringsArray | { sql: string }
  return Array.isArray(first) ? first.join('?') : (first as { sql: string }).sql
}

beforeEach(() => {
  vi.clearAllMocks()
  configureAuditWriter(async () => {})
  mocks.findMany.mockResolvedValue([event])
  mocks.count.mockResolvedValue(0)
  mocks.queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join('?')
    return sql.includes('SELECT category AS val')
      ? [{ val: 'auth' }, { val: 'files' }]
      : [{ val: 'file.create' }]
  })
})

describe('audit page', () => {
  it('counts what it filters, and lists every category and action to filter by', async () => {
    const response = await GET(
      new Request(
        'http://localhost/api/audit?category=files&from=2026-01-01T00:00:00Z'
      )
    )
    expect(response.status).toBe(200)
    const where = {
      category: 'files',
      createdAt: { gte: new Date('2026-01-01T00:00:00Z') },
    }
    expect(mocks.findMany).toHaveBeenCalledWith({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: 0,
      take: 50,
    })
    expect(mocks.count).toHaveBeenCalledWith({ where })
    // The facets walk the category and action indexes via loose index scans
    // and ignore active filters so a filter can always be changed.
    expect(mocks.queryRaw).toHaveBeenCalledTimes(2)
    const [categorySql, actionSql] = mocks.queryRaw.mock.calls.map(rawSql)
    expect(categorySql).toContain('WITH RECURSIVE')
    expect(categorySql).toContain('SELECT category AS val FROM "AuditEvent"')
    expect(categorySql).toContain('WHERE category > d.val')
    expect(categorySql).toContain('ORDER BY category ASC')
    expect(categorySql).toContain('LIMIT 100')
    expect(actionSql).toContain('WITH RECURSIVE')
    expect(actionSql).toContain('SELECT action AS val FROM "AuditEvent"')
    expect(actionSql).toContain('WHERE action > d.val')
    expect(actionSql).toContain('ORDER BY action ASC')
    expect(actionSql).toContain('LIMIT 500')
    // An empty log still has one page.
    expect(await response.json()).toEqual({
      events: [event],
      total: 0,
      page: 1,
      limit: 50,
      pages: 1,
      filters: { categories: ['auth', 'files'], actions: ['file.create'] },
    })
  })

  it('returns empty facet lists when the audit log is empty', async () => {
    mocks.findMany.mockResolvedValue([])
    mocks.queryRaw.mockResolvedValue([])
    const page = await auditPage(auditQuerySchema.parse({}))
    expect(page.filters).toEqual({ categories: [], actions: [] })
  })

  it('answers the same page to a caller that parsed its own filters', async () => {
    mocks.count.mockResolvedValue(101)
    const page = await auditPage(
      auditQuerySchema.parse({ outcome: 'denied', page: '3', limit: '50' })
    )
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { outcome: 'denied' }, skip: 100 })
    )
    expect(page).toEqual({
      events: [event],
      total: 101,
      page: 3,
      limit: 50,
      pages: 3,
      filters: { categories: ['auth', 'files'], actions: ['file.create'] },
    })
  })

  it('words a database failure as unavailable, without its details', async () => {
    mocks.count.mockRejectedValue(new Error('private connection secret'))
    const failure = await auditPage(auditQuerySchema.parse({})).catch(
      (error: unknown) => error
    )
    expect(failure).toMatchObject({
      status: 503,
      message:
        'Unable to load audit events. Check database availability and migrations.',
    })
  })
})
