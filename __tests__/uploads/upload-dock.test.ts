// @vitest-environment jsdom
import { createElement } from 'react'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { UploadDock } from '@/components/upload/upload-dock'

import { setFolderScanActivity } from '@/lib/uploads/activity'
import { uploadTray } from '@/lib/uploads/tray'

const sent = vi.hoisted(() => [] as ((file: unknown) => void)[])
vi.mock('@/lib/uploads/client', async (original) => ({
  ...(await original<typeof import('@/lib/uploads/client')>()),
  uploadFile: () => new Promise((resolve) => sent.push(resolve)),
}))
vi.mock('@/lib/router/navigation', () => ({
  usePathname: () => '/dashboard',
}))
vi.mock('@/hooks/use-permissions', () => ({
  usePermissions: () => ({ user: undefined }),
}))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }))

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  }
)

const scanning = (found: number, cancel: () => void) =>
  act(() => setFolderScanActivity({ found, cancel }))
const close = () =>
  fireEvent.click(screen.getByLabelText('Close uploads panel'))
const question = () => screen.queryByText(/^(Cancel|Stop) .*\?$/)?.textContent

afterEach(() => {
  setFolderScanActivity(null)
  cleanup()
})

it('asks before closing on unfinished work, and only about that work', async () => {
  render(createElement(UploadDock))
  act(() => uploadTray().add([new File(['a'], 'a.txt')], null, { options: {} }))
  close()
  expect(question()).toBe('Cancel remaining uploads?')

  const url = 'https://flare.test/a.txt'
  await act(async () => sent[0]({ id: 'f1', url, pageUrl: url, name: 'a.txt' }))
  expect(question()).toBeUndefined()

  // A question left open doesn't come back for a scan started later.
  const first = () => {}
  scanning(1, first)
  expect(question()).toBeUndefined()
  close()
  expect(question()).toBe('Stop scanning this folder?')
  scanning(250, first)
  expect(question()).toBe('Stop scanning this folder?')
  scanning(1, () => {})
  expect(question()).toBeUndefined()

  act(() => setFolderScanActivity(null))
  close()
  expect(screen.queryByLabelText('Uploads')).toBeNull()
})
