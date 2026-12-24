// @vitest-environment jsdom
import { createElement } from 'react'

import type { FileType } from '@/types/components/file'
import { ExpiryAction } from '@/types/events'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FilesSheet } from '@/components/file/sheet/files-sheet'

const harness = vi.hoisted(() => ({
  toast: vi.fn(),
  libraryChanged: vi.fn(async () => {}),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'owner',
        permissions: ['files.share', 'files.update', 'files.delete'],
      },
    },
  }),
}))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('@/hooks/use-toast', () => ({
  toast: harness.toast,
  useToast: () => ({ toast: harness.toast }),
}))
vi.mock('@/lib/library/changes', () => ({
  libraryChanged: harness.libraryChanged,
}))

const file = (name: string, changes: Partial<FileType> = {}): FileType => ({
  id: name,
  name: `${name}.png`,
  urlPath: `/Ab3dE/${name}.png`,
  mimeType: 'image/png',
  visibility: 'PUBLIC',
  hasPassword: false,
  size: 1,
  uploadedAt: '2026-10-01T00:00:00.000Z',
  views: 0,
  downloads: 0,
  ...changes,
})

interface Asked {
  method: string
  path: string
  body?: Record<string, unknown>
}
/** Every request sent, in order. */
let asked: Asked[]
/** How the server answers for a file, by id; it saves the rest. */
let answers: Record<string, (request: Asked) => Response | Promise<Response>>

const refuse = (status: number, error: string) => () =>
  Response.json({ error }, { status })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

/** An answer the test gives by hand, to look at the sheet while it waits. */
function held() {
  let give = () => {}
  const answer = new Promise<Response>((resolve) => {
    give = () => resolve(Response.json({ data: { visibility: 'PRIVATE' } }))
  })
  return { answer: () => answer, give: () => act(async () => give()) }
}

const onClose = vi.fn()
const onChanged = vi.fn()
const open = (...files: FileType[]) =>
  render(createElement(FilesSheet, { files, onClose, onChanged }))
/** The files the sheet last handed back, as `name access`. */
const handedBack = () =>
  (onChanged.mock.lastCall![0] as FileType[]).map(
    (entry) => `${entry.id} ${entry.visibility}`
  )
