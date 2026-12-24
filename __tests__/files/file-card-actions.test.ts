import React from 'react'

import type { FileType } from '@/types/components/file'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { FileCard } from '@/components/dashboard/file-card'
import { FolderBrowser } from '@/components/folders/folder-browser'

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    data: { user: { id: 'owner', permissions: session.permissions } },
    status: 'authenticated',
  }),
}))
// Menus render their items as if open.
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/components/ui/dropdown-menu', () => {
  const part = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('div', null, children)
  return {
    DropdownMenu: part,
    DropdownMenuTrigger: part,
    DropdownMenuContent: part,
    DropdownMenuItem: part,
    DropdownMenuLabel: part,
    DropdownMenuSeparator: part,
  }
})

const file: FileType = {
  id: 'cmfilecard0001',
  name: 'bundle.zip',
  urlPath: '/Ab3dE/bundle.zip',
  mimeType: 'application/zip',
  visibility: 'PUBLIC',
  hasPassword: false,
  size: 1,
  uploadedAt: '2026-10-01T00:00:00.000Z',
  views: 0,
  downloads: 0,
}
const noop = () => {}

function card(...permissions: string[]) {
  session.permissions = permissions
  return renderToStaticMarkup(
    React.createElement(FileCard, {
      file,
      onBrowseArchive: noop,
      onEditTags: noop,
    })
  )
}

describe('file card actions', () => {
  it('offers the quick actions, each only with the permission it needs', () => {
    const none = card()
    for (const label of ['Browse archive', 'Copy link', 'Delete file'])
      expect(none, label).not.toContain(label)
    expect(none).toContain('Download file')
    expect(card('files.read')).toContain('Browse archive')
    expect(card('files.share')).toContain('Copy link')
    expect(card('files.delete')).toContain('Delete file')
  })

  it('makes the preview a selection target and leaves details on the filename', () => {
    session.permissions = ['files.read']
    const html = renderToStaticMarkup(
      React.createElement(FileCard, { file, onSelect: noop, selected: true })
    )
    expect(html).toMatch(
      /<label[^>]*>.*type="checkbox".*aria-label="Select bundle.zip".*checked="".*<\/label>/
    )
    expect(html).not.toContain('aria-label="Open bundle.zip"')
    expect(html).toContain('aria-label="bundle.zip"')
    expect(html).toContain('data-sheet-opener="cmfilecard0001"')
    expect(html).toContain('aria-haspopup="dialog"')
  })

  it('opens the tag editor from the hidden-tag count only where the role can tag', () => {
    const tagged = {
      ...file,
      tags: ['Work', 'Taxes', 'Receipts'].map((name) => ({ id: name, name })),
    }
    const render = (...permissions: string[]) => {
      session.permissions = permissions
      return renderToStaticMarkup(
        React.createElement(FileCard, { file: tagged, onEditTags: noop })
      )
    }
    expect(render('files.update', 'tags.manage')).toContain(
      'aria-label="View all 3 tags"'
    )
    const viewer = render('files.read')
    expect(viewer).not.toContain('View all 3 tags')
    expect(viewer).toContain('title="3 tags"')
  })
})

describe('file card addresses', () => {
  const render = (overrides: Partial<FileType>) =>
    renderToStaticMarkup(
      React.createElement(FileCard, { file: { ...file, ...overrides } })
    )

  it('links the share page and a resized thumbnail', () => {
    const html = render({ urlPath: '/Ab3dE/photo.png', mimeType: 'image/png' })
    expect(html).toContain('href="/Ab3dE/photo.png"')
    expect(html).toMatch(
      /<img[^>]* srcSet="\/api\/files\/cmfilecard0001\/thumbnail\?w=\d+ /
    )
  })

  it('opens a name from an earlier build instead of a cut-short path', () => {
    // A browser read the `#` as the start of a fragment, so the card opened
    // `/Ab3dE/notes.h`.
    const html = render({ urlPath: '/Ab3dE/notes.h#ml', mimeType: 'text/html' })
    expect(html).toContain('href="/Ab3dE/notes.h%23ml"')
    expect(html).not.toContain('href="/Ab3dE/notes.h"')
  })
})

describe('folder actions that need folders.manage', () => {
  const browse = (...permissions: string[]) => {
    session.permissions = permissions
    return renderToStaticMarkup(
      React.createElement(FolderBrowser, {
        folders: [
          {
            id: 'cmfolder0001',
            name: 'Projects',
            parentId: null,
            fileCount: 0,
            shareToken: null,
          },
        ] as never,
        value: 'cmfolder0001',
        onChange: noop,
        loading: false,
        error: false,
        onRetry: noop,
      })
    )
  }

  it('offers Upload here only to roles the server lets save into folders', () => {
    expect(browse('files.read', 'files.upload')).not.toContain('Upload here')
    for (const permissions of [
      ['files.upload', 'folders.manage'],
      ['administrator'],
    ])
      expect(browse(...permissions)).toContain(
        'href="/dashboard/upload?folder=cmfolder0001"'
      )
  })

  it('offers Share only to roles that can create or disable the link', () => {
    for (const permissions of [['folders.share'], ['folders.manage']])
      expect(browse(...permissions)).not.toMatch(/Share(?! the)/)
    for (const permissions of [
      ['folders.share', 'folders.manage'],
      ['administrator'],
    ]) {
      const html = browse(...permissions)
      expect(html).toContain('>Share<')
      expect(html).toContain('Share folder')
    }
  })
})
