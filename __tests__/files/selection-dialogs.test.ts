// @vitest-environment jsdom
import { createElement, useState } from 'react'

import type { FileType } from '@/types/components/file'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { BatchAction } from '@/components/dashboard/file-card/actions'
import { LibraryDialogs } from '@/components/dashboard/file-grid/library-parts'
import { returnToSelectionBar } from '@/components/dashboard/file-grid/selection-focus'
import {
  CreateArchiveDialog,
  DeleteFilesDialog,
  FileTagsDialog,
  FilesSheet,
  MoveFilesDialog,
} from '@/components/dashboard/library-dialogs'

import { readLibraryFilters } from '@/lib/library/contract'

const harness = vi.hoisted(() => ({
  toast: vi.fn(),
  /** A dialog of another part of the app, as a button that closes it. */
  standIn: (name: string, label: string) => async () => {
    const { createElement } = await import('react')
    return {
      [name]: ({ onClose }: { onClose: () => void }) =>
        createElement('button', { type: 'button', onClick: onClose }, label),
    }
  },
}))
vi.mock('next-auth/react', () => ({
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
vi.mock('@/lib/library/changes', () => ({ libraryChanged: async () => {} }))
vi.mock(
  '@/components/folders/move-files-dialog',
  harness.standIn('MoveFilesDialog', 'Close Move')
)
vi.mock(
  '@/components/tags/file-tags-dialog',
  harness.standIn('FileTagsDialog', 'Close Edit tags')
)
vi.mock(
  '@/components/archives/create-archive-dialog',
  harness.standIn('CreateArchiveDialog', 'Close Create archive')
)

const file = (id: string): FileType => ({
  id,
  name: `${id}.png`,
  urlPath: `/Ab3dE/${id}.png`,
  mimeType: 'image/png',
  visibility: 'PUBLIC',
  hasPassword: false,
  size: 1,
  uploadedAt: '2026-10-01T00:00:00.000Z',
  views: 0,
  downloads: 0,
})

const closed = vi.fn()

/** The selection and its open dialog, held as the file grid holds them. */
function Library({ opened }: { opened: BatchAction }) {
  const [selected, setSelected] = useState(() => [file('a'), file('b')])
  const [files, setFiles] = useState<FileType[] | null>(selected)
  const of = (action: BatchAction) => (action === opened ? files : null)
  return createElement(
    'div',
    null,
    createElement(
      'output',
      { 'data-testid': 'selected' },
      selected.map((entry) => `${entry.id} ${entry.visibility}`).join(', ')
    ),
    createElement(LibraryDialogs, {
      dialogs: {
        managingTags: false,
        setManagingTags: () => {},
        browsingArchive: null,
        setBrowsingArchive: () => {},
        taggingFiles: of('editTags'),
        setTaggingFiles: setFiles,
        movingFiles: of('move'),
        setMovingFiles: setFiles,
        creatingArchive: of('createArchive'),
        setCreatingArchive: setFiles,
        deletingFiles: of('delete'),
        setDeletingFiles: setFiles,
        editingFiles: of('access'),
        setEditingFiles: setFiles,
      },
      filters: readLibraryFilters(new URLSearchParams()),
      onTagDeleted: () => {},
      onClosed: closed,
      onSelectedFilesChange: setSelected,
      sameLibrary: () => () => true,
    })
  )
}

const selected = () => screen.getByTestId('selected').textContent
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }))

/** How the server answers a delete, by file id; it deletes the rest. */
let refused: Record<string, string>

beforeAll(() =>
  Promise.all(
    [
      CreateArchiveDialog,
      DeleteFilesDialog,
      FileTagsDialog,
      FilesSheet,
      MoveFilesDialog,
    ].map((dialog) => dialog.ready())
  )
)

