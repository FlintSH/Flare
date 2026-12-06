import { compare } from 'bcryptjs'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

// Exercise bootstrap persistence independently of the per-process HTTP limiter.
vi.mock('@/lib/security/rate-limit', () => ({
  rateLimit: async () => null,
  setupLimiter: {},
}))

const databaseUrl = process.env.FLARE_SETUP_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

suite('setup contracts against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let setup: typeof import('@/app/api/setup/route')
  let config: typeof import('@/lib/config')
  let storage: typeof import('@/lib/storage')

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use an explicitly named disposable local _test database')
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    prisma = (await import('@/lib/database/prisma')).prisma
    setup = await import('@/app/api/setup/route')
    config = await import('@/lib/config')
    storage = await import('@/lib/storage')
  })

  beforeEach(async () => {
    await prisma.user.deleteMany()
    await prisma.config.deleteMany()
  })

  afterAll(async () => {
    await prisma?.$disconnect()
    vi.unstubAllEnvs()
  })

  function payload() {
    return {
      admin: {
        name: ' Administrator ',
        email: ' admin@example.test ',
        password: ' setup-test-password ',
      },
      storage: {
        provider: 'local',
        s3: {
          bucket: '',
          region: '',
          accessKeyId: '',
          secretAccessKey: '',
          endpoint: '',
        },
      },
      registrations: { enabled: false, disabledMessage: 'Invitation only' },
    }
  }

  function request(body = payload()) {
    return new Request('http://localhost/api/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('counts setup as complete from the first account, inside a transaction too', async () => {
    const { isSetupComplete } = await import('@/lib/setup/status')
    const check = await import('@/app/api/setup/check/route')
    const reported = async () =>
      (await check.GET(new Request('http://localhost/api/setup/check'))).json()
    expect(await isSetupComplete()).toBe(false)
    expect(await reported()).toEqual({ completed: false })
    expect((await setup.POST(request())).status).toBe(200)
    expect(await isSetupComplete()).toBe(true)
    expect(await prisma.$transaction((tx) => isSetupComplete(tx))).toBe(true)
    expect(await reported()).toEqual({ completed: true })
  })

  it('creates one initial admin with stock appearance and no exposed credentials', async () => {
    const response = await setup.POST(request())
    expect(response.status).toBe(200)
    const user = await prisma.user.findFirstOrThrow({
      include: { roles: true },
    })
    expect(user.name).toBe('Administrator')
    expect(user.email).toBe('admin@example.test')
    expect(user.roles).toEqual([
      expect.objectContaining({
        systemKey: 'administrator',
        permissions: ['administrator'],
      }),
    ])
    expect(user.emailExempt).toBe(true)
    expect(user.emailVerified).toBeNull()
    expect(user.emailVerifiedFor).toBeNull()
    expect(await compare(payload().admin.password, user.password!)).toBe(true)
    expect(await response.json()).toEqual({
      success: true,
      user: { id: user.id, name: 'Administrator', email: 'admin@example.test' },
    })
    const saved = await config.getConfig()
    expect(saved.settings.appearance).toEqual(
      config.DEFAULT_CONFIG.settings.appearance
    )
    expect(saved.settings.customization).toEqual(
      config.DEFAULT_CONFIG.settings.customization
    )
    expect(saved.settings.email.enabled).toBe(false)
    expect(saved.settings.general.setup.completed).toBe(true)
    expect(saved.settings.general.setup.completedAt).toBeInstanceOf(Date)
    expect(saved.settings.general.registrations).toEqual({
      ...payload().registrations,
      inviteLimits: { activeInvites: 5, usesPerInvite: 1, lifetimeDays: 30 },
    })
    expect(saved.settings.general.storage.provider).toBe('local')
  })

  it('rejects repeated bootstrap without replacing the account or settings', async () => {
    expect((await setup.POST(request())).status).toBe(200)
    const before = await prisma.config.findUniqueOrThrow({
      where: { key: 'flare_config' },
    })
    const changed = payload()
    changed.admin.email = 'replacement@example.test'
    changed.registrations.enabled = true
    const response = await setup.POST(request(changed))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Setup already completed' })
    expect(await prisma.user.count()).toBe(1)
    expect((await prisma.user.findFirstOrThrow()).email).toBe(
      'admin@example.test'
    )
    expect(
      await prisma.config.findUniqueOrThrow({ where: { key: 'flare_config' } })
    ).toEqual(before)
  })

  it('serializes simultaneous setup requests with one winning administrator', async () => {
    const first = payload()
    const second = payload()
    second.admin.email = 'other@example.test'
    second.registrations.enabled = true
    const responses = await Promise.all([
      setup.POST(request(first)),
      setup.POST(request(second)),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ])
    expect(await prisma.user.count()).toBe(1)
    const winner = await prisma.user.findFirstOrThrow()
    const saved = await config.getConfig()
    expect(saved.settings.general.registrations.enabled).toBe(
      winner.email === 'other@example.test'
    )
  })

  it('rejects missing S3 credentials before creating an administrator', async () => {
    const input = payload()
    input.storage.provider = 's3'
    const response = await setup.POST(request(input))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'Bucket name is required',
      field: 'storage.s3.bucket',
    })
    expect(await prisma.user.count()).toBe(0)
    expect(await prisma.config.count()).toBe(0)
  })

  it('replaces pre-setup local storage with the saved S3 provider, then follows later changes', async () => {
    const previous = await storage.getStorageProvider()
    expect(previous.kind).toBe('local')
    const input = payload()
    input.storage.provider = 's3'
    input.storage.s3 = {
      bucket: 'test-bucket',
      region: 'us-east-1',
      accessKeyId: 'test-access-key',
      secretAccessKey: 'test-secret-key',
      endpoint: 'http://127.0.0.1:9000',
    }
    expect((await setup.POST(request(input))).status).toBe(200)
    const current = await storage.getStorageProvider()
    expect(current.kind).toBe('s3')
    expect(current).not.toBe(previous)
    // One provider while the settings stay the same.
    expect(await storage.getStorageProvider()).toBe(current)
    expect(
      (await config.getConfig()).settings.general.storage.s3.forcePathStyle
    ).toBe(false)

    // A change written elsewhere, such as by another replica, applies on the next call.
    const saved = structuredClone(await config.getConfig())
    saved.settings.general.storage.provider = 'local'
    await prisma.config.update({
      where: { key: 'flare_config' },
      // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone -- stores the config as the Json column does
      data: { value: JSON.parse(JSON.stringify(saved)) },
    })
    expect((await storage.getStorageProvider()).kind).toBe('local')
  })

  it('fails storage, logged once, instead of falling back to local disk when saved S3 settings are incomplete', async () => {
    const { loggers } = await import('@/lib/logger')
    const logged = vi
      .spyOn(loggers.storage, 'error')
      .mockImplementation(() => {})
    const saved = structuredClone(config.DEFAULT_CONFIG)
    saved.settings.general.storage.provider = 's3'
    saved.settings.general.storage.s3.bucket = 'test-bucket'
    saved.settings.general.storage.s3.region = 'us-east-1'
    await prisma.config.create({
      data: {
        key: 'flare_config',
        // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone -- stores the config as the Json column does
        value: JSON.parse(JSON.stringify(saved)),
      },
    })
    for (let attempt = 0; attempt < 2; attempt++)
      await expect(storage.getStorageProvider()).rejects.toThrow(
        "The saved storage settings can't be used: Access key ID is required"
      )
    expect(logged).toHaveBeenCalledTimes(1)
    logged.mockRestore()
  })

  it('rolls back the administrator when saving initial configuration fails', async () => {
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION flare_setup_contract_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disposable setup test failure'; END; $$`
    )
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER flare_setup_contract_failure BEFORE INSERT OR UPDATE ON "Config" FOR EACH ROW EXECUTE FUNCTION flare_setup_contract_failure()`
    )
    try {
      const response = await setup.POST(request())
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({
        error: 'Failed to complete setup',
      })
      expect(await prisma.user.count()).toBe(0)
      expect(await prisma.config.count()).toBe(0)
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER flare_setup_contract_failure ON "Config"'
      )
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION flare_setup_contract_failure()'
      )
    }
  })

  describe('the config file', () => {
    let dir: string
    let file: string
    let configFile: typeof import('@/lib/config/config-file')
    beforeAll(async () => {
      const { mkdtemp } = await import('node:fs/promises')
      const { tmpdir } = await import('node:os')
      dir = await mkdtemp(`${tmpdir()}/flare-config-file-`)
      file = `${dir}/flare.json`
      configFile = await import('@/lib/config/config-file')
    })
    afterAll(async () => {
      const { rm } = await import('node:fs/promises')
      await rm(dir, { recursive: true, force: true })
    })

    async function write(revision: number, general: object) {
      const { writeFile } = await import('node:fs/promises')
      await writeFile(
        file,
        JSON.stringify({ version: 1, revision, settings: { general } })
      )
    }
    const apply = () => configFile.applyConfigFile({ FLARE_CONFIG_FILE: file })
    const saved = async () => (await config.getConfig()).settings.general
    const save = (
      change: (general: typeof config.DEFAULT_CONFIG.settings.general) => void
    ) =>
      prisma.$transaction((tx) =>
        config.changeConfig(tx, (current) => {
          const next = structuredClone(current)
          change(next.settings.general)
          return next
        })
      )

    it('applies a revision once and holds what it sets', async () => {
      await write(1, { frontDoor: 'welcome', features: { pastes: false } })
      expect(await apply()).toMatchObject({ kind: 'applied', revision: 1 })
      expect(await saved()).toMatchObject({
        frontDoor: 'welcome',
        features: { pastes: false, webhooks: true },
      })
      expect(await apply()).toEqual({ kind: 'current', revision: 1 })

      await expect(
        save((general) => {
          general.frontDoor = 'signIn'
        })
      ).rejects.toMatchObject({ status: 409, path: 'general.frontDoor' })
      // Repeating a held value, or changing another, is no conflict.
      await save((general) => {
        general.frontDoor = 'welcome'
        general.ocr.enabled = false
      })
      expect((await saved()).ocr.enabled).toBe(false)
    })

    it('skips an older revision and stops on a changed one', async () => {
      await write(2, { frontDoor: 'welcome' })
      await apply()
      await write(1, { frontDoor: 'signIn' })
      expect(await apply()).toEqual({ kind: 'older', revision: 1, saved: 2 })
      expect((await saved()).frontDoor).toBe('welcome')
      await write(2, { frontDoor: 'signIn' })
      await expect(apply()).rejects.toThrow(
        'revision 2 was already applied with different contents'
      )
      expect((await saved()).frontDoor).toBe('welcome')
    })

    it('lets go of a setting the next revision leaves out, keeping its value', async () => {
      await write(1, { frontDoor: 'welcome', features: { pastes: false } })
      await apply()
      await write(2, { features: { pastes: false } })
      await apply()
      await save((general) => {
        general.frontDoor = 'signIn'
      })
      await expect(
        save((general) => {
          general.features.pastes = true
        })
      ).rejects.toMatchObject({ status: 409 })
      // Without the variable, nothing is held and every value stays.
      expect(await configFile.applyConfigFile({})).toEqual({
        kind: 'unpinned',
        paths: 1,
      })
      expect((await saved()).features.pastes).toBe(false)
      await save((general) => {
        general.features.pastes = true
      })
    })

    it('refuses a value the settings schema refuses, saving nothing', async () => {
      await write(1, { frontDoor: 'lobby' })
      await expect(apply()).rejects.toThrow(/settings\.general\.frontDoor/)
      await write(1, {
        storage: { maxUploadSize: { value: 2, unit: 'GB', units: 'MB' } },
      })
      await expect(apply()).rejects.toThrow(
        "general.storage.maxUploadSize.units isn't a setting"
      )
      expect(await config.readConfigFilePins(prisma)).toBeNull()
    })

    it('keeps what it set through setup, and setup keeps the rest', async () => {
      await write(1, {
        registrations: { enabled: true },
        features: { webhooks: false },
      })
      await apply()
      // The wizard asks for registrations off; the file holds them open.
      expect((await setup.POST(request())).status).toBe(200)
      expect(await saved()).toMatchObject({
        setup: { completed: true },
        registrations: { enabled: true, disabledMessage: 'Invitation only' },
        features: { webhooks: false },
      })
    })
  })
})
