/**
 * The words Flare Wrapped puts on a year: names for the personas, the mix of
 * files, and comparisons that make a number mean something. Browser-safe.
 */
import type {
  Archetype,
  ClockPersona,
  WrappedKind,
  WrappedReport,
} from './types'

export const ARCHETYPES: Record<Archetype, { title: string; line: string }> = {
  screenshotter: {
    title: 'The Screenshotter',
    line: 'If it was on your screen, it ended up on Flare.',
  },
  director: {
    title: 'The Director',
    line: 'Why describe it when you can roll the tape?',
  },
  'sound-engineer': {
    title: 'The Sound Engineer',
    line: 'Your year came with a soundtrack.',
  },
  scribe: {
    title: 'The Scribe',
    line: 'Code, notes and logs. You would rather paste it than explain it.',
  },
  archivist: {
    title: 'The Archivist',
    line: 'PDFs, sheets and docs, kept where you can find them.',
  },
  packer: {
    title: 'The Packer',
    line: 'Zipped up, sent off, done.',
  },
  courier: {
    title: 'The Courier',
    line: 'You sent people exactly where they needed to go.',
  },
  'all-rounder': {
    title: 'The All-Rounder',
    line: 'A bit of everything. No two weeks looked alike.',
  },
}

export const CLOCK_PERSONAS: Record<
  ClockPersona,
  { title: string; line: string }
> = {
  'night-owl': {
    title: 'Night Owl',
    line: 'Your uploads came alive after dark.',
  },
  'early-bird': {
    title: 'Early Bird',
    line: 'You were sharing before most people had coffee.',
  },
  morning: {
    title: 'Morning Person',
    line: 'Your best work happened before lunch.',
  },
  'lunch-break': {
    title: 'Lunch-Break Uploader',
    line: 'Midday was when things happened.',
  },
  afternoon: {
    title: 'Afternoon Regular',
    line: 'You hit your stride after lunch.',
  },
  evening: {
    title: 'Evening Regular',
    line: 'Things picked up once the workday wound down.',
  },
}

export const KIND_NAMES: Record<
  WrappedKind,
  { one: string; many: string; mostly: string }
> = {
  image: { one: 'image', many: 'images', mostly: 'images' },
  video: { one: 'video', many: 'videos', mostly: 'videos' },
  audio: { one: 'audio file', many: 'audio files', mostly: 'audio' },
  document: { one: 'document', many: 'documents', mostly: 'documents' },
  code: { one: 'code file', many: 'code files', mostly: 'code' },
  archive: { one: 'archive', many: 'archives', mostly: 'archives' },
  other: { one: 'other file', many: 'other files', mostly: 'all sorts' },
}

const number = new Intl.NumberFormat('en-US')

export function formatCount(value: number) {
  return number.format(Math.round(value))
}

/** `1 file`, `2 files`. */
export function plural(count: number, one: string, many = `${one}s`) {
  return `${formatCount(count)} ${count === 1 ? one : many}`
}

const FLOPPY_BYTES = 1_474_560
const DVD_BYTES = 4_700_000_000

/**
 * What a year's bytes would take to carry on old media: floppy disks until
 * there are too many to picture, then DVDs.
 */
export function storageComparison(bytes: number) {
  if (bytes <= 0) return null
  if (bytes <= FLOPPY_BYTES)
    return 'Small enough to fit on a single floppy disk.'
  const floppies = Math.ceil(bytes / FLOPPY_BYTES)
  if (floppies <= 50_000)
    return `That would fill ${formatCount(floppies)} floppy disks.`
  return `That would fill ${formatCount(Math.ceil(bytes / DVD_BYTES))} DVDs.`
}

/** "every 42 minutes" for `views` spread over `elapsedMs`. */
export function cadence(views: number, elapsedMs: number) {
  if (views <= 0 || elapsedMs <= 0) return null
  const seconds = elapsedMs / 1000 / views
  const unit = (value: number, name: string) => {
    const rounded = Math.max(1, Math.round(value))
    return rounded === 1 ? `every ${name}` : `every ${rounded} ${name}s`
  }
  if (seconds < 60) return unit(seconds, 'second')
  if (seconds < 3600) return unit(seconds / 60, 'minute')
  if (seconds < 172_800) return unit(seconds / 3600, 'hour')
  return unit(seconds / 86_400, 'day')
}

/** How long the counted part of a report's year lasted, in milliseconds. */
export function elapsedInYear(
  report: Pick<WrappedReport, 'year' | 'partial'>,
  now = Date.now()
) {
  const start = Date.UTC(report.year, 0, 1)
  const end = report.partial ? now : Date.UTC(report.year + 1, 0, 1)
  return Math.max(0, end - start)
}

/** "11 PM" for hour 23. */
export function formatHour(hour: number) {
  const suffix = hour < 12 ? 'AM' : 'PM'
  return `${hour % 12 === 0 ? 12 : hour % 12} ${suffix}`
}

/** A report's local `YYYY-MM-DD` date, as words. */
export function formatDate(
  date: string,
  options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' }
) {
  return new Intl.DateTimeFormat('en-US', {
    ...options,
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`))
}

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/**
 * How bright a day with `count` uploads is drawn, 0 to 1: measured against a
 * busy day rather than the busiest, so one outlier doesn't dim the rest.
 */
export function dayLevel(count: number, days: readonly number[]) {
  if (count <= 0) return 0
  const busy = days.filter((day) => day > 0).sort((a, b) => a - b)
  const scale = Math.max(1, busy[Math.floor((busy.length - 1) * 0.95)] ?? 1)
  return 0.3 + 0.7 * Math.min(1, Math.sqrt(count / scale))
}

/** Whether a report has anything to tell. */
export function hasActivity(report: WrappedReport) {
  return report.totals.uploads > 0 || report.totals.links > 0
}

export function percent(share: number) {
  return `${Math.round(share * 100)}%`
}
