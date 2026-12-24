// @vitest-environment jsdom
import { type ReactNode, createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Session } from '@/lib/auth/server'
import { keepFirstAnswers } from '@/lib/client/first-answers'

import { useAccountQuery } from '@/hooks/use-account-query'

const ada = { user: { id: 'ada', sessionId: 'browser' } } as Session
const bob = { user: { id: 'bob', sessionId: 'browser' } } as Session
let data: Session
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({ status: 'authenticated', data }),
}))

let seen: unknown[]
const fetchMock = vi.fn<typeof fetch>()
let client: QueryClient

function List({ path }: { path: string }) {
  seen.push(useAccountQuery('list', path).data)
  return null
}
const draw = (children: ReactNode) =>
  render(createElement(QueryClientProvider, { client }, children))
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

beforeEach(() => {
  data = ada
  seen = []
  client = new QueryClient()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => Response.json({ data: ['now'] }))
  vi.spyOn(performance, 'now').mockReturnValue(300)
  keepFirstAnswers({ session: ada, answers: { '/api/tags': ['first'] } })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows an answer that came with the page without asking for it', async () => {
  draw([
    createElement(List, { key: 1, path: '/api/tags' }),
    createElement(List, { key: 2, path: '/api/tags' }),
  ])
  await settle()
  expect(fetchMock).not.toHaveBeenCalled()
  expect(new Set(seen.map(String))).toEqual(new Set(['first']))
})

it('asks again for what is shown later, so a change made elsewhere appears', async () => {
  draw(createElement(List, { path: '/api/tags' })).unmount()
  await settle()
  expect(fetchMock).not.toHaveBeenCalled()
  draw(createElement(List, { path: '/api/tags' }))
  await settle()
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(seen.at(-1)).toEqual(['now'])
})

it('asks when the answer is missing, or 10 seconds old', async () => {
  draw(createElement(List, { path: '/api/folders' }))
  await settle()
  expect(fetchMock).toHaveBeenCalledOnce()

  vi.mocked(performance.now).mockReturnValue(10_000)
  draw(createElement(List, { path: '/api/tags' }))
  await settle()
  expect(fetchMock).toHaveBeenCalledTimes(2)
  expect(seen).not.toContainEqual(['first'])
})

it('never shows one account’s answer to another', async () => {
  const view = draw(createElement(List, { path: '/api/tags' }))
  data = bob
  seen = []
  view.rerender(
    createElement(
      QueryClientProvider,
      { client },
      createElement(List, { path: '/api/tags' })
    )
  )
  await settle()
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(seen).not.toContainEqual(['first'])
  expect(seen.at(-1)).toEqual(['now'])
})
