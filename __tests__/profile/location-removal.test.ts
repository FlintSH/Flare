// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { LocationRemoval } from '@/components/profile/uploads/location-removal'

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/toast-error', () => ({ toastError: toast }))
afterEach(() => vi.unstubAllGlobals())

function flip(answer: () => Response) {
  const fetch = vi.fn(async () => answer())
  vi.stubGlobal('fetch', fetch)
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(LocationRemoval, { initial: true })
    )
  )
  const control = screen.getByRole('switch')
  fireEvent.click(control)
  return { fetch, control }
}

it('saves when it is switched', async () => {
  const { fetch, control } = flip(() =>
    Response.json({ data: { removeLocation: false }, success: true })
  )
  await waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('/api/profile/upload-preferences')
  expect(init.method).toBe('PATCH')
  expect(JSON.parse(init.body as string)).toEqual({ removeLocation: false })
  await waitFor(() =>
    expect((control as HTMLButtonElement).disabled).toBe(false)
  )
  expect(control.getAttribute('aria-checked')).toBe('false')
  expect(toast).not.toHaveBeenCalled()
})

it('switches back when it could not be saved', async () => {
  const { control } = flip(() =>
    Response.json({ error: 'No database', success: false }, { status: 500 })
  )
  await waitFor(() => expect(toast).toHaveBeenCalledOnce())
  expect(control.getAttribute('aria-checked')).toBe('true')
})
