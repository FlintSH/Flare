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
const permissions = vi.hoisted(() => [] as string[])
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ user: { permissions } }),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([true, false])(
  'resets the deletion choice and restores the draft on cancel (can delete files: %s)',
  (canDelete) => {
    permissions.length = 0
    if (canDelete) permissions.push('files.delete')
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
    const option = screen.queryByRole('checkbox')
    if (canDelete) {
      fireEvent.click(option!)
      expect(screen.getByText('Delete tag and files')).toBeTruthy()
    } else expect(option).toBeNull()
    fireEvent.click(screen.getByText('Cancel'))
    expect(name.value).toBe('My trip')
    expect(screen.getByText('Save tag')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByText('Delete tag…'))
    fireEvent.click(screen.getByText('Delete tag…'))
    expect(screen.getByText('Delete tag')).toBeTruthy()
  }
)
