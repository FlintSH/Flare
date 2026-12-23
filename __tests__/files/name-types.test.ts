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
})
