// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CustomizationStudio } from '@/components/customization/customization-studio'

import { DEFAULT_CUSTOMIZATION } from '@/lib/customization/schema'

vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: () => {} }),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'u1', name: 'Ada', permissions: ['administrator'] } },
  }),
}))

afterEach(cleanup)

describe('the Show AI agent switch', () => {
  it('is off, previews its line when turned on, and waits for the uploader to be shown', () => {
    render(
      createElement(CustomizationStudio, {
        initialState: DEFAULT_CUSTOMIZATION,
        creditsFooter: true,
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Sharing' }))
    const agent = screen.getByRole<HTMLButtonElement>('switch', {
      name: 'Show AI agent',
    })
    const on = () => agent.getAttribute('aria-checked')
    expect(on()).toBe('false')
    expect(screen.queryByText('via AI agent')).toBeNull()
    fireEvent.click(agent)
    expect(on()).toBe('true')
    expect(screen.getByText('via AI agent')).toBeTruthy()
    // The line stands under the uploader, so it can't be shown alone. The
    // choice is kept for when the uploader is back.
    const uploader = screen.getByRole('switch', { name: 'Show uploader' })
    fireEvent.click(uploader)
    expect(agent.disabled).toBe(true)
    expect(on()).toBe('true')
    expect(screen.queryByText('via AI agent')).toBeNull()
    fireEvent.click(uploader)
    expect(agent.disabled).toBe(false)
    expect(screen.getByText('via AI agent')).toBeTruthy()
  })
})
