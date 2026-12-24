import { DELETE as deleteTag } from '@/app/api/tags/[id]/route'
import { GET as exportRecipe } from '@/app/api/upload-profiles/[id]/export/route'
import {
  DELETE as deleteProfile,
  PUT as updateProfileRoute,
} from '@/app/api/upload-profiles/[id]/route'
import { PUT as chooseDefault } from '@/app/api/upload-profiles/default/route'
import { GET, POST } from '@/app/api/upload-profiles/route'
import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RECIPE_MAX_BYTES } from '@/lib/uploads/defaults'
import { uploadRecipeSchema } from '@/lib/uploads/schema'

const database = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  vaultTag: { count: vi.fn(), deleteMany: vi.fn() },
  vaultFolder: { findFirst: vi.fn() },
  uploadProfile: {
    create: vi.fn(),
    deleteMany: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  apiToken: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  user: {
    findUnique: vi.fn(),
    findUniqueOrThrow: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: database }))
const owner = vi.hoisted(() => ({
  id: 'alice',
  permissions: ['uploadProfiles.manage', 'tags.manage'],
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: async () => ({ user: owner }),
}))
vi.mock('@/lib/auth/api-auth', () => ({
  getAuthenticatedUser: async () => owner,
}))
vi.mock('@/lib/config', () => {
  const config = async () => ({
    settings: {
      customization: { published: { sharing: { defaultStyle: 'framed' } } },
    },
  })
  return { getConfig: config, readConfig: config }
})

const updatedAt = new Date('2026-09-18T00:00:00.000Z')
const saved = {
  id: 'screenshots',
  userId: 'alice',
  name: 'Screenshots',
  options: { visibility: 'PRIVATE', expiration: 'DAY', copyFormat: 'raw' },
  updatedAt,
}

