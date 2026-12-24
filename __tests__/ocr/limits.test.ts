import { expect, it } from 'vitest'

import { takeOcrRequest } from '@/lib/ocr/limits'

it('refuses the 21st recognition, and gives a refunded one back', async () => {
  const requester = 'ip:203.0.113.50'
  const charges = []
  for (let index = 0; index < 20; index++)
    charges.push(await takeOcrRequest(requester))
  expect(charges.every((charge) => 'refund' in charge)).toBe(true)

  const first = charges[0]
  if (!('refund' in first)) throw new Error('expected a charge')
  await first.refund()
  expect(await takeOcrRequest(requester)).toHaveProperty('refund')
  expect(await takeOcrRequest(requester)).toHaveProperty('retryAfterSeconds')
})
