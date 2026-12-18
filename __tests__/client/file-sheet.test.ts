import { describe, expect, it } from 'vitest'

import {
  fileSheetHref,
  linkSheetHref,
  onOpenSheet,
  onViewImage,
  openFileSheet,
  openLinkSheet,
  rememberOpener,
  returnToOpener,
  setSheetFiles,
  sheetNeighbor,
  sheetSeed,
  viewImage,
} from '@/lib/client/file-sheet'
import { findShortcut, onOpenFind, openFind } from '@/lib/client/find'
import { handOff, onHandoff, takeHandoff } from '@/lib/client/handoff'
import { isEditable } from '@/lib/client/paste-claim'
import { readPreviewBytes } from '@/lib/client/preview-bytes'

const at = (pathname: string, search = '') => ({ pathname, search })

describe('sheet addresses', () => {
  it('opens a file sheet on the current page, keeping its query', () => {
    expect(fileSheetHref(at('/dashboard', '?folder=f1&search=cat'), 'x1')).toBe(
      '/dashboard?folder=f1&search=cat&file=x1'
    )
  })

  it('opens one sheet at a time', () => {
    expect(linkSheetHref(at('/dashboard/urls', '?file=x1'), 'l1')).toBe(
      '/dashboard/urls?link=l1'
    )
    expect(fileSheetHref(at('/dashboard/urls', '?link=l1'), 'x2')).toBe(
      '/dashboard/urls?file=x2'
    )
  })

  it('closes either sheet, leaving the rest of the address', () => {
    expect(fileSheetHref(at('/dashboard', '?search=cat&file=x1'), null)).toBe(
      '/dashboard?search=cat'
    )
    expect(fileSheetHref(at('/dashboard/urls', '?link=l1'), null)).toBe(
      '/dashboard/urls'
    )
  })
})

describe('sheetNeighbor', () => {
  it('steps through the library’s order and stops at its ends', () => {
    setSheetFiles([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    expect(sheetNeighbor('b', 1)).toBe('c')
    expect(sheetNeighbor('b', -1)).toBe('a')
    expect(sheetNeighbor('c', 1)).toBeNull()
    expect(sheetNeighbor('a', -1)).toBeNull()
  })

  it('has nothing beside a file the library isn’t showing', () => {
    setSheetFiles([{ id: 'a' }])
    expect(sheetNeighbor('z', 1)).toBeNull()
    setSheetFiles([])
    expect(sheetNeighbor('a', 1)).toBeNull()
  })
})

describe('sheetSeed', () => {
  it('lends the library’s copy of a file it shows, and nothing else', () => {
    const shown = { id: 'b', name: 'cat.png' }
    setSheetFiles([{ id: 'a' }, shown])
    expect(sheetSeed('b')).toBe(shown)
    expect(sheetSeed('z')).toBeNull()
    setSheetFiles([])
    expect(sheetSeed('b')).toBeNull()
  })
})

describe('SSR safety outside the browser DOM', () => {
  it('handles client event and DOM helpers without throwing when window/document/Element are undefined', async () => {
    expect(isEditable(null)).toBe(false)
    expect(() => openFind()).not.toThrow()
    expect(() => onOpenFind(() => {})()).not.toThrow()
    expect(['⌘K', 'Ctrl K']).toContain(findShortcut())

    const unsubHandoff = onHandoff(() => {})
    expect(() => handOff({ kind: 'text', text: 'hello' })).not.toThrow()
    expect(takeHandoff('text')).toEqual({ kind: 'text', text: 'hello' })
    expect(takeHandoff('text')).toBeNull()
    unsubHandoff()

    expect(() => openFileSheet('f1')).not.toThrow()
    expect(() => openLinkSheet('l1')).not.toThrow()
    expect(() => onOpenSheet(() => {})()).not.toThrow()
    expect(viewImage({ id: 'f1' })).toBe(false)
    expect(() => onViewImage(() => true)()).not.toThrow()
    expect(() => rememberOpener('f1')).not.toThrow()
    expect(() => returnToOpener()).not.toThrow()

    const response = new Response('abc')
    const result = await readPreviewBytes(response, -5)
    expect(result.bytes.byteLength).toBe(0)
    expect(result.truncated).toBe(true)
  })
})
