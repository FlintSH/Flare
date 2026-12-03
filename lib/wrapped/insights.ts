/**
 * The judgements Flare Wrapped makes from a year's counts: streaks, the hour
 * someone keeps, what their uploads were mostly made of, and the words their
 * screenshots kept showing. Pure functions over plain numbers and strings,
 * so they are tested without a database. Browser-safe.
 */
import { fileKind } from '@/lib/files/file-kind'

import type { Archetype, ClockPersona, WrappedKind } from './types'

const DAY_MS = 86_400_000

/** Days in `year` of the proleptic Gregorian calendar. */
export function daysInYear(year: number) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365
}

/** The `YYYY-MM-DD` date of a 0-based day of `year`. */
export function dateOfDay(year: number, day: number) {
  return new Date(Date.UTC(year, 0, 1) + day * DAY_MS)
    .toISOString()
    .slice(0, 10)
}

/** The 0-based day of the year a `YYYY-MM-DD` date falls on. */
export function dayOfDate(year: number, date: string) {
  const [y, m, d] = date.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(year, 0, 1)) / DAY_MS)
}

/** Monday 0 to Sunday 6, for a 0-based day of `year`. */
export function weekdayOfDay(year: number, day: number) {
  return (new Date(Date.UTC(year, 0, 1) + day * DAY_MS).getUTCDay() + 6) % 7
}

/** The year's group for a file, by its real name as well as its stored type. */
export function wrappedKind(name: string, mimeType: string): WrappedKind {
  const { kind } = fileKind({ name, mimeType })
  switch (kind) {
    case 'image':
    case 'video':
    case 'audio':
    case 'code':
    case 'archive':
      return kind
    case 'unsupported-archive':
      return 'archive'
    case 'pdf':
    case 'csv':
    case 'text':
      return 'document'
    default:
      return /pdf|document|spreadsheet|presentation/.test(mimeType)
        ? 'document'
        : 'other'
  }
}

/** The longest run of consecutive days with an upload. */
export function longestStreak(year: number, days: readonly number[]) {
  let best = { length: 0, start: 0 }
  let start = 0
  for (let day = 0; day <= days.length; day++) {
    if (day < days.length && days[day] > 0) continue
    if (day - start > best.length) best = { length: day - start, start }
    start = day + 1
  }
  if (best.length === 0) return null
  return {
    days: best.length,
    start: dateOfDay(year, best.start),
    end: dateOfDay(year, best.start + best.length - 1),
  }
}

/**
 * Who someone is by the clock: the three-hour stretch, wrapping past
 * midnight, that holds the most uploads names it. One upload is not a habit,
 * so it takes at least three.
 */
export function clockPersona(
  hours: readonly number[]
): { persona: ClockPersona; peakHour: number } | null {
  const total = hours.reduce((sum, count) => sum + count, 0)
  if (total < 3) return null
  let centre = 0
  let most = -1
  for (let hour = 0; hour < 24; hour++) {
    const window =
      hours[(hour + 23) % 24] + hours[hour] + hours[(hour + 1) % 24]
    if (window > most) {
      most = window
      centre = hour
    }
  }
  const peakHour = hours.indexOf(Math.max(...hours))
  const persona: ClockPersona =
    centre >= 22 || centre <= 3
      ? 'night-owl'
      : centre <= 7
        ? 'early-bird'
        : centre <= 10
          ? 'morning'
          : centre <= 13
            ? 'lunch-break'
            : centre <= 17
              ? 'afternoon'
              : 'evening'
  return { persona, peakHour }
}

const ARCHETYPE_OF: Partial<Record<WrappedKind, Archetype>> = {
  image: 'screenshotter',
  video: 'director',
  audio: 'sound-engineer',
  code: 'scribe',
  document: 'archivist',
  archive: 'packer',
}

/**
 * What a year was mostly made of. Short links count as their own kind of
 * upload. A kind needs 45% of everything to name the year; without one, it
 * was a bit of everything.
 */
