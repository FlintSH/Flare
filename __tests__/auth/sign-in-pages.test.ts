import { createElement } from 'react'

import type { LoginPageData, RegisterPageData } from '@/client/bootstrap'
import AuthLoginPage from '@/client/pages/auth-login'
import AuthRegisterPage from '@/client/pages/auth-register'
import { loadSpaBootstrap } from '@/server/spa-data'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { EmailCapabilities } from '@/lib/email/eligibility'

const mocks = vi.hoisted(() => ({
  capabilities: vi.fn(),
  session: vi.fn(),
  findFirst: vi.fn(),
  cookies: new Map<string, string>(),
}))

vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const config = structuredClone(actual.DEFAULT_CONFIG)
  config.settings.general.registrations.enabled = true
  config.settings.customization.published.brand.name = 'Acme Files'
  return {
    ...actual,
    getConfig: async () => config,
    getConfigOrDefaults: async () => config,
  }
})
vi.mock('@/lib/auth/server', () => ({
  getServerSession: mocks.session,
}))
vi.mock('@/lib/email/config', () => ({
  getEmailCapabilities: mocks.capabilities,
  getEmailConfig: async () => ({ enabled: true, recovery: { enabled: true } }),
}))
vi.mock('@/lib/invites/service', () => ({ inspectInvite: vi.fn() }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { user: { findFirst: mocks.findFirst } },
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/auth/client', () => ({ signInWith: vi.fn() }))
vi.mock('@/components/customization/instance-brand', () => ({
  InstanceBrand: () => null,
}))
vi.mock('@/components/layout/dynamic-background', () => ({
  DynamicBackground: () => null,
}))

const email: EmailCapabilities = {
  enabled: true,
  recoveryEnabled: true,
  verificationMode: 'new_users',
}
const recoveryLink = 'Forgot your password?'
const agentNotice = 'Sign in to connect an agent to this account.'
const verificationNotice = 'confirm your email before using your account'
const fetch = vi.fn()

function requestFor(path: string) {
  const cookieHeader = Array.from(mocks.cookies.entries())
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
  return new Request(`http://localhost:3000${path}`, {
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  })
}

const login = async () => {
  const bootstrap = await loadSpaBootstrap(
    requestFor('/auth/login'),
    '/auth/login',
    ''
  )
  if (bootstrap.redirectTo) throw new Error(`REDIRECT ${bootstrap.redirectTo}`)
  return renderToStaticMarkup(
    createElement(AuthLoginPage, { data: bootstrap.page as LoginPageData })
  )
}

const register = async () => {
  const bootstrap = await loadSpaBootstrap(
    requestFor('/auth/register'),
    '/auth/register',
    ''
  )
  if (bootstrap.redirectTo) throw new Error(`REDIRECT ${bootstrap.redirectTo}`)
  return renderToStaticMarkup(
    createElement(AuthRegisterPage, {
      data: bootstrap.page as RegisterPageData,
    })
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.cookies.clear()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('window', {
    isSecureContext: false,
    location: { pathname: '/', search: '', hash: '' },
  })
  mocks.capabilities.mockResolvedValue(email)
  mocks.session.mockResolvedValue(null)
  mocks.findFirst.mockResolvedValue({ id: 'admin' })
})

describe('sign-in pages', () => {
  it('render the email choices with the page instead of asking afterwards', async () => {
    mocks.capabilities.mockResolvedValue(email)
    expect(await login()).toContain(recoveryLink)
    expect(await register()).toContain(verificationNotice)

    mocks.capabilities.mockResolvedValue({
      ...email,
      recoveryEnabled: false,
      verificationMode: 'off',
    })
    expect(await login()).not.toContain(recoveryLink)
    expect(await register()).not.toContain(verificationNotice)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('still render without those choices when the email settings cannot be read', async () => {
    mocks.capabilities.mockRejectedValue(new Error('FLARE_EMAIL_ENABLED'))
    const page = await login()
    expect(page).toContain('>Sign in</h1>')
    expect(page).not.toContain(recoveryLink)
    const form = await register()
    expect(form).toContain('Create an account')
    expect(form).not.toContain(verificationNotice)
  })

  it.each([
    ['/auth/forgot-password', 'Reset your password · Acme Files'],
    ['/auth/reset-password', 'Choose a new password · Acme Files'],
    ['/auth/verify-email', 'Confirm your email · Acme Files'],
    ['/auth/connect', 'Connect an agent · Acme Files'],
  ])('title %s with the name of the instance', async (path, title) => {
    const page = await loadSpaBootstrap(requestFor(path), path, '')
    expect(page.title).toBe(title)
  })

  it('send a new instance to setup instead of showing a form', async () => {
    mocks.findFirst.mockResolvedValue(null)
    await expect(login()).rejects.toThrow('REDIRECT /setup')
    await expect(register()).rejects.toThrow('REDIRECT /setup')
  })

  it('still show their forms when the setup status cannot be read', async () => {
    mocks.findFirst.mockRejectedValue(new Error("Can't reach database"))
    expect(await login()).toContain('>Sign in</h1>')
    expect(await register()).toContain('Create an account')
  })

  it('still show, but no other page sends people there, when the session cannot be read', async () => {
    const failure = new Error("Can't reach database")
    mocks.session.mockRejectedValue(failure)
    expect(await login()).toContain('>Sign in</h1>')
    for (const path of ['/dashboard', '/auth/connect', '/setup'])
      await expect(loadSpaBootstrap(requestFor(path), path, '')).rejects.toBe(
        failure
      )
  })

  it('come before setup and the dashboard while an administrator must confirm their email', async () => {
    mocks.session.mockResolvedValue({
      user: {
        id: 'admin',
        permissions: ['administrator'],
        emailAccessRequired: true,
      },
    })
    for (const path of ['/dashboard', '/setup'])
      expect(await loadSpaBootstrap(requestFor(path), path, '')).toMatchObject({
        redirectTo: '/auth/verify-email',
      })
  })

  it("say that an agent's sign-in is waiting, only while one is", async () => {
    expect(await login()).not.toContain(agentNotice)
    mocks.cookies.set('flare_oauth_pending', '1')
    const page = await login()
    expect(page).toContain(agentNotice)
    // Above the form, which is otherwise as it was.
    expect(page.indexOf(agentNotice)).toBeLessThan(page.indexOf('<form'))
    expect(page).toContain(recoveryLink)
    // Only the value the authorize endpoint sets counts.
    mocks.cookies.set('flare_oauth_pending', '')
    expect(await login()).not.toContain(agentNotice)
  })
})
