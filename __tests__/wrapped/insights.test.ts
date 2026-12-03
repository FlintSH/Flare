import { describe, expect, it } from 'vitest'

import {
  archetype,
  clockPersona,
  dateOfDay,
  dayOfDate,
  daysInYear,
  defaultYear,
  linkDomain,
  longestStreak,
  profileWrappedYear,
  rankBand,
  topWords,
  weekdayOfDay,
  wrappedKind,
} from '@/lib/wrapped/insights'
import {
  cadence,
  formatHour,
  plural,
  storageComparison,
} from '@/lib/wrapped/story'

const hoursWith = (entries: Record<number, number>) =>
  Array.from({ length: 24 }, (_, hour) => entries[hour] ?? 0)

describe('calendar arithmetic', () => {
  it('knows leap years and maps days both ways', () => {
    expect(daysInYear(2024)).toBe(366)
    expect(daysInYear(2026)).toBe(365)
    expect(daysInYear(2100)).toBe(365)
    expect(dateOfDay(2024, 59)).toBe('2024-02-29')
    expect(dayOfDate(2024, '2024-12-31')).toBe(365)
    // January 1 2026 is a Thursday: Monday is 0.
    expect(weekdayOfDay(2026, 0)).toBe(3)
  })
})

describe('longestStreak', () => {
  it('finds the longest run, including one that reaches the last day', () => {
    const days = Array<number>(365).fill(0)
    days[3] = days[4] = 1
    for (let day = 360; day < 365; day++) days[day] = 2
    expect(longestStreak(2026, days)).toEqual({
      days: 5,
      start: '2026-12-27',
      end: '2026-12-31',
    })
  })

  it('has nothing to say about an empty year', () => {
    expect(longestStreak(2026, Array<number>(365).fill(0))).toBeNull()
  })
})

describe('clockPersona', () => {
  it('names a night owl across midnight', () => {
    expect(clockPersona(hoursWith({ 23: 4, 0: 5, 1: 3, 14: 2 }))).toEqual({
      persona: 'night-owl',
      peakHour: 0,
    })
  })

  it('names the busy stretch of the day', () => {
    expect(clockPersona(hoursWith({ 6: 3, 7: 4 }))?.persona).toBe('early-bird')
    expect(clockPersona(hoursWith({ 12: 5, 13: 2 }))?.persona).toBe(
      'lunch-break'
    )
    expect(clockPersona(hoursWith({ 19: 5, 20: 2 }))?.persona).toBe('evening')
  })

  it('needs three uploads to call it a habit', () => {
    expect(clockPersona(hoursWith({ 2: 2 }))).toBeNull()
  })
})

describe('archetype', () => {
  it('follows the kind with most of the year', () => {
    expect(
      archetype(
        [
          { kind: 'image', uploads: 60 },
          { kind: 'video', uploads: 10 },
        ],
        5
      )
    ).toBe('screenshotter')
    expect(archetype([{ kind: 'code', uploads: 10 }], 0)).toBe('scribe')
  })

  it('calls a link-heavy year a courier and an even one an all-rounder', () => {
    expect(archetype([{ kind: 'image', uploads: 2 }], 9)).toBe('courier')
    expect(
      archetype(
        [
          { kind: 'image', uploads: 4 },
          { kind: 'video', uploads: 4 },
          { kind: 'audio', uploads: 4 },
        ],
        0
      )
    ).toBe('all-rounder')
    expect(archetype([{ kind: 'image', uploads: 2 }], 0)).toBeNull()
  })
})

describe('wrappedKind', () => {
  it('reads the real name as well as the stored type', () => {
    expect(wrappedKind('shot.png', 'image/png')).toBe('image')
    expect(wrappedKind('deploy.ts', 'application/octet-stream')).toBe('code')
    expect(wrappedKind('notes.txt', 'text/plain')).toBe('document')
    expect(wrappedKind('report.pdf', 'application/pdf')).toBe('document')
    expect(wrappedKind('backup.zip', 'application/zip')).toBe('archive')
    expect(wrappedKind('thing.bin', 'application/octet-stream')).toBe('other')
  })
})

describe('topWords', () => {
  it('counts each image once and drops chrome, stop words and noise', () => {
    const words = topWords([
      'Deploy failed: error error ERROR in build.\nhttps://example.com File Edit View',
      'deploy succeeded after the error was fixed',
      'Error budget review, deploy window, aaaa 2026',
      'Lunch menu',
    ])
    expect(words).toEqual([
      { word: 'deploy', files: 3 },
      { word: 'error', files: 3 },
    ])
  })
})

describe('rankBand', () => {
  it('places a count among everyone', () => {
    const counts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 100]
    expect(rankBand(100, counts)).toEqual({ top: 10 })
    expect(rankBand(8, counts)).toEqual({ top: 50 })
    expect(rankBand(2, counts)).toBeNull()
  })

  it('stays quiet with too few people to compare', () => {
    expect(rankBand(50, [50, 1, 2])).toBeNull()
    expect(rankBand(0, [0, 1, 2, 3, 4, 5])).toBeNull()
  })
})

describe('linkDomain', () => {
  it('names the host without www', () => {
    expect(linkDomain('https://www.GitHub.com/FlintSH/Flare')).toBe(
      'github.com'
    )
    expect(linkDomain('not a url')).toBeNull()
  })
})

describe('defaultYear', () => {
  it('opens on the ending year in December and the last one before', () => {
    expect(defaultYear({ year: 2026, month: 12 }, [2026, 2025])).toBe(2026)
    expect(defaultYear({ year: 2026, month: 6 }, [2026, 2025])).toBe(2025)
  })

  it('names the button’s year from when the account was made', () => {
    const december = new Date('2026-12-03T00:00:00Z')
    const june = new Date('2026-06-03T00:00:00Z')
    expect(profileWrappedYear(new Date('2024-01-01'), december)).toBe(2026)
    expect(profileWrappedYear(new Date('2024-01-01'), june)).toBe(2025)
    expect(profileWrappedYear(new Date('2026-02-01'), june)).toBe(2026)
    expect(profileWrappedYear(undefined, june)).toBe(2026)
  })

  it('opens on the current year for an account that just started', () => {
    expect(defaultYear({ year: 2026, month: 3 }, [2026])).toBe(2026)
  })
})

describe('story words', () => {
  it('compares storage with floppy disks, then DVDs', () => {
    expect(storageComparison(0)).toBeNull()
    expect(storageComparison(1_000_000)).toMatch(/single floppy/)
    expect(storageComparison(1_474_560 * 10)).toBe(
      'That would fill 10 floppy disks.'
    )
    expect(storageComparison(470_000_000_000)).toBe('That would fill 100 DVDs.')
  })

  it('turns views into a rhythm', () => {
    const day = 86_400_000
    expect(cadence(24, day)).toBe('every hour')
    expect(cadence(96, day)).toBe('every 15 minutes')
    expect(cadence(10, 30 * day)).toBe('every 3 days')
    expect(cadence(0, day)).toBeNull()
  })

  it('formats hours and plurals', () => {
    expect(formatHour(0)).toBe('12 AM')
    expect(formatHour(13)).toBe('1 PM')
    expect(plural(1, 'file')).toBe('1 file')
    expect(plural(1200, 'file')).toBe('1,200 files')
  })
})
