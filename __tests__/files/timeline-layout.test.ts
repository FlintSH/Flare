import { describe, expect, it } from 'vitest'

import type { FileTimeline } from '@/lib/library/contract'
import {
  TIMELINE_WINDOW_ROWS,
  bucketAt,
  bucketLabel,
  requestBuckets,
  timelineLayout,
  timelinePage,
  timelineWindowStart,
} from '@/lib/library/timeline-layout'

const timeline: FileTimeline = {
  total: 109,
  snapshot: '2026-10-06T10:00:00.000Z',
  groupBy: 'none',
  timezone: 'UTC',
  buckets: [
    {
      key: 'oct',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-11-01T00:00:00.000Z',
      count: 5,
      offset: 0,
    },
    {
      key: 'sep',
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-10-01T00:00:00.000Z',
      count: 103,
      offset: 5,
    },
    {
      key: 'aug',
      from: '2026-08-01T00:00:00.000Z',
      to: '2026-09-01T00:00:00.000Z',
      count: 1,
      offset: 108,
    },
  ],
}

describe('sparse timeline layout', () => {
  it('fills ungrouped rows across month and page boundaries without missing or repeating files', () => {
    for (const columns of [1, 2, 3, 4]) {
      const layout = timelineLayout(timeline, columns, false)
      const indices = Array.from(
        { length: layout.rowCount },
        (_, row) => layout.row(row).indices
      ).flat()
      expect(indices).toEqual(
        Array.from({ length: timeline.total }, (_, index) => index)
      )
      indices.forEach((index) =>
        expect(layout.row(layout.rowAt(index)).indices).toContain(index)
      )
    }
    const row = timelineLayout(timeline, 4, false).row(1)
    expect(
      row.indices.map((index) => bucketAt(timeline.buckets, index).key)
    ).toEqual(['oct', 'sep', 'sep', 'sep'])
    expect(timelinePage(timeline.buckets, 52).page).toBe(1)
    expect(timelinePage(timeline.buckets, 53).page).toBe(2)
  })

  it.each(['newest', 'oldest'])(
    'requests neighbours that fit on one page together, %s first',
    (order) => {
      const month = (number: number) =>
        `2026-${String(number).padStart(2, '0')}-01T00:00:00.000Z`
      // Files a month from January, with none in April.
      const counts = [20, 28, 1, 0, 47, 100, 40, 9]
      let offset = 0
      const buckets = counts
        .map((count, index) => ({
          key: month(index + 1),
          from: month(index + 1),
          to: month(index + 2),
          count,
        }))
        .filter(({ count }) => count)
      if (order === 'newest') buckets.reverse()
      const placed = buckets.map((bucket) => {
        const start = offset
        offset += bucket.count
        return { ...bucket, offset: start }
      })
      expect(
        requestBuckets(placed).map(({ from, to, count, offset }) => [
          Number(from!.slice(5, 7)),
          Number(to!.slice(5, 7)),
          count,
          offset,
        ])
      ).toEqual(
        order === 'oldest'
          ? [
              [1, 3, 48, 0],
              [3, 6, 48, 48],
              [6, 7, 100, 96],
              [7, 8, 40, 196],
              [8, 9, 9, 236],
            ]
          : [
              [8, 9, 9, 0],
              [7, 8, 40, 9],
              [6, 7, 100, 49],
              [3, 6, 48, 149],
              [1, 3, 48, 197],
            ]
      )
      // A file keeps its place in the page that holds it.
      expect(timelinePage(placed, offset - 1).bucket.offset).toBe(
        order === 'oldest' ? 236 : 197
      )
    }
  )

  it('leaves the one bucket of an order without dates alone', () => {
    const all = [{ key: 'all', from: null, to: null, count: 3, offset: 0 }]
    expect(requestBuckets(all)).toEqual(all)
  })

  it('keeps grouped headers separate, preserves partial rows, and restores legacy positions', () => {
    const layout = timelineLayout(timeline, 4, true)
    const rows = Array.from({ length: layout.rowCount }, (_, row) =>
      layout.row(row)
    )
    expect(
      rows.filter((row) => row.heading).map((row) => row.heading?.key)
    ).toEqual(['oct', 'sep', 'aug'])
    expect(rows.flatMap((row) => row.indices)).toEqual(
      Array.from({ length: 109 }, (_, index) => index)
    )
    expect(layout.row(layout.rowAt(108)).indices).toEqual([108])
    expect(layout.row(2).indices).toEqual([4])
  })

  it('supports million-file positions without constructing a million-file array', () => {
    const huge = {
      ...timeline,
      total: 1_000_000,
      buckets: [{ ...timeline.buckets[0], count: 1_000_000 }],
    }
    const layout = timelineLayout(huge, 1, false)
    expect(layout.rowCount).toBe(1_000_000)
    expect(layout.row(layout.rowAt(999_999)).indices).toEqual([999_999])
    for (const target of [0, 8000, 500_000, 999_999]) {
      const start = timelineWindowStart(target, layout.rowCount)
      expect(target - start).toBeGreaterThanOrEqual(0)
      expect(target - start).toBeLessThan(TIMELINE_WINDOW_ROWS)
    }
  })

  it('formats dates in the account viewer’s local calendar, including UTC+14', () => {
    expect(
      bucketLabel(
        { ...timeline.buckets[0], from: '2026-09-30T10:00:00.000Z' },
        'month',
        'Pacific/Kiritimati'
      )
    ).toBe('October 2026')
    expect(
      bucketLabel({ ...timeline.buckets[0], from: null }, 'none', 'UTC')
    ).toBe('All files')
  })
})
