// @vitest-environment jsdom
import { createElement } from 'react'

import type { FileType } from '@/types/components/file'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ArchiveBrowserContent } from '@/components/archives/archive-browser-content'
import { ArchiveExtractForm } from '@/components/archives/archive-extract-form'
import {
  archiveProfileParts,
  archiveProfileView,
} from '@/components/archives/archive-form-state'
import { CreateArchiveDialog } from '@/components/archives/create-archive-dialog'
import { Dialog, DialogContent } from '@/components/ui/dialog'

import type { ArchiveManifest } from '@/lib/archives/shared'
import type { FolderView } from '@/lib/folders/constants'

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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const folders: FolderView[] = [
  {
    id: 'f-inbox',
    name: 'Inbox',
    parentId: null,
    fileCount: 1,
    shareToken: null,
  },
]

const profilesData = {
  defaultProfileId: null,
  accountOptions: {},
  effective: {
    visibility: 'PRIVATE',
    expiration: 'DISABLED',
    expiryAction: 'DELETE',
    randomizeFileUrls: false,
    shareStyle: 'minimal',
    tagIds: [],
  },
  canShare: true,
  profiles: [
    {
      id: 'p-public',
      name: 'Blog',
      options: {
        visibility: 'PUBLIC' as const,
        expiration: 'DAY' as const,
        expiryAction: 'DELETE' as const,
        folderId: 'f-inbox',
        tagIds: ['t-1'],
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      effectiveRevision: 'rev-public-1',
    },
  ],
}

const sampleFiles = [
  { id: 'file-1', name: 'notes.txt', size: 0.5 },
  { id: 'file-2', name: 'photo.png', size: 1.5 },
] as unknown as FileType[]

const sampleManifest: ArchiveManifest = {
  format: 'zip',
  entries: [{ path: 'readme.txt', type: 'file', size: 12 }],
  fileCount: 1,
  totalBytes: 12,
}

function mount(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  return render(createElement(QueryClientProvider, { client }, element))
}

beforeEach(() => {
  harness.permissions = [
    'files.upload',
    'files.read',
    'files.share',
    'folders.manage',
    'uploadProfiles.manage',
    'tags.manage',
  ]
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('archive listing errors', () => {
  it.each(['owner', 'share'] as const)(
    'points to the available download action for unsupported archives on %s',
    (kind) => {
      mount(
        createElement(ArchiveBrowserContent, {
          file: { id: 'arc-1', name: 'bundle.7z' },
          format: null,
          source: kind === 'owner' ? { kind: 'owner' } : { kind: 'share' },
        })
      )
      expect(screen.getByText('Archive preview unavailable')).toBeTruthy()
      if (kind === 'owner') {
        expect(
          screen.getByText(/Download file from the file’s menu in Files/)
        ).toBeTruthy()
      } else {
        expect(screen.getByText(/Download RAR and 7z files/)).toBeTruthy()
        expect(screen.queryByText(/close this dialog/)).toBeNull()
      }
    }
  )

  it.each(['owner', 'share'] as const)(
    'replaces progress with recovery for %s',
    async (kind) => {
      vi.stubGlobal('fetch', async () =>
        json({ error: 'Incomplete archive.' }, 400)
      )
      mount(
        createElement(ArchiveBrowserContent, {
          file: { id: 'arc-1', name: 'bundle.zip' },
          source: kind === 'owner' ? { kind: 'owner' } : { kind: 'share' },
        })
      )
      expect(await screen.findByText('Incomplete archive.')).toBeTruthy()
      expect(
        screen.queryByText(
          /Loading file and folder details|Preview files without/
        )
      ).toBeNull()
      if (kind === 'owner') {
        expect(screen.getByText(/upload it again/)).toBeTruthy()
        expect(
          screen.getByRole('link', { name: 'Download archive' })
        ).toBeTruthy()
      } else {
        expect(screen.getByText(/ask the sender for a new copy/)).toBeTruthy()
        expect(screen.queryByText(/upload it again/)).toBeNull()
      }
    }
  )
})

describe('archiveProfileParts', () => {
  it('omits the folder part because the dialog Folder chip picks the destination', () => {
    expect(
      archiveProfileParts(profilesData.profiles[0], profilesData, (id) =>
        id === 't-1' ? 'blog' : undefined
      )
    ).toEqual(['Public', 'Deleted after 1 day', 'blog'])
  })

  it('derives snapshot, public warning flag, and missing state for archiveProfileView', () => {
    const publicView = archiveProfileView({
      canManage: true,
      profileId: 'p-public',
      data: profilesData as never,
      error: '',
      tagName: (id) => (id === 't-1' ? 'blog' : undefined),
    })
    expect(publicView.makesPublic).toBe(true)
    expect(publicView.ready).toBe(true)
    expect(publicView.snapshot).toEqual({
      id: 'p-public',
      revision: '2026-01-02T00:00:00.000Z',
      effectiveRevision: 'rev-public-1',
    })

    const missingView = archiveProfileView({
      canManage: true,
      profileId: 'p-deleted',
      data: profilesData as never,
      error: '',
      tagName: () => undefined,
    })
    expect(missingView.missing).toBe(true)
    expect(missingView.ready).toBe(false)
    expect(missingView.chipValue).toBe('Profile unavailable')
  })
})

describe('CreateArchiveDialog', () => {
  it('cuts redundant helper lines, uses chips, and submits with the chosen folder and format', async () => {
    const posted: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/files/archive' && init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)))
          return json({
            data: {
              file: { id: 'arc-1', name: 'Bundle.zip', folderId: 'f-inbox' },
              totalBytes: 2 * 1024 ** 2,
            },
          })
        }
        if (input === '/api/upload-profiles')
          return json({ data: profilesData })
        if (input === '/api/tags')
          return json({ data: [{ id: 't-1', name: 'blog' }] })
        return json({ data: folders })
      })
    )
    mount(
      createElement(CreateArchiveDialog, {
        files: sampleFiles,
        initialFolderId: 'f-inbox',
        onClose: vi.fn(),
        onOpenArchive: vi.fn(),
      })
    )

    expect(
      await screen.findByRole('button', { name: 'Folder: Inbox' })
    ).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Upload profile: Private' })
    ).toBeTruthy()
    expect(screen.getByText('Selected files (2)')).toBeTruthy()
    expect(screen.getByText('2 MB')).toBeTruthy()
    expect(screen.queryByText(/ZIP works with most devices/)).toBeNull()
    expect(screen.queryByText(/The original files stay as they are/)).toBeNull()
    expect(screen.queryByText(/Save to/)).toBeNull()

    fireEvent.change(screen.getByLabelText('Archive name'), {
      target: { value: 'Bundle' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create archive' }))

    await waitFor(() => expect(posted).toHaveLength(1))
    expect(posted[0]).toEqual({
      fileIds: ['file-1', 'file-2'],
      name: 'Bundle.zip',
      format: 'zip',
      folderId: 'f-inbox',
      profileId: null,
    })
    expect(await screen.findByText('Archive created')).toBeTruthy()
  })

  it('hides Folder and Profile chips when the role lacks those permissions', async () => {
    harness.permissions = ['files.upload', 'files.read']
    const fetchMock = vi.fn(async () => json({ data: [] }))
    vi.stubGlobal('fetch', fetchMock)
    mount(
      createElement(CreateArchiveDialog, {
        files: sampleFiles,
        initialFolderId: 'f-inbox',
        onClose: vi.fn(),
        onOpenArchive: vi.fn(),
      })
    )

    expect(await screen.findByLabelText('Archive name')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Archive options' })).toBeNull()
    expect(screen.queryByText(/Saving inside a folder requires/)).toBeNull()
  })
})

describe('ArchiveExtractForm', () => {
  it('disables Back to archive while a new destination folder saves and clears busy on unmount', async () => {
    let finishCreate!: (response: Response) => void
    const pendingCreate = new Promise<Response>((resolve) => {
      finishCreate = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/folders' && init?.method === 'POST')
          return pendingCreate
        if (input === '/api/upload-profiles')
          return json({ data: profilesData })
        return json({ data: folders })
      })
    )
    const onBusyChange = vi.fn()
    const view = mount(
      createElement(
        Dialog,
        { open: true },
        createElement(
          DialogContent,
          null,
          createElement(ArchiveExtractForm, {
            file: { id: 'arc-1', name: 'bundle.zip', folderId: null },
            manifest: sampleManifest,
            onBack: vi.fn(),
            onClose: vi.fn(),
            onBusyChange,
          })
        )
      )
    )

    fireEvent.click(await screen.findByRole('button', { name: 'New folder' }))
    fireEvent.change(screen.getByLabelText('New destination folder name'), {
      target: { value: 'Extracted' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))

    await waitFor(() =>
      expect(
        (
          screen.getByRole('button', {
            name: 'Back to archive',
          }) as HTMLButtonElement
        ).disabled
      ).toBe(true)
    )
    expect(onBusyChange).toHaveBeenLastCalledWith(true)

    // Unmounting while still saving must clear the parent dialog's busy lock.
    view.unmount()
    expect(onBusyChange).toHaveBeenLastCalledWith(false)
    finishCreate(
      json({
        data: {
          id: 'f-extracted',
          name: 'Extracted',
          parentId: null,
          fileCount: 0,
          shareToken: null,
        },
      })
    )
  })
})
