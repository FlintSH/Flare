// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProfileClient } from '@/components/profile'

import { DEFAULT_APPEARANCE } from '@/lib/customization/schema'
import { DEFAULT_PERSONAL_EMBED } from '@/lib/embeds/defaults'
import type { PROFILE_SECTIONS } from '@/lib/preferences/navigation'

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  refresh: vi.fn(),
  toast: vi.fn(),
  // The cards have their own tests; here each is a name in its place.
  card: async (name: string, id?: string) => {
    const { createElement } = await import('react')
    return () => createElement('div', { id, 'data-card': name }, name)
  },
}))

vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: () => {} }),
  usePathname: () => '/dashboard/profile',
  useSearchParams: () => new URLSearchParams(),
  useLinkStatus: () => ({ pending: false }),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: { id: 'u1', name: 'Ada', permissions: mocks.permissions },
    },
  }),
  signOut: async () => {},
}))
vi.mock('@/hooks/use-sign-out', () => ({ useSignOut: () => () => {} }))
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}))

vi.mock('@/components/profile/account', async () => ({
  ProfileAccount: await mocks.card('name, photo, email'),
}))
vi.mock('@/components/profile/security', async () => ({
  ProfileSecurity: await mocks.card('password form'),
}))
vi.mock('@/components/profile/security/sign-in-security', async () => ({
  SignInSecurity: await mocks.card('sign-in security', 'sign-in-security'),
}))
vi.mock('@/components/profile/security/profile-sessions', async () => ({
  ProfileSessions: await mocks.card('sessions and history', 'active-sessions'),
}))
vi.mock('@/components/profile/uploads-section', async () => ({
  UploadsSection: await mocks.card('uploads'),
}))
vi.mock('@/components/integrations/integrations-panel', async () => ({
  IntegrationsPanel: await mocks.card('integrations'),
}))
vi.mock('@/components/embeds/personal-embed-settings', async () => ({
  PersonalEmbedSettings: await mocks.card('embeds'),
}))
vi.mock('@/components/invites/invite-manager', async () => ({
  InviteManager: await mocks.card('invites'),
}))
vi.mock('@/components/profile/export', async () => ({
  ProfileExport: await mocks.card('export'),
}))

const MEMBER = [
  'profile.update',
  'files.upload',
  'files.share',
  'tokens.manage',
  'appearance.personal',
]

const props = {
  user: {
    id: 'u1',
    name: 'Ada',
    email: 'ada@example.test',
    image: null,
    storageUsed: 0,
    roles: [],
    permissions: [],
    randomizeFileUrls: false,
    urlId: 'a1b2c',
    vanityId: null as string | null,
    fileCount: 0,
    shortUrlCount: 0,
    defaultFileExpiration: null,
    defaultFileExpirationAction: null,
  },
  quotasEnabled: false,
  formattedQuota: '',
  formattedUsed: '',
  usagePercentage: 0,
  initialSection: 'account' as (typeof PROFILE_SECTIONS)[number],
  initialEmbed: DEFAULT_PERSONAL_EMBED,
  appearance: {
    brand: DEFAULT_APPEARANCE.brand,
    sharing: DEFAULT_APPEARANCE.sharing,
  },
  invitesInUsers: false,
}

function open(address: string, overrides: Partial<typeof props> = {}) {
  window.history.replaceState(null, '', `/dashboard/profile${address}`)
  render(createElement(ProfileClient, { ...props, ...overrides }))
}
const sections = () =>
  within(screen.getByRole('navigation', { name: 'Profile sections' }))
    .getAllByRole('button')
    .map((button) => button.querySelector('span span')?.textContent)
/** The cards of the section on screen, in order. */
const cards = () =>
  [...document.querySelectorAll('section:not([hidden]) [data-card]')].map(
    (node) => node.getAttribute('data-card')
  )