function request(path: string, method = 'GET', body?: string) {
  return new Request(`https://flare.test${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://flare.test',
    },
    body,
  })
}
const params = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  // The browser is on Flare's public address.

  vi.stubEnv('NEXTAUTH_URL', 'https://flare.test')
  vi.resetAllMocks()
  database.$transaction.mockImplementation((callback) => callback(database))
  database.uploadProfile.create.mockImplementation(async ({ data }) => ({
    ...data,
    id: 'created',
    updatedAt,
  }))
  database.apiToken.findMany.mockResolvedValue([])
  database.user.findUniqueOrThrow.mockResolvedValue({
    defaultUploadProfileId: null,
  })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('upload profile requests', () => {
  it('takes the profile lock before checking a new profile’s tags', async () => {
    database.vaultTag.count.mockResolvedValue(1)
    const response = await POST(
      request(
        '/api/upload-profiles',
        'POST',
        JSON.stringify({ name: 'Work', options: { tagIds: ['work'] } })
      )
    )
    expect(response.status).toBe(201)
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      database.vaultTag.count.mock.invocationCallOrder[0]
    )
  })

  it('reads create and import bodies up to the recipe limit and refuses larger ones', async () => {
    const recipe = JSON.stringify({
      format: 'flare-upload-profile',
      version: 1,
      profile: { name: 'Padded', options: {} },
    })
    const padded = (bytes: number) =>
      recipe + ' '.repeat(bytes - Buffer.byteLength(recipe))

    const atLimit = await POST(
      request('/api/upload-profiles', 'POST', padded(RECIPE_MAX_BYTES))
    )
    expect(atLimit.status).toBe(201)
    expect((await atLimit.json()).data.name).toBe('Padded')

    database.uploadProfile.create.mockClear()
    const tooLarge = await POST(
      request('/api/upload-profiles', 'POST', padded(RECIPE_MAX_BYTES + 1))
    )
    expect(tooLarge.status).toBe(413)
    expect(await tooLarge.json()).toEqual({
      error: 'Request body is too large.',
    })
    expect(database.uploadProfile.create).not.toHaveBeenCalled()
  })

  it('exports the recipe the importer reads back, without retired options', async () => {
    database.uploadProfile.findFirst.mockResolvedValue(saved)
    const response = await exportRecipe(
      request('/api/upload-profiles/screenshots/export'),
      params('screenshots')
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="flare-upload-profile.json"'
    )
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const text = await response.text()
    const recipe = {
      format: 'flare-upload-profile',
      version: 1,
      profile: {
        name: 'Screenshots',
        options: { visibility: 'PRIVATE', expiration: 'DAY' },
      },
    }
    expect(text).toBe(JSON.stringify(recipe, null, 2))
    expect(uploadRecipeSchema.parse(JSON.parse(text))).toEqual(recipe)
    expect(database.uploadProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'screenshots', userId: 'alice' },
    })
  })

  it('keeps each route’s answer for a profile that is not the account’s', async () => {
    database.uploadProfile.findFirst.mockResolvedValue(null)
    const exported = await exportRecipe(
      request('/api/upload-profiles/foreign/export'),
      params('foreign')
    )
    expect(exported.status).toBe(404)
    expect(await exported.json()).toEqual({ error: 'Profile not found.' })

    const chosen = await chooseDefault(
      request(
        '/api/upload-profiles/default',
        'PUT',
        JSON.stringify({ profileId: 'foreign' })
      )
    )
    expect(chosen.status).toBe(404)
    expect(await chosen.json()).toEqual({ error: 'Profile not found.' })
    expect(database.user.update).not.toHaveBeenCalled()
  })

  it('lists with each profile the live tokens bound to it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(updatedAt)
    database.uploadProfile.findMany.mockResolvedValue([
      saved,
      { ...saved, id: 'unused', name: 'Unused', options: {} },
    ])
    database.user.findUnique.mockResolvedValue({
      defaultUploadProfileId: null,
      randomizeFileUrls: false,
      defaultFileExpiration: 'DISABLED',
      defaultFileExpirationAction: 'DELETE',
    })
    database.apiToken.findMany.mockResolvedValue([
      { id: 't-1', name: 'Laptop', profileId: 'screenshots' },
      { id: 't-2', name: 'ShareX', profileId: 'screenshots' },
      // A token that names a profile deleted long ago belongs to none.
      { id: 't-3', name: 'Stale', profileId: 'gone' },
    ])
    const response = await GET(request('/api/upload-profiles'))
    expect(response.status).toBe(200)
    const { data } = await response.json()
    expect(
      data.profiles.map(({ id, usedBy }: { id: string; usedBy: unknown }) => [
        id,
        usedBy,
      ])
    ).toEqual([
      [
        'screenshots',
        [
          { id: 't-1', name: 'Laptop' },
          { id: 't-2', name: 'ShareX' },
        ],
      ],
      ['unused', []],
    ])
    // Only the account's tokens that still work: not revoked, not expired.
    expect(database.apiToken.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'alice',
        profileId: { not: null },
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: updatedAt } }],
      },
      select: { id: true, name: true, profileId: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    })
  })

  it('creates a profile and makes it the default in one transaction', async () => {
    database.uploadProfile.findFirst.mockResolvedValue({ id: 'created' })
    database.user.findUniqueOrThrow.mockResolvedValue({
      defaultUploadProfileId: 'created',
    })
    const response = await POST(
      request(
        '/api/upload-profiles',
        'POST',
        JSON.stringify({
          name: 'Private',
          options: { visibility: 'PRIVATE' },
          makeDefault: true,
        })
      )
    )
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({
      data: {
        id: 'created',
        name: 'Private',
        options: { visibility: 'PRIVATE' },
        updatedAt: updatedAt.toISOString(),
      },
    })
    expect(database.$transaction).toHaveBeenCalledTimes(1)
    // The flag is the request's, never the profile's.
    expect(database.uploadProfile.create).toHaveBeenCalledWith({
      data: {
        userId: 'alice',
        name: 'Private',
        options: { visibility: 'PRIVATE' },
      },
    })
    expect(database.user.update).toHaveBeenCalledWith({
      where: { id: 'alice' },
      data: { defaultUploadProfileId: 'created' },
    })
    expect(
      database.uploadProfile.create.mock.invocationCallOrder[0]
    ).toBeLessThan(database.user.update.mock.invocationCallOrder[0])
  })

  it('leaves the default alone when a new profile does not ask for it', async () => {
    for (const makeDefault of [false, undefined]) {
      const response = await POST(
        request(
          '/api/upload-profiles',
          'POST',
          JSON.stringify({ name: 'Plain', options: {}, makeDefault })
        )
      )
      expect(response.status).toBe(201)
    }
    expect(database.user.update).not.toHaveBeenCalled()
    expect(database.user.updateMany).not.toHaveBeenCalled()
  })

  it('leaves the default as it was when the profile cannot be created', async () => {
    database.uploadProfile.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      })
    )
    const response = await POST(
      request(
        '/api/upload-profiles',
        'POST',
        JSON.stringify({ name: 'Taken', options: {}, makeDefault: true })
      )
    )
    expect(response.status).toBe(409)
    expect(database.user.update).not.toHaveBeenCalled()
  })

  it('refuses a default flag that is not a boolean, or one on an imported recipe', async () => {
    for (const body of [
      { name: 'Work', options: {}, makeDefault: 'yes' },
      {
        format: 'flare-upload-profile',
        version: 1,
        profile: { name: 'Imported', options: {} },
        makeDefault: true,
      },
    ]) {
      const response = await POST(
        request('/api/upload-profiles', 'POST', JSON.stringify(body))
      )
      expect(response.status).toBe(400)
    }
    expect(database.uploadProfile.create).not.toHaveBeenCalled()
  })

  it('saves a folder of the account’s with a profile and refuses any other', async () => {
    database.vaultFolder.findFirst.mockResolvedValue({ id: 'marketing' })
    const own = await POST(
      request(
        '/api/upload-profiles',
        'POST',
        JSON.stringify({ name: 'Filed', options: { folderId: 'marketing' } })
      )
    )
    expect(own.status).toBe(201)
    expect((await own.json()).data.options).toEqual({ folderId: 'marketing' })
    expect(database.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'marketing', userId: 'alice' },
      select: { id: true },
    })
    // The account's row is locked first, as deleting a folder locks it.
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      database.vaultFolder.findFirst.mock.invocationCallOrder[0]
    )

    database.uploadProfile.create.mockClear()
    database.vaultFolder.findFirst.mockResolvedValue(null)
    const foreign = await POST(
      request(
        '/api/upload-profiles',
        'POST',
        JSON.stringify({ name: 'Theirs', options: { folderId: 'foreign' } })
      )
    )
    expect(foreign.status).toBe(404)
    expect(await foreign.json()).toEqual({ error: 'Folder not found.' })
    expect(database.uploadProfile.create).not.toHaveBeenCalled()
  })

  it('names a vanished account instead of answering a bare 401', async () => {
    database.uploadProfile.findMany.mockResolvedValue([])
    database.user.findUnique.mockResolvedValue(null)
    const response = await GET(request('/api/upload-profiles'))
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({
      error: 'Account no longer exists.',
    })
  })
})

describe('tag deletion and saved profiles', () => {
  it('locks the profiles before deleting the tag, then takes it out of the profiles that select it', async () => {
    database.vaultTag.deleteMany.mockResolvedValue({ count: 1 })
    database.uploadProfile.findMany.mockResolvedValue([
      {
        id: 'work',
        options: { tagIds: ['receipts', 'work'], copyFormat: 'raw' },
      },
      { id: 'plain', options: { visibility: 'PUBLIC' } },
      { id: 'other-tags', options: { tagIds: ['work'] } },
    ])
    const response = await deleteTag(
      request('/api/tags/receipts', 'DELETE'),
      params('receipts')
    )
    expect(response.status).toBe(200)
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      database.vaultTag.deleteMany.mock.invocationCallOrder[0]
    )
    expect(database.uploadProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'alice' } })
    )
    expect(database.uploadProfile.update).toHaveBeenCalledTimes(1)
    expect(database.uploadProfile.update).toHaveBeenCalledWith({
      where: { id: 'work' },
      data: { options: { tagIds: ['work'], copyFormat: 'raw' } },
    })
  })

  it('takes the tag out of the tokens that select it, and leaves the others as saved', async () => {
    database.vaultTag.deleteMany.mockResolvedValue({ count: 1 })
    database.uploadProfile.findMany.mockResolvedValue([])
    database.apiToken.findMany.mockResolvedValue([
      {
        id: 'tagged',
        uploadOptions: { visibility: 'PRIVATE', tagIds: ['receipts', 'work'] },
      },
      { id: 'only-tag', uploadOptions: { tagIds: ['receipts'] } },
      { id: 'other-tags', uploadOptions: { tagIds: ['work'] } },
      { id: 'plain', uploadOptions: null },
      { id: 'nothing-chosen', uploadOptions: {} },
    ])
    const response = await deleteTag(
      request('/api/tags/receipts', 'DELETE'),
      params('receipts')
    )
    expect(response.status).toBe(200)
    // Every token of the account, revoked or not: one may be restored by a
    // later version, and must not come back naming a tag that is gone.
    expect(database.apiToken.findMany).toHaveBeenCalledWith({
      where: { userId: 'alice' },
      select: { id: true, uploadOptions: true },
    })
    expect(database.apiToken.update.mock.calls.map(([call]) => call)).toEqual([
      {
        where: { id: 'tagged' },
        data: { uploadOptions: { visibility: 'PRIVATE', tagIds: ['work'] } },
      },
      // Left with settings that choose nothing, which still fix its uploads.
      { where: { id: 'only-tag' }, data: { uploadOptions: { tagIds: [] } } },
    ])
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      database.apiToken.findMany.mock.invocationCallOrder[0]
    )
  })

  it('leaves profiles alone when the tag is not the account’s', async () => {
    database.vaultTag.deleteMany.mockResolvedValue({ count: 0 })
    const response = await deleteTag(
      request('/api/tags/foreign', 'DELETE'),
      params('foreign')
    )
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Tag not found.',
    })
    expect(database.uploadProfile.findMany).not.toHaveBeenCalled()
    expect(database.uploadProfile.update).not.toHaveBeenCalled()
    expect(database.apiToken.findMany).not.toHaveBeenCalled()
    expect(database.apiToken.update).not.toHaveBeenCalled()
  })
})

describe('deleting a profile that tokens are bound to', () => {
  const remove = () =>
    deleteProfile(
      request('/api/upload-profiles/screenshots', 'DELETE'),
      params('screenshots')
    )
  /** The profile being deleted, and the account's default profile if any. */
  const stored = (
    options: Record<string, unknown>,
    fallback?: Record<string, unknown>
  ) =>
    database.uploadProfile.findFirst.mockImplementation(async ({ where }) =>
      where.id === 'screenshots'
        ? { id: 'screenshots', options }
        : fallback && { options: fallback }
    )
  const bound = (...tokens: { id: string; uploadOptions: unknown }[]) =>
    database.apiToken.findMany.mockResolvedValue(tokens)
  const kept = (): Record<
    string,
    { profileId: unknown; uploadOptions: unknown }
  > =>
    Object.fromEntries(
      database.apiToken.update.mock.calls.map(([{ where, data }]) => [
        where.id,
        data,
      ])
    )

  beforeEach(() => {
    database.uploadProfile.deleteMany.mockResolvedValue({ count: 1 })
    database.user.findUnique.mockResolvedValue({
      defaultUploadProfileId: null,
      randomizeFileUrls: false,
      defaultFileExpiration: 'DISABLED',
      defaultFileExpirationAction: 'DELETE',
    })
  })

  it('never leaves a token choosing more, or publishing more, than it did', async () => {
    stored({ visibility: 'PUBLIC', expiration: 'DISABLED' })
    bound(
      // Its own settings were stricter than the profile's: they stay on top.
      { id: 'strict', uploadOptions: { visibility: 'PRIVATE' } },
      // Without any, it was held to the profile's and still is.
      { id: 'plain', uploadOptions: null }
    )
    await remove()
    expect(kept()).toEqual({
      strict: {
        profileId: null,
        uploadOptions: { visibility: 'PRIVATE', expiration: 'DISABLED' },
      },
      plain: {
        profileId: null,
        uploadOptions: { visibility: 'PUBLIC', expiration: 'DISABLED' },
      },
    })
    // Never back to a token whose requests choose their own options.
    for (const { uploadOptions } of Object.values(kept()))
      expect(uploadOptions).not.toBe(Prisma.DbNull)
    expect(database.apiToken.updateMany).not.toHaveBeenCalled()
  })

  it('hands them its settings in the transaction that deletes it, under each token’s own', async () => {
    stored(saved.options)
    bound(
      { id: 'plain', uploadOptions: null },
      { id: 'nothing-chosen', uploadOptions: {} },
      {
        id: 'own',
        uploadOptions: { expiration: 'WEEK', tagIds: ['work'], folderId: null },
      }
    )
    const response = await remove()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { deleted: true } })
    expect(database.$transaction).toHaveBeenCalledTimes(1)
    expect(database.uploadProfile.deleteMany).toHaveBeenCalledWith({
      where: { id: 'screenshots', userId: 'alice' },
    })
    // Every token bound to it, revoked and expired ones too: an expired one
    // can be given a later date, and must come back held to the same settings.
    expect(database.apiToken.findMany).toHaveBeenCalledWith({
      where: { userId: 'alice', profileId: 'screenshots' },
      select: { id: true, uploadOptions: true },
    })
    // The profile's settings as saved, without the retired copy format.
    const profile = { visibility: 'PRIVATE', expiration: 'DAY' }
    expect(kept()).toEqual({
      plain: { profileId: null, uploadOptions: profile },
      'nothing-chosen': { profileId: null, uploadOptions: profile },
      own: {
        profileId: null,
        uploadOptions: {
          visibility: 'PRIVATE',
          expiration: 'WEEK',
          tagIds: ['work'],
          folderId: null,
        },
      },
    })
    // Under the account's row lock, which binding a token takes too.
    expect(database.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      database.uploadProfile.findFirst.mock.invocationCallOrder[0]
    )
    expect(
      database.uploadProfile.deleteMany.mock.invocationCallOrder[0]
    ).toBeLessThan(database.apiToken.update.mock.invocationCallOrder[0])
  })

  it('keeps the account’s own setting where the profile left one out and the default profile saves it', async () => {
    database.user.findUnique.mockResolvedValue({
      defaultUploadProfileId: 'default',
      randomizeFileUrls: true,
      defaultFileExpiration: 'DISABLED',
      defaultFileExpirationAction: 'SET_PRIVATE',
    })
    // Bound, a token never followed the default profile. Unbound it would:
    // its uploads would start expiring, be filed and tagged as the default's.
    stored(
      { tagIds: ['blog'] },
      {
        visibility: 'PRIVATE',
        expiration: 'WEEK',
        expiryAction: 'DELETE',
        shareStyle: 'minimal',
        tagIds: ['inbox'],
        folderId: 'inbox',
      }
    )
    bound(
      { id: 'plain', uploadOptions: null },
      { id: 'own', uploadOptions: { expiration: 'HOUR' } }
    )
    await remove()
    const account = {
      visibility: 'PUBLIC',
      expiryAction: 'SET_PRIVATE',
      shareStyle: 'framed',
      folderId: null,
    }
    expect(kept()).toEqual({
      plain: {
        profileId: null,
        uploadOptions: { ...account, expiration: 'DISABLED', tagIds: ['blog'] },
      },
      own: {
        profileId: null,
        uploadOptions: { ...account, expiration: 'HOUR', tagIds: ['blog'] },
      },
    })
    // The default is read once the deleted profile is no longer it.
    expect(database.user.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      database.user.findUnique.mock.invocationCallOrder[0]
    )
  })

  it('adds nothing where the default profile saves only what the token already has', async () => {
    database.user.findUnique.mockResolvedValue({
      defaultUploadProfileId: 'default',
      randomizeFileUrls: false,
      defaultFileExpiration: 'DISABLED',
      defaultFileExpirationAction: 'DELETE',
    })
    stored({ visibility: 'PRIVATE' }, { visibility: 'PUBLIC' })
    bound({ id: 'plain', uploadOptions: null })
    await remove()
    expect(kept()).toEqual({
      plain: { profileId: null, uploadOptions: { visibility: 'PRIVATE' } },
    })
  })

  it('reads nothing more when no token is bound', async () => {
    stored(saved.options)
    expect((await remove()).status).toBe(200)
    expect(database.user.findUnique).not.toHaveBeenCalled()
    expect(database.apiToken.update).not.toHaveBeenCalled()
  })

  it('touches no token for a profile that is not the account’s', async () => {
    database.uploadProfile.findFirst.mockResolvedValue(null)
    database.uploadProfile.deleteMany.mockResolvedValue({ count: 0 })
    const response = await deleteProfile(
      request('/api/upload-profiles/foreign', 'DELETE'),
      params('foreign')
    )
    expect(response.status).toBe(200)
    expect(database.apiToken.findMany).not.toHaveBeenCalled()
    expect(database.apiToken.update).not.toHaveBeenCalled()
  })

  it('saves profile settings and sets or clears the default in one transaction', async () => {
    const nextUpdatedAt = new Date('2026-09-19T00:00:00.000Z')
    database.uploadProfile.findFirst.mockResolvedValue({
      ...saved,
      updatedAt,
    })
    database.uploadProfile.updateMany.mockResolvedValue({ count: 1 })
    database.uploadProfile.findUniqueOrThrow.mockResolvedValue({
      ...saved,
      options: { visibility: 'PUBLIC' },
      updatedAt: nextUpdatedAt,
    })
    database.user.findUniqueOrThrow.mockResolvedValue({
      defaultUploadProfileId: saved.id,
    })

    const makeDefaultResponse = await updateProfileRoute(
      request(
        `/api/upload-profiles/${saved.id}`,
        'PUT',
        JSON.stringify({
          name: saved.name,
          options: { visibility: 'PUBLIC' },
          revision: updatedAt.toISOString(),
          makeDefault: true,
        })
      ),
      params(saved.id)
    )
    expect(makeDefaultResponse.status).toBe(200)
    expect(database.$transaction).toHaveBeenCalledTimes(1)
    expect(database.user.update).toHaveBeenCalledWith({
      where: { id: 'alice' },
      data: { defaultUploadProfileId: saved.id },
    })

    database.$transaction.mockClear()
    database.user.update.mockClear()
    database.uploadProfile.findFirst.mockResolvedValue({
      ...saved,
      updatedAt: nextUpdatedAt,
    })
    database.uploadProfile.findUniqueOrThrow.mockResolvedValue({
      ...saved,
      updatedAt,
    })
    database.user.findUniqueOrThrow.mockResolvedValue({
      defaultUploadProfileId: null,
    })

    const clearDefaultResponse = await updateProfileRoute(
      request(
        `/api/upload-profiles/${saved.id}`,
        'PUT',
        JSON.stringify({
          name: saved.name,
          options: { visibility: 'PRIVATE', expiration: 'DAY' },
          revision: nextUpdatedAt.toISOString(),
          makeDefault: false,
        })
      ),
      params(saved.id)
    )
    expect(clearDefaultResponse.status).toBe(200)
    expect(database.$transaction).toHaveBeenCalledTimes(1)
    expect(database.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'alice', defaultUploadProfileId: saved.id },
      data: { defaultUploadProfileId: null },
    })

    database.user.update.mockClear()
    database.uploadProfile.updateMany.mockClear()
    database.uploadProfile.findFirst.mockResolvedValue({
      ...saved,
      updatedAt: nextUpdatedAt,
    })
    const stale = await updateProfileRoute(
      request(
        `/api/upload-profiles/${saved.id}`,
        'PUT',
        JSON.stringify({
          name: saved.name,
          options: { visibility: 'PUBLIC' },
          revision: updatedAt.toISOString(),
          makeDefault: true,
        })
      ),
      params(saved.id)
    )
    expect(stale.status).toBe(409)
    expect(database.uploadProfile.updateMany).not.toHaveBeenCalled()
    expect(database.user.update).not.toHaveBeenCalled()
  })
})
