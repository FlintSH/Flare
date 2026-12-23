import { describe, expect, it } from 'vitest'

import {
  exportEntryNamer,
  fitDisk,
  folderNamer,
} from '@/lib/files/export-entry-names'

const day = (date: string) => new Date(`${date}T12:00:00Z`)

function nameAll(names: string[], date = '2026-10-01') {
  const next = exportEntryNamer()
  return names.map((name) => next({ name, uploadedAt: day(date) }))
}

describe('names for files in folders', () => {
  it('counts a repeated name in each folder by itself', () => {
    const place = folderNamer()
    expect([
      place('', 'a.txt'),
      place('Work', 'a.txt'),
      place('Work', 'A.txt'),
      place('Work/2026', 'a.txt'),
      place('', 'a.txt'),
    ]).toEqual([
      'a.txt',
      'Work/a.txt',
      'Work/A (2).txt',
      'Work/2026/a.txt',
      'a (2).txt',
    ])
  })

  it('gives no file the path of a folder', () => {
    const place = folderNamer(['Trip', 'Trip/notes.v1', 'Trip/notes (2).v1'])
    expect([
      place('', 'trip'),
      place('Trip', 'Notes.v1'),
      place('Trip', 'trip'),
      place('Trip', 'notes.v1'),
    ]).toEqual([
      'trip (2)',
      'Trip/Notes (3).v1',
      'Trip/trip',
      'Trip/notes (4).v1',
    ])
  })

  it('gives every file a name that can lie in a folder', () => {
    const place = folderNamer()
    expect(
      ['.', '..', '...', 'a/b\\c.txt', '\n', ' '].map((name) => place('', name))
    ).toEqual([
      'download',
      'download (2)',
      'download (3)',
      'c.txt',
      'download (4)',
      ' ',
    ])
  })
})

describe('names that fit a disk', () => {
  const x = (count: number) => 'x'.repeat(count)

  it.each([
    ['is short enough', `${x(196)}.txt`, `${x(196)}.txt`],
    ['is one byte too long', `${x(197)}.txt`, `${x(196)}.txt`],
    ['has the most characters Flare takes', `${x(251)}.txt`, `${x(196)}.txt`],
    ['has no extension', x(255), x(200)],
    [
      'only looks as if it had one',
      `${x(180)}. ${x(70)}`,
      `${x(180)}. ${x(18)}`,
    ],
    ['is all extension', `.${x(254)}`, `.${x(199)}`],
    ['is made of spaces', ' '.repeat(255), ' '.repeat(200)],
    // Three bytes each, four, and one with a sign on top of it.
    ['is Japanese', `${'日'.repeat(250)}.jpeg`, `${'日'.repeat(65)}.jpeg`],
    ['is all smiles', `${'😀'.repeat(120)}.gif`, `${'😀'.repeat(49)}.gif`],
    ['has a Japanese extension', `${x(240)}.日本`, `${x(193)}.日本`],
  ])(
    'keeps the beginning and the extension of a name that %s',
    (_, name, fit) => {
      expect(fitDisk(name)).toBe(fit)
      expect(Buffer.byteLength(fit)).toBeLessThanOrEqual(200)
    }
  )

  it('numbers the ones that are the same once they are cut', () => {
    const place = folderNamer([], fitDisk)
    expect(
      ['a', 'b', 'c'].map((end) => place('Trip', `${x(240)}${end}.txt`))
    ).toEqual([
      `Trip/${x(196)}.txt`,
      `Trip/${x(196)} (2).txt`,
      `Trip/${x(196)} (3).txt`,
    ])
  })
})

describe('data export entry names', () => {
  it('numbers repeated names per day, ignoring case', () => {
    const next = exportEntryNamer()
    expect(
      [
        ['report.pdf', '2026-10-01'],
        ['report.pdf', '2026-10-01'],
        ['Report.PDF', '2026-10-01'],
        ['report.pdf', '2026-10-02'],
        ['notes', '2026-10-01'],
        ['notes', '2026-10-01'],
      ].map(([name, date]) => next({ name, uploadedAt: day(date) }))
    ).toEqual([
      'files/2026-10-01/report.pdf',
      'files/2026-10-01/report (2).pdf',
      'files/2026-10-01/Report (3).PDF',
      'files/2026-10-02/report.pdf',
      'files/2026-10-01/notes',
      'files/2026-10-01/notes (2)',
    ])
  })

  it('skips numbers that a literal file name already uses', () => {
    expect(
      nameAll(['report.pdf', 'report (2).pdf', 'report.pdf', 'report.pdf'])
    ).toEqual([
      'files/2026-10-01/report.pdf',
      'files/2026-10-01/report (2).pdf',
      'files/2026-10-01/report (3).pdf',
      'files/2026-10-01/report (4).pdf',
    ])
    expect(nameAll(['report.pdf', 'report.pdf', 'report (2).pdf'])).toEqual([
      'files/2026-10-01/report.pdf',
      'files/2026-10-01/report (2).pdf',
      'files/2026-10-01/report (2) (2).pdf',
    ])
  })

  it('names thousands of repeated files with about one lookup each', () => {
    const count = 4_000
    const has = Set.prototype.has
    let lookups = 0
    // Counts the namer's lookups; nothing else runs during this loop.
    Set.prototype.has = function (this: Set<unknown>, value: unknown) {
      lookups++
      return has.call(this, value)
    }
    let names: string[]
    try {
      names = nameAll(Array.from({ length: count }, () => 'report.pdf'))
    } finally {
      Set.prototype.has = has
    }
    expect(names[0]).toBe('files/2026-10-01/report.pdf')
    expect(names[count - 1]).toBe(`files/2026-10-01/report (${count}).pdf`)
    expect(new Set(names).size).toBe(count)
    // Restarting the search at 1 for every file took count * (count + 1) / 2.
    expect(lookups).toBeLessThanOrEqual(2 * count)
  })
})
