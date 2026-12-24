// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FolderDialog } from '@/components/folders/folder-dialog'
import { movedFolderToast } from '@/components/folders/folder-words'

import type { FolderView } from '@/lib/folders/constants'

import { choosableFolders } from '@/hooks/use-folders'

const harness = vi.hoisted(() => ({
  permissions: [] as string[],
  toast: vi.fn(),
}))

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

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}))

const folder = (id: string, parentId: string | null = null): FolderView => ({
  id,
  name: id,
  parentId,
  fileCount: 0,
  shareToken: null,
})

const folders = [
  folder('Work'),
  folder('Receipts', 'Work'),
  folder('2026', 'Receipts'),
  folder('Travel'),
]

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function mountDialog(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  return render(createElement(QueryClientProvider, { client }, element))
}

beforeEach(() => {
  harness.permissions = ['folders.manage']
  harness.toast.mockReset()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})

afterEach(async () => {
  cleanup()
  // Let Radix restore focus before jsdom tears down the document.
  await new Promise((resolve) => setTimeout(resolve, 0))
  vi.unstubAllGlobals()
})

describe('moving a folder', () => {
  it('offers every folder but itself and what is inside it', () => {
    const offered = (id: string) =>
      choosableFolders(folders, [id]).map((entry) => entry.id)
    expect(offered('Work')).toEqual(['Travel'])
    expect(offered('Receipts')).toEqual(['Work', 'Travel'])
    // Its own parent stays: that row is where it is now.
    expect(offered('2026')).toEqual(['Work', 'Receipts', 'Travel'])
  })

  it('says where the folder went, in one line', () => {
    expect(movedFolderToast(folders, 'Receipts')).toEqual({
      title: 'Moved to Work / Receipts',
    })
    expect(movedFolderToast(folders, 'Travel')).toEqual({
      title: 'Moved to Travel',
    })
  })

  it('names the top level', () => {
    expect(movedFolderToast(folders, null)).toEqual({
      title: 'Moved to the top level',
    })
  })

  it('says no more than it knows about a folder it has not listed', () => {
    expect(movedFolderToast(folders, 'gone')).toEqual({ title: 'Folder moved' })
  })

  it('sends PATCH /api/folders/:id and toasts one line on move', async () => {
    const requests: { url: string; method?: string; body?: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        requests.push({
          url: input,
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        })
        if (init?.method === 'PATCH')
          return json({ data: { ...folders[3], parentId: 'Work' } })
        return json({ data: folders })
      })
    )
    const onMoved = vi.fn()
    const onClose = vi.fn()
    mountDialog(
      createElement(FolderDialog, {
        action: { kind: 'move', folder: folders[3] },
        onClose,
        onCreated: vi.fn(),
        onMoved,
        onDeleted: vi.fn(),
      })
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Work' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(requests.find((r) => r.method === 'PATCH')).toEqual({
      url: '/api/folders/Travel',
      method: 'PATCH',
      body: { parentId: 'Work' },
    })
    expect(onMoved).toHaveBeenCalledWith(folders[3])
    expect(harness.toast).toHaveBeenCalledWith({ title: 'Moved to Work' })
  })

  it('disables Cancel while a new folder is being created', async () => {
    let finishCreate!: (response: Response) => void
    const pendingCreate = new Promise<Response>((resolve) => {
      finishCreate = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/folders' && init?.method === 'POST')
          return pendingCreate
        if (init?.method === 'PATCH')
          return json({ data: { ...folders[3], parentId: 'Fresh' } })
        return json({ data: folders })
      })
    )
    const onClose = vi.fn()
    mountDialog(
      createElement(FolderDialog, {
        action: { kind: 'move', folder: folders[3] },
        onClose,
        onCreated: vi.fn(),
        onDeleted: vi.fn(),
      })
    )

    fireEvent.click(await screen.findByRole('button', { name: 'New folder' }))
    fireEvent.change(screen.getByLabelText('New folder name'), {
      target: { value: 'Fresh' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement)
          .disabled
      ).toBe(true)
    )
    finishCreate(json({ data: folder('Fresh') }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})

describe('removing a folder', () => {
  it('names what uses the folder when the role can read profiles and connections', async () => {
    harness.permissions = [
      'folders.manage',
      'uploadProfiles.manage',
      'tokens.manage',
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === '/api/upload-profiles')
          return json({
            data: {
              defaultProfileId: 'p-default',
              profiles: [
                {
                  id: 'p-default',
                  name: 'Default',
                  options: { folderId: 'Work' },
                },
              ],
            },
          })
        if (input === '/api/integrations')
          return json({
            data: {
              tokens: [
                {
                  name: 'ShareX',
                  uploadOptions: { folderId: 'Work' },
                  revokedAt: null,
                },
              ],
            },
          })
        return json({ data: folders })
      })
    )
    mountDialog(
      createElement(FolderDialog, {
        action: { kind: 'delete', folder: folders[0] },
        onClose: vi.fn(),
        onCreated: vi.fn(),
        onDeleted: vi.fn(),
      })
    )

    expect(
      await screen.findByText('Used by the Default and ShareX.')
    ).toBeTruthy()
  })

  it('shows no in-use line and skips profile/connection reads without permission', async () => {
    harness.permissions = ['folders.manage']
    const fetchMock = vi.fn(async (_input: string) => json({ data: folders }))
    vi.stubGlobal('fetch', fetchMock)
    mountDialog(
      createElement(FolderDialog, {
        action: { kind: 'delete', folder: folders[0] },
        onClose: vi.fn(),
        onCreated: vi.fn(),
        onDeleted: vi.fn(),
      })
    )

    await screen.findByText('Remove this folder?')
    expect(screen.queryByText(/^Used by/)).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/folders'])
  })
})

describe('sharing a folder', () => {
  it.each([true, false])(
    'creates once and offers the link when copying succeeds: %s',
    async (allowed) => {
      harness.permissions.push('folders.share')
      let creates = 0
      const writeText = vi.fn(async () => {
        if (!allowed) throw new Error('clipboard blocked')
      })
      vi.stubGlobal('navigator', { clipboard: { writeText } })
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_input: string, init?: RequestInit) => {
          if (init?.method === 'PATCH') {
            creates++
            return json({ data: { ...folders[3], shareToken: 'trip' } })
          }
          return json({
            data: creates ? [{ ...folders[3], shareToken: 'trip' }] : folders,
          })
        })
      )
      mountDialog(
        createElement(FolderDialog, {
          action: { kind: 'share', folder: folders[3] },
          onClose: vi.fn(),
          onCreated: vi.fn(),
          onDeleted: vi.fn(),
        })
      )
      fireEvent.click(await screen.findByText('Create and copy link'))
      await screen.findByText(allowed ? 'Link copied' : /copy it manually/)
      const link = screen.getByLabelText('Folder link') as HTMLInputElement
      expect(link.value).toBe(window.location.origin + '/s/folders/trip')
      expect(writeText).toHaveBeenCalledWith(link.value)
      if (!allowed) {
        writeText.mockResolvedValueOnce(undefined)
        fireEvent.click(screen.getByLabelText('Copy folder link'))
        await screen.findByText('Link copied')
      }
      expect(creates).toBe(1)
    }
  )
})
