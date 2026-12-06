import { GET, POST } from '@/app/api/settings/file/route'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  rows: new Map<string, unknown>(),
  saved: [] as unknown[],
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/config')>()
  return { ...original, getConfig: async () => original.DEFAULT_CONFIG }
})
// A database holding `rows` by key; its transaction records what is saved.
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: (run: (tx: object) => unknown) =>
      run({
        config: {
          findUnique: async ({ where }: { where: { key: string } }) =>
            mocks.rows.has(where.key)
              ? { value: mocks.rows.get(where.key) }
              : null,
          upsert: async ({ update }: { update: { value: unknown } }) => {
            mocks.saved.push(update.value)
          },
        },
      }),
  },
}))
vi.mock('@/lib/database/locks', () => ({
  lockRoleChanges: vi.fn(),
  lockSettings: vi.fn(),
}))
vi.mock('@/lib/permissions/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions/server')>()),
  requireActorPermission: vi.fn(),
}))

const document = {
  version: 1,
  settings: {
    general: { frontDoor: 'welcome', features: { pastes: false } },
  },
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request('https://flare.test/api/settings/file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  )

beforeEach(() => {
  vi.clearAllMocks()
  mocks.rows.clear()
  mocks.saved.length = 0
  mocks.session.mockResolvedValue({
    user: { id: 'admin', permissions: ['administrator'] },
  })
})

describe('the settings file', () => {
  it('downloads as JSON', async () => {
    const response = await GET(
      new Request('https://flare.test/api/settings/file')
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="flare-settings.json"'
    )
    const body = await response.json()
    expect(body.version).toBe(1)
    expect(body.settings.general.frontDoor).toBe('signIn')
    expect(body.settings.general.storage).not.toHaveProperty('s3')
  })

  it('is for administrators only', async () => {
    mocks.session.mockResolvedValue({
      user: { id: 'staff', permissions: ['settings.general'] },
    })
    expect(
      (await GET(new Request('https://flare.test/api/settings/file'))).status
    ).toBe(403)
    expect((await post({ document })).status).toBe(403)
  })

  it('refuses a token, even beside a session', async () => {
    const response = await post(
      { document },
      { Authorization: 'Bearer flare_example' }
    )
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(mocks.saved).toEqual([])
  })

  it('previews what an import changes without saving', async () => {
    const response = await post({ document })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      applied: false,
      changes: [
        {
          path: 'general.features.pastes',
          from: true,
          to: false,
          pinned: false,
        },
        {
          path: 'general.frontDoor',
          from: 'signIn',
          to: 'welcome',
          pinned: false,
        },
      ],
    })
    expect(mocks.saved).toEqual([])
  })

  it('saves an import, keeping what the file leaves out', async () => {
    const response = await post({ document, apply: true })
    expect((await response.json()).applied).toBe(true)
    expect(mocks.saved).toHaveLength(1)
    const saved = mocks.saved[0] as typeof DEFAULT_CONFIG
    expect(saved.settings.general.frontDoor).toBe('welcome')
    expect(saved.settings.general.features.pastes).toBe(false)
    expect(saved.settings.general.features.webhooks).toBe(true)
    expect(saved.settings.general.storage).toEqual(
      DEFAULT_CONFIG.settings.general.storage
    )
  })

  it('refuses a value the settings schema refuses, naming it', async () => {
    const response = await post({
      document: { version: 1, settings: { general: { frontDoor: 'lobby' } } },
      apply: true,
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toMatch(/^general\.frontDoor: /)
    expect(mocks.saved).toEqual([])
  })

  it('refuses a mistyped key inside a value, naming it', async () => {
    const response = await post({
      document: {
        version: 1,
        settings: {
          general: {
            storage: { maxUploadSize: { value: 2, unit: 'GB', units: 'MB' } },
          },
        },
      },
      apply: true,
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe(
      "general.storage.maxUploadSize.units isn't a setting a settings file can change."
    )
    expect(mocks.saved).toEqual([])
  })

  it('refuses a setting a settings file can’t hold', async () => {
    const response = await post({
      document: { version: 1, settings: { general: { setup: {} } } },
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe(
      "general.setup isn't a setting a settings file can change."
    )
  })

  it('marks a change the config file holds and refuses to save it', async () => {
    mocks.rows.set('flare_config_file', {
      revision: 1,
      digest: 'x',
      paths: ['general.frontDoor'],
    })
    const preview = await (await post({ document })).json()
    expect(preview.changes).toContainEqual(
      expect.objectContaining({ path: 'general.frontDoor', pinned: true })
    )
    const response = await post({ document, apply: true })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({
      code: 'pinned',
      path: 'general.frontDoor',
    })
    expect(mocks.saved).toEqual([])
  })
})
