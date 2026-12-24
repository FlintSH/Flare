// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import type { FileTimeline } from '@/lib/library/contract'
import {
  forgetTimelines,
  recallTimeline,
  rememberServerTimeline,
} from '@/lib/library/timeline-memory'

// One file uploaded at 03:00 UTC on 1 December: still 30 November in Los
// Angeles, so the two zones put it under different months.
const utcTimeline: FileTimeline = {
  total: 1,
  snapshot: '2026-12-20T00:00:00.000Z',
  groupBy: 'month',
  timezone: 'UTC',
  buckets: [
    {
      key: '2026-12-01T00:00:00.000Z',
      from: '2026-12-01T00:00:00.000Z',
      to: '2027-01-01T00:00:00.000Z',
      count: 1,
      offset: 0,
    },
  ],
}

const view = { scope: 'scope-a', data: utcTimeline, pages: new Map() }

afterEach(() => forgetTimelines())

describe('rememberServerTimeline', () => {
  it('keeps the server’s first view for a browser in UTC', () => {
    expect(rememberServerTimeline('key', view, 'UTC')).toBe(true)
    expect(recallTimeline('key')?.data).toBe(utcTimeline)
    expect(document.cookie).toBe('')
  })

  it('tells the server the zone it should have grouped in', () => {
    history.replaceState(null, '', '/dashboard')
    rememberServerTimeline('key', view, 'America/Los_Angeles')
    expect(document.cookie).toBe('flare-timezone=America/Los_Angeles')
  })

  it('leaves another zone to group the library itself', () => {
    expect(rememberServerTimeline('key', view, 'America/Los_Angeles')).toBe(
      false
    )
    expect(recallTimeline('key')).toBeNull()
  })

  it('keeps a view without headings in any zone', () => {
    const data: FileTimeline = { ...utcTimeline, groupBy: 'none' }
    const ungrouped = { ...view, data }
    expect(
      rememberServerTimeline('key', ungrouped, 'America/Los_Angeles')
    ).toBe(true)
    expect(recallTimeline('key')?.data).toBe(ungrouped.data)
  })
})