beforeEach(() => {
  mocks.permissions = MEMBER
  vi.clearAllMocks()
  // The shell asks whether its sidebar is showing before it moves focus.
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('profile sections', () => {
  it('lists them in one order, with Security after Account', () => {
    mocks.permissions = [...MEMBER, 'invites.create']
    open('')
    expect(sections()).toEqual([
      'Account',
      'Security',
      'Uploads',
      'Integrations',
      'Embeds',
      'Invites',
      'Your data',
    ])
  })

  it('keeps Account to who you are: identity, vanity URL and roles', () => {
    open('?section=account')
    expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy()
    expect(cards()).toEqual(['name, photo, email'])
    const identity = document.getElementById('profile-identity')!
    expect(within(identity).getByLabelText('Vanity URL')).toBeTruthy()
    expect(identity.querySelector('#vanity-url')).toBeTruthy()
    expect(screen.getByText(/^Your roles\./)).toBeTruthy()
    // The jump links and the appearance card are gone, and nothing of
    // Security is loaded until it is opened.
    expect(screen.queryByRole('navigation', { name: /shortcuts/i })).toBeNull()
    expect(screen.queryByText('Appearance')).toBeNull()
    expect(document.getElementById('workspace-appearance')).toBeNull()
    expect(document.getElementById('password')).toBeNull()
    expect(document.getElementById('active-sessions')).toBeNull()
  })

  it('says whom to ask about roles only to people who cannot assign them', () => {
    const roles = () => screen.getByText(/^Your roles\./).textContent
    open('?section=account')
    expect(roles()).toBe('Your roles. Ask an administrator to change them.')
    cleanup()
    for (const held of ['users.roles', 'administrator']) {
      mocks.permissions = [...MEMBER, held]
      open('?section=account')
      expect(roles(), held).toBe('Your roles.')
      cleanup()
    }
    // Seeing the Users page is not changing roles there.
    mocks.permissions = [...MEMBER, 'users.read']
    open('?section=account')
    expect(roles()).toBe('Your roles. Ask an administrator to change them.')
  })

  it('holds sign-in security, password, sessions and history in Security', () => {
    open('?section=security', { initialSection: 'security' })
    expect(screen.getByRole('heading', { name: 'Security' })).toBeTruthy()
    expect(cards()).toEqual([
      'sign-in security',
      'password form',
      'sessions and history',
    ])
    expect(
      document
        .getElementById('password')
        ?.contains(screen.getByText('Password'))
    ).toBe(true)
    expect(document.getElementById('profile-identity')).toBeNull()
  })

  it('describes the cards a limited account can actually use', () => {
    mocks.permissions = ['files.read', 'invites.create', 'webhooks.manage']
    open('')
    const nav = within(
      screen.getByRole('navigation', { name: 'Profile sections' })
    )
    for (const summary of [
      'Your roles',
      'Passkeys, 2FA, sessions',
      'Webhooks and delivery history',
      'Storage',
    ]) {
      expect(nav.getByText(summary)).toBeTruthy()
    }
  })

  it('distinguishes plain upload defaults and token-only connections', () => {
    mocks.permissions = ['profile.update', 'files.upload', 'tokens.manage']
    open('')
    const nav = within(
      screen.getByRole('navigation', { name: 'Profile sections' })
    )
    expect(nav.getByText('Upload defaults')).toBeTruthy()
    expect(nav.getByText('Tools, tokens')).toBeTruthy()
    expect(nav.getByText('Storage, delete account')).toBeTruthy()
  })

  it.each([null, 'profile.export', 'files.read', 'links.read'])(
    'matches both deletion warnings to export access with %s missing',
    (missing) => {
      mocks.permissions = [
        'profile.update',
        'profile.export',
        'files.read',
        'links.read',
      ].filter((permission) => permission !== missing)
      open('?section=data', { initialSection: 'data' })
      const canExport = !missing
      expect(cards().includes('export')).toBe(canExport)
      const reminder = 'Export what you need first.'
      const card = screen.getByText(/^This permanently deletes your account/)
      expect(card.textContent?.includes(reminder)).toBe(canExport)
      fireEvent.click(screen.getByRole('button', { name: 'Delete account' }))
      const dialog = screen.getByRole('alertdialog')
      expect(dialog.textContent).toContain(
        'Your account, files and links will be deleted permanently.'
      )
      expect(dialog.textContent?.includes(reminder)).toBe(canExport)
    }
  )

  it('shows only what the role may change', () => {
    mocks.permissions = []
    open('')
    expect(sections()).toEqual(['Account', 'Security', 'Your data'])
    expect(cards()).toEqual([])
    expect(screen.getByText(/^Your roles\./)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Security/ }))
    // Two-factor and sessions are the account's own, whatever its role.
    expect(cards()).toEqual(['sign-in security', 'sessions and history'])
  })

  it.each([
    ['?section=account#password', 'password'],
    ['?section=account#sign-in-security', 'sign-in-security'],
    ['?section=account#active-sessions', 'active-sessions'],
    ['#active-sessions', 'active-sessions'],
  ])('opens Security for the old address %s', (address, anchor) => {
    // As the server renders it: it never sees the fragment.
    open(address, { initialSection: 'account' })
    expect(screen.getByRole('heading', { name: 'Security' })).toBeTruthy()
    expect(window.location.search + window.location.hash).toBe(
      `?section=security#${anchor}`
    )
    expect(document.getElementById(anchor)?.closest('[hidden]')).toBeNull()
  })

  it.each(['?section=appearance', '?section=account#workspace-appearance'])(
    'opens Account for the old appearance address %s',
    (address) => {
      open(address)
      expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy()
      expect(window.location.search + window.location.hash).toBe(
        '?section=account'
      )
    }
  )
})