beforeEach(() => {
  vi.clearAllMocks()
  refused = {}
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit = {}) => {
      const reason = refused[path.split('/')[3]]
      if (reason) return Response.json({ error: reason }, { status: 403 })
      return Response.json({
        data: init.body ? JSON.parse(init.body as string) : {},
      })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('the selection, when one of its dialogs closes', () => {
  it.each([
    ['move', 'Close Move'],
    ['editTags', 'Close Edit tags'],
    ['createArchive', 'Close Create archive'],
    ['access', 'Close'],
    ['delete', 'Keep files'],
  ] as const)('stays after %s closes unfinished', (action, close) => {
    render(createElement(Library, { opened: action }))
    press(close)
    expect(screen.queryByRole('button', { name: close })).toBeNull()
    expect(selected()).toBe('a PUBLIC, b PUBLIC')
    // The grid hears which action closed, to hand the keys back to it.
    expect(closed.mock.calls).toEqual([[action]])
  })

  it('stays, as the sheet changed it, after the sheet closes', async () => {
    render(createElement(Library, { opened: 'access' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Private' }))
    await waitFor(() => expect(selected()).toBe('a PRIVATE, b PRIVATE'))
    expect(closed).not.toHaveBeenCalled()
    press('Close')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(selected()).toBe('a PRIVATE, b PRIVATE')
    expect(closed.mock.calls).toEqual([['access']])
  })

  it('loses the files that were deleted, and keeps those that weren’t', async () => {
    refused = { b: 'Permission denied' }
    render(createElement(Library, { opened: 'delete' }))
    press('Delete 2 files')
    const failure = await screen.findByRole('alert')
    expect(failure.textContent).toBe(
      'Deleted 1 of 2. This file couldn’t be deleted: Permission denied'
    )
    expect(selected()).toBe('b PUBLIC')
    // The dialog stays on the file that is left, to try again.
    expect(screen.getByRole('heading').textContent).toBe('Delete this file?')
    expect(closed).not.toHaveBeenCalled()
  })

  it('is empty once every file is deleted', async () => {
    render(createElement(Library, { opened: 'delete' }))
    press('Delete 2 files')
    await waitFor(() => expect(closed.mock.calls).toEqual([['delete']]))
    expect(selected()).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(harness.toast).toHaveBeenCalledWith({ title: '2 files deleted' })
  })
})

describe('returnToSelectionBar', () => {
  /** A bar with Select all, two actions and Done, as the grid draws it. */
  function bar(...disabled: string[]) {
    const element = document.createElement('div')
    element.innerHTML = `
      <input type="checkbox" aria-label="Select visible files" />
      <button aria-expanded="true">Actions</button>
      <button data-action="access">Access and expiration</button>
      <button data-action="delete">Delete</button>
      <button>Done</button>`
    for (const control of element.querySelectorAll<
      HTMLInputElement | HTMLButtonElement
    >('input, button'))
      control.disabled = disabled.includes(
        control.textContent || control.getAttribute('aria-label')!
      )
    document.body.append(element)
    return element
  }
  const focused = () =>
    document.activeElement?.textContent ||
    document.activeElement?.getAttribute('aria-label')

  afterEach(() => {
    document.body.replaceChildren()
  })

  it('puts the keys on the button for the action that closed', async () => {
    returnToSelectionBar(bar(), 'access')
    await waitFor(() => expect(focused()).toBe('Access and expiration'))
  })

  it('returns to Actions when a narrower layout hides the trigger', async () => {
    const element = bar()
    element
      .querySelector('[aria-expanded]')!
      .setAttribute('aria-expanded', 'false')
    element.querySelector<HTMLButtonElement>('[data-action="access"]')!.focus =
      () => {}
    returnToSelectionBar(element, 'access')
    await waitFor(() => expect(focused()).toBe('Actions'))
  })

  it('lets the next dialog return to its own button', async () => {
    const element = bar()
    returnToSelectionBar(element, 'access')
    await waitFor(() => expect(focused()).toBe('Access and expiration'))
    ;(document.activeElement as HTMLElement).blur()
    returnToSelectionBar(element, 'delete')
    await waitFor(() => expect(focused()).toBe('Delete'))
  })

  // Nothing is selected after a delete: the bar's actions wait for a file.
  const emptied = ['Access and expiration', 'Delete']

  it('uses the bar’s first control that can take them when that button can’t', async () => {
    returnToSelectionBar(bar(...emptied), 'delete')
    await waitFor(() => expect(focused()).toBe('Select visible files'))
  })

  it('moves on when the library reloading disables the control it chose', async () => {
    returnToSelectionBar(bar(...emptied), 'delete')
    await waitFor(() => expect(focused()).toBe('Select visible files'))
    // Nothing is left in view: only Done can take the keys.
    const all = document.activeElement as HTMLInputElement
    all.blur()
    all.disabled = true
    await waitFor(() => expect(focused()).toBe('Done'))
  })

  it('leaves the keys where something else already put them', async () => {
    const elsewhere = document.createElement('button')
    elsewhere.textContent = 'Upload'
    document.body.append(elsewhere)
    elsewhere.focus()
    returnToSelectionBar(bar(), 'access')
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect(focused()).toBe('Upload')
  })
})
