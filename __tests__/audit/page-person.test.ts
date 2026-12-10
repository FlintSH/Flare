import type { ReactElement } from 'react'

import AuditPage from '@/app/(main)/dashboard/audit/page'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuditPerson } from '@/components/audit/audit-log'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findUserSummary: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`)
  },
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/auth/page-session', () => ({ getPageSession: mocks.session }))
vi.mock('@/lib/users/admin', () => ({
  findUserSummary: mocks.findUserSummary,
}))

const signedIn = (...permissions: string[]) =>
  mocks.session.mockResolvedValue({
    user: { id: 'auditor', permissions, roles: [] },
  })

/** The person the page names for the address, as it hands it to the log. */
async function named(address: Record<string, string>) {
  const page = (await AuditPage({
    searchParams: Promise.resolve(address),
  })) as ReactElement<{
    children: ReactElement<{ initialPerson: AuditPerson | null }>
  }>
  return page.props.children.props.initialPerson
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findUserSummary.mockResolvedValue({ id: 'user-7', name: 'Robin' })
})

describe('audit page', () => {
  it('names the account in the address for someone who can list accounts', async () => {
    signedIn('audit.read', 'users.read')
    expect(await named({ actorId: 'user-7' })).toEqual({
      id: 'user-7',
      name: 'Robin',
    })
    expect(mocks.findUserSummary).toHaveBeenCalledWith({ id: 'user-7' })
  })

  it('does not look the account up for someone who can only read the log', async () => {
    signedIn('audit.read')
    expect(await named({ actorId: 'user-7' })).toBeNull()
    expect(mocks.findUserSummary).not.toHaveBeenCalled()
  })

  it('looks nobody up without an account in the address', async () => {
    signedIn('administrator')
    expect(await named({ q: 'profile' })).toBeNull()
    expect(mocks.findUserSummary).not.toHaveBeenCalled()
  })

  it('names nobody when the account is gone or cannot be read', async () => {
    signedIn('administrator')
    mocks.findUserSummary.mockResolvedValue(null)
    expect(await named({ actorId: 'user-7' })).toBeNull()
    mocks.findUserSummary.mockRejectedValue(new Error('database down'))
    expect(await named({ actorId: 'user-7' })).toBeNull()
  })
})
