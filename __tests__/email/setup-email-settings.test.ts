// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { EmailSettings } from '@/components/email/email-settings'

import { apiRequest } from '@/lib/client/request'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

vi.mock('@/lib/client/request', () => ({ apiRequest: vi.fn() }))

const config = structuredClone(DEFAULT_EMAIL_CONFIG)
config.verification.mode = 'all_users'
const settings = {
  config,
  passwordConfigured: false,
  managedFields: ['verification.mode'],
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.mocked(apiRequest).mockImplementation(async (path) =>
    path.endsWith('/impact')
      ? { unverifiedUsers: 1, affectedUsers: 1 }
      : settings
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('lets setup save email when the environment requires verification for all users', async () => {
  const onComplete = vi.fn()
  render(createElement(EmailSettings, { setup: true, onComplete }))
  const recovery = await screen.findByText('Password recovery only')
  expect(screen.queryByText('Account features')).toBeNull()

  fireEvent.click(recovery)
  const save = screen.getByRole('button', { name: 'Save and continue' })
  expect(save).toHaveProperty('disabled', true)
  await screen.findByText(/^Unverified accounts: 1/)
  fireEvent.click(
    screen.getByLabelText(/^Apply this requirement to existing users/)
  )
  expect(save).toHaveProperty('disabled', false)

  fireEvent.submit(save.closest('form')!)
  await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce())
  expect(apiRequest).toHaveBeenCalledWith('/api/settings/email', {
    method: 'PUT',
    body: expect.objectContaining({ applyToExisting: true }),
  })
})
