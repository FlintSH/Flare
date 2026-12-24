import { describe, expect, it } from 'vitest'

import * as limits from '@/lib/security/rate-limit'

function request(address: string) {
  return new Request('https://flare.test/api/files', {
    method: 'POST',
    headers: { 'x-real-ip': address },
  })
}

describe('per-process request limits', () => {
  it('refuse the request after each per-minute budget', async () => {
    for (const [limiter, budget, address] of [
      [limits.authLimiter, 5, '198.51.100.80'],
      [limits.setupLimiter, 3, '198.51.100.81'],
      [limits.uploadLimiter, 30, '198.51.100.82'],
      [limits.generalLimiter, 60, '198.51.100.83'],
    ] as const) {
      for (let spent = 0; spent < budget; spent++)
        await limits.rateLimit(request(address), limiter)
      await expect(
        limits.rateLimit(request(address), limiter)
      ).rejects.toMatchObject({ status: 429, headers: { 'Retry-After': '60' } })
    }
  })

  it('tell a refused client to wait one whole window', async () => {
    const limiter = limits.requestLimit('window', 1, 600)
    await limits.rateLimit(request('198.51.100.71'), limiter)
    await expect(
      limits.rateLimit(request('198.51.100.71'), limiter)
    ).rejects.toMatchObject({
      status: 429,
      message: 'Too many requests',
      headers: { 'Retry-After': '600' },
    })
    await limits.rateLimit(request('198.51.100.72'), limiter)
  })
})
