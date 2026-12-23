import { describe, expect, it } from 'vitest'

import {
  safeJoin,
  sanitizeDisplayName,
  sanitizeFilename,
  validatePathSegment,
  validateStoragePath,
} from '@/lib/security/paths'

describe('security path guards', () => {
  it('sanitizeFilename rejects dot segments and path separators', () => {
    expect(sanitizeFilename('avatar-123.jpg')).toBe('avatar-123.jpg')
    expect(() => sanitizeFilename('.')).toThrow('contains path components')
    expect(() => sanitizeFilename('..')).toThrow('contains path components')
    expect(() => sanitizeFilename('../etc/passwd')).toThrow(
      'contains path components'
    )
    expect(() => sanitizeFilename('')).toThrow('contains path components')
    expect(() => sanitizeFilename('bad name.jpg')).toThrow(
      'contains disallowed characters'
    )
  })

  it('validateStoragePath confines paths to uploads/ and public/', () => {
    expect(validateStoragePath('uploads/u1/file.txt')).toBe(
      'uploads/u1/file.txt'
    )
    expect(validateStoragePath('public/favicon.png')).toBe('public/favicon.png')
    expect(() => validateStoragePath('../secret')).toThrow('Path traversal')
    expect(() => validateStoragePath('/etc/passwd')).toThrow('Path traversal')
    expect(() => validateStoragePath('private/secret.txt')).toThrow(
      'allowed directories'
    )
  })

  it('validatePathSegment allows lowercase alphanumeric only', () => {
    expect(validatePathSegment('abc123')).toBe('abc123')
    expect(() => validatePathSegment('../a')).toThrow('disallowed characters')
    expect(() => validatePathSegment('')).toThrow('disallowed characters')
  })

  it('safeJoin blocks escaping the root directory', () => {
    expect(safeJoin('/tmp/flare', 'sub', 'file.txt')).toBe(
      '/tmp/flare/sub/file.txt'
    )
    expect(() => safeJoin('/tmp/flare', '..', 'outside')).toThrow(
      'escapes root directory'
    )
  })

  it('sanitizeDisplayName strips control characters and traversal dots', () => {
    expect(sanitizeDisplayName('hello\x00world.txt')).toBe('helloworld.txt')
    expect(sanitizeDisplayName('../../')).toBe('download')
    for (const folder of ['', '.', '..', '...'])
      expect(sanitizeDisplayName(folder)).toBe('download')
    expect(sanitizeDisplayName('.env')).toBe('.env')
  })
})
