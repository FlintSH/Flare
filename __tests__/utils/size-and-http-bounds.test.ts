import { describe, expect, it } from 'vitest'

import { parseByteRange } from '@/lib/http/byte-range'
import { pageWindow } from '@/lib/http/pagination'
import { formatBytes, formatFileSize } from '@/lib/utils/size'

describe('formally verified file/http/size boundary behavior', () => {
  it('clamps negative, non-finite, and oversized decimals in formatFileSize and formatBytes', () => {
    expect(formatFileSize(1, -3)).toBe('1 MB')
    expect(formatFileSize(1, 150)).toMatch(/^1\.0+ MB$/)
    expect(formatFileSize(-5)).toBe('0 B')
    expect(formatFileSize(Number.NaN)).toBe('0 B')
    expect(formatBytes(0.5)).toBe('0.5 B')
    expect(formatBytes(-10)).toBe('0 B')
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B')
    expect(formatBytes(1e20, -2)).not.toContain('undefined')
    expect(formatBytes(1024, 150)).toBe('1 KB')
  })

  it('treats negative or non-finite resource sizes as unsatisfiable byte ranges', () => {
    expect(parseByteRange('bytes=-1', -1)).toBe('unsatisfiable')
    expect(parseByteRange('bytes=0-0', -1)).toBe('unsatisfiable')
    expect(parseByteRange('bytes=-1', Number.NaN)).toBe('unsatisfiable')
  })

  it('keeps pagination counts non-negative even for negative totals or bad limits', () => {
    expect(
      pageWindow(
        -5,
        { page: 1, limit: 10 },
        { defaultLimit: 10, maxLimit: 100 }
      )
    ).toEqual({ page: 1, pages: 0, limit: 10, skip: 0 })
    expect(
      pageWindow(25, { page: 0, limit: 0 }, { defaultLimit: -1, maxLimit: 0 })
    ).toEqual({ page: 1, pages: 25, limit: 1, skip: 0 })
  })
})
