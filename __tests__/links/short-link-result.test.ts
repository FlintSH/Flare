// @vitest-environment jsdom
import { createElement } from 'react'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { showShortLink } from '@/components/links/short-link-result'
import { Toaster } from '@/components/ui/toaster'

vi.mock('@/components/dashboard/upload-progress', () => ({
  UploadProgress: () => null,
}))

const made = { id: 'one', link: 'https://example.test/u/abc', copied: false }

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('quick short links', () => {
  it.each([true, false])(
    'retries the copy without another request (can manage: %s)',
    async (viewLinks) => {
      const writeText = vi.fn().mockResolvedValue(undefined)
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      vi.stubGlobal('navigator', { clipboard: { writeText } })
      render(createElement(Toaster))
      act(() => showShortLink(made, viewLinks))
      expect(await screen.findByText(made.link)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
      expect(await screen.findByText('Short link copied')).toBeTruthy()
      expect(writeText).toHaveBeenCalledWith(made.link)
      expect(fetch).not.toHaveBeenCalled()
      expect(Boolean(screen.queryByRole('button', { name: 'Manage' }))).toBe(
        viewLinks
      )
    }
  )
  it('keeps the complete address available without clipboard or Links access', async () => {
    vi.stubGlobal('navigator', {})
    render(createElement(Toaster))
    act(() => showShortLink(made, false))
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }))
    expect(await screen.findByText('Select the link to copy it')).toBeTruthy()
    expect(screen.getByText(made.link)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull()
  })
})
