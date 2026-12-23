import { describe, expect, it } from 'vitest'

import { typeFromName } from '@/lib/files/name-types'

describe('typeFromName', () => {
  it.each([
    ['notes.md', 'text/markdown'],
    ['README.MD', 'text/markdown'],
    ['logo.svg', 'image/svg+xml'],
    ['backup.2026.json', 'application/json'],
    // The registered type of `.ts` is a video, which code is not.
    ['server.ts', 'text/plain'],
    ['deploy.sh', 'text/plain'],
  ])('knows %s', (name, type) => {
    expect(typeFromName(name)).toBe(type)
  })

  it.each([
    'Makefile',
    '.env',
    'archive.tar.gz',
    'photo.png',
    'notes.md.exe',
    'md',
    '',
  ])('leaves %j to its bytes', (name) => {
    expect(typeFromName(name)).toBeUndefined()
  })

  it.each([
    // An SVG that starts with an XML declaration.
    ['logo.svg', 'application/xml', 'image/svg+xml'],
    ['feed.xml', 'application/xml', 'application/xml'],
    ['notes.md', null, 'text/markdown'],
    ['notes.md', 'application/pdf', undefined],
    ['logo.svg', 'image/png', undefined],
    ['data.json', 'application/gzip', undefined],
  ])('goes by %s unless its bytes, here %s, are another type', (...given) => {
    const [name, detected, type] = given
    expect(typeFromName(name, detected)).toBe(type)
  })
})
