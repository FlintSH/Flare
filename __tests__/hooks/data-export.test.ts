// @vitest-environment jsdom
import { createElement } from 'react'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProfileExport } from '@/components/profile/export'

import type { PreparedExport } from '@/lib/users/export-shared'

import {
  PREPARED_EXPORT_URL,
  WATCH_MS,
  exportDownloadUrl,
} from '@/hooks/use-data-export'

const server = vi.hoisted(() => ({
  export: null as PreparedExport | null,
  requests: [] as string[],
  refuse: null as { status: number; error: string } | null,
  refuseChecks: false,
  bodies: [] as unknown[],
  toast: vi.fn(),
}))

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: server.toast }),
}))

function prepared(overrides: Partial<PreparedExport> = {}): PreparedExport {
  return {
    id: 'export-1',
    status: 'running',
    waiting: false,
    retrying: false,
    stage: 'files',
    files: 5,
    filesDone: 0,
    bytes: 10 * 1024 * 1024,
    bytesDone: 0,
    current: null,
    skipped: 0,
    size: null,
    createdAt: '2026-12-06T12:00:00.000Z',
    finishedAt: null,
    expiresAt: null,
    error: null,
    ...overrides,
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

/** Answers the export routes from `server`, as Flare would. */
async function answer(input: RequestInfo | URL, init?: RequestInit) {
  const method = init?.method ?? 'GET'
  const url = new URL(String(input), 'https://flare.test')
  server.requests.push(`${method} ${url.pathname}`)
  expect(url.pathname).toBe(PREPARED_EXPORT_URL)
  if ((method !== 'GET' || server.refuseChecks) && server.refuse)
    return json({ error: server.refuse.error }, server.refuse.status)
  // As Flare does: only the export the page names is replaced or deleted.
  const shown =
    server.export?.status === 'ready' || server.export?.status === 'failed'
  if (method === 'POST') {
    const { replaces } = JSON.parse(String(init?.body))
    server.bodies.push({ replaces })
    if (server.export && (!shown || server.export.id !== replaces))
      return json({ export: server.export })
    server.export = prepared({ id: 'export-2', status: 'queued', stage: null })
    return json({ export: server.export }, 202)
  }
  if (method === 'DELETE') {
    if (server.export?.id === url.searchParams.get('id')) server.export = null
    return json({ export: server.export })
  }
  return json({ export: server.export })
}

/** Lets the page's next check run and its answer arrive. */
async function nextCheck() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WATCH_MS)
  })
}

