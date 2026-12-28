import type { FileGrouping, FileTimeline, FileTimelineBucket } from './contract'

export const TIMELINE_PAGE_SIZE = 48
export const TIMELINE_CACHE_PAGES = 12
// Stay below browser scroll-height limits.
export const TIMELINE_WINDOW_ROWS = 8000
export function timelineWindowStart(row: number, totalRows: number) {
  return Math.max(
    0,
    Math.min(
      totalRows - TIMELINE_WINDOW_ROWS,
      row - Math.floor(TIMELINE_WINDOW_ROWS / 2)
    )
  )
}

function floorBy<T>(
  items: readonly T[],
  target: number,
  key: (item: T) => number
) {
  let low = 0
  let high = items.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (key(items[mid]) <= target) low = mid
    else high = mid - 1
  }
  return items[low]
}

export function bucketAt(
  buckets: FileTimelineBucket[],
  index: number
): FileTimelineBucket {
  return floorBy(buckets, index, (bucket) => bucket.offset)
}

const merged = new WeakMap<FileTimelineBucket[], FileTimelineBucket[]>()

/**
 * The buckets files are requested in. Neighbours whose files fit on one page
 * together become one, so a few files a month don't take a request for each
 * month on screen.
 */
export function requestBuckets(
  buckets: FileTimelineBucket[]
): FileTimelineBucket[] {
  const known = merged.get(buckets)
  if (known) return known
  const requested: FileTimelineBucket[] = []
  for (const bucket of buckets) {
    const last = requested.at(-1)
    if (
      last?.from &&
      last.to &&
      bucket.from &&
      bucket.to &&
      last.count + bucket.count <= TIMELINE_PAGE_SIZE
    )
      requested[requested.length - 1] = {
        ...last,
        // Oldest first, a neighbour is later; newest first, earlier.
        from: last.from < bucket.from ? last.from : bucket.from,
        to: last.to > bucket.to ? last.to : bucket.to,
        count: last.count + bucket.count,
      }
    else requested.push(bucket)
  }
  merged.set(buckets, requested)
  return requested
}

/** The request that holds the file at `index`. */
export function timelinePage(buckets: FileTimelineBucket[], index: number) {
  const bucket = bucketAt(requestBuckets(buckets), index)
  const page = Math.floor((index - bucket.offset) / TIMELINE_PAGE_SIZE) + 1
  return { key: `${bucket.key}:${page}`, bucket, page }
}

export function timelineLayout(
  timeline: FileTimeline,
  columns: number,
  grouped: boolean
) {
  let rowCount = 0
  const groups = timeline.buckets.map((bucket) => {
    const start = rowCount
    rowCount += 1 + Math.ceil(bucket.count / columns)
    return { bucket, start }
  })
  if (!grouped) rowCount = Math.ceil(timeline.total / columns)
  return {
    rowCount,
    rowAt(index: number) {
      if (!grouped) return Math.floor(index / columns)
      if (!groups.length) return 0
      const group = floorBy(groups, index, (entry) => entry.bucket.offset)
      return (
        group.start + 1 + Math.floor((index - group.bucket.offset) / columns)
      )
    },
    row(row: number) {
      const group =
        grouped && groups.length
          ? floorBy(groups, row, (entry) => entry.start)
          : null
      if (grouped && !group) return { heading: null, indices: [] as number[] }
      if (group && row === group.start)
        return { heading: group.bucket, indices: [] as number[] }
      const first = group
        ? group.bucket.offset + (row - group.start - 1) * columns
        : row * columns
      const end = group
        ? group.bucket.offset + group.bucket.count
        : timeline.total
      return {
        heading: null,
        indices: Array.from(
          { length: Math.max(0, Math.min(columns, end - first)) },
          (_, column) => first + column
        ),
      }
    },
  }
}

const bucketFormatters = new Map<string, Intl.DateTimeFormat>()

export function bucketLabel(
  bucket: FileTimelineBucket,
  grouping: FileGrouping,
  timezone: string
) {
  if (!bucket?.from) return 'All files'
  const key = `${grouping}:${timezone}`
  let formatter = bucketFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      year: 'numeric',
      ...(grouping !== 'year' && { month: 'long' }),
      ...(grouping === 'week' && { day: 'numeric' }),
    })
    bucketFormatters.set(key, formatter)
  }
  const label = formatter.format(new Date(bucket.from))
  return grouping === 'week' ? `Week of ${label}` : label
}
