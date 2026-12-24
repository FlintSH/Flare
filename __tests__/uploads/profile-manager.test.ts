// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UploadsSection } from '@/components/profile/uploads-section'
import { ProfileManager } from '@/components/upload-profiles/profile-manager'

const harness = vi.hoisted(() => ({
  permissions: [] as string[],
  search: '',
  refresh: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: harness.permissions,
      },
    },
  }),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: harness.refresh }),
  useSearchParams: () => new URLSearchParams(harness.search),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/hooks/use-toast', () => ({
  toast: harness.toast,
  useToast: () => ({ toast: harness.toast }),
}))
const list = <T>(items: T[]) => ({
  loading: false,
  error: null,
  refresh: async () => {},
  changed: () => {},
  ...({ items } as object),
})
vi.mock('@/hooks/use-folders', async (original) => ({
  ...(await original<typeof import('@/hooks/use-folders')>()),
  useFolders: () => ({
    ...list([]),
    folders: [
      {
        id: 'f1',
        name: 'Receipts',
        parentId: null,
        fileCount: 0,
        shareToken: null,
      },
    ],
  }),
}))
vi.mock('@/hooks/use-tags', async (original) => ({
  ...(await original<typeof import('@/hooks/use-tags')>()),
  useTags: () => ({
    ...list([]),
    tags: [
      { id: 'a', name: 'wip' },
      { id: 'b', name: 'blog' },
    ],
  }),
}))

const MEMBER = [
  'files.upload',
  'files.share',
  'files.delete',
  'folders.manage',
  'tags.manage',
  'profile.update',
]

const profiles = {
  profiles: [
    {
      id: 'p1',
      name: 'Blog',
      options: { expiration: 'WEEK', expiryAction: 'DELETE' },
      updatedAt: '2026-12-01T00:00:00.000Z',
      usedBy: [{ id: 't1', name: 'Blog uploader' }],
    },
    {
      id: 'p2',
      name: 'Work',
      options: { visibility: 'PRIVATE', folderId: 'f1', tagIds: ['a', 'b'] },
      updatedAt: '2026-12-01T00:00:00.000Z',
      usedBy: [],
    },
  ],
  defaultProfileId: 'p2' as string | null,
  accountOptions: {},
  effective: {},
  canShare: true,
}

/** The list with the Default held by the profile made for it. */
const plainProfiles = {
  ...profiles,
  profiles: [
    profiles.profiles[0],
    {
      id: 'pd',
      name: 'Default',
      options: { visibility: 'PRIVATE' },
      updatedAt: '2026-12-01T00:00:00.000Z',
      usedBy: [],
    },
    profiles.profiles[1],
  ],
  defaultProfileId: 'pd',
}

const fetchMock = vi.fn<typeof fetch>()
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
const calls = (path: string, method = 'GET') =>
  fetchMock.mock.calls.filter(
    ([url, init]) => url === path && (init?.method ?? 'GET') === method
  )

/** Answers the profile list with `data`, and anything else with nothing. */
const serve = (data: unknown) =>
  fetchMock.mockImplementation(async (url) =>
    url === '/api/upload-profiles' ? json(data) : json({})
  )
const sentTo = (path: string, method: string) =>
  calls(path, method).map(([, init]) => JSON.parse(String(init?.body)))
/** Opens a row's menu, as the keyboard does. */
const openMenu = async (name: string) =>
  fireEvent.keyDown(
    await screen.findByRole('button', { name: `More for ${name}` }),
    { key: 'Enter' }
  )
function show(element: ReturnType<typeof createElement>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(createElement(QueryClientProvider, { client }, element))
}

/** Each row's button as its pieces of text: the name, then what uploads get. */
const rowNames = () =>
  screen.getAllByRole('listitem').map((row) => {
    const texts: string[] = []
    const walker = document.createTreeWalker(
      within(row).getAllByRole('button')[0],
      NodeFilter.SHOW_TEXT
    )
    while (walker.nextNode()) texts.push(walker.currentNode.textContent ?? '')
    return texts.join(' | ')
  })

