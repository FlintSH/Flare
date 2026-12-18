import { describe, expect, it, vi } from 'vitest'

import { loadArchiveListing } from '@/components/archives/archive-utils'
import { timeLeft } from '@/components/settings/indexing-numbers'

describe('archive listing abort during retry sleep', () => {
  it('rejects immediately without waiting when signal aborts before sleep starts', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const reason = new DOMException('Aborted', 'AbortError')
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => {
        // Simulate an abort arriving while the 429 body is read, before sleep() is entered.
        const response = Response.json(
          { error: 'Busy' },
          { status: 429, headers: { 'Retry-After': '60' } }
        )
        const originalJson = response.json.bind(response)
        response.json = async () => {
          const data = await originalJson()
          controller.abort(reason)
          return data
        }
        return response
      })

    try {
      const loading = loadArchiveListing(
        'archive-1',
        { kind: 'owner' },
        { signal: controller.signal, onUpdate: () => {} }
      )
      await expect(loading).rejects.toBe(reason)
      // No pending 60-second timer was scheduled and no second request was sent.
      expect(vi.getTimerCount()).toBe(0)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('indexing-numbers timeLeft', () => {
  it('returns null for non-finite rates, non-positive rates, or negative/non-finite file counts', () => {
    expect(timeLeft(10, 0)).toBeNull()
    expect(timeLeft(10, -5)).toBeNull()
    expect(timeLeft(10, Number.NaN)).toBeNull()
    expect(timeLeft(10, Number.POSITIVE_INFINITY)).toBeNull()
    expect(timeLeft(-1, 5)).toBeNull()
    expect(timeLeft(Number.NaN, 5)).toBeNull()
    expect(timeLeft(Number.POSITIVE_INFINITY, 5)).toBeNull()
    expect(timeLeft(10, 20)).toBe('under a minute')
    expect(timeLeft(120, 2)).toBe('about 60 minutes')
  })
})
