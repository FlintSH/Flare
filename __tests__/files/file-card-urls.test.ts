import React from 'react'

import type { FileType } from '@/types/components/file'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { FileCard } from '@/components/dashboard/file-card'

vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ push: () => {} }),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    data: { user: { id: 'owner', permissions: ['files.share'] } },
    status: 'authenticated',
  }),
}))

const file: FileType = {
  id: 'cmfilecard0001',
  name: 'photo.png',
  urlPath: '/Ab3dE/photo.png',
  mimeType: 'image/png',
  visibility: 'PUBLIC',
  hasPassword: false,
  size: 1,
  uploadedAt: '2026-10-01T00:00:00.000Z',
  views: 0,
  downloads: 0,
}

const render = (overrides: Partial<FileType> = {}) =>
  renderToStaticMarkup(
    React.createElement(FileCard, { file: { ...file, ...overrides } })
  )

/** The first of the sizes a card's picture offers. */
const thumbnail = (html: string) => /<img[^>]* srcSet="([^ ]+)/.exec(html)?.[1]

describe('library file card addresses', () => {
  // Download is in the card's menu, which file-card-actions checks.
  it('links the share page and thumbnail of a file', () => {
    const html = render()
    expect(html).toContain('href="/Ab3dE/photo.png"')
    expect(thumbnail(html)).toMatch(
      /^\/api\/files\/cmfilecard0001\/thumbnail\?w=\d+$/
    )
  })

  it('opens a name from an earlier build instead of a cut-short path', () => {
    // A browser read the `#` as the start of a fragment, so the card opened
    // `/Ab3dE/notes.h`.
    const html = render({ urlPath: '/Ab3dE/notes.h#ml', mimeType: 'text/html' })
    expect(html).toContain('href="/Ab3dE/notes.h%23ml"')
    expect(html).not.toContain('href="/Ab3dE/notes.h"')
  })

  it("asks Flare for a resized thumbnail whatever the file's access", () => {
    for (const overrides of [
      {},
      { visibility: 'PRIVATE' as const },
      { hasPassword: true },
      { mimeType: 'image/gif' },
    ])
      expect(thumbnail(render(overrides)), JSON.stringify(overrides)).toMatch(
        /^\/api\/files\/cmfilecard0001\/thumbnail\?w=\d+$/
      )
  })
})
