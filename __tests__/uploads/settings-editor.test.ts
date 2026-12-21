// @vitest-environment jsdom
import { createElement, useState } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  UploadSettingsEditor,
  type UploadSettingsValue,
} from '@/components/upload/upload-settings-editor'
import { UploadTips } from '@/components/upload/upload-tips'

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: [
          'files.upload',
          'files.share',
          'files.delete',
          'folders.manage',
          'tags.manage',
          'uploadProfiles.manage',
        ],
      },
    },
  }),
}))

const profile = (id: string, name: string, options: object) => ({
  id,
  name,
  options,
  updatedAt: '2026-12-01T00:00:00.000Z',
  usedBy: [],
})

const account = {
  profiles: [
    profile('p-blog', 'Blog', { tagIds: ['t-wip', 't-blog'] }),
    profile('p-home', 'Home', { visibility: 'PRIVATE', folderId: 'f1' }),
    profile('p-work', 'Work', { expiration: 'WEEK', expiryAction: 'DELETE' }),
  ],
  defaultProfileId: 'p-home' as string | null,
  accountOptions: {},
  effective: {},
  canShare: true,
}

const lists: Record<string, unknown> = {
  '/api/upload-profiles': account,
  '/api/tags': [
    { id: 't-blog', name: 'blog' },
    { id: 't-wip', name: 'wip' },
  ],
  '/api/folders': [
    {
      id: 'f1',
      name: 'Receipts',
      parentId: null,
      fileCount: 0,
      shareToken: null,
    },
  ],
}

const given = vi.fn<(value: UploadSettingsValue) => void>()
/** What the editor last gave its caller. */
const saved = () => given.mock.lastCall![0]

beforeEach(() => {
  given.mockClear()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (path: string) =>
        new Response(JSON.stringify({ data: lists[path] }), {
          headers: { 'Content-Type': 'application/json' },
        })
    )
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The editor with its value held as a form holds it. */
function Editor({
  start,
  ...props
}: {
  start: UploadSettingsValue
  withProfile?: boolean
  inherits?: boolean
}) {
  const [value, setValue] = useState(start)
  return createElement(UploadSettingsEditor, {
    ...props,
    value,
    onChange: (next: UploadSettingsValue) => {
      given(next)
      setValue(next)
    },
  })
}

async function show(props: Parameters<typeof Editor>[0]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    createElement(QueryClientProvider, { client }, createElement(Editor, props))
  )
  // The chips wait for the profiles.
  await waitFor(() =>
    expect(
      screen
        .getByRole('group', { name: 'Upload settings' })
        .getAttribute('aria-busy')
    ).toBe('false')
  )
}

const chip = (name: RegExp) => screen.getByRole('button', { name })
/** Opens a chip that is a menu, as the keyboard does. */
const openMenu = (name: RegExp) =>
  fireEvent.keyDown(chip(name), { key: 'Enter' })
const rows = () =>
  screen.getAllByRole('menuitemradio').map((row) => row.textContent)

describe('the Profile chip of saved settings', () => {
  it('lists the Default first, then the other profiles, none of them twice', async () => {
    await show({ start: { options: {} }, withProfile: true })
    expect(chip(/^Upload profile/).getAttribute('aria-label')).toBe(
      'Upload profile: Default'
    )
    expect(chip(/^Upload profile/).textContent).toBe('Default')

    openMenu(/^Upload profile/)
    await screen.findByRole('menuitemradio', { name: /^Default/ })
    // The Default's row is the default profile; in the words of the list.
    expect(rows()).toEqual([
      'DefaultPrivate · Never expires · into Receipts',
      'BlogPublic · Never expires · Unfiled · blog, wip',
      'WorkPublic · Deleted after 1 week · Unfiled',
    ])
    const menu = screen.getByRole('menu').textContent
    expect(menu).not.toMatch(/\(default\)|\(profile\)|No profile|Home/)
    expect(
      screen
        .getByRole('menuitemradio', { name: /^Default/ })
        .getAttribute('aria-checked')
    ).toBe('true')
  })

  it('saves a chosen profile by id, and the Default as no profile', async () => {
    await show({ start: { options: {} }, withProfile: true })

    openMenu(/^Upload profile/)
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /^Blog/ }))
    expect(saved().profileId).toBe('p-blog')
    await waitFor(() =>
      expect(chip(/^Upload profile/).getAttribute('aria-label')).toBe(
        'Upload profile: Blog'
      )
    )

    openMenu(/^Upload profile/)
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: /^Default/ })
    )
    expect(saved().profileId).toBeNull()
  })
})

describe('the chips of saved settings', () => {
  it('mark a setting made here and offer the inherited one', async () => {
    await show({ start: { options: { visibility: 'PRIVATE' } } })
    expect(chip(/^Access/).getAttribute('aria-label')).toBe(
      'Access: Private, set here'
    )

    fireEvent.click(chip(/^Access/))
    fireEvent.click(await screen.findByText(/^Use inherited setting/))
    expect(saved().options).toEqual({})
    // One choice, so the chip closes on it.
    await waitFor(() => expect(screen.queryByRole('radio')).toBeNull())
  })

  it('mark nothing and offer no way back in the Default', async () => {
    await show({
      start: { options: { visibility: 'PRIVATE', randomizeFileUrls: true } },
      inherits: false,
    })
    expect(chip(/^Access/).getAttribute('aria-label')).toBe('Access: Private')
    expect(chip(/^More/).getAttribute('aria-label')).toBe('More: Random names')
    // A setting left alone keeps its label, as on the other editors.
    expect(chip(/^Tags/).textContent).toBe('Tags')

    fireEvent.click(chip(/^Access/))
    await screen.findByRole('radio', { name: /^Private/ })
    expect(screen.queryByText(/^Use inherited setting/)).toBeNull()
    fireEvent.click(chip(/^Access/))

    openMenu(/^More/)
    await screen.findByRole('menuitemradio', { name: 'Random names' })
    expect(screen.queryByText(/^Use inherited setting/)).toBeNull()
  })

  it('close Access on a choice, and keep Tags open for the next', async () => {
    await show({ start: { options: {} } })

    fireEvent.click(chip(/^Access/))
    fireEvent.click(await screen.findByRole('radio', { name: /^Private/ }))
    expect(saved().options).toEqual({ visibility: 'PRIVATE' })
    await waitFor(() => expect(screen.queryByRole('radio')).toBeNull())

    fireEvent.click(chip(/^Tags/))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'blog' }))
    await waitFor(() => expect(saved().options.tagIds).toEqual(['t-blog']))
    fireEvent.click(screen.getByRole('checkbox', { name: 'wip' }))
    await waitFor(() =>
      expect(saved().options.tagIds).toEqual(['t-blog', 't-wip'])
    )
    expect(screen.getByRole('checkbox', { name: 'blog' })).toBeTruthy()
  })
})

describe('UploadTips', () => {
  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])(
    'keeps allowed links behind Upload tips (tools %s, profile %s)',
    (tools, createProfile) => {
      const onHide = vi.fn()
      render(
        createElement(UploadTips, { shown: { tools, createProfile }, onHide })
      )
      expect(screen.queryByRole('link')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Upload tips' }))
      expect(
        Boolean(
          screen.queryByRole('link', { name: 'Set up a screenshot tool' })
        )
      ).toBe(tools)
      expect(
        Boolean(
          screen.queryByRole('link', { name: 'Save settings as a profile' })
        )
      ).toBe(createProfile)
      fireEvent.click(screen.getByRole('button', { name: 'Hide these tips' }))
      expect(onHide).toHaveBeenCalledOnce()
    }
  )
})