beforeEach(() => {
  harness.permissions = [...MEMBER, 'uploadProfiles.manage']
  harness.search = ''
  fetchMock.mockImplementation(async (url) =>
    url === '/api/upload-profiles' ? json(profiles) : json({})
  )
  vi.stubGlobal('fetch', fetchMock)
  // jsdom lays nothing out; the dialogs and menus ask it to.
  Element.prototype.scrollIntoView = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('the list of upload settings', () => {
  it('shows the default profile first, then the others, each with what uploads get', async () => {
    show(createElement(ProfileManager))
    await screen.findByText('Blog')
    expect(
      screen.getByRole('heading', { name: 'Upload profiles' })
    ).toBeTruthy()
    expect(rowNames()).toEqual([
      // The tags by name, not "2 tags".
      'Work | Default | Private | Never expires | into Receipts | blog, wip',
      'Blog | Public | Deleted after 1 week | Unfiled',
    ])
    // Every profile has its menu; the first row is one here.
    expect(screen.getByRole('button', { name: 'More for Work' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'More for Blog' })).toBeTruthy()
  })

  it('shows the profile named Default as the Default alone: edited, never deleted', async () => {
    serve(plainProfiles)
    show(createElement(ProfileManager))
    await screen.findByText('Blog')
    expect(rowNames()).toEqual([
      'Default | Private | Never expires | Unfiled',
      'Blog | Public | Deleted after 1 week | Unfiled',
      'Work | Private | Never expires | into Receipts | blog, wip',
    ])
    // One Default: no badge, no suffix, and no menu to delete it from.
    expect(screen.getAllByText('Default')).toHaveLength(1)
    expect(
      screen.queryByRole('button', { name: 'More for Default' })
    ).toBeNull()
    fireEvent.click(screen.getByText('Default').closest('button')!)
    const dialog = await screen.findByRole('dialog', { name: 'Default' })
    expect(within(dialog).queryByLabelText('Name')).toBeNull()
  })

  it('starts with the account’s settings when no profile is the default', async () => {
    fetchMock.mockImplementation(async (url) =>
      url === '/api/upload-profiles'
        ? json({ ...profiles, defaultProfileId: null })
        : json({})
    )
    show(createElement(ProfileManager))
    await screen.findByText('Blog')
    expect(rowNames()[0]).toBe('Default | Public | Never expires | Unfiled')
    // The Default alone is no profile: nothing to export or delete.
    expect(
      screen.queryByRole('button', { name: 'More for Default' })
    ).toBeNull()
  })

  it('opens the same editor from every row, named only for a profile', async () => {
    show(createElement(ProfileManager))
    fireEvent.click((await screen.findByText('Blog')).closest('button')!)
    const dialog = await screen.findByRole('dialog', { name: 'Edit profile' })
    expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe(
      'Blog'
    )
    for (const chip of ['Access', 'Expires', 'Folder', 'Tags', 'More'])
      expect(
        within(dialog).getByRole('button', { name: new RegExp(`^${chip}: `) })
      ).toBeTruthy()
    expect(within(dialog).getByText('Used by Blog uploader.')).toBeTruthy()
    // Nothing changed yet.
    expect(
      within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Save' })
        .disabled
    ).toBe(true)
  })

  it('offers no inherited setting in the Default’s editor, which nothing sits under', async () => {
    serve(plainProfiles)
    show(createElement(ProfileManager))
    // A profile's own setting can go back to the Default's.
    fireEvent.click((await screen.findByText('Work')).closest('button')!)
    const profile = await screen.findByRole('dialog', { name: 'Edit profile' })
    fireEvent.click(within(profile).getByRole('button', { name: /^Access: / }))
    expect(await screen.findByText(/^Use inherited setting/)).toBeTruthy()
    fireEvent.click(within(profile).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit profile' })).toBeNull()
    )

    fireEvent.click(screen.getByText('Default').closest('button')!)
    const dialog = await screen.findByRole('dialog', { name: 'Default' })
    fireEvent.click(within(dialog).getByRole('button', { name: /^Access: / }))
    await screen.findByRole('radio', { name: /^Public/ })
    expect(screen.queryByText(/^Use inherited setting/)).toBeNull()
  })

  it('asks before deleting and says its connections keep the settings', async () => {
    show(createElement(ProfileManager))
    await openMenu('Blog')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete Blog?',
    })
    expect(
      within(dialog).getByText(
        'Blog uploader keeps these settings. Files already uploaded stay as they are.'
      )
    ).toBeTruthy()
    expect(calls('/api/upload-profiles/p1', 'DELETE')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(calls('/api/upload-profiles/p1', 'DELETE')).toHaveLength(1)
    )
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({ title: 'Blog deleted' })
    )
  })

  it('says what new uploads get when the profile deleted is the default', async () => {
    show(createElement(ProfileManager))
    await openMenu('Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Delete Work?',
    })
    expect(
      within(dialog).getByText(
        'New uploads will be Public · Never expires · Unfiled. Files already uploaded stay as they are.'
      )
    ).toBeTruthy()
  })
})

