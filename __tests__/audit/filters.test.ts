import { describe, expect, it } from 'vitest'

import {
  type Filters,
  activityHref,
  auditQuery,
  countActive,
  emptyFilters,
  filtersFromAddress,
  filtersToAddress,
} from '@/components/audit/audit-filters'

import { auditQuerySchema } from '@/lib/audit/query'

const fromQuery = (query: string) => {
  const params = new URLSearchParams(query)
  return filtersFromAddress((name) => params.get(name))
}
const NOW = Date.parse('2026-03-10T12:00:00Z')

describe('audit log filters', () => {
  it('links to what one person did', () => {
    expect(activityHref('user 1&x')).toBe('/dashboard/audit?actorId=user+1%26x')
    expect(fromQuery('actorId=user-1')).toEqual({
      ...emptyFilters,
      actorId: 'user-1',
    })
  })

  it('reads a filtered address back as the filters that wrote it', () => {
    const filters: Filters = {
      q: 'report.pdf',
      category: 'files',
      action: 'file.delete',
      outcome: 'denied',
      via: 'mcp',
      range: 'custom',
      from: '2026-03-01T08:00',
      to: '2026-03-02T18:30',
      actorId: 'user-1',
      agent: 'Claude Code',
      targetId: 'file-9',
      requestId: 'req-3',
    }
    expect(fromQuery(filtersToAddress(filters).toString())).toEqual(filters)
    expect(filtersToAddress(emptyFilters).toString()).toBe('')
    expect(filtersToAddress({ ...emptyFilters, range: '7' }).toString()).toBe(
      'range=7'
    )
  })

  it('reads an address that names an agent as what AI agents did', () => {
    const agent = { ...emptyFilters, via: 'mcp', agent: 'Claude Code' }
    expect(fromQuery('agent=Claude+Code')).toEqual(agent)
    expect(fromQuery('via=mcp&agent=Claude+Code')).toEqual(agent)
    // Whatever else the address says: no other source has agents.
    expect(fromQuery('via=web&agent=Claude+Code')).toEqual(agent)
    expect(filtersToAddress(agent).toString()).toBe('via=mcp&agent=Claude+Code')
    expect(fromQuery('via=mcp')).toEqual({ ...emptyFilters, via: 'mcp' })
  })

  it('shows the whole log for an address it does not understand', () => {
    expect(
      fromQuery(
        'outcome=maybe&via=web&range=90&from=2026-03-01T08:00&to=yesterday&page=4'
      )
    ).toEqual(emptyFilters)
    // Dates count only with a custom range, and only as a local time.
    expect(fromQuery('range=custom&from=2026-13-45T99:00&to=nope')).toEqual({
      ...emptyFilters,
      range: 'custom',
    })
    // A repeated name reaches a server page as a list.
    expect(
      filtersFromAddress((name) => (name === 'actorId' ? ['a', 'b'] : null))
    ).toEqual(emptyFilters)
    expect(fromQuery(`q=${'x'.repeat(500)}`).q).toHaveLength(200)
    expect(fromQuery('actorId=%20user-1%20').actorId).toBe('user-1')
  })

  it('asks the audit API for what the filters say', () => {
    const query = auditQuery(
      { ...emptyFilters, actorId: ' user-1 ', outcome: 'failure', range: '7' },
      2,
      NOW
    )
    expect(Object.fromEntries(query)).toEqual({
      page: '2',
      limit: '50',
      actorId: 'user-1',
      outcome: 'failure',
      from: '2026-03-03T12:00:00.000Z',
    })
    expect(auditQuerySchema.safeParse(Object.fromEntries(query)).success).toBe(
      true
    )

    const custom = auditQuery(
      {
        ...emptyFilters,
        range: 'custom',
        from: '2026-03-01T08:00',
        to: '2026-03-02T18:30',
      },
      1,
      NOW
    )
    expect(custom.get('from')).toBe(new Date('2026-03-01T08:00').toISOString())
    expect(custom.get('to')).toBe(new Date('2026-03-02T18:30').toISOString())
    expect(Object.fromEntries(auditQuery(emptyFilters, 1, NOW))).toEqual({
      page: '1',
      limit: '50',
    })

    const agent = Object.fromEntries(
      auditQuery({ ...emptyFilters, via: 'mcp', agent: 'Claude Code' }, 1, NOW)
    )
    expect(agent).toEqual({
      page: '1',
      limit: '50',
      via: 'mcp',
      agent: 'Claude Code',
    })
    expect(auditQuerySchema.safeParse(agent).success).toBe(true)
  })

  it('counts a date range once', () => {
    expect(countActive(emptyFilters)).toBe(0)
    expect(
      countActive({
        ...emptyFilters,
        actorId: 'user-1',
        range: 'custom',
        from: '2026-03-01T08:00',
        to: '2026-03-02T18:30',
      })
    ).toBe(2)
  })

  it('counts an agent and the source it implies once', () => {
    const agents = { ...emptyFilters, via: 'mcp' }
    expect(countActive(agents)).toBe(1)
    expect(countActive({ ...agents, agent: 'Claude Code' })).toBe(1)
    expect(
      countActive({ ...agents, agent: 'Claude Code', outcome: 'denied' })
    ).toBe(2)
  })
})
