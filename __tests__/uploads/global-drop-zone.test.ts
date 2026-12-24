// @vitest-environment jsdom
import { createElement } from 'react'

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { GlobalDropZone } from '@/components/dashboard/global-drop-zone'

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ user: null }),
}))
vi.mock('@/hooks/use-fresh-defaults', () => ({
  useFreshDefaults: () => ({ read: vi.fn(), reading: false }),
}))

const text = { types: ['text/plain'], items: [{ kind: 'string' }] }
const files = { types: ['Files'], items: [{ kind: 'file' }] }

/** Drags across the page and out of the window. */
function dragOut(dataTransfer: object) {
  fireEvent.dragEnter(document.body, { dataTransfer })
  fireEvent.dragEnter(document.body, { dataTransfer })
  fireEvent.dragLeave(document.body, { dataTransfer })
  fireEvent.dragLeave(document.body, { dataTransfer })
}

const overlayShown = () =>
  screen.queryByRole('heading', { name: 'Drop files or folders to upload' }) !==
  null

beforeEach(() => {
  window.history.replaceState(null, '', '/dashboard')
  render(createElement(GlobalDropZone, { maxSize: null, saved: null }))
})
afterEach(cleanup)

it('shows while files are dragged over the page', () => {
  fireEvent.dragEnter(document.body, { dataTransfer: files })
  expect(overlayShown()).toBe(true)
  fireEvent.dragLeave(document.body, { dataTransfer: files })
  expect(overlayShown()).toBe(false)
})

it('hides after files leave, also when text was dragged out before', () => {
  dragOut(text)
  dragOut(files)
  expect(overlayShown()).toBe(false)
})

it('hides after files leave, also when files were dragged over Upload before', () => {
  window.history.replaceState(null, '', '/dashboard/upload')
  dragOut(files)
  window.history.replaceState(null, '', '/dashboard')
  dragOut(files)
  expect(overlayShown()).toBe(false)
})

it('leaves dropped text to the field under it', () => {
  // fireEvent returns false when a handler cancelled the event.
  expect(fireEvent.dragOver(document.body, { dataTransfer: text })).toBe(true)
  expect(fireEvent.drop(document.body, { dataTransfer: text })).toBe(true)
  expect(fireEvent.dragOver(document.body, { dataTransfer: files })).toBe(false)
})
