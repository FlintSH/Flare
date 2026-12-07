// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSourceCheck } from '@/components/plugins/use-source-check'

const SOURCE = "export default definePlugin({ name: 'Tag receipts' })"
const READ = {
  ok: true,
  review: { manifest: { name: 'Tag receipts', hooks: [], actions: [] } },
}

const answer = (status: number, body: unknown, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })

describe('checking plugin code as it is typed', () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', fetch)
  })
  afterEach(() => {
    cleanup()
    fetch.mockReset()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('checks the same code again once a refusal for checking too often has passed', async () => {
    fetch
      .mockResolvedValueOnce(
        answer(429, { error: 'Too many requests' }, { 'Retry-After': '3' })
      )
      .mockResolvedValueOnce(answer(200, READ))
    const { result } = renderHook(() => useSourceCheck(SOURCE, null))

    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(result.current.checkError).toBe(
      'Checked too often. Flare checks it again shortly.'
    )
    expect(result.current.checked).toBeNull()

    // Not before the server said to, then without another edit.
    await act(() => vi.advanceTimersByTimeAsync(2_900))
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(result.current.checkError).toBe('')
    expect(result.current.checked).toMatchObject({
      source: SOURCE,
      result: { ok: true },
    })
  })

  it('waits out the limit for code changed meanwhile, then checks only that', async () => {
    fetch
      .mockResolvedValueOnce(
        answer(429, { error: 'Too many requests' }, { 'Retry-After': '60' })
      )
      .mockResolvedValue(answer(200, READ))
    const { result, rerender } = renderHook(
      ({ source }) => useSourceCheck(source, null),
      { initialProps: { source: SOURCE } }
    )
    await act(() => vi.advanceTimersByTimeAsync(500))
    const edited = `${SOURCE}\n`
    rerender({ source: edited })
    // The limit is the account's, so the edit isn't sent to be refused.
    await act(() => vi.advanceTimersByTimeAsync(59_000))
    expect(fetch).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(fetch).toHaveBeenCalledTimes(2)
    const body = JSON.parse(String(fetch.mock.calls[1][1]?.body))
    expect(body.source).toBe(edited)
    expect(result.current.checked?.source).toBe(edited)
    // Nothing else is left waiting to check the old code.
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('says why other refusals failed and leaves the code alone', async () => {
    fetch.mockResolvedValueOnce(
      answer(403, { error: 'You can check only code you wrote.' })
    )
    const { result } = renderHook(() => useSourceCheck(SOURCE, null))
    await act(() => vi.advanceTimersByTimeAsync(500))
    expect(result.current.checkError).toBe('You can check only code you wrote.')
    await act(() => vi.advanceTimersByTimeAsync(120_000))
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
