// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ProfileDeleteAccount } from '@/components/profile/profile-delete-account'

import { signOut } from '@/lib/auth/client'

import { useSignOut } from '@/hooks/use-sign-out'

const toast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/client', () => ({ signOut: vi.fn() }))
vi.mock('@/hooks/use-toast', () => ({ toast }))

const fetchMock = vi.fn<typeof fetch>()
const localSignIn = { callbackUrl: '/auth/login?local=1' }

beforeEach(() => {
  toast.mockReset()
  vi.mocked(signOut).mockReset()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useSignOut', () => {
  it('lands on the local sign-in form, which never redirects to SSO', async () => {
    await useSignOut()()
    expect(signOut).toHaveBeenCalledWith(localSignIn)
    expect(toast).not.toHaveBeenCalled()
  })

  it('reports a failed sign-out with a toast by default', async () => {
    vi.mocked(signOut).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    await useSignOut()()
    expect(toast).toHaveBeenCalledWith({
      title: 'Couldn’t sign out',
      description: 'Try again.',
      variant: 'destructive',
    })
  })
})

const confirmButton = () =>
  screen.getByRole<HTMLButtonElement>('button', {
    name: 'Delete account permanently',
  })

/** Chooses Delete account permanently and waits until it can be chosen again. */
async function deleteAccount() {
  render(createElement(ProfileDeleteAccount, { canExport: false }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete account' }))
  fireEvent.click(confirmButton())
  await waitFor(() => expect(confirmButton().disabled).toBe(false))
}

const shownError = () => screen.queryByRole('alert')?.textContent

describe('deleting your account', () => {
  it('signs out to the local sign-in form, so SSO cannot provision the account again', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await deleteAccount()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/profile',
      expect.objectContaining({ method: 'DELETE' })
    )
    expect(signOut).toHaveBeenCalledWith(localSignIn)
    expect(shownError()).toBeUndefined()
  })

  it('keeps the dialog open with the server’s reason when deletion is refused', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        {
          success: false,
          error:
            'Keep at least one administrator who can sign in and meets the email access policy',
        },
        { status: 409 }
      )
    )
    await deleteAccount()
    expect(signOut).not.toHaveBeenCalled()
    expect(shownError()).toBe(
      'Keep at least one administrator who can sign in and meets the email access policy'
    )
  })

  it('links to the local sign-in form when signing out fails after the account is gone', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.mocked(signOut).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await deleteAccount()
    expect(
      screen.getByRole('link', { name: 'Go to sign-in' }).getAttribute('href')
    ).toBe(localSignIn.callbackUrl)
    expect(toast).not.toHaveBeenCalled()
  })
})