describe('Use as default', () => {
  it('copies the profile into the Default when there is no default profile, with Undo', async () => {
    serve({ ...profiles, defaultProfileId: null })
    show(createElement(ProfileManager))
    await openMenu('Blog')
    // Nothing is ticked: the Default takes a copy, the profile stays.
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull()
    fetchMock.mockImplementation(async (url, init) =>
      url === '/api/upload-profiles' && init?.method === 'POST'
        ? json({ data: { id: 'new', name: 'Default', options: {} } }, 201)
        : url === '/api/upload-profiles'
          ? json({ ...profiles, defaultProfileId: null })
          : json({})
    )
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Use as default' })
    )
    await waitFor(() =>
      expect(sentTo('/api/upload-profiles', 'POST')).toEqual([
        {
          name: 'Default',
          options: { expiration: 'WEEK', expiryAction: 'DELETE' },
          makeDefault: true,
        },
      ])
    )
    // The default pointer never moves to the profile itself.
    expect(calls('/api/upload-profiles/default', 'PUT')).toHaveLength(0)
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Default now matches Blog' })
      )
    )
    const notice = harness.toast.mock.calls.at(-1)![0]
    expect(notice.description).toBeUndefined()
    expect(notice.action.props.children).toBe('Undo')

    // Undo takes the copy back: the profile made for it goes.
    notice.action.props.onClick()
    await waitFor(() =>
      expect(calls('/api/upload-profiles/new', 'DELETE')).toHaveLength(1)
    )
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({ title: 'Undone' })
    )
  })

  it('copies the profile into the profile named Default, which stays the default', async () => {
    serve(plainProfiles)
    show(createElement(ProfileManager))
    await openMenu('Work')
    fetchMock.mockImplementation(async (url, init) =>
      url === '/api/upload-profiles/pd' && init?.method === 'PUT'
        ? json({
            data: {
              ...plainProfiles.profiles[1],
              updatedAt: '2026-12-02T00:00:00.000Z',
            },
          })
        : url === '/api/upload-profiles'
          ? json(plainProfiles)
          : json({})
    )
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Use as default' })
    )
    await waitFor(() =>
      expect(sentTo('/api/upload-profiles/pd', 'PUT')).toEqual([
        {
          name: 'Default',
          options: {
            visibility: 'PRIVATE',
            folderId: 'f1',
            tagIds: ['a', 'b'],
          },
          revision: '2026-12-01T00:00:00.000Z',
        },
      ])
    )
    // No second profile named Default, and the default stays where it is.
    expect(calls('/api/upload-profiles', 'POST')).toHaveLength(0)
    expect(calls('/api/upload-profiles/default', 'PUT')).toHaveLength(0)
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Default now matches Work' })
      )
    )

    // Undo puts back what the Default held, at the revision the save gave.
    harness.toast.mock.calls.at(-1)![0].action.props.onClick()
    await waitFor(() =>
      expect(sentTo('/api/upload-profiles/pd', 'PUT')[1]).toEqual({
        name: 'Default',
        options: { visibility: 'PRIVATE' },
        revision: '2026-12-02T00:00:00.000Z',
      })
    )
  })

  it('says so and reads the list again when the copy is refused', async () => {
    serve(plainProfiles)
    show(createElement(ProfileManager))
    await openMenu('Blog')
    fetchMock.mockImplementation(async (url, init) =>
      init?.method === 'PUT'
        ? json(
            {
              error: 'Profile changed or was removed. Reload it before saving.',
            },
            409
          )
        : json(plainProfiles)
    )
    const reads = calls('/api/upload-profiles').length
    fireEvent.click(
      await screen.findByRole('menuitem', { name: 'Use as default' })
    )
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({
        title: 'Couldn’t save the default',
        description: 'Profile changed or was removed. Reload it before saving.',
        variant: 'destructive',
      })
    )
    await waitFor(() =>
      expect(calls('/api/upload-profiles').length).toBeGreaterThan(reads)
    )
  })

  it('moves the default between profiles when a person’s own profile is the default', async () => {
    show(createElement(ProfileManager))
    await openMenu('Blog')
    const item = await screen.findByRole('menuitemcheckbox', {
      name: 'Use as default',
    })
    expect(item.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(item)
    await waitFor(() =>
      expect(sentTo('/api/upload-profiles/default', 'PUT')).toEqual([
        { profileId: 'p1' },
      ])
    )
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({
        title: 'Blog is now the default',
      })
    )
    // Moved, not copied: no profile is written or made.
    expect(calls('/api/upload-profiles', 'POST')).toHaveLength(0)
    expect(calls('/api/upload-profiles/p1', 'PUT')).toHaveLength(0)

    await openMenu('Work')
    const current = await screen.findByRole('menuitemcheckbox', {
      name: 'Use as default',
    })
    expect(current.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(current)
    await waitFor(() =>
      expect(sentTo('/api/upload-profiles/default', 'PUT')[1]).toEqual({
        profileId: null,
      })
    )
    await waitFor(() =>
      expect(harness.toast).toHaveBeenCalledWith({
        title: 'Work is no longer the default',
      })
    )
  })
})

