import type { FileGrouping, FileTimeline, FileTimelineBucket } from './contract'

export const TIMELINE_PAGE_SIZE = 48
export const TIMELINE_CACHE_PAGES = 12
// Stay below browser scroll-height limits, including single-column phone layouts.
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

export function bucketAt(
  buckets: FileTimelineBucket[],
  index: number
): FileTimelineBucket {
  let low = 0
  let high = buckets.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (buckets[mid].offset <= index) low = mid
    else high = mid - 1
  }
  return buckets[low]
}

export function timelinePage(bucket: FileTimelineBucket, index: number) {
  const page = Math.floor((index - bucket.offset) / TIMELINE_PAGE_SIZE) + 1
  return { key: `${bucket.key}:${page}`, bucket, page }
}

export function timelineLayout(
  timeline: FileTimeline,
  columns: number,
  grouped: boolean
) {
  const safeColumns =
    Number.isFinite(columns) && columns >= 1 ? Math.floor(columns) : 1
  const safeTotal = Math.max(0, timeline.total)
  let rowCount = 0
  const groups = timeline.buckets.map((bucket) => {
    const start = rowCount
    rowCount += 1 + Math.ceil(Math.max(0, bucket.count) / safeColumns)
    return { bucket, start, end: rowCount }
  })
  if (!grouped) rowCount = Math.ceil(safeTotal / safeColumns)
  function groupAt(row: number) {
    if (!groups.length) return undefined
    let low = 0
    let high = groups.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (groups[mid].start <= row) low = mid
      else high = mid - 1
    }
    return groups[low]
  }
  return {
    rowCount,
    rowAt(index: number) {
      if (!grouped) return Math.max(0, Math.floor(index / safeColumns))
      if (!timeline.buckets.length) return 0
      const bucket = bucketAt(timeline.buckets, index)
      const group = groups.find((entry) => entry.bucket === bucket)
      if (!group) return 0
      return Math.max(
        group.start + 1,
        group.start + 1 + Math.floor((index - bucket.offset) / safeColumns)
      )
    },
    row(row: number) {
      const group = grouped ? groupAt(row) : null
      if (grouped && !group) return { heading: null, indices: [] as number[] }
      if (group && row === group.start)
        return { heading: group.bucket, indices: [] as number[] }
      const first = group
        ? group.bucket.offset + (row - group.start - 1) * safeColumns
        : row * safeColumns
      const end = group
        ? group.bucket.offset + Math.max(0, group.bucket.count)
        : safeTotal
      return {
        heading: null,
        indices: Array.from(
          { length: Math.max(0, Math.min(safeColumns, end - first)) },
          (_, column) => first + column
        ),
      }
    },
  }
}

const UTC_FORMATTERS: Record<FileGrouping, Intl.DateTimeFormat> = {
  none: new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
  }),
  year: new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
  }),
  month: new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
  }),
  week: new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }),
}

const bucketFormatters = new Map<string, Intl.DateTimeFormat>()

function bucketFormatter(
  grouping: FileGrouping,
  timezone: string
): Intl.DateTimeFormat {
  const key = `${grouping}:${timezone}`
  const cached = bucketFormatters.get(key)
  if (cached) return cached
  try {
    // react-doctor-disable-next-line react-doctor/js-hoist-intl -- cached by grouping and viewer timezone
    const formatter = new Intl.DateTimeFormat(undefined, {
      timeZone: timezone,
      year: 'numeric',
      ...(grouping !== 'year' && { month: 'long' }),
      ...(grouping === 'week' && { day: 'numeric' }),
    })
    if (bucketFormatters.size >= 64) bucketFormatters.clear()
    bucketFormatters.set(key, formatter)
    return formatter
  } catch {
    return UTC_FORMATTERS[grouping]
  }
}

export function bucketLabel(
  bucket: FileTimelineBucket,
  grouping: FileGrouping,
  timezone: string
) {
  if (!bucket?.from) return 'All files'
  const date = new Date(bucket.from)
  if (Number.isNaN(date.getTime())) return 'All files'
  const label = bucketFormatter(grouping, timezone).format(date)
  return grouping === 'week' ? `Week of ${label}` : label
}
