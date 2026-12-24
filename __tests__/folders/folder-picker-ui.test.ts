// @vitest-environment jsdom
import { type ReactNode, createElement, useState } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  FolderPicker,
  type FolderPickerProps,
} from '@/components/folders/folder-picker'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { FolderChip } from '@/components/upload/option-chips'

import { useFolders } from '@/hooks/use-folders'

const harness = vi.hoisted(() => ({ permissions: [] as string[] }))

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: harness.permissions,
      },
    },
  }),
}))

type Folder = {
  id: string
  name: string
  parentId: string | null
  fileCount: number
  shareToken: null
}

const folder = (name: string, parentId: string | null = null): Folder => ({
  id: name.toLowerCase(),
  name,
  parentId,
  fileCount: 0,
  shareToken: null,
})

/** The folders the server holds, and what was asked of it. */
let server: {
  folders: Folder[]
  listFails: boolean
  created: { name: string; parentId: string | null }[]
}
/** What the picker last chose. */
let chosen: (string | null)[]

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  harness.permissions = ['folders.manage']
  server = {
    // Enough folders for the list to get its search.
    folders: [
      folder('Receipts'),
      folder('2026', 'receipts'),
      folder('Travel'),
      folder('Work'),
      folder('Photos'),
      folder('Music'),
    ],
    listFails: false,
    created: [],
  }
  chosen = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_path: string, init?: RequestInit) => {
      if (init?.method !== 'POST')
        return server.listFails
          ? answer({ error: 'The list is down.' }, 500)
          : answer({ data: server.folders })
      const made = JSON.parse(String(init.body)) as (typeof server.created)[0]
      if (
        server.folders.some(
          (held) =>
            held.parentId === made.parentId &&
            held.name.toLowerCase() === made.name.toLowerCase()
        )
      )
        return answer(
          { error: 'A folder with that name already exists here.' },
          409
        )
      const created = { ...folder(made.name, made.parentId), id: 'made' }
      server.folders = [...server.folders, created]
      server.created.push(made)
      return answer({ data: created })
    })
  )
})

afterEach(async () => {
  cleanup()
  // Radix restores focus on the next tick, while jsdom still owns CustomEvent.
  await new Promise((resolve) => setTimeout(resolve, 0))
  vi.unstubAllGlobals()
})

/**
 * The picker with the choice held as a chip holds it, and the chosen
 * folder's name read from the list, as a chip reads it.
 */
function Picker(props: Partial<FolderPickerProps>) {
  const [value, setValue] = useState<string | null | undefined>(
    props.value ?? null
  )
  const { folders } = useFolders()
  return createElement(
    'div',
    null,
    createElement(
      'output',
      { 'data-testid': 'chip' },
      value ? (folders.find(({ id }) => id === value)?.name ?? '?') : 'Unfiled'
    ),
    createElement(FolderPicker, {
      ...props,
      value,
      onChange: (folderId: string | null) => {
        chosen.push(folderId)
        setValue(folderId)
      },
    })
  )
}

/** An open popover around `children`, closed as Radix closes it. */
function InPopover({
  inDialog = false,
  children,
}: {
  inDialog?: boolean
  children?: ReactNode
}) {
  const [open, setOpen] = useState(true)
  return createElement(
    Popover,
    { open, onOpenChange: setOpen },
    createElement(PopoverTrigger, null, 'Folder'),
    createElement(PopoverContent, { inDialog }, children)
  )
}

function show(node: ReactNode = createElement(Picker)) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(createElement(QueryClientProvider, { client }, node))
}

const ready = () => screen.findByRole('button', { name: 'Receipts' })
const row = (name: string) => screen.queryByRole('button', { name })
const find = () =>
  screen.getByRole<HTMLInputElement>('textbox', { name: 'Find a folder' })
const naming = () =>
  screen.queryByRole<HTMLInputElement>('textbox', { name: 'New folder name' })
const type = (input: HTMLElement, name: string) =>
  fireEvent.change(input, { target: { value: name } })
const press = (input: HTMLElement, key: string) =>
  fireEvent.keyDown(input, { key })
/** Long enough for a request to have left. */
const settle = () => new Promise((done) => setTimeout(done, 20))

