// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { RegisterForm } from '@/components/auth/register-form'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'

const mocks = vi.hoisted(() => ({
  register: vi.fn(),
  signInWith: vi.fn(),
  push: vi.fn(),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock('@/lib/auth/client', () => ({ signInWith: mocks.signInWith }))
vi.mock('@/lib/client/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/client/request')>()),
  apiRequest: mocks.register,
}))
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function submit() {
  render(createElement(RegisterForm, { verificationRequired: false }))
  for (const label of ['Password', 'Confirm password'])
    fireEvent.change(screen.getByLabelText(label), {
      target: { value: 'registration-example' },
    })
  fireEvent.submit(
    screen.getByRole('button', { name: 'Create account' }).closest('form')!
  )
}

it.each(['refused', 'offline'])(
  'distinguishes a created account from a failed sign-in (%s)',
  async (failure) => {
    mocks.register.mockResolvedValue({})
    if (failure === 'offline')
      mocks.signInWith.mockRejectedValue(new Error('Network error'))
    else
      mocks.signInWith.mockResolvedValue({
        ok: false,
        error: 'CredentialsSignin',
      })
    submit()
    const notice = await screen.findByRole('status')
    expect(notice.textContent).toContain('Account created.')
    expect(
      screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')
    ).toBe(LOCAL_SIGN_IN_PATH)
    expect(screen.queryByRole('button', { name: 'Create account' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(mocks.push).not.toHaveBeenCalled()
  }
)

it('preserves the verification step after a successful sign-in', async () => {
  mocks.register.mockResolvedValue({ nextAction: 'verify_email' })
  mocks.signInWith.mockResolvedValue({ ok: true, error: null })
  submit()
  await waitFor(() =>
    expect(mocks.push).toHaveBeenCalledWith('/auth/verify-email')
  )
  expect(
    screen
      .getByRole('button', { name: 'Creating account…' })
      .hasAttribute('disabled')
  ).toBe(true)
})

it('allows retry when the registration request fails', async () => {
  mocks.register.mockRejectedValueOnce(new Error('Offline'))
  submit()
  expect((await screen.findByRole('alert')).textContent).toContain('Offline')
  const button = screen.getByRole('button', { name: 'Create account' })
  expect(button.hasAttribute('disabled')).toBe(false)
  mocks.register.mockResolvedValueOnce({})
  mocks.signInWith.mockResolvedValueOnce({ ok: true })
  fireEvent.submit(button.closest('form')!)
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/dashboard'))
})