async function show() {
  render(createElement(ProfileExport))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  server.export = null
  server.requests = []
  server.refuse = null
  server.refuseChecks = false
  server.bodies = []
  server.toast.mockReset()
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('preparing a data export on the profile page', () => {
  it('starts an export and follows it while it runs', async () => {
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.requests).toContain(`POST ${PREPARED_EXPORT_URL}`)
    expect(screen.getByText('Getting ready…')).toBeTruthy()
    expect(screen.getByText('You can leave this page.')).toBeTruthy()

    server.export = prepared({
      filesDone: 2,
      bytesDone: 5 * 1024 * 1024,
      current: 'holiday.jpg',
    })
    await nextCheck()
    expect(screen.getByText('Adding your files')).toBeTruthy()
    expect(screen.getByText('5 MB of 10 MB')).toBeTruthy()
    expect(
      screen.getByText(/^2 of 5 files · You can leave this page\.$/)
    ).toBeTruthy()
    expect(
      screen.getByRole('progressbar', { name: 'Export progress' })
    ).toBeTruthy()

    server.export = prepared({ filesDone: 3, current: 'notes.txt' })
    await nextCheck()
    const names = screen
      .getByRole('list', { name: 'Files being added' })
      .querySelectorAll('li')
    expect([...names].map((item) => item.textContent)).toEqual([
      'notes.txt',
      'holiday.jpg',
    ])
  })

  it('offers the finished ZIP as a plain download, and deletes it on request', async () => {
    server.export = prepared({
      status: 'ready',
      stage: null,
      filesDone: 5,
      skipped: 1,
      size: 3 * 1024 * 1024,
      expiresAt: '2026-12-09T12:00:00.000Z',
    })
    await show()

    expect(screen.getByText('Your export is ready')).toBeTruthy()
    expect(screen.getByText(/^3 MB · 4 files · available until/)).toBeTruthy()
    expect(screen.getByText(/1 file was missing from storage/)).toBeTruthy()
    const download = screen.getByRole('link', { name: 'Download' })
    // The browser saves it as it arrives; nothing is held in page memory.
    expect(download.getAttribute('href')).toBe(exportDownloadUrl('export-1'))
    expect(download.hasAttribute('download')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.requests).toContain(`DELETE ${PREPARED_EXPORT_URL}`)
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('stops following an export once it is ready', async () => {
    server.export = prepared()
    await show()
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await nextCheck()
    expect(screen.getByText('Your export is ready')).toBeTruthy()

    const asked = server.requests.length
    await nextCheck()
    await nextCheck()
    expect(server.requests).toHaveLength(asked)
  })

  it('cancels an export being prepared, and a check already sent cannot bring it back', async () => {
    server.export = prepared({ current: 'big.mov' })
    let release!: () => void
    await show()
    // The next check stalls until after the cancellation is answered.
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve))
      return json({ export: prepared({ current: 'big.mov' }) }, 200)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_MS)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.requests).toContain(`DELETE ${PREPARED_EXPORT_URL}`)
    await act(async () => {
      release()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
    expect(screen.queryByText('big.mov')).toBeNull()
  })

  it('shows why an export failed and starts it again', async () => {
    server.export = prepared({
      status: 'failed',
      stage: null,
      error: 'The export stopped before it finished.',
    })
    await show()

    expect(screen.getByRole('alert').textContent).toBe(
      'The export stopped before it finished.'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.requests).toContain(`POST ${PREPARED_EXPORT_URL}`)
    expect(screen.getByText('Getting ready…')).toBeTruthy()
  })

  it('reports a refused start with the server’s reason', async () => {
    server.refuse = { status: 403, error: 'Permission denied' }
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(server.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Couldn’t start the export',
        description: 'Permission denied',
        variant: 'destructive',
      })
    )
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('looks again at a ready export on coming back, and drops one that is gone', async () => {
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await show()
    expect(screen.getByText('Your export is ready')).toBeTruthy()

    // Deleted in another tab, or expired, while this one was in the background.
    server.export = null
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText('Your export is ready')).toBeNull()
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('looks again when a ready export runs out', async () => {
    server.export = prepared({
      status: 'ready',
      stage: null,
      filesDone: 5,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    await show()
    server.export = null
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000)
    })
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('asks once at a time, however often the page comes back into view', async () => {
    server.export = prepared()
    await show()
    let release!: () => void
    vi.mocked(fetch).mockImplementationOnce(async (input, init) => {
      await new Promise<void>((resolve) => (release = resolve))
      return answer(input, init)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WATCH_MS)
    })
    const asked = server.requests.length
    await act(async () => {
      for (let i = 0; i < 3; i++)
        document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.requests).toHaveLength(asked)

    await act(async () => {
      release()
      await vi.advanceTimersByTimeAsync(0)
    })
    // One loop carries on: one check a second, not four.
    const before = server.requests.length
    await nextCheck()
    await nextCheck()
    expect(server.requests.length - before).toBe(2)
  })

  it('stops asking once the session can’t see the export any more', async () => {
    server.export = prepared()
    await show()
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    await nextCheck()
    const asked = server.requests.length
    await nextCheck()
    await nextCheck()
    expect(server.requests).toHaveLength(asked)
    expect(
      screen.getByText(/Sign in again to keep this page up to date\./)
    ).toBeTruthy()
  })

  it('follows the export again on focus after signing in elsewhere', async () => {
    server.export = prepared()
    await show()
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    await nextCheck()
    expect(screen.getByText(/Sign in again/)).toBeTruthy()
    server.refuse = null
    server.refuseChecks = false
    server.export = prepared({ current: 'holiday.jpg' })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText(/Sign in again/)).toBeNull()
    expect(screen.getByText('holiday.jpg')).toBeTruthy()
    // And keeps following it.
    server.export = prepared({ current: 'lake.mov' })
    await nextCheck()
    expect(screen.getByText('lake.mov')).toBeTruthy()
  })

  it('turns off a ready export’s buttons once access is known to be gone', async () => {
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await show()
    server.refuse = { status: 403, error: 'Permission denied' }
    server.refuseChecks = true
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(
      screen.getByText(/You no longer have access to exports/)
    ).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Download' })).toBeNull()
    for (const name of ['Download', 'Delete'])
      expect(
        (screen.getByRole('button', { name }) as HTMLButtonElement).disabled
      ).toBe(true)
  })

  it('keeps trying after a delete the outage outlasted, until Flare answers', async () => {
    server.export = prepared({
      status: 'ready',
      stage: null,
      filesDone: 5,
      expiresAt: '2026-12-20T12:00:00.000Z',
    })
    await show()
    // The delete goes through, but nothing reaches the page for 45 seconds.
    server.export = null
    vi.mocked(fetch).mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    await act(async () => {
      screen.getByRole('button', { name: 'Delete' }).click()
      await vi.advanceTimersByTimeAsync(45_000)
    })
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    vi.mocked(fetch).mockImplementation(answer)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.queryByText('Your export is ready')).toBeNull()
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('stops looking again once a failed start finds the session gone', async () => {
    await show()
    vi.mocked(fetch).mockImplementationOnce(async () => {
      throw new TypeError('Failed to fetch')
    })
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    await act(async () => {
      screen.getByRole('button', { name: 'Export all data' }).click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText(/Sign in again/)).toBeTruthy()
    const sent = server.requests.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(40_000)
    })
    expect(server.requests.length).toBe(sent)
  })

  it('clears the file names when a failed run starts over', async () => {
    server.export = prepared({ current: 'holiday.jpg' })
    await show()
    expect(screen.getByText('holiday.jpg')).toBeTruthy()
    server.export = prepared({ status: 'queued', stage: null, current: null })
    await nextCheck()
    expect(screen.queryByText('holiday.jpg')).toBeNull()
    expect(screen.getByText('Getting ready…')).toBeTruthy()
  })

  it('waits for the first answer before offering to start, retrying a failed one', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await show()
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    // Starting now could replace the ready export it couldn't see.
    expect(
      (
        screen.getByRole('button', {
          name: 'Export all data',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.getByText('Your export is ready')).toBeTruthy()
  })

  it('names the export on screen, so a stale page shows the newer one instead', async () => {
    await show()
    // Another tab started and finished an export this page never saw.
    server.export = prepared({ id: 'elsewhere', status: 'ready', stage: null })
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.bodies).toEqual([{ replaces: null }])
    expect(screen.getByText('Your export is ready')).toBeTruthy()
    expect(
      screen.getByRole('link', { name: 'Download' }).getAttribute('href')
    ).toBe(exportDownloadUrl('elsewhere'))
  })

  it('says why an export is waiting, and when it is trying again', async () => {
    server.export = prepared({ status: 'queued', stage: null, waiting: true })
    await show()
    expect(
      screen.getByText('Waiting for other exports to finish…')
    ).toBeTruthy()
    server.export = prepared({ status: 'queued', stage: null, retrying: true })
    await nextCheck()
    expect(screen.getByText('Trying again…')).toBeTruthy()
  })

  it('keeps following a new export when an older check fails late', async () => {
    server.export = prepared({ current: 'big.mov' })
    await show()
    let refuse!: () => void
    vi.mocked(fetch).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (refuse = resolve))
      return json({ error: 'Unauthorized' }, 401)
    })
    await nextCheck()
    // Cancelled and started again while that check was on its way.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Getting ready…')).toBeTruthy()
    await act(async () => {
      refuse()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText(/Sign in again/)).toBeNull()
    // It keeps following the new export.
    server.export = prepared({ id: 'export-2', current: 'holiday.jpg' })
    await nextCheck()
    await nextCheck()
    expect(screen.getByText('holiday.jpg')).toBeTruthy()
  })

  it('gives up on a check that never answers and keeps looking', async () => {
    server.export = prepared({ current: 'big.mov' })
    await show()
    vi.mocked(fetch).mockImplementationOnce(
      (_input, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          )
        )
    )
    await nextCheck()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    server.export = prepared({ current: 'holiday.jpg' })
    await nextCheck()
    expect(screen.getByText('holiday.jpg')).toBeTruthy()
  })

  it('turns the buttons back on when a start never answers', async () => {
    await show()
    vi.mocked(fetch).mockImplementationOnce(
      (_input, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          )
        )
    )
    // It went through, though its answer never came back.
    server.export = prepared({ status: 'queued', stage: null })
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(server.toast).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'Flare didn’t answer in time.' })
    )
    // The check that follows shows where it got to, and Cancel works.
    expect(screen.getByText('Getting ready…')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
  })

  it('finds a start that went through after the first look', async () => {
    await show()
    vi.mocked(fetch).mockImplementationOnce(
      (_input, init) =>
        new Promise((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          )
        )
    )
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    // The first look still found nothing; the start lands just after.
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
    server.export = prepared({ status: 'queued', stage: null })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    expect(screen.getByText('Getting ready…')).toBeTruthy()
  })

  it('says to sign in again when a start finds the session gone', async () => {
    await show()
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(server.toast).toHaveBeenCalled()
    expect(
      screen.getByText('Sign in again to keep this page up to date.')
    ).toBeTruthy()
    // Starting can't work until then.
    expect(
      (
        screen.getByRole('button', {
          name: 'Export all data',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
  })

  it('keeps trying while it says so, and finds a start once Flare answers', async () => {
    await show()
    // The start's answer is lost, and so is every check for a while.
    vi.mocked(fetch).mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000)
    })
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    // Back after the last scheduled look; the start had gone through.
    vi.mocked(fetch).mockImplementation(answer)
    server.export = prepared({ status: 'queued', stage: null })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.getByText('Getting ready…')).toBeTruthy()
    expect(screen.queryByText(/Can’t reach Flare right now/)).toBeNull()
  })

  it('finds a start a proxy timed out that went through later', async () => {
    await show()
    vi.mocked(fetch).mockResolvedValueOnce(
      json({ error: 'Gateway Timeout' }, 504)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
    server.export = prepared({ status: 'queued', stage: null })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    expect(screen.getByText('Getting ready…')).toBeTruthy()
  })

  it('stops looking once the card goes away mid-start', async () => {
    const { unmount } = render(createElement(ProfileExport))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    let reply: (response: Response) => void = () => {}
    vi.mocked(fetch).mockImplementationOnce(
      () => new Promise<Response>((resolve) => (reply = resolve))
    )
    fireEvent.click(screen.getByRole('button', { name: 'Export all data' }))
    unmount()
    const sent = server.requests.length
    await act(async () => {
      reply(json({ error: 'Gateway Timeout' }, 504))
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(server.requests.length).toBe(sent)
  })

  it('looks again on focus when nothing is being prepared', async () => {
    await show()
    // Started in another tab.
    server.export = prepared({ status: 'queued', stage: null })
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Getting ready…')).toBeTruthy()
  })

  it('ignores a check that left while a delete was on its way', async () => {
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await show()
    let answerDelete!: () => void
    let answerCheck!: () => void
    vi.mocked(fetch)
      .mockImplementationOnce(async (input, init) => {
        await new Promise<void>((resolve) => (answerDelete = resolve))
        return answer(input, init)
      })
      .mockImplementationOnce(async (input, init) => {
        // Read before the delete landed: still the ready export.
        const stale = json({ export: server.export })
        await new Promise<void>((resolve) => (answerCheck = resolve))
        void input
        void init
        return stale
      })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      answerDelete()
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      answerCheck()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText('Your export is ready')).toBeNull()
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })

  it('says so when Flare can’t be reached, and when access is gone', async () => {
    server.export = prepared()
    await show()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await nextCheck()
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    // It keeps looking, and the message goes once an answer arrives.
    await nextCheck()
    expect(screen.queryByText(/Can’t reach Flare right now/)).toBeNull()

    server.refuse = { status: 403, error: 'Permission denied' }
    server.refuseChecks = true
    await nextCheck()
    expect(
      screen.getByText(/You no longer have access to exports/)
    ).toBeTruthy()
  })

  it('stops looking at an expired export once the session has ended', async () => {
    server.export = prepared({
      status: 'ready',
      stage: null,
      filesDone: 5,
      expiresAt: new Date(Date.now() + 1_000).toISOString(),
    })
    await show()
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    expect(
      screen.getByText('Sign in again to keep this page up to date.')
    ).toBeTruthy()
    const asked = server.requests.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(server.requests).toHaveLength(asked)
  })

  it('keeps the start button off when the first check is refused', async () => {
    server.refuse = { status: 401, error: 'Unauthorized' }
    server.refuseChecks = true
    await show()
    expect(
      screen.getByText('Sign in again to keep this page up to date.')
    ).toBeTruthy()
    // An export it couldn't see might be replaced by starting another.
    expect(
      (
        screen.getByRole('button', {
          name: 'Export all data',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
    const asked = server.requests.length
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(server.requests).toHaveLength(asked)

    // Signed in again in another tab, then back here.
    server.refuse = null
    server.refuseChecks = false
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(
      (
        screen.getByRole('button', {
          name: 'Export all data',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false)
    expect(screen.queryByText(/Sign in again/)).toBeNull()
  })

  it('names other refusals plainly instead of asking to sign in', async () => {
    server.export = prepared()
    await show()
    server.refuse = { status: 404, error: 'Not found' }
    server.refuseChecks = true
    await nextCheck()
    expect(
      screen.getByText(/Couldn’t check on your export\. Reload the page/)
    ).toBeTruthy()
  })

  it('tries again after a ready export’s look-in can’t reach Flare', async () => {
    server.export = prepared({ status: 'ready', stage: null, filesDone: 5 })
    await show()
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    server.export = null
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText(/Can’t reach Flare right now/)).toBeTruthy()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(screen.queryByText(/Can’t reach Flare right now/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Export all data' })).toBeTruthy()
  })
})