describe('FolderPicker', () => {
  it('makes the folder named under New folder with Enter, and chooses it', async () => {
    show()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, 'Invoices')
    press(naming()!, 'Enter')

    await waitFor(() => expect(chosen).toEqual(['made']))
    expect(server.created).toEqual([{ name: 'Invoices', parentId: null }])
    expect(naming()).toBeNull()
    await waitFor(() =>
      expect(row('Invoices')?.getAttribute('aria-pressed')).toBe('true')
    )
  })

  it('chooses the folder that already has the name, and asks the server nothing', async () => {
    show()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, '  receipts ')
    press(naming()!, 'Enter')

    await waitFor(() => expect(chosen).toEqual(['receipts']))
    expect(server.created).toEqual([])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(naming()).toBeNull()
  })

  it('still makes a top-level folder named like one inside another', async () => {
    show()
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, '2026')
    press(naming()!, 'Enter')

    await waitFor(() => expect(chosen).toEqual(['made']))
    expect(server.created).toEqual([{ name: '2026', parentId: null }])
  })

  it('makes a searched name that no folder has with Enter', async () => {
    show()
    await ready()

    type(find(), 'Invoices')
    expect(
      screen.getByRole('button', { name: 'Create “Invoices”' })
    ).toBeTruthy()
    expect(screen.queryByText('No matching folders.')).toBeNull()
    press(find(), 'Enter')

    await waitFor(() => expect(chosen).toEqual(['made']))
    expect(server.created).toEqual([{ name: 'Invoices', parentId: null }])
    // The search is over: the whole list is back, with the new folder.
    await waitFor(() => expect(find().value).toBe(''))
    expect(row('Invoices')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('chooses a searched name that is a folder with Enter', async () => {
    show()
    await ready()

    type(find(), 'TRAVEL')
    press(find(), 'Enter')

    await waitFor(() => expect(chosen).toEqual(['travel']))
    expect(server.created).toEqual([])
  })

  it('makes nothing for a role that can’t manage folders', async () => {
    harness.permissions = []
    show()
    await ready()
    expect(row('New folder')).toBeNull()

    type(find(), 'Invoices')
    expect(screen.queryByRole('button', { name: /^Create/ })).toBeNull()
    expect(screen.getByText('No matching folders.')).toBeTruthy()
    press(find(), 'Enter')

    await settle()
    expect(server.created).toEqual([])
    expect(chosen).toEqual([])
  })

  it('names a searched folder inside the chosen one before making it', async () => {
    show(createElement(Picker, { nest: true, value: 'receipts' }))
    await ready()

    type(find(), 'Invoices')
    press(find(), 'Enter')

    // Where it goes is said first: nothing is made yet.
    expect(naming()?.value).toBe('Invoices')
    expect(screen.getByText('Inside Receipts')).toBeTruthy()
    await settle()
    expect(server.created).toEqual([])

    press(naming()!, 'Enter')
    await waitFor(() => expect(chosen).toEqual(['made']))
    expect(server.created).toEqual([{ name: 'Invoices', parentId: 'receipts' }])
  })

  it('holds a folder it made when the list fails to load again', async () => {
    show()
    await ready()
    server.listFails = true

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, 'Invoices')
    press(naming()!, 'Enter')

    await waitFor(() => expect(chosen).toEqual(['made']))
    // The list says it failed, and the folder is still known by name.
    expect(
      await screen.findByRole('button', { name: 'Retry loading folders' })
    ).toBeTruthy()
    expect(screen.getByTestId('chip').textContent).toBe('Invoices')

    server.listFails = false
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry loading folders' })
    )
    await waitFor(() =>
      expect(row('Invoices')?.getAttribute('aria-pressed')).toBe('true')
    )
  })

  it('leaves the naming on Escape and keeps the popover around it', async () => {
    show(createElement(InPopover, null, createElement(Picker)))
    await ready()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, 'Invoices')
    press(naming()!, 'Escape')

    expect(naming()).toBeNull()
    const again = screen.getByRole('button', { name: 'New folder' })
    expect(document.activeElement).toBe(again)
    await settle()
    expect(server.created).toEqual([])

    // A search is taken back next.
    type(find(), 'Inv')
    press(find(), 'Escape')
    expect(find().value).toBe('')

    // With nothing typed, Escape is the popover's again.
    press(find(), 'Escape')
    await waitFor(() => expect(row('Receipts')).toBeNull())
  })

  it('sits inside the dialog it opens from, and Escape while naming closes neither', async () => {
    show(
      createElement(
        Dialog,
        { open: true },
        createElement(
          DialogContent,
          null,
          createElement(DialogTitle, null, 'New profile'),
          createElement(DialogDescription, null, 'Its settings.'),
          createElement(InPopover, { inDialog: true }, createElement(Picker))
        )
      )
    )
    await ready()
    const dialog = screen.getByRole('dialog', { name: 'New profile' })
    // In the dialog's own element, where its scroll lock lets the list scroll.
    expect(within(dialog).getByRole('group', { name: 'Folder' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
    type(naming()!, 'Invoices')
    press(naming()!, 'Escape')

    expect(naming()).toBeNull()
    expect(row('Receipts')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'New profile' })).toBeTruthy()
  })
})

it('opens the folder chip again after a reset while a new folder is saved', async () => {
  show(
    createElement(FolderChip, {
      folderId: 'travel',
      value: 'Travel',
      picked: true,
      saved: 'Work',
      onChange: vi.fn(),
      onReset: vi.fn(),
    })
  )
  const chip = screen.getByRole('button', { name: /^Folder/ })
  fireEvent.click(chip)
  await ready()
  fireEvent.click(screen.getByRole('button', { name: 'New folder' }))
  type(naming()!, 'Invoices')
  vi.mocked(fetch).mockReturnValueOnce(new Promise(() => {}))
  fireEvent.click(screen.getByRole('button', { name: 'Create' }))
  fireEvent.click(screen.getByRole('button', { name: /Use saved setting/ }))
  expect(naming()).toBeNull()

  fireEvent.click(chip)
  expect(await screen.findByRole('button', { name: 'New folder' })).toBeTruthy()
})
