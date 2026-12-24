import { type ReactNode, createElement } from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { FileSettingsDialog } from '@/components/dashboard/file-settings-dialog'
import { fileAccess } from '@/components/dashboard/user-list-utils'

import type { AccountFile } from '@/lib/files/manage'

const { passThrough } = vi.hoisted(() => ({
  passThrough: ({ children }: { children?: ReactNode }) => children,
}))

// Radix renders dialogs into a portal, which has no place on the server;
// plain elements show what they hold.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? children : null,
  DialogContent: passThrough,
  DialogHeader: passThrough,
  DialogTitle: passThrough,
  DialogDescription: passThrough,
  DialogFooter: passThrough,
}))

const file: AccountFile = {
  id: 'file',
  name: 'notes.txt',
  mimeType: 'text/plain',
  size: 5,
  visibility: 'PUBLIC',
  uploadedAt: '2026-11-06T00:00:00.000Z',
  urlPath: '/abcde/notes.txt',
  isPaste: false,
}
const protectedFile: AccountFile = { ...file, visibility: 'PROTECTED' }

function render(target: AccountFile) {
  return renderToStaticMarkup(
    createElement(FileSettingsDialog, {
      file: target,
      isOpen: true,
      onClose: () => {},
      onSave: async () => undefined,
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

describe('moderation file settings', () => {
  it('opens a public or private file on its own access', () => {
    expect(fileAccess(file)).toEqual({
      visibility: 'PUBLIC',
      hasPassword: false,
    })
    const open = render(file)
    expect(chosen(open, 'Public')).toBe(true)
    expect(chosen(open, 'Private')).toBe(false)
    // A public file can get a password; there is none to remove.
    expect(open).toContain('>None<')
    expect(open).toContain('>Add<')
    expect(open).not.toContain('>Remove<')

    const closed = render({ ...file, visibility: 'PRIVATE' })
    expect(chosen(closed, 'Private')).toBe(true)
    expect(chosen(closed, 'Public')).toBe(false)
    // The Password row stays and says why there is nothing to set.
    expect(closed).toContain('>Password<')
    expect(closed).toContain('Private files don’t need a password.')
    expect(closed).not.toContain('>Add<')
  })

  it('opens a password-protected file without guessing who can open it', () => {
    // The list reports PROTECTED in place of the stored visibility.
    expect(fileAccess(protectedFile)).toEqual({
      visibility: null,
      hasPassword: true,
    })
    const html = render(protectedFile)
    expect(chosen(html, 'Public')).toBe(false)
    expect(chosen(html, 'Private')).toBe(false)
    expect(html).toContain('>Required<')
    expect(html).toContain('>Change<')
    expect(html).toContain('>Remove<')
  })
})
