// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { TagManager } from '@/components/tags/tag-manager'

vi.mock('@/hooks/use-tags', () => ({
  useTags: () => ({
    tags: [{ id: 'one', name: 'Travel', fileCount: 4 }],
    loading: false,
    error: null,
    changed: vi.fn(),
  }),
}))
vi.mock('@/hooks/use-saved-uses', () => ({ useUsedBy: () => null }))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ user: null }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers only confirmation and cancel when deleting a tag and restores the draft on cancel', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  render(
    createElement(TagManager, {
      open: true,
      onOpenChange: vi.fn(),
      onDeleted: vi.fn(),
    })
  )
  fireEvent.click(screen.getByText('Travel'))
  const name = screen.getByLabelText('Name') as HTMLInputElement
  fireEvent.change(name, { target: { value: 'My trip' } })
  fireEvent.click(screen.getByText('Delete tag…'))
  expect(screen.queryByText('Save tag')).toBeNull()
  expect(screen.queryByText('Delete tag…')).toBeNull()
  expect(screen.getByText('Delete tag')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByText('Cancel'))
  fireEvent.click(screen.getByText('Cancel'))
  expect(name.value).toBe('My trip')
  expect(screen.getByText('Save tag')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByText('Delete tag…'))
})