export function archetype(
  mix: readonly { kind: WrappedKind; uploads: number }[],
  links: number
): Archetype | null {
  const counts = new Map<WrappedKind | 'link', number>()
  for (const { kind, uploads } of mix)
    counts.set(kind, (counts.get(kind) ?? 0) + uploads)
  counts.set('link', links)
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
  if (total < 3) return null
  const [kind, count] = [...counts].sort((a, b) => b[1] - a[1])[0]
  if (count / total < 0.45) return 'all-rounder'
  if (kind === 'link') return 'courier'
  return ARCHETYPE_OF[kind] ?? 'all-rounder'
}

// Words in nearly every screenshot, interface chrome, and common English.
const STOP_WORDS = new Set(
  `about above after again against all also although always among and another
  any are around because been before being below between both but can cannot
  could did does doing done down during each either else even ever every few
  for from further had has have having her here hers him his how however into
  its itself just last least less like made make many may more most much must
  near need never next not now off often once one only onto other others our
  ours out over own per please rather really same see seen she should since
  some still such than that the their theirs them then there these they this
  those though through thus too under until upon very via was way well were
  what when where whether which while who whom whose why will with within
  without would yet you your yours yourself
  able back being came come could find first get give good got great keep
  know let look new next nothing okay right said say says sure take tell than
  thing things think today told took want went work yeah yes
  http https www com org net html php index page pages home menu file files
  edit view help window tools tool settings search share copy paste close open
  save cancel delete undo redo select button click sign login logout account
  profile tab tabs new reply like likes follow following followers more less
  show hide loading load loaded online offline message messages chat send sent
  today yesterday tomorrow ago min mins minute minutes hour hours day days week
  weeks month months year years january february march april may june july
  august september october november december monday tuesday wednesday thursday
  friday saturday sunday jan feb mar apr jun jul aug sep sept oct nov dec`
    .split(/\s+/)
    .filter(Boolean)
)

/**
 * The words that turned up in the most images, counting each image once.
 * Words need four letters, no digits, and two images to count.
 */
export function topWords(texts: readonly string[], limit = 8) {
  const files = new Map<string, number>()
  for (const text of texts) {
    const seen = new Set<string>()
    for (const [token] of text.toLowerCase().matchAll(/\p{L}[\p{L}'’-]*/gu)) {
      const word = token.replace(/['’-]+$/u, '').replace(/['’]s$/u, '')
      if (word.length < 4 || word.length > 24 || STOP_WORDS.has(word)) continue
      // A run of one letter is OCR noise, not a word.
      if (/^(.)\1+$/u.test(word)) continue
      seen.add(word)
    }
    for (const word of seen) files.set(word, (files.get(word) ?? 0) + 1)
  }
  return [...files]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([word, count]) => ({ word, files: count }))
}

/**
 * Where `mine` places among everyone's upload counts (`mine` included) as a
 * top-percentage band: 1, 5, 10, 25 or 50. Null with fewer than five people
 * to compare, or outside the top half.
 */
export function rankBand(mine: number, counts: readonly number[]) {
  if (mine <= 0 || counts.length < 5) return null
  const ahead = counts.filter((count) => count > mine).length
  const share = (ahead + 1) / counts.length
  const band = [1, 5, 10, 25, 50].find((top) => share <= top / 100)
  return band ? { top: band } : null
}

/** The host a short link sends people to, without `www.`. */
export function linkDomain(target: string) {
  try {
    const host = new URL(target).hostname.toLowerCase()
    return host.startsWith('www.') ? host.slice(4) : host
  } catch {
    return null
  }
}

/**
 * The year Profile's Wrapped button names, from when the account was made,
 * in UTC. The story itself counts uploads before then too, and the
 * browser's own zone.
 */
export function profileWrappedYear(
  createdAt: Date | undefined,
  now = new Date()
) {
  const current = now.getUTCFullYear()
  const first = Math.min(current, (createdAt ?? now).getUTCFullYear())
  const years = Array.from(
    { length: current - first + 1 },
    (_, i) => current - i
  )
  return defaultYear({ year: current, month: now.getUTCMonth() + 1 }, years)
}

/**
 * The year a story opens on: from December, the year that is ending; before
 * that, the one that just ended. A year before the account's first falls
 * forward to the first.
 */
export function defaultYear(
  today: { year: number; month: number },
  years: readonly number[]
) {
  const wanted = today.month >= 12 ? today.year : today.year - 1
  if (years.includes(wanted)) return wanted
  return years[0] ?? today.year
}
