// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InviteManager } from '@/components/invites/invite-manager'

import type { InvitePolicyView } from '@/lib/invites/policy'

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'robin',
        sessionId: 'robin-browser',
        permissions: ['invites.create'],
        roles: [],
      },
    },
  }),
}))
// The router follows the address, as Next.js does after `replaceState`.
vi.mock('@/lib/router/navigation', () => ({
  useSearchParams: () => new URLSearchParams(window.location.search),
  useLinkStatus: () => ({ pending: false }),
}))
const { toast } = vi.hoisted(() => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))

const LIMITS = { activeInvites: 2, usesPerInvite: 1, lifetimeDays: 30 }
/** What the server says the account may do, read with each list. */
let policy: InvitePolicyView

beforeEach(() => {
  policy = {
    canCreate: true,
    canManage: false,
    canGrantRoles: false,
    limits: LIMITS,
    activeCount: 0,
  }
  Element.prototype.scrollIntoView = () => {}
  Element.prototype.hasPointerCapture = () => false
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        invites: [],
        pagination: { total: 0, pageCount: 1, page: 1, limit: 20 },
        policy,
      })
    )
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function show(address: string) {
  window.history.replaceState(null, '', address)
  const page = render(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(InviteManager, { context: 'profile' })
    )
  )
  await screen.findByText(/active invites?/)
  return page
}
const dialog = () => screen.queryByRole('dialog', { name: 'New invite' })

describe('new invite', () => {
  it('opens with "New invite" and submits with "Create invite"', async () => {
    await show('/dashboard/profile?section=invites')
    expect(dialog()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New invite' }))
    expect(dialog()).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Create invite' })).toBeTruthy()
  })

  it('keeps the link available on clipboard refusal and closes on retry', async () => {
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error('blocked'))
      .mockResolvedValue(undefined)
    vi.stubGlobal(
      'navigator',
      Object.create(window.navigator, { clipboard: { value: { writeText } } })
    )
    await show('/dashboard/profile?section=invites&new=invite')
    await waitFor(() => expect(dialog()).not.toBeNull())
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ invite: { token: 'demo', maxUses: 1, roles: [] } })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }))
    const copy = await screen.findByRole('button', { name: 'Copy and close' })
    fireEvent.click(copy)
    await screen.findByText(/browser blocked clipboard access/)
    const link = screen.getByLabelText('Invite link') as HTMLInputElement
    expect(link.value).toContain('/auth/register?invite=demo')
    fireEvent.click(copy)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writeText).toHaveBeenLastCalledWith(link.value)
  })

  it('leaves a newly opened invite alone when an earlier copy finishes late', async () => {
    const clipboard = Promise.withResolvers<void>()
    vi.stubGlobal(
      'navigator',
      Object.create(window.navigator, {
        clipboard: { value: { writeText: () => clipboard.promise } },
      })
    )
    await show('/dashboard/profile?section=invites&new=invite')
    await waitFor(() => expect(dialog()).not.toBeNull())
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ invite: { token: 'demo', maxUses: 1, roles: [] } })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Create invite' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Copy and close' })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'New invite' }))
    await act(async () => clipboard.resolve())
    expect(dialog()).not.toBeNull()
  })

  it('opens from an address that asks for one, and takes the request out of it', async () => {
    await show('/dashboard/profile?section=invites&new=invite')
    await waitFor(() => expect(dialog()).not.toBeNull())
    expect(window.location.search).toBe('?section=invites')
  })

  it('uses the request up at the invite limit, so nothing opens once there is room', async () => {
    policy.activeCount = LIMITS.activeInvites
    await show('/dashboard/profile?section=invites&new=invite')
    await waitFor(() => expect(window.location.search).toBe('?section=invites'))
    expect(dialog()).toBeNull()
    const open = screen.getByRole('button', { name: 'New invite' })
    expect(open.hasAttribute('disabled')).toBe(true)

    // An invite ends: the list is read again and there is room.
    policy = { ...policy, activeCount: 1 }
    fireEvent.click(screen.getByRole('button', { name: 'Refresh invites' }))
    await waitFor(() => expect(open.hasAttribute('disabled')).toBe(false))
    expect(dialog()).toBeNull()
  })
})

it('finishes a revoke and says so after the page is left', async () => {
  const invite = {
    id: 'invite-1',
    note: 'Friends',
    status: 'active',
    uses: 0,
    maxUses: 1,
    expiresAt: null,
    revokedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    creator: { id: 'robin', name: 'Robin' },
    roles: [],
    members: [],
    memberCount: 0,
    token: null,
    canRevoke: true,
  }
  vi.mocked(fetch).mockImplementation(async () =>
    Response.json({
      invites: [invite],
      pagination: { total: 1, pageCount: 1, page: 1, limit: 20 },
      policy,
    })
  )
  const page = await show('/dashboard/profile?section=invites')
  fireEvent.click(await screen.findByRole('button', { name: /^Revoke/ }))
  let finish!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve))
  )
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: /^Revoke/,
    })
  )
  const [address, init] = vi.mocked(fetch).mock.lastCall!
  expect([address, init?.method]).toEqual(['/api/invites/invite-1', 'DELETE'])
  page.unmount()
  expect(init?.signal?.aborted).not.toBe(true)
  finish(new Response(null, { status: 204 }))
  await waitFor(() =>
    expect(toast).toHaveBeenCalledWith({ title: 'Invite revoked' })
  )
})
