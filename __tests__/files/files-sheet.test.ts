import { type ReactNode, createElement } from 'react'

import type { FileType } from '@/types/components/file'
import { ExpiryAction } from '@/types/events'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { FilesSheet } from '@/components/file/sheet/files-sheet'

const { session, passThrough } = vi.hoisted(() => ({
  session: { permissions: [] as string[] },
  passThrough: ({ children }: { children?: ReactNode }) => children,
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    data: { user: { id: 'owner', permissions: session.permissions } },
    status: 'authenticated',
  }),
}))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
// Radix renders sheets into a portal, which has no place on the server;
// plain elements show what they hold.
vi.mock('@/components/ui/sheet', () => ({
  Sheet: passThrough,
  SheetContent: passThrough,
  SheetTitle: ({ children }: { children?: ReactNode }) =>
    createElement('h2', null, children),
  SheetDescription: ({ children }: { children?: ReactNode }) =>
    createElement('p', null, children),
}))

const file = (name: string, changes: Partial<FileType> = {}): FileType => ({
  id: name,
  name,
  urlPath: `/Ab3dE/${name}`,
  mimeType: 'image/png',
  visibility: 'PUBLIC',
  hasPassword: false,
  size: 1,
  uploadedAt: '2026-10-01T00:00:00.000Z',
  views: 0,
  downloads: 0,
  ...changes,
})

function sheet(files: FileType[], ...permissions: string[]) {
  session.permissions = permissions
  return renderToStaticMarkup(
    createElement(FilesSheet, {
      files,
      onClose: () => {},
      onChanged: () => {},
    })
  )
}

/** Whether the Access option with this label is the chosen one. */
function chosen(html: string, label: 'Public' | 'Private') {
  const option = (
    html.match(/<button[^>]*role="radio"[^>]*>.*?<\/button>/g) ?? []
  ).find((button) => button.endsWith(`${label}</button>`))
  expect(option).toBeDefined()
  return option!.includes('aria-checked="true"')
}

const all = ['files.share', 'files.update', 'files.delete']

describe('the sheet for several files', () => {
  it('is titled by how many files it changes, and names the first few', () => {
    const html = sheet(
      [
        file('a.png'),
        file('b.png'),
        file('c.png'),
        file('d.png'),
        file('e.png'),
      ],
      ...all
    )
    expect(html).toContain('<h2>5\u00a0files</h2>')
    expect(html).toContain('<p>a.png, b.png, c.png and 2 more</p>')
    expect(sheet([file('a.png')], ...all)).toContain('<h2>1\u00a0file</h2>')
  })

  it('has the file sheet’s Access and Expires rows, and no others', () => {
    const html = sheet([file('a.png'), file('b.png')], ...all)
    const rows = [...html.matchAll(/<dt[^>]*>([^<]*)/g)].map(([, row]) => row)
    expect(rows).toEqual(['Access', 'Expires'])
  })

  it('shows the access the files share', () => {
    const closed = sheet(
      [
        file('a.png', { visibility: 'PRIVATE' }),
        file('b.png', { visibility: 'PRIVATE' }),
      ],
      ...all
    )
    expect(chosen(closed, 'Private')).toBe(true)
    expect(chosen(closed, 'Public')).toBe(false)
    expect(closed).not.toMatch(/\d+ public, \d+ private/)
  })

  it('chooses neither when the files differ, and counts each', () => {
    const mixed = sheet(
      [file('a.png'), file('b.png', { visibility: 'PRIVATE' }), file('c.png')],
      ...all
    )
    expect(chosen(mixed, 'Public')).toBe(false)
    expect(chosen(mixed, 'Private')).toBe(false)
    expect(mixed).toContain('2 public, 1 private')
    // The count is what the choice is described by.
    const [, described] = mixed.match(/aria-describedby="([^"]+)"/) ?? []
    expect(mixed).toContain(`id="${described}"`)
  })

  it('says when the files expire', () => {
    const at = '2099-01-31T18:00:00.000Z'
    const expiring = { expiresAt: at, expiryAction: ExpiryAction.DELETE }
    expect(sheet([file('a.png'), file('b.png')], ...all)).toContain('>Never<')
    expect(
      sheet([file('a.png', expiring), file('b.png', expiring)], ...all)
    ).toMatch(/>Deleted in \d+ years</)
    expect(
      sheet(
        [
          file('a.png', {
            ...expiring,
            expiryAction: ExpiryAction.SET_PRIVATE,
          }),
          file('b.png', {
            ...expiring,
            expiryAction: ExpiryAction.SET_PRIVATE,
          }),
        ],
        ...all
      )
    ).toMatch(/>Goes private in \d+ years</)
    expect(
      sheet([file('a.png', expiring), file('b.png'), file('c.png')], ...all)
    ).toContain('>1 of 3 expires<')
    expect(
      sheet(
        [file('a.png', expiring), file('b.png', expiring), file('c.png')],
        ...all
      )
    ).toContain('>2 of 3 expire<')
    expect(
      sheet(
        [
          file('a.png', expiring),
          file('b.png', { ...expiring, expiresAt: '2099-02-01T18:00:00.000Z' }),
        ],
        ...all
      )
    ).toContain('>At different times<')
  })

  it('follows the permissions one file’s sheet follows', () => {
    const files = [file('a.png'), file('b.png')]
    // Without files.share Access is shown, not changed.
    const expiryOnly = sheet(files, 'files.update', 'files.delete')
    expect(expiryOnly.match(/role="radio"[^>]*disabled=""/g)).toHaveLength(2)
    expect(expiryOnly).toContain('>Expires<')
    // Without files.update there is no Expires row.
    const accessOnly = sheet(files, 'files.share')
    expect(accessOnly).not.toMatch(/role="radio"[^>]*disabled=""/)
    expect(accessOnly).not.toContain('>Expires<')
  })
})
