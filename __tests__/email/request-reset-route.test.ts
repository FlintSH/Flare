import { POST } from '@/app/api/auth/email/request-reset/route'
import { expect, it, vi } from 'vitest'

import { Logger } from '@/lib/logger'

const failure = new Error('database unavailable')
vi.mock('@/lib/email/account', () => ({
  requestPasswordReset: async () => {
    throw failure
  },
}))
vi.mock('@/lib/email/config', () => ({ getEmailConfig: async () => ({}) }))
vi.mock('@/lib/email/links', () => ({ emailLinkAvailable: () => true }))
vi.mock('@/lib/email/rate-limit', () => ({ limitEmailRequest: async () => {} }))
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

it('logs why a reset email was not queued and answers as usual', async () => {
  const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
  const response = await POST(
    new Request('https://flare.test/api/auth/email/request-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'person@example.com' }),
    })
  )
  expect(response.status).toBe(200)
  expect((await response.json()).message).toMatch(
    /^If this address is eligible/
  )
  expect(log).toHaveBeenCalledWith(
    'Password reset email could not be queued',
    failure
  )
})
