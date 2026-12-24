import { randomUUID } from 'node:crypto'
import { rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

const authentication = vi.hoisted(() => ({
  user: null as { id: string; permissions: string[] } | null,
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: async () =>
    authentication.user ? { user: authentication.user } : null,
}))

const databaseUrl = process.env.FLARE_CUSTOMIZATION_DATABASE_URL
const suite = databaseUrl ? describe : describe.skip

// Real queries; a full parallel run can take one past the 5 s default.
vi.setConfig({ testTimeout: 30_000 })

suite('customization contracts against disposable PostgreSQL', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let config: typeof import('@/lib/config')
  let appearances: typeof import('@/lib/customization/store')
  let profiles: typeof import('@/app/api/upload-profiles/route')
  let profileDefault: typeof import('@/app/api/upload-profiles/default/route')
  let options: typeof import('@/lib/uploads/options')
  let uploads: typeof import('@/lib/uploads/finalize')
  let schema: typeof import('@/lib/uploads/schema')
  let integrations: typeof import('@/app/api/integrations/route')
  let auth: typeof import('@/lib/auth/api-auth')
  let webhooks: typeof import('@/lib/integrations/webhooks')
  let storage: import('@/lib/storage').LocalStorageProvider
  const updateConfig = (
    update: Parameters<typeof config.applyConfigUpdate>[1]
  ) => prisma.$transaction((tx) => config.applyConfigUpdate(tx, update))
  const prefix = `uploads/customization-test-${randomUUID()}`
  const routeRoots = new Set<string>()
  const chunkSessions: { id: string; providerId: string }[] = []

  beforeAll(async () => {
    const url = new URL(databaseUrl!)
    if (
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      !url.pathname.endsWith('_test')
    )
      throw new Error('Use an explicitly named disposable local _test database')
    // Regression: upload locks must never acquire a second pooled connection
    // from inside a transaction. Exercise real multipart/part/completion routes
    // with the smallest supported PostgreSQL pool, including concurrent calls.
    url.searchParams.set('connection_limit', '1')
    url.searchParams.set('pool_timeout', '2')
    vi.stubEnv('DATABASE_URL', url.toString())
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'flare-public-customization-integration-test-secret'
    )
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
    prisma = (await import('@/lib/database/prisma')).prisma
    config = await import('@/lib/config')
    appearances = await import('@/lib/customization/store')
    profiles = await import('@/app/api/upload-profiles/route')
    profileDefault = await import('@/app/api/upload-profiles/default/route')
    options = await import('@/lib/uploads/options')
    uploads = await import('@/lib/uploads/finalize')
    schema = await import('@/lib/uploads/schema')
    integrations = await import('@/app/api/integrations/route')
    auth = await import('@/lib/auth/api-auth')
    webhooks = await import('@/lib/integrations/webhooks')
    storage = new (
      await import('@/lib/storage/providers/local')
    ).LocalStorageProvider()
  })

  beforeEach(async () => {
    // Every request here comes from the same fallback address, so the
    // per-minute upload limit would otherwise carry over between tests.
    const { uploadLimiter } = await import('@/lib/security/rate-limit')
    await uploadLimiter.delete('127.0.0.1')
    await prisma.user.deleteMany()
    await prisma.role.deleteMany({ where: { systemKey: null } })
    await prisma.event.deleteMany()
    await prisma.config.deleteMany()
    const initial = structuredClone(config.DEFAULT_CONFIG)
    initial.settings.general.ocr.enabled = false
    await prisma.config.create({
      data: { key: 'flare_config', value: initial },
    })
    for (const id of ['owner-one', 'owner-two']) {
      await prisma.user.create({
        data: {
          id,
          name: id,
          urlId: id,
          uploadToken: `${id}-legacy`,
          password: 'fixture-only',
        },
      })
    }
    authentication.user = {
      id: 'owner-one',
      permissions: [...DEFAULT_PERMISSIONS],
    }
  })

  afterEach(() => vi.restoreAllMocks())
  afterAll(async () => {
    await prisma?.$disconnect()
    await rm(join(process.cwd(), prefix), { recursive: true, force: true })
    for (const root of routeRoots)
      await rm(join(process.cwd(), root), { recursive: true, force: true })
    for (const session of chunkSessions) {
      await rm(join(process.cwd(), 'tmp/uploads', `meta-${session.id}`), {
        force: true,
      })
      await rm(join(process.cwd(), 'tmp/local-multipart', session.providerId), {
        recursive: true,
        force: true,
      })
    }
    vi.unstubAllEnvs()
  })

  function jsonRequest(path: string, body: unknown, method = 'POST') {
    return new Request(`http://localhost${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  async function principal() {
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: 'owner-one' },
    })
    const { getUserAccess } = await import('@/lib/permissions/server')
    return {
      ...user,
      ...(await getUserAccess(user.id)),
      credential: 'session' as const,
    }
  }

  async function prepared(text = 'A private test document', overrides = {}) {
    const filePath = `${prefix}/${randomUUID()}.txt`
    await storage.uploadFile(Buffer.from(text), filePath, 'text/plain')
    return {
      user: await principal(),
      storage,
      filePath,
      urlPath: `/owner-one/${randomUUID()}.txt`,
      displayName: 'notes.txt',
      mimeType: 'text/plain',
      size: Buffer.byteLength(text),
      options: schema.mergeUploadOptions({}, {}, overrides),
    }
  }

  it('serializes appearance revisions without overwriting unrelated settings', async () => {
    const document = structuredClone(
      config.DEFAULT_CONFIG.settings.customization.published
    )
    document.brand.name = 'Orbit'
    const attempts = await Promise.allSettled([
      appearances.saveAppearance({ action: 'publish', revision: 0, document }),
      appearances.saveAppearance({
        action: 'publish',
        revision: 0,
        document: { ...document, brand: { ...document.brand, name: 'Stale' } },
      }),
    ])
    expect(
      attempts.filter((attempt) => attempt.status === 'fulfilled')
    ).toHaveLength(1)
    expect(
      attempts.filter((attempt) => attempt.status === 'rejected')
    ).toHaveLength(1)
    const saved = await config.getConfig()
    expect(saved.settings.customization.revision).toBe(1)
    expect(saved.settings.email).toEqual(config.DEFAULT_CONFIG.settings.email)
  })

  it('resets the studio theme and classic colors together, keeping other settings', async () => {
    await updateConfig({
      settings: {
        appearance: { theme: 'light', customColors: { primary: '#ff0000' } },
        advanced: { customCSS: 'body { color: red }' },
      },
    })
    const before = await config.getConfig()
    const { revision, published } = before.settings.customization
    const themed = structuredClone(published)
    themed.theme = { ...themed.theme, enabled: true, font: 'mono' }
    await appearances.saveAppearance({
      action: 'publish',
      revision,
      document: themed,
    })
    const state = await appearances.saveAppearance({
      action: 'reset-theme',
      revision: revision + 1,
    })
    expect(state.published.theme).toEqual(
      config.DEFAULT_CONFIG.settings.customization.published.theme
    )
    expect(state.published.brand).toEqual(themed.brand)
    expect(state.previous?.theme.font).toBe('mono')
    const saved = await config.getConfig()
    expect(saved.settings.appearance.theme).toBe('dark')
    expect(saved.settings.appearance.customColors).toEqual(
      config.DEFAULT_CONFIG.settings.appearance.customColors
    )
    expect(saved.settings.advanced.customCSS).toBe('body { color: red }')
    expect(saved.settings.appearance.favicon).toBe(
      before.settings.appearance.favicon
    )
  })

  it('keeps profile defaults owned by the user and resolves instance share defaults', async () => {
    await updateConfig({
      settings: {
        customization: {
          published: {
            ...config.DEFAULT_CONFIG.settings.customization.published,
            sharing: {
              ...config.DEFAULT_CONFIG.settings.customization.published.sharing,
              defaultStyle: 'minimal',
            },
          },
        },
      },
    })
    const response = await profiles.POST(
      jsonRequest('/api/upload-profiles', {
        name: 'Private work',
        options: {
          visibility: 'PRIVATE',
          expiration: 'DAY',
          expiryAction: 'SET_PRIVATE',
        },
      })
    )
    expect(response.status).toBe(201)
    const profile = (await response.json()).data
    expect(
      (
        await profileDefault.PUT(
          jsonRequest(
            '/api/upload-profiles/default',
            { profileId: profile.id },
            'PUT'
          )
        )
      ).status
    ).toBe(200)
    const resolved = await options.resolveUploadOptions(await principal())
    expect(resolved).toMatchObject({
      profileId: profile.id,
      visibility: 'PRIVATE',
      expiration: 'DAY',
      expiryAction: 'SET_PRIVATE',
      shareStyle: 'minimal',
    })
    authentication.user = {
      id: 'owner-two',
      permissions: [...DEFAULT_PERMISSIONS],
    }
    expect(
      (
        await profileDefault.PUT(
          jsonRequest(
            '/api/upload-profiles/default',
            { profileId: profile.id },
            'PUT'
          )
        )
      ).status
    ).toBe(404)
    expect(
      (await profiles.GET(new Request('http://localhost/api/upload-profiles')))
        .status
    ).toBe(200)
    expect(
      (
        await (
          await profiles.GET(
            new Request('http://localhost/api/upload-profiles')
          )
        ).json()
      ).data.profiles
    ).toHaveLength(0)
  })

  it('lists, exports and imports old profiles without the retired copy-format option', async () => {
    const profile = await routeFixture('download')
    const listed = await profiles.GET(
      new Request('http://localhost/api/upload-profiles')
    )
    expect(listed.status).toBe(200)
    const listedBody = (await listed.json()).data
    expect(listedBody.profiles[0].options).not.toHaveProperty('copyFormat')
    expect(listedBody.effective).not.toHaveProperty('copyFormat')
    const exporter = await import('@/app/api/upload-profiles/[id]/export/route')
    const exported = await exporter.GET(
      new Request(`http://localhost/api/upload-profiles/${profile.id}/export`),
      { params: Promise.resolve({ id: profile.id }) }
    )
    expect(exported.status).toBe(200)
    const recipe = await exported.json()
    expect(recipe.profile.options).not.toHaveProperty('copyFormat')
    const imported = await profiles.POST(
      jsonRequest('/api/upload-profiles', {
        ...recipe,
        profile: {
          ...recipe.profile,
          name: 'Imported old recipe',
          options: { ...recipe.profile.options, copyFormat: 'raw' },
        },
      })
    )
    expect(imported.status).toBe(201)
    const saved = (await imported.json()).data
    expect(saved.options).toEqual(recipe.profile.options)
    expect(
      (
        await prisma.uploadProfile.findUniqueOrThrow({
          where: { id: saved.id },
        })
      ).options
    ).not.toHaveProperty('copyFormat')
  })

  it('commits the file, expiry action, quota and webhook once when finalization is retried', async () => {
    const created = await integrations.POST(
      jsonRequest('/api/integrations', {
        action: 'create-webhook',
        name: 'Local fixture',
        url: 'http://127.0.0.1:39999/events',
      })
    )
    expect(created.status).toBe(200)
    const hook = await created.json()
    const input = await prepared('Private notes', {
      visibility: 'PRIVATE',
      expiration: 'DAY',
      expiryAction: 'SET_PRIVATE',
      password: 'test-password',
    })
    const first = await uploads.finalizeUpload(input)
    const repeated = await uploads.finalizeUpload(input)
    expect(first.storageTarget).toEqual({ provider: 'local' })
    expect(repeated.id).toBe(first.id)
    expect(await prisma.file.count()).toBe(1)
    expect((await principal()).storageUsed).toBe(input.size / 1024 ** 2)
    expect(first.password).not.toBe('test-password')
    expect(JSON.stringify(first.uploadOptions)).not.toContain('test-password')
    const expiry = await prisma.event.findFirstOrThrow()
    expect(expiry.payload).toMatchObject({
      fileId: first.id,
      action: 'SET_PRIVATE',
    })
    const deliveries = await prisma.webhookDelivery.findMany()
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]).toMatchObject({
      webhookId: hook.webhook.id,
      eventId: `file.ready:${first.id}`,
      status: 'pending',
    })
    expect(JSON.stringify(deliveries[0].payload)).not.toContain('test-password')
    expect(JSON.stringify(deliveries[0].payload)).not.toContain(input.filePath)
  })

  it('resolves concurrent quota admission against committed usage', async () => {
    const general = structuredClone(config.DEFAULT_CONFIG.settings.general)
    general.storage.quotas = {
      enabled: true,
      default: { value: 1, unit: 'MB' },
    }
    await updateConfig({ settings: { general } })
    const first = await prepared('a'.repeat(700_000))
    const second = await prepared('b'.repeat(700_000))
    const attempts = await Promise.allSettled([
      uploads.finalizeUpload(first),
      uploads.finalizeUpload(second),
    ])
    expect(
      attempts.filter((attempt) => attempt.status === 'fulfilled')
    ).toHaveLength(1)
    expect(await prisma.file.count()).toBe(1)
    expect((await principal()).storageUsed).toBe(700_000 / 1024 ** 2)
  })

  it('changes public URLs without moving stored files and publishes in-flight uploads under the new ID', async () => {
    const input = await prepared('Existing file')
    const first = await uploads.finalizeUpload(input)
    const inFlight = await prepared('Upload started before the ID change')
    // Reuse the filename to exercise collision handling after the ID changes.
    inFlight.urlPath = first.urlPath
    await prisma.user.update({
      where: { id: 'owner-one' },
      data: {
        roles: { connect: { systemKey: 'administrator' } },
        email: 'owner@example.test',
        vanityId: 'owner-alias',
      },
    })
    authentication.user = { id: 'owner-one', permissions: ['administrator'] }
    const users = await import('@/app/api/users/route')
    const response = await users.PUT(
      jsonRequest(
        '/api/users',
        {
          id: 'owner-one',
          name: 'Owner',
          email: 'owner@example.test',
          urlId: 'SPECC',
        },
        'PUT'
      )
    )
    expect(response.status).toBe(200)
    const saved = await prisma.file.findUniqueOrThrow({
      where: { id: first.id },
    })
    expect(saved.path).toBe(input.filePath)
    expect(saved.urlPath).toBe(first.urlPath.replace('/owner-one/', '/SPECC/'))
    expect((await principal()).urlId).toBe('SPECC')
    const { findFile } = await import('@/lib/files/delivery')
    const name = saved.urlPath.split('/').pop()!
    for (const userUrlId of ['SPECC', 'owner-alias'])
      expect(
        (await findFile({ userUrlId, filename: name }, { urlPath: true }))
          ?.urlPath
      ).toBe(saved.urlPath)
    const stream = await storage.getFileStream(saved.path)
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    expect(Buffer.concat(chunks).toString()).toBe('Existing file')

    const late = await uploads.finalizeUpload(inFlight)
    expect(late.path).toBe(inFlight.filePath)
    expect(late.urlPath).toMatch(/^\/SPECC\/.*-[a-z0-9-]{12}\.txt$/)
    expect(late.urlPath).not.toBe(saved.urlPath)
    expect(await storage.getFileSize(late.path)).toBe(inFlight.size)
    // Chunk completion can reauthenticate after the change while retaining old metadata.
    const lateWithFreshUser = await uploads.finalizeUpload({
      ...(await prepared('Upload completed with refreshed credentials')),
      urlPath: '/owner-one/fresh-credentials.txt',
    })
    expect(lateWithFreshUser.urlPath).toBe('/SPECC/fresh-credentials.txt')
  })

  it('rolls back all public URL changes if the account update fails', async () => {
    const first = await uploads.finalizeUpload(await prepared('First file'))
    const second = await uploads.finalizeUpload(await prepared('Second file'))
    await prisma.user.update({
      where: { id: 'owner-one' },
      data: {
        roles: { connect: { systemKey: 'administrator' } },
        email: 'owner@example.test',
      },
    })
    await prisma.user.update({
      where: { id: 'owner-two' },
      data: { email: 'taken@example.test' },
    })
    authentication.user = { id: 'owner-one', permissions: ['administrator'] }
    const users = await import('@/app/api/users/route')
    const edit = (email: string) =>
      users.PUT(
        jsonRequest(
          '/api/users',
          { id: 'owner-one', name: 'Owner', email, urlId: 'SPECC' },
          'PUT'
        )
      )
    async function expectUnchanged() {
      expect((await principal()).urlId).toBe('owner-one')
      for (const file of [first, second]) {
        const saved = await prisma.file.findUniqueOrThrow({
          where: { id: file.id },
        })
        expect(saved.urlPath).toBe(file.urlPath)
        expect(saved.path).toBe(file.path)
        expect(await storage.getFileSize(saved.path)).toBeGreaterThan(0)
      }
    }
    // The address is claimed before anything moves; with email disabled, a
    // duplicate was a database error (500) before.
    const duplicate = await edit('taken@example.test')
    expect(duplicate.status).toBe(400)
    expect(await duplicate.json()).toEqual({
      success: false,
      error: 'Email already exists',
    })
    await expectUnchanged()
    // Fail the account's own update, after its file URLs have moved.
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION customization_test_reject_url_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected account update failure'; END $$`
    )
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER customization_test_reject_url_id BEFORE UPDATE OF "urlId" ON "User" FOR EACH ROW EXECUTE FUNCTION customization_test_reject_url_id()`
    )
    try {
      expect((await edit('owner@example.test')).status).toBe(500)
      await expectUnchanged()
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER customization_test_reject_url_id ON "User"'
      )
      await prisma.$executeRawUnsafe(
        'DROP FUNCTION customization_test_reject_url_id()'
      )
    }
  })

  it('rolls back file and accounting if transactional webhook enqueue fails', async () => {
    const input = await prepared()
    vi.spyOn(webhooks, 'enqueueFileReady').mockRejectedValueOnce(
      new Error('Unavailable outbox')
    )
    await expect(uploads.finalizeUpload(input)).rejects.toThrow(
      'Unavailable outbox'
    )
    expect(await prisma.file.count()).toBe(0)
    expect((await principal()).storageUsed).toBe(0)
    await uploads.cleanupUncommittedUpload(storage, input.filePath)
    await expect(storage.getFileSize(input.filePath)).rejects.toThrow()
  })

  it('enforces scoped tokens, profile binding, revocation and session-only management', async () => {
    const profile = await prisma.uploadProfile.create({
      data: {
        userId: 'owner-one',
        name: 'Bound',
        options: { visibility: 'PRIVATE', expiration: 'DAY' },
      },
    })
    const result = await integrations.POST(
      jsonRequest('/api/integrations', {
        action: 'create-token',
        name: 'Screenshot client',
        scopes: ['files:upload'],
        profileId: profile.id,
      })
    )
    expect(result.status).toBe(200)
    const created = await result.json()
    const row = await prisma.apiToken.findUniqueOrThrow({
      where: { id: created.token.id },
    })
    expect(row.hash).not.toBe(created.secret)
    authentication.user = null
    const tokenRequest = (path: string, method = 'GET') =>
      new Request(`http://localhost${path}`, {
        method,
        headers: { Authorization: `Bearer ${created.secret}` },
      })
    const user = await auth.getAuthenticatedUser(
      tokenRequest('/api/files', 'POST')
    )
    expect(user?.apiToken?.profileId).toBe(profile.id)
    expect(
      await auth.getAuthenticatedUser(tokenRequest('/api/files'))
    ).toBeNull()
    expect(
      await auth.getAuthenticatedUser(tokenRequest('/api/profile/upload-token'))
    ).toBeNull()
    expect(
      (await integrations.GET(new Request('http://localhost/api/integrations')))
        .status
    ).toBe(401)
    expect((await options.resolveUploadOptions(user!)).visibility).toBe(
      'PRIVATE'
    )
    await expect(
      options.resolveUploadOptions(user!, { visibility: 'PUBLIC' })
    ).rejects.toThrow()
    await prisma.apiToken.update({
      where: { id: row.id },
      data: { revokedAt: new Date() },
    })
    expect(
      await auth.getAuthenticatedUser(tokenRequest('/api/files', 'POST'))
    ).toBeNull()
  })

  describe('connections and their upload settings', () => {
    const command = async (body: Record<string, unknown>) => {
      const response = await integrations.POST(
        jsonRequest('/api/integrations', body)
      )
      return { status: response.status, body: await response.json() }
    }
    /** The account a secret uploads as, or null when it no longer works. */
    async function asToken(secret: string) {
      const session = authentication.user
      authentication.user = null
      try {
        return await auth.getAuthenticatedUser(
          new Request('http://localhost/api/files', {
            method: 'POST',
            headers: { Authorization: `Bearer ${secret}` },
          })
        )
      } finally {
        authentication.user = session
      }
    }
    const stored = (id: string) =>
      prisma.apiToken.findUniqueOrThrow({ where: { id } })
    /** Whether the column holds SQL NULL, which is what "no settings" is. */
    async function hasNoSettings(id: string) {
      const [{ none }] = await prisma.$queryRaw<{ none: boolean }[]>`
        SELECT "uploadOptions" IS NULL AS none FROM "ApiToken" WHERE "id" = ${id}
      `
      return none
    }
    const newProfile = (name: string, options = {}, userId = 'owner-one') =>
      prisma.uploadProfile.create({ data: { userId, name, options } })
    const newFolder = (name: string, userId = 'owner-one') =>
      prisma.vaultFolder.create({
        data: { userId, name, normalizedName: name.toLowerCase() },
      })
    const newTag = (name: string, userId = 'owner-one') =>
      prisma.vaultTag.create({
        data: { userId, name, normalizedName: name.toLowerCase() },
      })
    const SETTINGS = 'This token cannot override its upload settings.'

    it('saves a token’s own settings and holds every upload to them', async () => {
      const [tag, folder] = [await newTag('Shots'), await newFolder('Captures')]
      const uploadOptions = {
        visibility: 'PRIVATE',
        expiration: 'DAY',
        tagIds: [tag.id],
        folderId: folder.id,
      }
      const created = await command({
        action: 'create-token',
        name: 'Screenshots',
        scopes: ['files:upload'],
        uploadOptions,
      })
      expect(created.status).toBe(200)
      expect(created.body.token).toMatchObject({ uploadOptions, tool: null })
      expect((await stored(created.body.token.id)).uploadOptions).toEqual(
        uploadOptions
      )

      const user = await asToken(created.body.secret)
      expect(user?.apiToken).toMatchObject({ profileId: null, uploadOptions })
      await expect(options.resolveUploadOptions(user!)).resolves.toMatchObject({
        visibility: 'PRIVATE',
        expiration: 'DAY',
        tagIds: [tag.id],
        folderId: folder.id,
        profileId: null,
      })
      for (const request of [
        { visibility: 'PUBLIC' },
        { expiration: 'DISABLED' },
        { tagIds: [] },
        { folderId: null },
        { expiresAt: null },
      ] satisfies Parameters<typeof options.resolveUploadOptions>[1][])
        await expect(
          options.resolveUploadOptions(user!, request)
        ).rejects.toMatchObject({ status: 403, message: SETTINGS })

      // The list shows the same settings, and never a secret or a digest.
      const listed = await (
        await integrations.GET(new Request('http://localhost/api/integrations'))
      ).json()
      expect(listed.tokens).toEqual([
        expect.objectContaining({
          id: created.body.token.id,
          uploadOptions,
          tool: null,
        }),
      ])
      expect(JSON.stringify(listed)).not.toContain(created.body.secret)
      expect(listed.tokens[0]).not.toHaveProperty('hash')
    })

    it('refuses settings that name another account’s tag, folder or profile', async () => {
      const [tag, folder, profile] = [
        await newTag('Theirs', 'owner-two'),
        await newFolder('Theirs', 'owner-two'),
        await newProfile('Theirs', {}, 'owner-two'),
      ]
      const create = (extra: Record<string, unknown>) =>
        command({
          action: 'create-token',
          name: 'Client',
          scopes: ['files:upload'],
          ...extra,
        })
      expect(
        (await create({ uploadOptions: { tagIds: [tag.id] } })).body
      ).toEqual({
        error: 'One or more tags are unavailable. Choose your tags again.',
      })
      expect(
        (await create({ uploadOptions: { folderId: folder.id } })).body
      ).toEqual({ error: 'Folder not found.' })
      expect((await create({ profileId: profile.id })).body).toEqual({
        error:
          'Choose one of your upload profiles and enable the upload scope.',
      })
      const own = await create({})
      for (const changes of [
        { uploadOptions: { tagIds: [tag.id] } },
        { uploadOptions: { folderId: folder.id } },
        { profileId: profile.id },
      ])
        expect(
          (
            await command({
              action: 'update-token',
              id: own.body.token.id,
              ...changes,
            })
          ).status
        ).toBe(400)
      expect(await prisma.apiToken.count()).toBe(1)
      expect(await stored(own.body.token.id)).toMatchObject({
        profileId: null,
        uploadOptions: null,
      })
    })

    it('edits a token in place: its secret keeps working and nothing else moves', async () => {
      const profile = await newProfile('Bound', { visibility: 'PRIVATE' })
      const created = await command({
        action: 'create-token',
        name: 'Client',
        scopes: ['files:upload'],
      })
      const { id } = created.body.token
      const before = await stored(id)

      const bound = await command({
        action: 'update-token',
        id,
        name: 'Laptop',
        scopes: ['files:upload', 'urls:write'],
        profileId: profile.id,
        uploadOptions: { expiration: 'HOUR' },
      })
      expect(bound.status).toBe(200)
      expect(bound.body).toEqual({
        token: expect.objectContaining({
          id,
          name: 'Laptop',
          scopes: ['files:upload', 'urls:write'],
          profileId: profile.id,
          uploadOptions: { expiration: 'HOUR' },
        }),
      })
      const after = await stored(id)
      expect(after.hash).toBe(before.hash)
      expect(after.createdAt).toEqual(before.createdAt)
      const user = await asToken(created.body.secret)
      expect(user?.apiToken).toMatchObject({
        profileId: profile.id,
        uploadOptions: { expiration: 'HOUR' },
      })
      // The token's own setting goes over the profile's.
      await expect(options.resolveUploadOptions(user!)).resolves.toMatchObject({
        visibility: 'PRIVATE',
        expiration: 'HOUR',
      })

      // Cleared, with null or with a set that chooses nothing: SQL NULL,
      // and the token is free to choose again.
      for (const uploadOptions of [null, {}]) {
        await prisma.apiToken.update({
          where: { id },
          data: { uploadOptions: { expiration: 'HOUR' } },
        })
        const cleared = await command({
          action: 'update-token',
          id,
          profileId: null,
          uploadOptions,
        })
        expect(cleared.body.token).toMatchObject({
          profileId: null,
          uploadOptions: null,
        })
        expect(await hasNoSettings(id)).toBe(true)
      }
      const free = await asToken(created.body.secret)
      await expect(
        options.resolveUploadOptions(free!, { visibility: 'PUBLIC' })
      ).resolves.toMatchObject({ visibility: 'PUBLIC' })
    })

    it('never widens a token through an edit: other accounts, revoked tokens, administration', async () => {
      const mine = await command({
        action: 'create-token',
        name: 'Mine',
        scopes: ['files:upload'],
      })
      const theirs = await prisma.apiToken.create({
        data: {
          userId: 'owner-two',
          name: 'Theirs',
          hash: 'their-digest',
          scopes: ['files:upload'],
        },
      })
      for (const body of [
        { action: 'update-token', id: theirs.id, name: 'Taken' },
        { action: 'rotate-token', id: theirs.id },
        { action: 'revoke-token', id: theirs.id },
      ])
        expect((await command(body)).body).toEqual({
          error: 'Token not found or already revoked.',
        })
      expect(
        (await command({ action: 'delete-token', id: theirs.id })).body
      ).toEqual({ error: 'Token not found.' })
      expect(await stored(theirs.id)).toMatchObject({
        name: 'Theirs',
        hash: 'their-digest',
        revokedAt: null,
      })

      // A revoked token stays revoked: no edit and no new secret.
      await command({ action: 'revoke-token', id: mine.body.token.id })
      for (const body of [
        { action: 'update-token', id: mine.body.token.id, name: 'Back' },
        { action: 'rotate-token', id: mine.body.token.id },
      ])
        expect((await command(body)).body).toEqual({
          error: 'Token not found or already revoked.',
        })
      expect(await asToken(mine.body.secret)).toBeNull()

      // An administration scope is never added, whoever asks.
      authentication.user = { id: 'owner-one', permissions: ['administrator'] }
      await prisma.role.create({
        data: {
          name: 'Customization Test Admin',
          position: 100,
          permissions: ['administrator'],
          users: { connect: { id: 'owner-one' } },
        },
      })
      await updateConfig({
        settings: { general: { mcp: { enabled: true, administration: true } } },
      })
      const agent = await command({
        action: 'create-token',
        name: 'Agent',
        scopes: ['mcp', 'admin:read'],
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      })
      expect(agent.status).toBe(200)
      const expiresAt = (await stored(agent.body.token.id)).expiresAt
      expect(
        (
          await command({
            action: 'update-token',
            id: agent.body.token.id,
            scopes: ['mcp', 'admin:read', 'admin:users'],
          })
        ).body.error
      ).toMatch(/can only be granted when a token is created/)
      for (const later of [
        new Date(Date.now() + 30 * 86_400_000).toISOString(),
        null,
      ])
        expect(
          (
            await command({
              action: 'update-token',
              id: agent.body.token.id,
              expiresAt: later,
            })
          ).body.error
        ).toMatch(/cannot have its expiration moved later/)
      expect(await stored(agent.body.token.id)).toMatchObject({
        scopes: ['mcp', 'admin:read'],
        expiresAt,
      })
      // A new secret does not move the date either.
      const rotated = await command({
        action: 'rotate-token',
        id: agent.body.token.id,
      })
      expect(rotated.status).toBe(200)
      expect((await stored(agent.body.token.id)).expiresAt).toEqual(expiresAt)
    })

    it('replaces a secret: the old one stops at once, with the transfer URLs made with it', async () => {
      const created = await command({
        action: 'create-token',
        name: 'Client',
        scopes: ['files:upload'],
        uploadOptions: { visibility: 'PRIVATE' },
      })
      const { id } = created.body.token
      const other = await command({
        action: 'create-token',
        name: 'Other',
        scopes: ['files:upload'],
      })
      const transfer = (credential: string, secretHash: string) =>
        prisma.agentTransfer.create({
          data: {
            userId: 'owner-one',
            credential,
            secretHash,
            kind: 'upload',
            expiresAt: new Date(Date.now() + 60_000),
          },
        })
      await transfer(`token:${id}`, 'made-with-the-old-secret')
      const kept = await transfer(
        `token:${other.body.token.id}`,
        'made-with-another-token'
      )

      const rotated = await command({ action: 'rotate-token', id })
      expect(rotated.status).toBe(200)
      expect(rotated.body).toEqual({
        token: expect.objectContaining({
          id,
          uploadOptions: { visibility: 'PRIVATE' },
        }),
        secret: expect.stringMatching(/^flr_[\w-]{43}$/),
        secretKind: 'token',
      })
      expect(rotated.body.secret).not.toBe(created.body.secret)
      expect(await asToken(created.body.secret)).toBeNull()
      const user = await asToken(rotated.body.secret)
      expect(user?.apiToken).toMatchObject({
        id,
        uploadOptions: { visibility: 'PRIVATE' },
      })
      expect(
        (await prisma.agentTransfer.findMany()).map((entry) => entry.id)
      ).toEqual([kept.id])
      // The other token is untouched.
      expect(await asToken(other.body.secret)).not.toBeNull()

      // Deleting removes the row, live or revoked, and its transfer URLs.
      await command({ action: 'revoke-token', id: other.body.token.id })
      expect(
        (await command({ action: 'delete-token', id: other.body.token.id }))
          .body
      ).toEqual({ ok: true })
      expect((await command({ action: 'delete-token', id })).body).toEqual({
        ok: true,
      })
      expect(await prisma.apiToken.count()).toBe(0)
      expect(await prisma.agentTransfer.count()).toBe(0)
      expect(await asToken(rotated.body.secret)).toBeNull()
    })

    it.each(['sharex', 'itake', 'flameshot', 'spectacle', 'bash'])(
      'connects %s with a token of its own, whose file is the only copy of the secret',
      async (tool) => {
        vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
        const folder = await newFolder('Captures')
        const connected = await command({
          action: 'connect-tool',
          tool,
          name: `My ${tool}`,
          uploadOptions: { visibility: 'PRIVATE', folderId: folder.id },
        })
        expect(connected.status).toBe(200)
        expect(connected.body).not.toHaveProperty('secret')
        const { token, download } = connected.body
        expect(await stored(token.id)).toMatchObject({
          name: `My ${tool}`,
          tool,
          scopes: ['files:upload'],
          expiresAt: null,
          profileId: null,
          uploadOptions: { visibility: 'PRIVATE', folderId: folder.id },
        })
        expect(download.content).toContain('https://files.example/api/files')
        expect(download.content).not.toContain('profileId')
        const [secret] = download.content.match(/flr_[\w-]{43}/) ?? []
        const user = await asToken(secret)
        expect(user?.apiToken).toMatchObject({ id: token.id })
        await expect(
          options.resolveUploadOptions(user!)
        ).resolves.toMatchObject({ visibility: 'PRIVATE', folderId: folder.id })

        // Downloading again is a new secret in a new file.
        const again = await command({ action: 'rotate-token', id: token.id })
        expect(again.body).not.toHaveProperty('secret')
        expect(again.body.download.filename).toBe(download.filename)
        const [next] = again.body.download.content.match(/flr_[\w-]{43}/) ?? []
        expect(next).not.toBe(secret)
        expect(await asToken(secret)).toBeNull()
        expect((await asToken(next))?.apiToken?.id).toBe(token.id)
        // It only ever uploads.
        expect(
          (
            await command({
              action: 'update-token',
              id: token.id,
              scopes: ['files:upload', 'urls:write'],
            })
          ).body
        ).toEqual({
          error:
            'A screenshot tool connection only uploads files, so its permissions cannot change.',
        })
      }
    )

    it('hands a deleted profile’s settings to its tokens in the same transaction, so each uploads as before', async () => {
      const [tag, folder] = [await newTag('Blog'), await newFolder('Inbox')]
      // The default would make their uploads private, expiring and filed.
      const fallback = await newProfile('Default', {
        visibility: 'PRIVATE',
        expiration: 'WEEK',
        expiryAction: 'DELETE',
        folderId: folder.id,
      })
      const doomed = await newProfile('Doomed', {
        visibility: 'PUBLIC',
        tagIds: [tag.id],
      })
      await prisma.user.update({
        where: { id: 'owner-one' },
        data: {
          defaultUploadProfileId: fallback.id,
          defaultFileExpirationAction: 'SET_PRIVATE',
        },
      })
      const bind = (name: string, extra = {}) =>
        command({
          action: 'create-token',
          name,
          scopes: ['files:upload'],
          profileId: doomed.id,
          ...extra,
        })
      const plain = await bind('Plain')
      const own = await bind('Own settings', {
        uploadOptions: { visibility: 'PRIVATE', expiration: 'HOUR' },
      })
      const revoked = await bind('Revoked')
      await command({ action: 'revoke-token', id: revoked.body.token.id })
      const expired = await bind('Expired')
      await prisma.apiToken.update({
        where: { id: expired.body.token.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      })
      // Another account's token that happens to name the same ID.
      const foreign = await prisma.apiToken.create({
        data: {
          userId: 'owner-two',
          name: 'Foreign',
          hash: 'foreign-digest',
          scopes: ['files:upload'],
          profileId: doomed.id,
        },
      })

      // The page can say who uses it first: the tokens that still work.
      const listed = await (
        await profiles.GET(new Request('http://localhost/api/upload-profiles'))
      ).json()
      const usedBy = Object.fromEntries(
        listed.data.profiles.map(
          (profile: { name: string; usedBy: { name: string }[] }) => [
            profile.name,
            profile.usedBy.map(({ name }) => name),
          ]
        )
      )
      expect(usedBy).toEqual({ Default: [], Doomed: ['Own settings', 'Plain'] })

      /** What a token's uploads come out as, the profile they name aside. */
      const uploads = async (secret: string) => {
        const {
          profileId: _profile,
          profileRevision: _revision,
          profileEffectiveRevision: _effective,
          expiresAt: _expiresAt,
          ...settings
        } = await options.resolveUploadOptions((await asToken(secret))!)
        return settings
      }
      const before = {
        plain: await uploads(plain.body.secret),
        own: await uploads(own.body.secret),
      }
      expect(before.plain).toMatchObject({
        visibility: 'PUBLIC',
        expiration: 'DISABLED',
        expiryAction: 'SET_PRIVATE',
        tagIds: [tag.id],
        folderId: null,
      })
      expect(before.own).toMatchObject({
        visibility: 'PRIVATE',
        expiration: 'HOUR',
      })

      const { DELETE } = await import('@/app/api/upload-profiles/[id]/route')
      expect(
        (
          await DELETE(
            new Request(`http://localhost/api/upload-profiles/${doomed.id}`, {
              method: 'DELETE',
            }),
            { params: Promise.resolve({ id: doomed.id }) }
          )
        ).status
      ).toBe(200)

      // Every token of the account keeps the profile's settings, working or
      // not, and the account's own where the default would now decide.
      const kept = {
        visibility: 'PUBLIC',
        tagIds: [tag.id],
        expiration: 'DISABLED',
        expiryAction: 'SET_PRIVATE',
        folderId: null,
      }
      for (const { body } of [plain, revoked, expired])
        expect(await stored(body.token.id)).toMatchObject({
          profileId: null,
          uploadOptions: kept,
        })
      // Its own settings stay over the profile's.
      expect(await stored(own.body.token.id)).toMatchObject({
        profileId: null,
        uploadOptions: { ...kept, visibility: 'PRIVATE', expiration: 'HOUR' },
      })
      expect(await stored(foreign.id)).toMatchObject({
        profileId: doomed.id,
        uploadOptions: null,
      })

      // They upload exactly as they did, and still cannot choose.
      expect(await uploads(plain.body.secret)).toEqual(before.plain)
      expect(await uploads(own.body.secret)).toEqual(before.own)
      const user = await asToken(plain.body.secret)
      for (const request of [{ visibility: 'PRIVATE' }, { profileId: null }])
        await expect(
          options.resolveUploadOptions(user!, request as never)
        ).rejects.toMatchObject({ status: 403, message: SETTINGS })
      // The screen lists the settings each one kept.
      const screen = await (
        await integrations.GET(new Request('http://localhost/api/integrations'))
      ).json()
      expect(
        screen.tokens.find(
          (token: { id: string }) => token.id === plain.body.token.id
        )
      ).toMatchObject({ profileId: null, uploadOptions: kept })
    })

    it('leaves the tokens of a deleted default profile with its settings over the account’s', async () => {
      const doomed = await newProfile('Only', { visibility: 'PRIVATE' })
      await prisma.user.update({
        where: { id: 'owner-one' },
        data: { defaultUploadProfileId: doomed.id },
      })
      const created = await command({
        action: 'create-token',
        name: 'Bound',
        scopes: ['files:upload'],
        profileId: doomed.id,
      })
      const { DELETE } = await import('@/app/api/upload-profiles/[id]/route')
      await DELETE(
        new Request(`http://localhost/api/upload-profiles/${doomed.id}`, {
          method: 'DELETE',
        }),
        { params: Promise.resolve({ id: doomed.id }) }
      )
      expect(await stored(created.body.token.id)).toMatchObject({
        profileId: null,
        uploadOptions: { visibility: 'PRIVATE' },
      })
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: 'owner-one' } }))
          .defaultUploadProfileId
      ).toBeNull()
      await expect(
        options.resolveUploadOptions((await asToken(created.body.secret))!)
      ).resolves.toMatchObject({ profileId: null, visibility: 'PRIVATE' })
    })

    it('keeps refusing a token that names a profile deleted before tokens were unbound', async () => {
      const created = await command({
        action: 'create-token',
        name: 'Stale',
        scopes: ['files:upload'],
      })
      await prisma.apiToken.update({
        where: { id: created.body.token.id },
        data: { profileId: 'deleted-long-ago' },
      })
      const user = await asToken(created.body.secret)
      await expect(options.resolveUploadOptions(user!)).rejects.toMatchObject({
        status: 404,
        message: 'Upload profile not found.',
      })
    })

    it('ignores a saved folder that is gone, and still refuses one the request names', async () => {
      const folder = await newFolder('Captures')
      const created = await command({
        action: 'create-token',
        name: 'Filed',
        scopes: ['files:upload'],
        uploadOptions: { folderId: folder.id },
      })
      const profile = await newProfile('Filed', { folderId: folder.id })
      // Removed without the cleanup, as by an older version mid-upgrade.
      await prisma.vaultFolder.delete({ where: { id: folder.id } })
      const user = await asToken(created.body.secret)
      await expect(options.resolveUploadOptions(user!)).resolves.toMatchObject({
        folderId: null,
      })
      await expect(
        options.resolveUploadOptions(await principal(), {
          profileId: profile.id,
        })
      ).resolves.toMatchObject({ profileId: profile.id, folderId: null })
      await expect(
        options.resolveUploadOptions(await principal(), { folderId: folder.id })
      ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
    })

    it('creates a profile and makes it the default together, or does neither', async () => {
      const folder = await newFolder('Captures')
      const made = await profiles.POST(
        jsonRequest('/api/upload-profiles', {
          name: 'Screens',
          options: { visibility: 'PRIVATE', folderId: folder.id },
          makeDefault: true,
        })
      )
      expect(made.status).toBe(201)
      const profile = (await made.json()).data
      expect(profile).toMatchObject({
        name: 'Screens',
        options: { visibility: 'PRIVATE', folderId: folder.id },
      })
      expect(profile).not.toHaveProperty('makeDefault')
      const account = () =>
        prisma.user.findUniqueOrThrow({ where: { id: 'owner-one' } })
      expect((await account()).defaultUploadProfileId).toBe(profile.id)
      await expect(
        options.resolveUploadOptions(await principal())
      ).resolves.toMatchObject({ profileId: profile.id, folderId: folder.id })

      // A name that is taken changes nothing, the default included.
      const taken = await profiles.POST(
        jsonRequest('/api/upload-profiles', {
          name: 'Screens',
          options: {},
          makeDefault: true,
        })
      )
      expect(taken.status).toBe(409)
      // Nor does a folder of another account.
      const foreign = await newFolder('Theirs', 'owner-two')
      const refused = await profiles.POST(
        jsonRequest('/api/upload-profiles', {
          name: 'Elsewhere',
          options: { folderId: foreign.id },
          makeDefault: true,
        })
      )
      expect(refused.status).toBe(404)
      expect(await refused.json()).toEqual({ error: 'Folder not found.' })
      expect(await prisma.uploadProfile.count()).toBe(1)
      expect((await account()).defaultUploadProfileId).toBe(profile.id)

      // Without the flag the default stays where it is.
      const second = await profiles.POST(
        jsonRequest('/api/upload-profiles', { name: 'Second', options: {} })
      )
      expect(second.status).toBe(201)
      expect((await account()).defaultUploadProfileId).toBe(profile.id)
    })

    it('renames a webhook, moves it and replaces its signing secret', async () => {
      const created = await command({
        action: 'create-webhook',
        name: 'Receiver',
        url: 'http://127.0.0.1:39999/events',
      })
      const { id } = created.body.webhook
      const before = await prisma.webhook.findUniqueOrThrow({ where: { id } })
      const { decryptSecret } = await import('@/lib/security/secret-box')
      const moved = await command({
        action: 'update-webhook',
        id,
        name: 'Moved',
        url: 'http://127.0.0.1:39998/hooks',
      })
      expect(moved.body).toEqual({
        webhook: expect.objectContaining({
          id,
          name: 'Moved',
          url: 'http://127.0.0.1:39998/hooks',
          enabled: true,
        }),
      })
      expect(moved.body.webhook).not.toHaveProperty('secret')
      // The secret stays through a rename or a move.
      expect(
        (await prisma.webhook.findUniqueOrThrow({ where: { id } })).secret
      ).toBe(before.secret)
      // An address Flare would not send to is refused, and nothing is saved.
      expect(
        (await command({ action: 'update-webhook', id, url: 'not a url' }))
          .status
      ).toBe(400)

      const rotated = await command({ action: 'rotate-webhook-secret', id })
      expect(rotated.body).toEqual({
        webhook: expect.objectContaining({ id, name: 'Moved' }),
        secret: expect.stringMatching(/^whsec_[\w-]{43}$/),
        secretKind: 'webhook',
      })
      expect(rotated.body.secret).not.toBe(created.body.secret)
      const after = await prisma.webhook.findUniqueOrThrow({ where: { id } })
      expect(after.url).toBe('http://127.0.0.1:39998/hooks')
      expect(after.secret).not.toContain(rotated.body.secret)
      expect(decryptSecret(after.secret, webhooks.WEBHOOK_SECRET_PURPOSE)).toBe(
        rotated.body.secret
      )

      // Another account's webhook is not there to change.
      authentication.user = {
        id: 'owner-two',
        permissions: [...DEFAULT_PERMISSIONS],
      }
      for (const body of [
        { action: 'update-webhook', id, name: 'Taken' },
        { action: 'rotate-webhook-secret', id },
      ])
        expect((await command(body)).body).toEqual({
          error: 'Webhook not found.',
        })
      expect(
        (await prisma.webhook.findUniqueOrThrow({ where: { id } })).secret
      ).toBe(after.secret)
    })
  })

  it('claims deliveries once across workers and recovers an expired lease', async () => {
    const result = await integrations.POST(
      jsonRequest('/api/integrations', {
        action: 'create-webhook',
        name: 'Fixture',
        url: 'http://127.0.0.1:39999/events',
      })
    )
    const hook = (await result.json()).webhook
    for (let i = 0; i < 6; i++)
      await integrations.POST(
        jsonRequest('/api/integrations', {
          action: 'test-webhook',
          id: hook.id,
        })
      )
    const batches = await Promise.all([
      webhooks.claimWebhookDeliveries(),
      webhooks.claimWebhookDeliveries(),
    ])
    const claimed = batches.flat()
    expect(claimed).toHaveLength(4)
    expect(new Set(claimed.map((item) => item.id)).size).toBe(4)
    await prisma.webhookDelivery.update({
      where: { id: claimed[0].id },
      data: { leaseUntil: new Date(Date.now() - 1000) },
    })
    const recovered = await webhooks.claimWebhookDeliveries()
    expect(recovered).toHaveLength(1)
    expect(recovered[0].id).toBe(claimed[0].id)
    expect(recovered[0].attempts).toBe(2)
  })

  async function routeFixture(copyFormat = 'markdown') {
    const urlId = `customization-routes-${randomUUID()}`
    routeRoots.add(`uploads/${urlId}`)
    const profile = await prisma.uploadProfile.create({
      data: {
        userId: 'owner-one',
        name: 'Screenshot defaults',
        options: {
          visibility: 'PRIVATE',
          expiration: 'DAY',
          expiryAction: 'SET_PRIVATE',
          randomizeFileUrls: true,
          shareStyle: 'minimal',
          copyFormat,
        },
      },
    })
    await prisma.user.update({
      where: { id: 'owner-one' },
      data: { defaultUploadProfileId: profile.id, urlId },
    })
    return profile
  }

  async function startChunk(text: string, overrides = {}) {
    const routes = await import('@/app/api/files/chunks/route')
    const helper = await import('@/lib/uploads/chunks')
    const response = await routes.POST(
      jsonRequest('/api/files/chunks', {
        filename: 'capture.txt',
        mimeType: 'text/plain',
        size: Buffer.byteLength(text),
        password: 'upload-password',
        ...overrides,
      })
    )
    expect(response.status).toBe(200)
    const data = (await response.json()).data
    const metadata = await helper.getUploadMetadata(data.uploadId)
    expect(metadata).not.toBeNull()
    chunkSessions.push({ id: data.uploadId, providerId: metadata!.s3UploadId })
    expect(JSON.stringify(metadata)).not.toContain('upload-password')
    return { data, metadata: metadata! }
  }

  it('cancels an unfinished chunk upload and frees its parts, but never a finished one', async () => {
    const text = 'A chunked upload someone cancels.'
    const { data, metadata } = await startChunk(text)
    const partRoutes =
      await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    const sessionRoute = await import('@/app/api/files/chunks/[uploadId]/route')
    const completion =
      await import('@/app/api/files/chunks/[uploadId]/complete/route')
    const { getUploadMetadata } = await import('@/lib/uploads/chunks')
    const params = { params: Promise.resolve({ uploadId: data.uploadId }) }
    const part = await partRoutes.PUT(
      new Request(`http://localhost/api/files/chunks/${data.uploadId}/part/1`, {
        method: 'PUT',
        body: text,
      }),
      {
        params: Promise.resolve({ uploadId: data.uploadId, partNumber: '1' }),
      }
    )
    expect(part.status).toBe(200)
    const etag = (await part.json()).data.etag
    const partsDir = join(
      process.cwd(),
      'tmp/local-multipart',
      metadata.s3UploadId
    )
    await expect(stat(partsDir)).resolves.toBeTruthy()

    const cancelled = await sessionRoute.DELETE(
      jsonRequest(`/api/files/chunks/${data.uploadId}`, undefined, 'DELETE'),
      params
    )
    expect(cancelled.status).toBe(200)
    expect(await cancelled.json()).toEqual({ data: { cancelled: true } })
    expect(await getUploadMetadata(data.uploadId)).toBeNull()
    await expect(stat(partsDir)).rejects.toMatchObject({ code: 'ENOENT' })
    // Nothing can be completed or cancelled again afterwards.
    const late = await completion.POST(
      jsonRequest(`/api/files/chunks/${data.uploadId}/complete`, {
        parts: [{ ETag: etag, PartNumber: 1 }],
      }),
      params
    )
    expect(late.status).toBe(404)
    const again = await sessionRoute.DELETE(
      jsonRequest(`/api/files/chunks/${data.uploadId}`, undefined, 'DELETE'),
      params
    )
    expect(again.status).toBe(404)

    const finished = await startChunk(text)
    const finishedParams = {
      params: Promise.resolve({ uploadId: finished.data.uploadId }),
    }
    const finishedPart = await partRoutes.PUT(
      new Request(
        `http://localhost/api/files/chunks/${finished.data.uploadId}/part/1`,
        { method: 'PUT', body: text }
      ),
      {
        params: Promise.resolve({
          uploadId: finished.data.uploadId,
          partNumber: '1',
        }),
      }
    )
    const done = await completion.POST(
      jsonRequest(`/api/files/chunks/${finished.data.uploadId}/complete`, {
        parts: [{ ETag: (await finishedPart.json()).data.etag, PartNumber: 1 }],
      }),
      finishedParams
    )
    expect(done.status).toBe(200)
    const created = await done.json()
    expect(created.id).toEqual(expect.any(String))
    const refused = await sessionRoute.DELETE(
      jsonRequest(
        `/api/files/chunks/${finished.data.uploadId}`,
        undefined,
        'DELETE'
      ),
      finishedParams
    )
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({
      error: 'This upload has already finished.',
    })
    expect(
      await prisma.file.findUnique({ where: { id: created.id } })
    ).not.toBeNull()

    // The session is kept a while for retries; when it goes stale, the
    // sweep forgets it without aborting what became the file.
    const { LocalStorageProvider } = await import('@/lib/storage')
    const abort = vi.spyOn(
      LocalStorageProvider.prototype,
      'abortMultipartUpload'
    )
    const chunks = await import('@/lib/uploads/chunks')
    const stale = await chunks.getUploadMetadata(finished.data.uploadId)
    await chunks.saveUploadMetadata(finished.data.uploadId, {
      ...stale!,
      lastActivity: 0,
    })
    expect(await chunks.getUploadMetadata(finished.data.uploadId)).toBeNull()
    expect(abort).not.toHaveBeenCalled()
    abort.mockRestore()
  })

  it('pins multipart sessions to their actual initializing backend and rejects unknown old sessions', async () => {
    const { metadata } = await startChunk('A provider-bound multipart upload')
    const { getUploadStorage } = await import('@/lib/uploads/chunks')
    expect(metadata.storageTarget).toEqual({ provider: 'local' })
    expect((await getUploadStorage(metadata)).kind).toBe('local')
    await expect(
      getUploadStorage({ ...metadata, storageTarget: undefined })
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      getUploadStorage({
        ...metadata,
        storageTarget: {
          provider: 's3',
          bucket: 'former-bucket',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
      })
    ).rejects.toMatchObject({ status: 409 })
  })

  it('names chunked and multipart uploads from the last path component only', async () => {
    const urlId = `customization-names-${randomUUID()}`
    routeRoots.add(`uploads/${urlId}`)
    await prisma.user.update({ where: { id: 'owner-one' }, data: { urlId } })
    const text = 'A chunked upload whose filename contains a path'
    const { data, metadata } = await startChunk(text, {
      filename: '../../../public/re\u0000port\n.html',
    })
    expect(metadata.filename).toBe('report.html')
    expect(metadata.fileKey).toMatch(
      new RegExp(`^uploads/${urlId}/[0-9a-f-]{36}/report\\.html$`)
    )
    const part = await storage.uploadPart(
      metadata.fileKey,
      metadata.s3UploadId,
      1,
      Buffer.from(text)
    )
    const chunkRoutes = await import('@/app/api/files/chunks/route')
    const completed = await chunkRoutes.PUT(
      jsonRequest(
        '/api/files/chunks',
        {
          uploadId: data.uploadId,
          parts: [{ ETag: part.ETag, PartNumber: 1 }],
        },
        'PUT'
      )
    )
    expect(completed.status).toBe(200)
    expect(
      (
        await prisma.file.findFirstOrThrow({
          where: { path: metadata.fileKey },
        })
      ).name
    ).toBe('report.html')

    const windows = await startChunk(text, {
      filename: 'C:\\Users\\me\\Pictures\\shot.png',
    })
    expect(windows.metadata.filename).toBe('shot.png')

    for (const filename of ['..', 'folder/', 'C:\\Users\\..', '\u0000\u001f']) {
      const response = await chunkRoutes.POST(
        jsonRequest('/api/files/chunks', {
          filename,
          mimeType: 'text/plain',
          size: 4,
        })
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'Invalid filename.' })
    }

    // Multipart clients can send RFC 5987 names with a path and control
    // characters; busboy keeps the last component, Flare drops the rest.
    const fileRoutes = await import('@/app/api/files/route')
    const boundary = 'flare-name-fixture'
    const multipart = await fileRoutes.POST(
      new Request('http://localhost/api/files', {
        method: 'POST',
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body: [
          `--${boundary}`,
          `Content-Disposition: form-data; name="file"; filename*=UTF-8''sub%2Fmul%00ti%0A.txt`,
          'Content-Type: text/plain',
          '',
          text,
          `--${boundary}--`,
          '',
        ].join('\r\n'),
      })
    )
    expect(multipart.status).toBe(200)
    expect(
      (
        await prisma.file.findFirstOrThrow({
          where: { userId: 'owner-one', name: { startsWith: 'mul' } },
        })
      ).name
    ).toBe('multi.txt')
  })

  it.each(['markdown', 'html', 'raw', 'download'])(
    'uses share-page links for legacy %s profiles through multipart and both chunk completion APIs',
    async (copyFormat) => {
      const profile = await routeFixture(copyFormat)
      await integrations.POST(
        jsonRequest('/api/integrations', {
          action: 'create-webhook',
          name: 'Upload parity fixture',
          url: 'http://127.0.0.1:39999/events',
        })
      )
      const fileRoutes = await import('@/app/api/files/route')
      const chunkRoutes = await import('@/app/api/files/chunks/route')
      const partRoutes =
        await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
      const completion =
        await import('@/app/api/files/chunks/[uploadId]/complete/route')
      const text = 'An actual multipart and chunked file payload.'
      const form = new FormData()
      form.append(
        'file',
        new Blob([text], { type: 'text/plain' }),
        'capture.txt'
      )
      form.append('password', 'upload-password')
      form.append('copyFormat', copyFormat)
      const direct = await fileRoutes.POST(
        new Request('http://localhost/api/files', {
          method: 'POST',
          body: form,
        })
      )
      expect(direct.status).toBe(200)
      const directBody = (await direct.json()).data
      expect(directBody.url).toBe(directBody.pageUrl)
      expect(directBody.copyText).toBe(directBody.pageUrl)
      expect(directBody.url).not.toContain('/api/files/')

      const buffered = await startChunk(text, { copyFormat })
      const partResponse = await partRoutes.PUT(
        new Request(
          `http://localhost/api/files/chunks/${buffered.data.uploadId}/part/1`,
          { method: 'PUT', body: text }
        ),
        {
          params: Promise.resolve({
            uploadId: buffered.data.uploadId,
            partNumber: '1',
          }),
        }
      )
      expect(partResponse.status).toBe(200)
      const parts = [
        { ETag: (await partResponse.json()).data.etag, PartNumber: 1 },
      ]
      const finish = () =>
        completion.POST(
          jsonRequest(`/api/files/chunks/${buffered.data.uploadId}/complete`, {
            parts,
            copyFormat,
          }),
          { params: Promise.resolve({ uploadId: buffered.data.uploadId }) }
        )
      const first = await finish()
      expect(first.status).toBe(200)
      const firstBody = await first.json()
      expect(firstBody.url).toBe(firstBody.pageUrl)
      expect(firstBody.copyText).toBe(firstBody.pageUrl)
      expect(firstBody.url).not.toContain('/api/files/')
      const retry = await finish()
      expect(retry.status).toBe(200)
      expect((await retry.json()).url).toBe(firstBody.url)

      const providerDirect = await startChunk(text, { copyFormat })
      const providerPart = await storage.uploadPart(
        providerDirect.metadata.fileKey,
        providerDirect.metadata.s3UploadId,
        1,
        Buffer.from(text)
      )
      const providerResponse = await chunkRoutes.PUT(
        jsonRequest(
          '/api/files/chunks',
          {
            uploadId: providerDirect.data.uploadId,
            copyFormat,
            parts: [{ ETag: providerPart.ETag, PartNumber: 1 }],
          },
          'PUT'
        )
      )
      expect(providerResponse.status).toBe(200)
      const providerBody = (await providerResponse.json()).data
      expect(providerBody.url).toBe(providerBody.pageUrl)
      expect(providerBody.copyText).toBe(providerBody.pageUrl)
      expect(providerBody.url).not.toContain('/api/files/')
      const files = await prisma.file.findMany()
      expect(files).toHaveLength(3)
      const { verifyPassword } = await import('@/lib/security/password-hash')
      for (const file of files) {
        expect(file.visibility).toBe('PRIVATE')
        expect(await verifyPassword('upload-password', file.password!)).toBe(
          true
        )
        expect(file.uploadOptions).toMatchObject({
          profileId: profile.id,
          expiration: 'DAY',
          expiryAction: 'SET_PRIVATE',
          shareStyle: 'minimal',
          randomizeFileUrls: true,
        })
        expect(file.uploadOptions).not.toHaveProperty('copyFormat')
        expect(file.urlPath).not.toMatch(/\/capture\.txt$/)
        const event = await prisma.event.findFirstOrThrow({
          where: { payload: { path: ['fileId'], equals: file.id } },
        })
        expect(event.payload).toMatchObject({ action: 'SET_PRIVATE' })
        expect(
          event.scheduledAt!.getTime() - file.uploadedAt.getTime()
        ).toBeGreaterThan(86_390_000)
        expect(await storage.getFileSize(file.path)).toBe(
          Buffer.byteLength(text)
        )
      }
      expect(await prisma.webhookDelivery.count()).toBe(3)
      expect((await principal()).storageUsed).toBeCloseTo(
        (3 * Buffer.byteLength(text)) / 1024 ** 2,
        12
      )
    }
  )

  it('pins in-progress chunk profiles and makes simultaneous completion idempotent', async () => {
    const profile = await routeFixture()
    const text = 'Snapshot retained after a profile edit.'
    const { data, metadata } = await startChunk(text)
    const part = await storage.uploadPart(
      metadata.fileKey,
      metadata.s3UploadId,
      1,
      Buffer.from(text)
    )
    await prisma.uploadProfile.update({
      where: { id: profile.id },
      data: {
        options: {
          visibility: 'PUBLIC',
          expiration: 'DISABLED',
          copyFormat: 'raw',
        },
      },
    })
    const completion =
      await import('@/app/api/files/chunks/[uploadId]/complete/route')
    const request = () =>
      completion.POST(
        jsonRequest(`/api/files/chunks/${data.uploadId}/complete`, {
          parts: [{ ETag: part.ETag, PartNumber: 1 }],
        }),
        { params: Promise.resolve({ uploadId: data.uploadId }) }
      )
    const responses = await Promise.all([request(), request()])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    const bodies = await Promise.all(
      responses.map((response) => response.json())
    )
    expect(bodies[0].url).toBe(bodies[1].url)
    expect(await prisma.file.count()).toBe(1)
    expect((await prisma.file.findFirstOrThrow()).uploadOptions).toMatchObject({
      visibility: 'PRIVATE',
      expiration: 'DAY',
    })
    expect((await principal()).storageUsed).toBe(
      Buffer.byteLength(text) / 1024 ** 2
    )
  })

  it('rejects concurrent multipart quota overflow and removes only the uncommitted object', async () => {
    await routeFixture()
    const general = structuredClone(config.DEFAULT_CONFIG.settings.general)
    general.storage.quotas = {
      enabled: true,
      default: { value: 1, unit: 'MB' },
    }
    await updateConfig({ settings: { general } })
    const routes = await import('@/app/api/files/route')
    const upload = (character: string) => {
      const form = new FormData()
      form.append(
        'file',
        new Blob([character.repeat(700_000)], { type: 'text/plain' }),
        'same-name.txt'
      )
      return routes.POST(
        new Request('http://localhost/api/files', {
          method: 'POST',
          body: form,
        })
      )
    }
    const responses = await Promise.all([upload('a'), upload('b')])
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 413,
    ])
    const files = await prisma.file.findMany()
    expect(files).toHaveLength(1)
    expect(await storage.getFileSize(files[0].path)).toBe(700_000)
    expect((await principal()).storageUsed).toBe(700_000 / 1024 ** 2)
  })

  it('denies a bound token access to another profile’s chunks before any bytes can be changed', async () => {
    await routeFixture()
    const { data } = await startChunk('A protected chunk')
    const bound = await prisma.uploadProfile.create({
      data: {
        userId: 'owner-one',
        name: 'Other profile',
        options: { visibility: 'PRIVATE' },
      },
    })
    const tokenResponse = await integrations.POST(
      jsonRequest('/api/integrations', {
        action: 'create-token',
        name: 'Bound chunk client',
        scopes: ['files:upload'],
        profileId: bound.id,
      })
    )
    const token = await tokenResponse.json()
    authentication.user = null
    const parts =
      await import('@/app/api/files/chunks/[uploadId]/part/[partNumber]/route')
    const response = await parts.PUT(
      new Request(`http://localhost/api/files/chunks/${data.uploadId}/part/1`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token.secret}` },
        body: 'tampered',
      }),
      { params: Promise.resolve({ uploadId: data.uploadId, partNumber: '1' }) }
    )
    expect(response.status).toBe(403)
    expect(await prisma.file.count()).toBe(0)
  })

  it('redacts password hashes from scoped file listings and owner updates', async () => {
    const file = await uploads.finalizeUpload(
      await prepared('Protected notes', { password: 'private-password' })
    )
    const created = await integrations.POST(
      jsonRequest('/api/integrations', {
        action: 'create-token',
        name: 'Read metadata',
        scopes: ['files:read'],
      })
    )
    const token = await created.json()
    authentication.user = null
    const routes = await import('@/app/api/files/route')
    const response = await routes.GET(
      new Request('http://localhost/api/files', {
        headers: { Authorization: `Bearer ${token.secret}` },
      })
    )
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).not.toContain(file.password!)
    expect(body).not.toContain('"password"')
    expect(body).toContain('"hasPassword":true')

    authentication.user = {
      id: 'owner-one',
      permissions: [...DEFAULT_PERMISSIONS],
    }
    const updates = await import('@/app/api/files/[id]/route')
    for (const changes of [
      { password: 'replacement-password' },
      { visibility: 'PRIVATE' },
      { password: null },
    ]) {
      const updated = await updates.PATCH(
        jsonRequest(`/api/files/${file.id}`, changes, 'PATCH'),
        { params: Promise.resolve({ id: file.id }) }
      )
      expect(updated.status).toBe(200)
      const metadata = await updated.json()
      const persisted = await prisma.file.findUniqueOrThrow({
        where: { id: file.id },
      })
      expect(metadata).not.toHaveProperty('password')
      expect(metadata.hasPassword).toBe(Boolean(persisted.password))
      expect(metadata.visibility).toBe(persisted.visibility)
      expect(JSON.stringify(metadata)).not.toContain('replacement-password')
      if (persisted.password) {
        expect(JSON.stringify(metadata)).not.toContain(persisted.password)
        expect(
          await (
            await import('@/lib/security/password-hash')
          ).verifyPassword('replacement-password', persisted.password)
        ).toBe(true)
      }
    }
  })

  it('serves restricted thumbnails only with access and keeps their bytes and denials out of shared caches', async () => {
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=',
      'base64'
    )
    const thumbnails = await import('@/app/api/files/[id]/thumbnail/route')
    for (const variant of [
      { visibility: 'PRIVATE' as const, password: null, deniedStatus: 404 },
      {
        visibility: 'PUBLIC' as const,
        password: 'thumbnail-password',
        deniedStatus: 401,
      },
      { visibility: 'PUBLIC' as const, password: null, deniedStatus: null },
    ]) {
      authentication.user = {
        id: 'owner-one',
        permissions: [...DEFAULT_PERMISSIONS],
      }
      const filePath = `${prefix}/${randomUUID()}.png`
      await storage.uploadFile(image, filePath, 'image/png')
      const file = await uploads.finalizeUpload({
        user: await principal(),
        storage,
        filePath,
        urlPath: `/owner-one/${randomUUID()}.png`,
        displayName: 'screenshot.png',
        mimeType: 'image/png',
        size: image.length,
        options: schema.mergeUploadOptions({}, {}, variant),
      })
      const requestThumbnail = (password?: string) =>
        thumbnails.GET(
          new Request(
            `http://localhost/api/files/${file.id}/thumbnail${password ? `?password=${password}` : ''}`
          ),
          { params: Promise.resolve({ id: file.id }) }
        )
      const ownerResponse = await requestThumbnail()
      expect(ownerResponse.status).toBe(200)
      expect(ownerResponse.headers.get('Content-Type')).toBe('image/png')
      const expectedCache = variant.deniedStatus
        ? 'private, no-store'
        : 'public, max-age=31536000, immutable'
      expect(ownerResponse.headers.get('Cache-Control')).toBe(expectedCache)
      expect(Buffer.from(await ownerResponse.arrayBuffer())).toEqual(image)

      authentication.user = null
      const anonymousResponse = await requestThumbnail()
      expect(anonymousResponse.status).toBe(variant.deniedStatus ?? 200)
      expect(anonymousResponse.headers.get('Cache-Control')).toBe(expectedCache)
      expect(Buffer.from(await anonymousResponse.arrayBuffer())).toEqual(
        variant.deniedStatus ? Buffer.alloc(0) : image
      )
      if (variant.password) {
        const passwordResponse = await requestThumbnail(variant.password)
        expect(passwordResponse.status).toBe(200)
        expect(passwordResponse.headers.get('Cache-Control')).toBe(
          'private, no-store'
        )
        expect(Buffer.from(await passwordResponse.arrayBuffer())).toEqual(image)
      }
    }
  })

  it('rejects cross-origin and non-JSON profile mutations without changing saved profiles', async () => {
    const crossOrigin = new Request('http://localhost/api/upload-profiles', {
      method: 'POST',
      headers: {
        Origin: 'https://untrusted.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'Unwanted', options: {} }),
    })
    expect((await profiles.POST(crossOrigin)).status).toBe(403)
    const wrongType = new Request('http://localhost/api/upload-profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ name: 'Unwanted', options: {} }),
    })
    expect((await profiles.POST(wrongType)).status).toBe(415)
    expect(await prisma.uploadProfile.count()).toBe(0)
  })

  it('applies expiry actions once and honors a cancellation racing a queued worker', async () => {
    const expiry = await import('@/lib/files/expiry')
    const makeDue = async (
      file: Awaited<ReturnType<typeof uploads.finalizeUpload>>
    ) => {
      const event = await prisma.event.findFirstOrThrow({
        where: { payload: { path: ['fileId'], equals: file.id } },
      })
      const due = new Date(Date.now() - 1000)
      await prisma.event.update({
        where: { id: event.id },
        data: { scheduledAt: due },
      })
      await prisma.file.update({
        where: { id: file.id },
        data: {
          uploadOptions: {
            ...(file.uploadOptions as Record<string, string>),
            expiresAt: due.toISOString(),
          },
        },
      })
      return event.id
    }
    const privateFile = await uploads.finalizeUpload(
      await prepared('Make me private', {
        expiration: 'DAY',
        expiryAction: 'SET_PRIVATE',
      })
    )
    const privateEvent = await makeDue(privateFile)
    await expiry.processDueExpirations()
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: privateFile.id } }))
        .visibility
    ).toBe('PRIVATE')
    await prisma.file.update({
      where: { id: privateFile.id },
      data: { visibility: 'PUBLIC' },
    })
    // A delayed duplicate must not undo the owner's later explicit change,
    // even from an older version that reset the finished job to PROCESSING.
    await expiry.applyFileExpiration(
      await prisma.event.update({
        where: { id: privateEvent },
        data: { status: 'PROCESSING' },
      })
    )
    expect(
      (await prisma.file.findUniqueOrThrow({ where: { id: privateFile.id } }))
        .visibility
    ).toBe('PUBLIC')
    const deleteFile = await uploads.finalizeUpload(
      await prepared('Delete me', { expiration: 'DAY', expiryAction: 'DELETE' })
    )
    const deleteEvent = await makeDue(deleteFile)
    await expiry.processDueExpirations()
    await expiry.applyFileExpiration(
      await prisma.event.findUniqueOrThrow({ where: { id: deleteEvent } })
    )
    expect(
      await prisma.file.findUnique({ where: { id: deleteFile.id } })
    ).toBeNull()
    expect((await principal()).storageUsed).toBeCloseTo(privateFile.size, 12)
    const retained = await uploads.finalizeUpload(
      await prepared('Keep me', { expiration: 'DAY', expiryAction: 'DELETE' })
    )
    const pending = await prisma.event.findFirstOrThrow({
      where: { payload: { path: ['fileId'], equals: retained.id } },
    })
    const stale = await prisma.event.update({
      where: { id: pending.id },
      data: { status: 'PROCESSING' },
    })
    expect(await expiry.cancelFileExpiration('owner-one', retained.id)).toBe(
      true
    )
    await expiry.applyFileExpiration(stale)
    expect(
      await prisma.file.findUnique({ where: { id: retained.id } })
    ).not.toBeNull()
    expect(
      (await expiry.getFilesExpirationInfo([retained.id])).has(retained.id)
    ).toBe(false)
  })

  it('publishes same-name and non-ASCII uploads under clean, distinct URL names', async () => {
    const urlId = `customization-names-${randomUUID()}`
    routeRoots.add(`uploads/${urlId}`)
    await prisma.user.update({ where: { id: 'owner-one' }, data: { urlId } })
    // An object stored before per-upload directories (#199) at the plain path.
    // Earlier builds found it and named the next upload `My Report-1.PDF`.
    await prisma.file.create({
      data: {
        name: 'My Report.PDF',
        urlPath: `/${urlId}/my-report.pdf`,
        path: `uploads/${urlId}/my-report.pdf`,
        mimeType: 'application/pdf',
        size: 0,
        userId: 'owner-one',
      },
    })
    const fileRoutes = await import('@/app/api/files/route')
    async function upload(name: string, type: string, text: string) {
      const form = new FormData()
      form.append('file', new Blob([text], { type }), name)
      const response = await fileRoutes.POST(
        new Request('http://localhost/api/files', {
          method: 'POST',
          body: form,
        })
      )
      expect(response.status).toBe(200)
      return (await response.json()).data as { url: string; name: string }
    }
    const pdf = '%PDF-1.4\n%%EOF\n'
    await upload('My Report.PDF', 'application/pdf', pdf)
    await upload('My Report.PDF', 'application/pdf', pdf)
    await upload('notes.h#ml', 'text/plain', 'not an extension')
    await upload('日本語.txt', 'text/plain', 'first')
    await upload('日本語.txt', 'text/plain', 'second')
    // Earlier builds left this request without a response.
    await upload('日本語', 'text/plain', 'no ASCII letters or extension')

    const urls = (
      await prisma.file.findMany({
        where: { userId: 'owner-one' },
        orderBy: { uploadedAt: 'asc' },
      })
    ).map((file) => file.urlPath.slice(urlId.length + 2))
    expect(urls).toHaveLength(7)
    expect(new Set(urls).size).toBe(7)
    expect(urls[0]).toBe('my-report.pdf')
    const id = '[0-9a-f]{8}-[0-9a-f]{3}'
    expect(urls[1]).toMatch(new RegExp(`^my-report-${id}\\.pdf$`))
    expect(urls[2]).toMatch(new RegExp(`^my-report-${id}\\.pdf$`))
    expect(urls[3]).toBe('notes-h-ml')
    expect(urls[4]).toMatch(/^[A-Za-z0-9_-]{6}\.txt$/)
    expect(urls[5]).toMatch(
      /^[A-Za-z0-9_-]{6}(-[0-9a-f]{8}-[0-9a-f]{3})?\.txt$/
    )
    expect(urls[6]).toMatch(/^[A-Za-z0-9_-]{6}$/)
  })

  it('rejects traversal and malformed IDs for metadata reads and writes without changing a valid session', async () => {
    await routeFixture()
    const { data, metadata } = await startChunk('Retain this upload session')
    const chunks = await import('@/lib/uploads/chunks')
    for (const id of [
      '../escape',
      'a/../../escape',
      'a\\..\\escape',
      '/tmp/escape',
      'a%2fescape',
      'a\u0000b',
      '',
      'a'.repeat(101),
    ]) {
      await expect(chunks.getUploadMetadata(id)).rejects.toMatchObject({
        status: 400,
      })
      await expect(
        chunks.saveUploadMetadata(id, metadata)
      ).rejects.toMatchObject({ status: 400 })
    }
    expect(await chunks.getUploadMetadata(data.uploadId)).toEqual(metadata)
  })
})
