import { GET } from '@/app/api/setup/check/route'
import { loadSpaBootstrap } from '@/server/spa-data'
import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
import { loggers } from '@/lib/logger'
import { isSetupComplete } from '@/lib/setup/status'

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  session: vi.fn(),
}))

const shellConfig = {
  settings: {
    appearance: { theme: 'system' },
    customization: {
      draft: null as typeof DEFAULT_APPEARANCE | null,
      published: DEFAULT_APPEARANCE,
    },
    general: {
      credits: { showFooter: true },
      mcp: { enabled: false },
      storage: {
        maxUploadSize: { value: 100, unit: 'MB', unlimited: false },
        quotas: { enabled: false, default: { value: 1, unit: 'GB' } },
      },
    },
  },
}

vi.mock('@/lib/database/prisma', () => ({
  prisma: { user: { findFirst: mocks.findFirst } },
}))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  authOptions: {},
  getAuthOptions: async () => ({}),
}))
vi.mock('@/lib/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/server')>()),
  getServerSession: mocks.session,
  getRequestSession: mocks.session,
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: async () => shellConfig,
  getConfigOrDefaults: async () => shellConfig,
}))
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: async () => false,
}))
vi.mock('@/lib/email/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/config')>()),
  getEmailConfig: async () => ({ enabled: true, recovery: { enabled: false } }),
}))

const outage = new Prisma.PrismaClientInitializationError(
  "Can't reach database server at `db:5432`",
  '6.19.3',
  'P1001'
)
const admin = { user: { id: 'admin', permissions: ['administrator'] } }
const check = () => GET(new Request('http://localhost/api/setup/check'))

beforeEach(() => {
  vi.clearAllMocks()
  configureAuditWriter(vi.fn())
  mocks.findFirst.mockResolvedValue({ id: 'admin' })
  mocks.session.mockResolvedValue(null)
})

describe('setup status', () => {
  it('passes a database error on instead of reporting a new instance', async () => {
    mocks.findFirst.mockRejectedValue(outage)
    await expect(isSetupComplete()).rejects.toBe(outage)
  })
})

describe('GET /api/setup/check', () => {
  it('answers 503 rather than "not set up" while the database is unreachable', async () => {
    const log = vi.spyOn(loggers.startup, 'error').mockImplementation(() => {})
    mocks.findFirst.mockRejectedValue(outage)
    const response = await check()
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'Setup status is temporarily unavailable',
    })
    expect(log).toHaveBeenCalledWith('GET /api/setup/check failed', outage)
  })
})

describe('the setup page and its session', () => {
  it('shows the wizard only for a new instance, never during an outage', async () => {
    const page = (step?: string) => {
      const search = step ? `?step=${encodeURIComponent(step)}` : ''
      return loadSpaBootstrap(
        new Request(`http://localhost/setup${search}`),
        '/setup',
        search
      )
    }

    mocks.findFirst.mockResolvedValue(null)
    const wizard = await page('ready')
    expect(wizard.redirectTo).toBeUndefined()
    expect(wizard.page?.kind).toBe('setup')
    if (wizard.page?.kind !== 'setup') {
      throw new Error('Expected setup page payload')
    }
    expect(wizard.page.resumeStep).toBeUndefined()

    mocks.findFirst.mockResolvedValue({ id: 'admin' })
    const toSignIn = await page('ready')
    expect(toSignIn.redirectTo).toBe(
      '/auth/login?local=1&setupEmail=1&setupStep=ready'
    )

    mocks.session.mockResolvedValue(admin)
    const resumeReady = await page('ready')
    expect(resumeReady.page?.kind).toBe('setup')
    if (resumeReady.page?.kind !== 'setup') {
      throw new Error('Expected setup page payload')
    }
    expect(resumeReady.page.resumeStep).toBe('ready')

    const resumeAccount = await page('account')
    expect(resumeAccount.page?.kind).toBe('setup')
    if (resumeAccount.page?.kind !== 'setup') {
      throw new Error('Expected setup page payload')
    }
    expect(resumeAccount.page.resumeStep).toBe('appearance')

    // Saving the appearance step would replace what was made in Settings.
    const { customization } = shellConfig.settings
    for (const edit of [
      { draft: DEFAULT_APPEARANCE },
      {
        published: {
          ...DEFAULT_APPEARANCE,
          theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
        },
      },
    ]) {
      shellConfig.settings.customization = { ...customization, ...edit }
      const skipped = await page('appearance')
      shellConfig.settings.customization = customization
      expect(skipped.page).toMatchObject({ kind: 'setup', resumeStep: 'email' })
    }

    mocks.findFirst.mockRejectedValue(outage)
    await expect(page()).rejects.toBe(outage)
  })
  it('leaves the session to the browser when the server cannot read it', async () => {
    mocks.session.mockRejectedValue(new Error('NEXTAUTH_SECRET is missing'))
    const page = await loadSpaBootstrap(
      new Request('http://localhost/auth/forgot-password'),
      '/auth/forgot-password',
      ''
    )
    expect(page.session).toBeUndefined()
    mocks.session.mockResolvedValue(admin)
    const signedIn = await loadSpaBootstrap(
      new Request('http://localhost/auth/forgot-password'),
      '/auth/forgot-password',
      ''
    )
    expect(signedIn.session).toEqual(admin)
  })
})
