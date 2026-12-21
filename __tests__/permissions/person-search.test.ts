// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PersonSearch } from '@/components/roles/person-search'

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: { user: { id: 'admin', name: 'Admin', sessionId: 'admin-browser' } },
  }),
}))

const person = (id: string, name: string) => ({
  id,
  name,
  email: `${id}@example.test`,
  image: null,
  roles: [],
})

/** Lets the slow answer for what was typed arrive. */
let release: (() => void) | null = null

beforeEach(() => {
  release = null
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      const search = new URL(path, 'http://flare.test').searchParams.get(
        'search'
      )
      if (!search)
        return Response.json({
          data: [person('alice', 'Alice'), person('bob', 'Bob')],
        })
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return Response.json({ data: [person('zed', 'Zed')] })
    })
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function show(onPick: (picked: { id: string }) => void) {
  render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(PersonSearch, { label: 'Add people', onPick })
    )
  )
  return screen.getByRole('combobox', { name: 'Add people' })
}

/** Types into the field and waits past its pause before searching. */
async function type(field: HTMLElement, text: string) {
  fireEvent.change(field, { target: { value: text } })
  await act(() => new Promise((resolve) => setTimeout(resolve, 250)))
}

describe('person search', () => {
  it('picks the first person with Enter, and another with the arrows', async () => {
    const onPick = vi.fn()
    const field = show(onPick)
    await screen.findByText('Alice')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onPick).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'alice' })
    )
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onPick).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'bob' })
    )
  })

  it('does nothing on Enter while the people for what is typed are loading', async () => {
    const onPick = vi.fn()
    const field = show(onPick)
    await screen.findByText('Alice')
    await type(field, 'zed')
    await waitFor(() => expect(release).not.toBeNull())
    // The earlier answer is still listed while this one loads.
    expect(screen.getByText('Alice')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()

    await act(async () => release?.())
    await screen.findByText('Zed')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onPick).toHaveBeenCalledTimes(1)
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'zed' }))
  })

  it('does nothing on Enter before the pause after typing ends', async () => {
    const onPick = vi.fn()
    const field = show(onPick)
    await screen.findByText('Alice')
    fireEvent.change(field, { target: { value: 'zed' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onPick).not.toHaveBeenCalled()
  })

  it('never submits the form it sits in', async () => {
    const field = show(() => {})
    await screen.findByText('Alice')
    // False: the key's default, submitting, was prevented.
    expect(fireEvent.keyDown(field, { key: 'Enter' })).toBe(false)
  })
})
