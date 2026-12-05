import { describe, expect, it, vi } from 'vitest'

describe('the OCR queue', () => {
  it('is one per process, however many copies of its module load', async () => {
    const first = (await import('@/lib/ocr/queue')).ocrQueue
    // As a route bundle and startup each load their own copy.
    vi.resetModules()
    const second = (await import('@/lib/ocr/queue')).ocrQueue
    expect(second).toBe(first)
  })
})