const choose = (name: string) =>
  fireEvent.click(screen.getByRole('radio', { name }))
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  asked = []
  answers = {}
  Element.prototype.scrollIntoView = () => {}
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const request: Asked = {
        method: init.method ?? 'GET',
        path,
        ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
      }
      asked.push(request)
      const answer = answers[path.split('/')[3]]
      if (answer) return answer(request)
      return Response.json({
        data: { visibility: request.body?.visibility, hasPassword: false },
      })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('changing several files in their sheet', () => {
  it('asks for each file that differs, through the request for one file', async () => {
    open(file('a'), file('b', { visibility: 'PRIVATE' }), file('c'))
    choose('Private')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(asked).toEqual([
      {
        method: 'PATCH',
        path: '/api/files/a',
        body: { visibility: 'PRIVATE' },
      },
      {
        method: 'PATCH',
        path: '/api/files/c',
        body: { visibility: 'PRIVATE' },
      },
    ])
    expect(handedBack()).toEqual(['a PRIVATE', 'b PRIVATE', 'c PRIVATE'])
    expect(harness.toast).toHaveBeenCalledWith({
      title: '3\u00a0files now private',
    })
    expect(harness.libraryChanged).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('says how far it is, and waits for the answers before it closes', async () => {
    const first = held()
    const second = held()
    answers = { a: first.answer, b: second.answer }
    open(file('a'), file('b'))
    choose('Private')
    const progress = await screen.findByRole('status')
    expect(progress.textContent).toBe('Saving 1 of 2…')
    expect(
      screen
        .getAllByRole('radio')
        .every((option) => (option as HTMLButtonElement).disabled)
    ).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    await first.give()
    expect(progress.textContent).toBe('Saving 2 of 2…')
    expect(onChanged).not.toHaveBeenCalled()
    await second.give()
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('names the files that didn’t change, with why, and keeps them', async () => {
    answers = { b: refuse(403, 'Permission denied'), c: offline }
    open(file('a'), file('b'), file('c'))
    choose('Private')
    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toBe(
      'Changed 1 of 3. 2 files couldn’t be changed (b.png, c.png): Permission denied Check your connection.'
    )
    expect(handedBack()).toEqual(['a PRIVATE', 'b PUBLIC', 'c PUBLIC'])
    expect(harness.toast).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    // Only the request that got no answer is logged.
    expect(console.error).toHaveBeenCalledTimes(1)
  })

  it('drops a file the server no longer has', async () => {
    answers = { b: refuse(404, 'File not found') }
    open(file('a'), file('b'))
    choose('Private')
    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toBe(
      'Changed 1 of 2. b.png couldn’t be changed: File not found'
    )
    expect(handedBack()).toEqual(['a PRIVATE'])
    expect(harness.libraryChanged).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes with the reason when every file is gone', async () => {
    answers = {
      a: refuse(404, 'File not found'),
      b: refuse(404, 'File not found'),
    }
    open(file('a'), file('b'))
    choose('Private')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    // The selection is emptied before the sheet goes.
    expect(onChanged.mock.calls).toEqual([[[]]])
    expect(onChanged.mock.invocationCallOrder[0]).toBeLessThan(
      onClose.mock.invocationCallOrder[0]
    )
    expect(harness.toast).toHaveBeenCalledWith({
      title: 'Couldn’t save changes',
      description: '2 files couldn’t be changed (a.png, b.png): File not found',
      variant: 'destructive',
    })
  })

  it('sets a deadline on every file, and removes only the ones set', async () => {
    const expiring = {
      expiresAt: '2099-01-31T18:00:00.000Z',
      expiryAction: ExpiryAction.DELETE,
    }
    const { rerender } = open(file('a', expiring), file('b'))
    press('Change')
    press('1 day')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    const at = asked[0].body?.expiresAt
    expect(asked).toEqual([
      {
        method: 'POST',
        path: '/api/files/a/expiry',
        body: { expiresAt: at, action: 'DELETE' },
      },
      {
        method: 'POST',
        path: '/api/files/b/expiry',
        body: { expiresAt: at, action: 'DELETE' },
      },
    ])
    expect(new Date(at as string).getTime()).toBeGreaterThan(Date.now())
    expect(harness.toast).toHaveBeenCalledWith({
      title: 'Expiration set for 2\u00a0files',
    })

    // Never, on the files as they were: one deadline to remove.
    asked = []
    onChanged.mockClear()
    rerender(
      createElement(FilesSheet, {
        files: [file('a', expiring), file('b')],
        onClose,
        onChanged,
      })
    )
    press('Change')
    press('Never')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(asked).toEqual([{ method: 'DELETE', path: '/api/files/a/expiry' }])
    expect(
      (onChanged.mock.lastCall![0] as FileType[]).map(
        (entry) => entry.expiresAt
      )
    ).toEqual([null, undefined])
    expect(harness.toast).toHaveBeenLastCalledWith({
      title: '2\u00a0files no longer expire',
    })
  })

  it('takes a date of its own, but not an empty or past one', async () => {
    open(file('a'))
    press('Change')
    choose('Then make private')
    press('Date…')
    const field = await screen.findByLabelText('Date and time')
    const type = (value: string) =>
      fireEvent.change(field, { target: { value } })
    type('2099-01-31T18:00')
    for (const value of ['', '2020-01-31T18:00']) {
      type(value)
      press('Set expiration')
      expect(screen.getByRole('alert').textContent).toBe(
        'Choose a date and time in the future.'
      )
    }
    expect(asked).toEqual([])
    type('2099-01-31T18:00')
    press('Set expiration')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(asked).toEqual([
      {
        method: 'POST',
        path: '/api/files/a/expiry',
        body: {
          expiresAt: new Date('2099-01-31T18:00').toISOString(),
          action: 'SET_PRIVATE',
        },
      },
    ])
  })

  it('keeps the seconds of a date that is saved unchanged', async () => {
    const expiresAt = '2099-01-31T18:00:42.123Z'
    open(file('a', { expiresAt, expiryAction: ExpiryAction.DELETE }))
    press('Change')
    press('Date…')
    await screen.findByLabelText('Date and time')
    press('Set expiration')
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
    expect(asked[0].body).toEqual({ expiresAt, action: 'DELETE' })
  })
})

describe('closing the sheet for several files', () => {
  it('hands nothing back: what it was opened on stays selected', () => {
    open(file('a'), file('b'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onChanged).not.toHaveBeenCalled()
    expect(asked).toEqual([])
  })

  it('closes from its Close button the same way', () => {
    open(file('a'), file('b'))
    press('Close')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('keeps Esc for the open Expires choices, then closes', async () => {
    open(file('a'), file('b'))
    press('Change')
    const choices = () =>
      screen.queryByRole('radiogroup', { name: 'When it expires' })
    expect(choices()).toBeTruthy()
    // On the button that opened them, where a click leaves the keys.
    const opener = screen.getByRole('button', { name: 'Done' })
    expect(document.activeElement).toBe(opener)
    fireEvent.keyDown(opener, { key: 'Escape' })
    expect(choices()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // And from inside them.
    press('Change')
    fireEvent.keyDown(screen.getByRole('button', { name: '1 week' }), {
      key: 'Escape',
    })
    expect(choices()).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(screen.getByRole('button', { name: 'Change' }), {
      key: 'Escape',
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([])
  })
})