describe('profile invites', () => {
  it('stays for members who may invite but cannot open Users', () => {
    mocks.permissions = [...MEMBER, 'invites.create']
    open('?section=invites', { initialSection: 'invites' })
    expect(sections()).toContain('Invites')
    expect(screen.getByRole('heading', { name: 'Invites' })).toBeTruthy()
    expect(cards()).toEqual(['invites'])
  })

  it('goes for people who manage invites in Users', () => {
    mocks.permissions = [...MEMBER, 'invites.create', 'users.read']
    open('?section=account', { invitesInUsers: true })
    expect(sections()).not.toContain('Invites')
    expect(cards()).not.toContain('invites')
  })

  it('is not offered without the permission to invite', () => {
    open('?section=invites', { initialSection: 'invites' })
    expect(sections()).not.toContain('Invites')
    expect(screen.getByRole('heading', { name: 'Account' })).toBeTruthy()
  })
})

describe('vanity URL, now in Identity', () => {
  const sent = () =>
    vi
      .mocked(fetch)
      .mock.calls.map(([path, init]) => [
        path,
        init?.method,
        JSON.parse(String(init?.body)),
      ])

  it('saves the name and says what the server refused', async () => {
    const answers = [
      new Response(
        JSON.stringify({ error: 'That vanity URL is already in use' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      ),
      new Response(JSON.stringify({ data: { vanityId: 'ada-l' } }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answers.shift()!)
    )
    open('?section=account')
    const field = screen.getByLabelText('Vanity URL') as HTMLInputElement
    const save = screen.getByRole('button', { name: 'Save' })
    expect(screen.getByText('/a1b2c/filename')).toBeTruthy()
    expect((save as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()

    fireEvent.change(field, { target: { value: 'ada' } })
    expect(screen.getByText('/ada/filename')).toBeTruthy()
    fireEvent.click(save)
    await waitFor(() =>
      expect(screen.getByText('That vanity URL is already in use')).toBeTruthy()
    )
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(mocks.refresh).not.toHaveBeenCalled()

    fireEvent.change(field, { target: { value: 'ada-l' } })
    expect(screen.queryByText('That vanity URL is already in use')).toBeNull()
    fireEvent.click(save)
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'Vanity URL saved' })
    )
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(sent()).toEqual([
      ['/api/profile', 'PUT', { vanityId: 'ada' }],
      ['/api/profile', 'PUT', { vanityId: 'ada-l' }],
    ])
  })

  it('clears a saved name', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ data: { vanityId: null } }), {
            headers: { 'Content-Type': 'application/json' },
          })
      )
    )
    open('?section=account', { user: { ...props.user, vanityId: 'ada' } })
    const field = screen.getByLabelText('Vanity URL') as HTMLInputElement
    expect(field.value).toBe('ada')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenCalledWith({ title: 'Vanity URL removed' })
    )
    expect(field.value).toBe('')
    expect(sent()).toEqual([['/api/profile', 'PUT', { vanityId: null }]])
  })
})