describe('what the address can open', () => {
  it('duplicates a named default with only its saved choices, after naming it', async () => {
    show(createElement(ProfileManager))
    await openMenu('Work')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Duplicate' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Duplicate profile',
    })
    const name = within(dialog).getByLabelText<HTMLInputElement>('Name')
    expect(name.value).toBe('')
    expect(within(dialog).queryByText('Import from file')).toBeNull()
    expect(calls('/api/upload-profiles', 'POST')).toHaveLength(0)
    fetchMock.mockImplementation(async (_url, init) =>
      init?.method === 'POST'
        ? json({ data: { id: 'copy', name: 'Project', options: {} } }, 201)
        : json(profiles)
    )
    fireEvent.change(name, { target: { value: 'Project' } })
    fireEvent.keyDown(name, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sentTo('/api/upload-profiles', 'POST')).toEqual([
      { name: 'Project', options: profiles.profiles[1].options },
    ])
    expect(calls('/api/upload-profiles/p2', 'PUT')).toHaveLength(0)
  })

  it('opens a new profile when the address asks for one, once', async () => {
    harness.search = 'new=profile'
    window.history.replaceState(
      null,
      '',
      '/dashboard/profile?section=uploads&new=profile'
    )
    show(createElement(ProfileManager))
    const dialog = await screen.findByRole('dialog', { name: 'New profile' })
    expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe(
      ''
    )
    expect(within(dialog).getByRole('button', { name: 'Import from file' }))
    expect(window.location.search).toBe('?section=uploads')
  })

  it('opens the Default’s editor when the address asks for the Default', async () => {
    harness.search = 'new=default'
    window.history.replaceState(
      null,
      '',
      '/dashboard/profile?section=uploads&new=default'
    )
    serve({ ...profiles, defaultProfileId: null })
    show(createElement(ProfileManager))
    const dialog = await screen.findByRole('dialog', { name: 'Default' })
    expect(within(dialog).queryByLabelText('Name')).toBeNull()
    expect(
      within(dialog).getByText(
        'Uploads, pastes and tools without their own settings use it.'
      )
    ).toBeTruthy()
    expect(window.location.search).toBe('?section=uploads')
  })

  it('opens a person’s own default profile for the same address', async () => {
    harness.search = 'new=default'
    show(createElement(ProfileManager))
    const dialog = await screen.findByRole('dialog', { name: 'Edit profile' })
    expect(within(dialog).getByLabelText<HTMLInputElement>('Name').value).toBe(
      'Work'
    )
  })

  it('refuses the Default’s name for a new profile, without asking the server', async () => {
    harness.search = 'new=profile'
    show(createElement(ProfileManager))
    const dialog = await screen.findByRole('dialog', { name: 'New profile' })
    fireEvent.change(within(dialog).getByLabelText('Name'), {
      target: { value: 'Default' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect((await within(dialog).findByRole('alert')).textContent).toBe(
      'The Default already has that name.'
    )
    expect(calls('/api/upload-profiles', 'POST')).toHaveLength(0)
  })
})

describe('a role that can edit its profile but has no upload profiles', () => {
  const account = {
    randomizeFileUrls: false,
    defaultFileExpiration: null,
    defaultFileExpirationAction: null,
  }

  beforeEach(() => {
    harness.permissions = MEMBER
  })

  it('has the Default alone, which holds the account’s own settings', async () => {
    const saved = vi.fn()
    show(createElement(ProfileManager, { account, onAccountSaved: saved }))
    expect(
      screen.getByRole('heading', { name: 'Default upload settings' })
    ).toBeTruthy()
    expect(rowNames()).toEqual(['Default | Public | Never expires | Unfiled'])
    expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
    // The profile routes need the permission this role lacks.
    expect(calls('/api/upload-profiles')).toHaveLength(0)

    fireEvent.click(screen.getByText('Default').closest('button')!)
    const dialog = await screen.findByRole('dialog', { name: 'Default' })
    const chips = within(dialog)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter(Boolean)
    expect(chips).toEqual([
      'Expires: Never expires',
      'File naming: Original names',
    ])
    expect(
      within(dialog).getByText(
        'Other settings need the “Manage upload profiles” permission.'
      )
    ).toBeTruthy()

    fireEvent.keyDown(
      within(dialog).getByRole('button', { name: /^File naming: / }),
      { key: 'Enter' }
    )
    fireEvent.click(
      await screen.findByRole('menuitemradio', { name: 'Random names' })
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(calls('/api/profile', 'PUT')).toHaveLength(1))
    expect(
      JSON.parse(String(calls('/api/profile', 'PUT')[0][1]?.body))
    ).toEqual({
      randomizeFileUrls: true,
    })
    await waitFor(() => expect(saved).toHaveBeenCalledOnce())
    expect(harness.toast).toHaveBeenCalledWith({ title: 'Default saved' })
    expect(calls('/api/upload-profiles')).toHaveLength(0)
  })

  it('opens its Default when the address asks for the Default', async () => {
    harness.search = 'new=default'
    show(createElement(ProfileManager, { account }))
    const dialog = await screen.findByRole('dialog', { name: 'Default' })
    expect(
      within(dialog).getByRole('button', { name: /^Expires: / })
    ).toBeTruthy()
  })

  it('shows an expiry the account already has', () => {
    show(
      createElement(ProfileManager, {
        account: {
          randomizeFileUrls: true,
          defaultFileExpiration: 'DAY',
          defaultFileExpirationAction: 'SET_PRIVATE',
        },
      })
    )
    expect(rowNames()).toEqual([
      'Default | Public | Private after 1 day | Unfiled',
    ])
  })

  it('is the one card of the Uploads section', () => {
    const { container } = show(
      createElement(UploadsSection, {
        user: { ...account } as never,
        onUpdate: () => {},
      })
    )
    expect(container.querySelector('#upload-profiles')).toBeTruthy()
    expect(container.querySelectorAll('[id]')).toHaveLength(1)
  })
})

describe('a role that can change neither', () => {
  it('has no list', () => {
    harness.permissions = ['files.upload']
    const { container } = show(
      createElement(ProfileManager, {
        account: {
          randomizeFileUrls: false,
          defaultFileExpiration: null,
          defaultFileExpirationAction: null,
        },
      })
    )
    expect(container.textContent).toBe('')
    cleanup()
    show(
      createElement(UploadsSection, {
        user: {} as never,
        onUpdate: () => {},
      })
    )
    expect(
      screen.getByText('Your role can’t change upload settings.')
    ).toBeTruthy()
  })
})
