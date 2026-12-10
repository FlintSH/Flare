import { UpdateProfileSchema } from '@/types/dto/profile'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { errorResponse } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'
import { effectiveUploadRevision } from '@/lib/uploads/effective-settings'
import { uploadRoutes } from '@/lib/uploads/http'
import { uploadLinks } from '@/lib/uploads/links'
import {
  applyUploadOverrides,
  parseUploadFields,
  requestUploadOptions,
  resolveUploadOptions,
  tokenFixesUploads,
  tokenUploadOptions,
} from '@/lib/uploads/options'
import { ProfileNotFoundError } from '@/lib/uploads/profiles'
import {
  type UploadRequestOptions,
  expirationDate,
  mergeUploadOptions,
  uploadProfileInputSchema,
  uploadProfileOptionsSchema,
  uploadRecipeSchema,
  uploadRequestOptionsSchema,
} from '@/lib/uploads/schema'

const database = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  uploadProfile: { findFirst: vi.fn() },
  vaultFolder: { findFirst: vi.fn() },
}))
const validateOwnedTagIds = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tags/service', () => ({
  validateOwnedTagIds,
  TagError: class extends Error {},
}))
vi.mock('@/lib/database/prisma', () => ({ prisma: database }))
vi.mock('@/lib/config', () => ({
  getConfig: async () => ({
    settings: {
      customization: { published: { sharing: { defaultStyle: 'delivery' } } },
    },
  }),
}))

const user: AuthenticatedUser = {
  id: 'alice',
  storageUsed: 0,
  urlId: 'alice',
  vanityId: null,
  roles: [],
  permissions: [...DEFAULT_PERMISSIONS],
  randomizeFileUrls: false,
  credential: 'session',
}
const now = new Date('2026-09-13T12:00:00.000Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  vi.clearAllMocks()
  validateOwnedTagIds.mockImplementation(
    async (_userId: string, ids: string[]) => [...new Set(ids)]
  )
  database.user.findUnique.mockResolvedValue({
    randomizeFileUrls: true,
    defaultFileExpiration: 'WEEK',
    defaultFileExpirationAction: 'SET_PRIVATE',
    defaultUploadProfileId: 'profile-one',
  })
  database.uploadProfile.findFirst.mockResolvedValue({
    id: 'profile-one',
    options: { visibility: 'PRIVATE', expiration: 'DAY' },
    updatedAt: now,
  })
  database.vaultFolder.findFirst.mockResolvedValue({ id: 'marketing' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('portable profile and upload policy contracts', () => {
  it('validates upload folders against the owner, and lets a profile name one', async () => {
    expect((await resolveUploadOptions(user)).folderId).toBeNull()
    expect(database.vaultFolder.findFirst).not.toHaveBeenCalled()
    const resolved = await resolveUploadOptions(user, { folderId: 'marketing' })
    expect(resolved.folderId).toBe('marketing')
    expect(database.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'marketing', userId: user.id },
      select: { id: true },
    })
    database.vaultFolder.findFirst.mockResolvedValue(null)
    await expect(
      resolveUploadOptions(user, { folderId: 'someone-elses-folder' })
    ).rejects.toMatchObject({ status: 404 })
    expect(
      uploadProfileInputSchema.parse({
        name: 'Marketing',
        options: { folderId: 'marketing' },
      }).options
    ).toEqual({ folderId: 'marketing' })
    // A folder is an ID or none, never anything else.
    for (const folderId of ['', 'x'.repeat(129), 7, ['marketing']])
      expect(() =>
        uploadProfileInputSchema.parse({ name: 'M', options: { folderId } })
      ).toThrow()
    expect(
      uploadProfileInputSchema.parse({ name: 'M', options: { folderId: null } })
        .options
    ).toEqual({ folderId: null })
  })

  it('reads saved profile options without the fields this version dropped', () => {
    expect(
      uploadProfileOptionsSchema.parse({
        visibility: 'PRIVATE',
        copyFormat: 'markdown',
        folderId: 'marketing',
      })
    ).toEqual({ visibility: 'PRIVATE', folderId: 'marketing' })
    expect(() =>
      uploadProfileOptionsSchema.parse({ visibility: 'HIDDEN' })
    ).toThrow()
    expect(
      uploadProfileInputSchema.parse({
        name: 'Older recipe',
        options: { visibility: 'PRIVATE', copyFormat: 'markdown' },
      }).options
    ).toEqual({ visibility: 'PRIVATE' })
  })

  it('answers saved profile options it cannot read with a logged 500', async () => {
    const logged = vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { visibility: 'HIDDEN', copyFormat: 'markdown' },
      updatedAt: now,
    })
    const failure = await resolveUploadOptions(user).catch((error) => error)
    const response = errorResponse(failure, uploadRoutes, 'POST /api/files')
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'Upload could not be completed.',
    })
    expect(logged).toHaveBeenCalledWith('POST /api/files failed', failure)

    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { visibility: 'PRIVATE', copyFormat: 'markdown' },
      updatedAt: now,
    })
    expect((await resolveUploadOptions(user)).visibility).toBe('PRIVATE')
  })

  it('answers request options it cannot read with a 400 the upload way', async () => {
    const failure = await resolveUploadOptions(user, {
      visibility: 'HIDDEN',
    } as never).catch((error) => error)
    const response = errorResponse(failure, uploadRoutes)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Invalid upload options.' })
  })

  it('pins destinations throughout chunk completion, including explicit unfiled uploads', async () => {
    const resolved = await resolveUploadOptions(user, { folderId: 'marketing' })
    expect(applyUploadOverrides(user, resolved, {}).folderId).toBe('marketing')
    expect(
      applyUploadOverrides(user, resolved, { folderId: 'marketing' }).folderId
    ).toBe('marketing')
    // No folder needs no check, so the form may still ask for it.
    expect(
      applyUploadOverrides(user, resolved, { folderId: null }).folderId
    ).toBeNull()
    expect(() =>
      applyUploadOverrides(user, resolved, { folderId: 'other' })
    ).toThrow('folder cannot change')
    const legacySnapshot = { ...resolved }
    delete legacySnapshot.folderId
    expect(applyUploadOverrides(user, legacySnapshot, {}).folderId).toBeNull()
    expect(parseUploadFields({ folderId: '' })).toEqual({ folderId: null })
  })

  it('selects an upload folder before streaming and rejects conflicting destinations', () => {
    expect(
      requestUploadOptions(
        new Request('https://flare.test/api/files', {
          headers: { 'X-Upload-Folder': 'marketing' },
        })
      )
    ).toEqual({ folderId: 'marketing' })
    expect(
      requestUploadOptions(
        new Request('https://flare.test/api/files?folderId=marketing')
      )
    ).toEqual({ folderId: 'marketing' })
    expect(
      requestUploadOptions(
        new Request('https://flare.test/api/files?folderId=none')
      )
    ).toEqual({ folderId: null })
    expect(() =>
      requestUploadOptions(
        new Request('https://flare.test/api/files?folderId=marketing', {
          headers: { 'X-Upload-Folder': 'other' },
        })
      )
    ).toThrow('Conflicting upload folder')
  })

  it('keeps unconfigured uploads untagged, inherits profile tags, and allows explicit removal', () => {
    expect(mergeUploadOptions({}, {}, {}, now).tagIds).toEqual([])
    expect(
      mergeUploadOptions({}, { tagIds: ['work'] }, {}, now).tagIds
    ).toEqual(['work'])
    expect(
      mergeUploadOptions({}, { tagIds: ['work'] }, { tagIds: [] }, now).tagIds
    ).toEqual([])
  })

  it('validates both profile tags and explicit upload tags against the uploader', async () => {
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { tagIds: ['work'] },
      updatedAt: now,
    })
    expect((await resolveUploadOptions(user)).tagIds).toEqual(['work'])
    expect(validateOwnedTagIds).toHaveBeenLastCalledWith('alice', ['work'])
    expect(
      (await resolveUploadOptions(user, { tagIds: ['personal'] })).tagIds
    ).toEqual(['personal'])
    expect(validateOwnedTagIds).toHaveBeenLastCalledWith('alice', ['personal'])
    validateOwnedTagIds.mockRejectedValueOnce(
      new Error('Tag does not belong to this account.')
    )
    await expect(
      resolveUploadOptions(user, { tagIds: ['another-owner'] })
    ).rejects.toThrow('this account')
  })

  it('compares bound-profile tags by value and prevents removal at either upload stage', async () => {
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { tagIds: ['work', 'receipts'] },
      updatedAt: now,
    })
    const boundUser = {
      ...user,
      apiToken: {
        id: 'token',
        scopes: ['files:upload'],
        profileId: 'profile-one',
      },
    }
    const resolved = await resolveUploadOptions(boundUser, {
      tagIds: ['receipts', 'work'],
    })
    expect(
      applyUploadOverrides(boundUser, resolved, {
        tagIds: ['work', 'receipts'],
      }).tagIds
    ).toEqual(['work', 'receipts'])
    await expect(
      resolveUploadOptions(boundUser, { tagIds: [] })
    ).rejects.toMatchObject({ status: 403 })
    expect(() =>
      applyUploadOverrides(boundUser, resolved, { tagIds: [] })
    ).toThrow('cannot override')
  })

  it('parses multipart tags without treating omission as removal', () => {
    expect(parseUploadFields({ tagIds: '["work"]' })).toEqual({
      tagIds: ['work'],
    })
    expect(parseUploadFields({ tagIds: '[]' })).toEqual({ tagIds: [] })
    expect(parseUploadFields({})).not.toHaveProperty('tagIds')
    expect(() => parseUploadFields({ tagIds: 'work' })).toThrow('JSON array')
    expect(() => parseUploadFields({ tagIds: '"work"' })).toThrow()
    expect(() =>
      uploadRequestOptionsSchema.parse({ tagIds: new Array(21).fill('work') })
    ).toThrow()
  })

  it('combines account, profile and request values while preserving explicit false and disabled', () => {
    const result = mergeUploadOptions(
      {
        randomizeFileUrls: true,
        expiration: 'WEEK',
        expiryAction: 'SET_PRIVATE',
      },
      { visibility: 'PRIVATE', expiration: 'DAY' },
      { randomizeFileUrls: false, expiration: 'DISABLED' },
      now
    )
    expect(result).toMatchObject({
      visibility: 'PRIVATE',
      randomizeFileUrls: false,
      expiration: 'DISABLED',
      expiresAt: null,
      expiryAction: 'SET_PRIVATE',
    })
  })

  it('uses actual one-hour and one-day durations on the server', () => {
    expect(expirationDate('HOUR', now)).toBe('2026-09-13T13:00:00.000Z')
    expect(expirationDate('DAY', now)).toBe('2026-09-14T12:00:00.000Z')
    expect(expirationDate('WEEK', now)).toBe('2026-09-20T12:00:00.000Z')
    expect(expirationDate('MONTH', now)).toBe('2026-10-13T12:00:00.000Z')
    expect(
      UpdateProfileSchema.parse({ defaultFileExpiration: 'DISABLED' })
        .defaultFileExpiration
    ).toBe('DISABLED')
  })

  it('applies the saved default profile and instance share design to API uploads', async () => {
    const resolved = await resolveUploadOptions(user)
    expect(resolved).toMatchObject({
      profileId: 'profile-one',
      profileRevision: now.toISOString(),
      visibility: 'PRIVATE',
      shareStyle: 'delivery',
      expiration: 'DAY',
      expiryAction: 'SET_PRIVATE',
      expiresAt: '2026-09-14T12:00:00.000Z',
    })
    expect(database.uploadProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'profile-one', userId: 'alice' },
    })
  })

  it('distinguishes selecting account settings from inheriting the default profile', async () => {
    const resolved = await resolveUploadOptions(user, { profileId: null })
    expect(database.uploadProfile.findFirst).not.toHaveBeenCalled()
    expect(resolved).toMatchObject({
      profileId: null,
      visibility: 'PUBLIC',
      expiration: 'WEEK',
      shareStyle: 'delivery',
    })
  })

  it('does not fall back when an explicitly selected profile is missing or belongs to another account', async () => {
    database.uploadProfile.findFirst.mockResolvedValue(null)
    const missing = resolveUploadOptions(user, { profileId: 'another-owner' })
    // Archive requests recognise this error by its type.
    await expect(missing).rejects.toBeInstanceOf(ProfileNotFoundError)
    await expect(missing).rejects.toMatchObject({
      status: 404,
      message: 'Upload profile not found.',
    })
  })

  it('prevents bound credentials selecting a different profile, relaxing privacy, or bypassing expiration', async () => {
    const tokenUser = {
      ...user,
      apiToken: {
        id: 'token',
        scopes: ['files:upload'],
        profileId: 'profile-one',
      },
    }
    await expect(
      resolveUploadOptions(tokenUser, { profileId: null })
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveUploadOptions(tokenUser, { visibility: 'PUBLIC' })
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveUploadOptions(tokenUser, { expiration: 'DISABLED' })
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveUploadOptions(tokenUser, { expiresAt: null })
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      resolveUploadOptions(tokenUser, { password: 'one-upload-only' })
    ).resolves.toMatchObject({
      visibility: 'PRIVATE',
      password: 'one-upload-only',
    })
  })

  it('pins a profile snapshot during transport and rejects late profile/naming changes', async () => {
    const resolved = await resolveUploadOptions(user)
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { visibility: 'PUBLIC', shareStyle: 'minimal' },
      updatedAt: new Date('2026-09-14'),
    })
    const applied = applyUploadOverrides(user, resolved, {
      password: 'single-use',
    })
    expect(applied).toMatchObject({
      visibility: 'PRIVATE',
      shareStyle: 'delivery',
      expiresAt: resolved.expiresAt,
      profileRevision: resolved.profileRevision,
    })
    expect(() =>
      applyUploadOverrides(user, resolved, { profileId: 'other' })
    ).toThrow('cannot change')
    expect(() =>
      applyUploadOverrides(user, resolved, { randomizeFileUrls: false })
    ).toThrow('cannot change')
  })

  it('preserves multipart omission and explicit removal independently', () => {
    expect(parseUploadFields({})).toEqual({})
    expect(
      parseUploadFields({
        expiresAt: '',
        password: '',
        randomizeFileUrls: 'false',
        expiration: 'DISABLED',
      })
    ).toEqual({
      expiresAt: null,
      password: null,
      randomizeFileUrls: false,
      expiration: 'DISABLED',
    })
    expect(() => parseUploadFields({ visibility: 'PUBLIC<script>' })).toThrow()
    expect(() => parseUploadFields({ expiresAt: 'not-a-date' })).toThrow()
    expect(() =>
      uploadRequestOptionsSchema.parse({ password: '🔒'.repeat(19) })
    ).toThrow('72 bytes')
  })

  it('accepts profile selection before streaming and rejects contradictory headers/query', () => {
    expect(
      requestUploadOptions(
        new Request('https://flare.test/api/files?profileId=profile-one')
      )
    ).toEqual({ profileId: 'profile-one' })
    expect(
      requestUploadOptions(
        new Request('https://flare.test/api/files', {
          headers: { 'X-Upload-Profile': 'none' },
        })
      )
    ).toEqual({ profileId: null })
    expect(() =>
      requestUploadOptions(
        new Request('https://flare.test/api/files?profileId=a', {
          headers: { 'X-Upload-Profile': 'b' },
        })
      )
    ).toThrow('Conflicting')
  })

  it.each(['page', 'raw', 'download', 'markdown', 'html'])(
    'discards legacy %s copy formatting from saved profiles, recipes and uploads',
    async (copyFormat) => {
      const options = {
        visibility: 'PRIVATE' as const,
        expiration: 'DAY' as const,
      }
      database.uploadProfile.findFirst.mockResolvedValue({
        id: 'profile-one',
        options: { ...options, copyFormat },
        updatedAt: now,
      })
      const resolved = await resolveUploadOptions(user)
      expect(resolved).toMatchObject(options)
      expect(resolved).not.toHaveProperty('copyFormat')
      expect(
        uploadProfileOptionsSchema.parse({ ...options, copyFormat })
      ).toEqual(options)
      const recipe = uploadRecipeSchema.parse({
        format: 'flare-upload-profile',
        version: 1,
        profile: {
          name: 'Old screenshots',
          options: { ...options, copyFormat },
        },
      })
      expect(recipe.profile.options).toEqual(options)
      expect(uploadRequestOptionsSchema.parse({ copyFormat })).toEqual({})
      expect(parseUploadFields({ copyFormat })).toEqual({})

      // A chunk upload started on an older release can still contain this key.
      const legacySnapshot = { ...resolved, copyFormat }
      const completed = applyUploadOverrides(user, legacySnapshot, {})
      expect(completed).not.toHaveProperty('copyFormat')
      expect(completed).toMatchObject({
        ...options,
        expiresAt: resolved.expiresAt,
      })
    }
  )

  it('rejects recipes carrying secrets, unknown code/settings, or unsupported versions', () => {
    const recipe = {
      format: 'flare-upload-profile',
      version: 1,
      profile: { name: 'Screenshots', options: { expiration: 'DAY' } },
    }
    expect(uploadRecipeSchema.parse(recipe)).toEqual(recipe)
    expect(() => uploadRecipeSchema.parse({ ...recipe, version: 2 })).toThrow()
    expect(() =>
      uploadRecipeSchema.parse({
        ...recipe,
        profile: { ...recipe.profile, options: { password: 'secret' } },
      })
    ).toThrow()
    expect(() =>
      uploadRecipeSchema.parse({ ...recipe, script: 'alert(1)' })
    ).toThrow()
  })
})

describe("a profile's folder", () => {
  const withFolder = (folderId: string | null) =>
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { visibility: 'PRIVATE', folderId },
      updatedAt: now,
    })

  it('files uploads that name no folder, and gives way to one the request names', async () => {
    withFolder('marketing')
    expect((await resolveUploadOptions(user)).folderId).toBe('marketing')
    database.vaultFolder.findFirst.mockResolvedValue({ id: 'receipts' })
    expect(
      (await resolveUploadOptions(user, { folderId: 'receipts' })).folderId
    ).toBe('receipts')
    // Naming none is a choice too: the upload is unfiled.
    expect(
      (await resolveUploadOptions(user, { folderId: null })).folderId
    ).toBeNull()
  })

  it('is ignored once it is gone, while a folder the request names still fails', async () => {
    withFolder('deleted-folder')
    database.vaultFolder.findFirst.mockResolvedValue(null)
    const resolved = await resolveUploadOptions(user)
    expect(resolved.folderId).toBeNull()
    expect(resolved.visibility).toBe('PRIVATE')
    await expect(
      resolveUploadOptions(user, { folderId: 'deleted-folder' })
    ).rejects.toMatchObject({ status: 404, message: 'Folder not found.' })
  })

  it('is looked up among the uploader’s folders only', async () => {
    withFolder('marketing')
    await resolveUploadOptions(user)
    expect(database.vaultFolder.findFirst).toHaveBeenCalledWith({
      where: { id: 'marketing', userId: 'alice' },
      select: { id: true },
    })
  })

  it('reads a folder saved as none as no folder', async () => {
    withFolder(null)
    expect((await resolveUploadOptions(user)).folderId).toBeNull()
    expect(database.vaultFolder.findFirst).not.toHaveBeenCalled()
  })

  it('stays where it was resolved for the rest of the upload, unless the form asks for no folder', async () => {
    withFolder('marketing')
    const resolved = await resolveUploadOptions(user)
    expect(applyUploadOverrides(user, resolved, {}).folderId).toBe('marketing')
    // What `folderId=` in the form means, as `X-Upload-Folder: none` does.
    for (const fields of [{ folderId: '' }, { folderId: 'null' }])
      expect(
        applyUploadOverrides(user, resolved, parseUploadFields(fields)).folderId
      ).toBeNull()
    // A token that fixes nothing chooses as its owner would.
    const plain: AuthenticatedUser = {
      ...user,
      credential: 'token',
      apiToken: { id: 'token', scopes: ['files:upload'], profileId: null },
    }
    expect(
      applyUploadOverrides(plain, resolved, { folderId: null }).folderId
    ).toBeNull()
    const failure = (() => {
      try {
        return applyUploadOverrides(user, resolved, { folderId: 'receipts' })
      } catch (error) {
        return error
      }
    })()
    expect(failure).toMatchObject({
      status: 400,
      message:
        'The upload folder cannot change after upload starts. Select it using X-Upload-Folder before uploading.',
    })
  })

  it('is ignored for a role that cannot file uploads into folders', async () => {
    withFolder('marketing')
    const unfiling: AuthenticatedUser = {
      ...user,
      permissions: user.permissions.filter(
        (permission) => permission !== 'folders.manage'
      ),
    }
    const resolved = await resolveUploadOptions(unfiling)
    expect(resolved.folderId).toBeNull()
    // The rest of the profile still applies, and nothing looked the folder up.
    expect(resolved.visibility).toBe('PRIVATE')
    expect(database.vaultFolder.findFirst).not.toHaveBeenCalled()
  })
})

describe('the revision of a profile’s effective settings', () => {
  const account = {
    shareStyle: 'delivery' as const,
    randomizeFileUrls: true,
    expiration: 'WEEK' as const,
    expiryAction: 'SET_PRIVATE' as const,
  }
  /** What the revision hashed before a profile could name a folder. */
  const before = createHash('sha256')
    .update(
      JSON.stringify({
        version: 1,
        userId: 'alice',
        profileId: 'profile-one',
        visibility: 'PRIVATE',
        expiration: 'DAY',
        expiryAction: 'SET_PRIVATE',
        randomizeFileUrls: true,
        shareStyle: 'delivery',
        tagIds: ['receipts', 'work'],
      })
    )
    .digest('hex')
  const profile = {
    visibility: 'PRIVATE' as const,
    expiration: 'DAY' as const,
    tagIds: ['work', 'receipts'],
  }
  const revision = (options: Parameters<typeof effectiveUploadRevision>[3]) =>
    effectiveUploadRevision('alice', 'profile-one', account, options, true)

  it('is what it always was for a profile without a folder', () => {
    expect(revision(profile)).toBe(before)
    expect(revision({ ...profile, folderId: null })).toBe(before)
    expect(revision({ ...profile, folderId: undefined })).toBe(before)
  })

  it('changes with the folder a profile names', () => {
    const marketing = revision({ ...profile, folderId: 'marketing' })
    expect(marketing).not.toBe(before)
    expect(revision({ ...profile, folderId: 'receipts' })).not.toBe(marketing)
    expect(revision({ ...profile, folderId: 'marketing' })).toBe(marketing)
  })

  it('is the profile’s own, whatever settings the uploading token carries', async () => {
    const plain = await resolveUploadOptions(user)
    const withSettings = await resolveUploadOptions({
      ...user,
      apiToken: {
        id: 'token',
        scopes: ['files:upload'],
        profileId: 'profile-one',
        uploadOptions: { visibility: 'PUBLIC', tagIds: ['work'] },
      },
    })
    expect(withSettings.visibility).toBe('PUBLIC')
    expect(withSettings.profileEffectiveRevision).toBe(
      plain.profileEffectiveRevision
    )
  })
})

describe('a token with upload settings of its own', () => {
  const token = (
    uploadOptions: unknown,
    profileId: string | null = null
  ): AuthenticatedUser => ({
    ...user,
    credential: 'token',
    apiToken: {
      id: 'token',
      scopes: ['files:upload'],
      profileId,
      uploadOptions: uploadOptions as never,
    },
  })
  const SETTINGS = 'This token cannot override its upload settings.'

  it('says which tokens fix their uploads', () => {
    const fixes = (profileId: string | null, uploadOptions?: unknown) =>
      tokenFixesUploads({ profileId, uploadOptions: uploadOptions as never })
    expect(tokenFixesUploads(undefined)).toBe(false)
    expect(fixes(null)).toBe(false)
    expect(fixes(null, null)).toBe(false)
    expect(fixes('profile-one')).toBe(true)
    expect(fixes(null, { visibility: 'PRIVATE' })).toBe(true)
    // Settings with nothing chosen still fix the uploads: a token left with
    // none by a deleted profile or folder must not become free to choose.
    expect(fixes(null, {})).toBe(true)
    expect(tokenUploadOptions(undefined)).toBeNull()
    expect(tokenUploadOptions({ uploadOptions: null })).toBeNull()
    expect(tokenUploadOptions({ uploadOptions: {} })).toEqual({})
    expect(
      tokenUploadOptions({
        uploadOptions: { visibility: 'PRIVATE', copyFormat: 'html' },
      })
    ).toEqual({ visibility: 'PRIVATE' })
  })

  it('puts its settings over the profile’s and under nothing a request may state', async () => {
    // Account: random names, a week, made private. Default profile: private,
    // a day. Token: public, tagged.
    const resolved = await resolveUploadOptions(
      token({ visibility: 'PUBLIC', tagIds: ['work'] })
    )
    expect(resolved).toMatchObject({
      profileId: 'profile-one',
      visibility: 'PUBLIC',
      expiration: 'DAY',
      expiryAction: 'SET_PRIVATE',
      randomizeFileUrls: true,
      shareStyle: 'delivery',
      tagIds: ['work'],
    })
  })

  it('puts its settings over the profile it is bound to as well', async () => {
    const resolved = await resolveUploadOptions(
      token({ expiration: 'MONTH' }, 'profile-one')
    )
    expect(resolved).toMatchObject({
      profileId: 'profile-one',
      visibility: 'PRIVATE',
      expiration: 'MONTH',
      expiresAt: '2026-10-13T12:00:00.000Z',
    })
  })

  it('refuses a request that states a setting differently, in its own words', async () => {
    const fixed = token({ visibility: 'PRIVATE', expiration: 'HOUR' })
    for (const request of [
      { visibility: 'PUBLIC' },
      { expiration: 'DISABLED' },
      // Settings the token leaves to the profile and the account are fixed too.
      { expiryAction: 'DELETE' },
      { randomizeFileUrls: false },
      { shareStyle: 'minimal' },
      { tagIds: ['work'] },
      // A date of its own is never allowed, even the one it would get.
      { expiresAt: null },
      { expiresAt: '2026-09-13T13:00:00.000Z' },
    ] satisfies UploadRequestOptions[])
      await expect(resolveUploadOptions(fixed, request)).rejects.toMatchObject({
        status: 403,
        message: SETTINGS,
      })
  })

  it('takes a request that states what it would do anyway, and a password', async () => {
    const fixed = token({ visibility: 'PRIVATE', expiration: 'HOUR' })
    await expect(
      resolveUploadOptions(fixed, {
        visibility: 'PRIVATE',
        expiration: 'HOUR',
        expiryAction: 'SET_PRIVATE',
        randomizeFileUrls: true,
        shareStyle: 'delivery',
        tagIds: [],
        password: 'one-upload-only',
      })
    ).resolves.toMatchObject({
      visibility: 'PRIVATE',
      expiration: 'HOUR',
      password: 'one-upload-only',
    })
  })

  it('uploads over the account’s default profile and may name no other', async () => {
    const fixed = token({ visibility: 'PUBLIC' })
    await expect(
      resolveUploadOptions(fixed, { profileId: 'profile-one' })
    ).resolves.toMatchObject({ profileId: 'profile-one' })
    for (const profileId of ['another-profile', null])
      await expect(
        resolveUploadOptions(fixed, { profileId })
      ).rejects.toMatchObject({ status: 403, message: SETTINGS })
    // Without a default profile, none is what it uploads with.
    database.user.findUnique.mockResolvedValue({
      randomizeFileUrls: true,
      defaultFileExpiration: 'WEEK',
      defaultFileExpirationAction: 'SET_PRIVATE',
      defaultUploadProfileId: null,
    })
    await expect(
      resolveUploadOptions(fixed, { profileId: null })
    ).resolves.toMatchObject({ profileId: null, visibility: 'PUBLIC' })
    await expect(
      resolveUploadOptions(fixed, { profileId: 'profile-one' })
    ).rejects.toMatchObject({ status: 403, message: SETTINGS })
  })

  it('stays fixed with nothing chosen: the default’s settings, and no others', async () => {
    const left = token({})
    await expect(resolveUploadOptions(left)).resolves.toMatchObject({
      profileId: 'profile-one',
      visibility: 'PRIVATE',
      expiration: 'DAY',
    })
    await expect(
      resolveUploadOptions(left, { visibility: 'PUBLIC' })
    ).rejects.toMatchObject({ status: 403, message: SETTINGS })
    await expect(
      resolveUploadOptions(left, { profileId: null })
    ).rejects.toMatchObject({ status: 403, message: SETTINGS })
  })

  it('keeps the words of a token bound to a profile, with or without settings of its own', async () => {
    for (const bound of [
      token(undefined, 'profile-one'),
      token({ tagIds: ['work'] }, 'profile-one'),
    ]) {
      await expect(
        resolveUploadOptions(bound, { visibility: 'PUBLIC' })
      ).rejects.toMatchObject({
        status: 403,
        message: 'This token cannot override its upload profile.',
      })
      await expect(
        resolveUploadOptions(bound, { expiresAt: null })
      ).rejects.toMatchObject({
        status: 403,
        message: 'This token cannot override its profile expiration.',
      })
      await expect(
        resolveUploadOptions(bound, { profileId: null })
      ).rejects.toMatchObject({
        status: 403,
        message: 'This token is restricted to its upload profile.',
      })
    }
  })

  it('leaves a token with neither free to choose', async () => {
    await expect(
      resolveUploadOptions(token(null), {
        visibility: 'PUBLIC',
        expiration: 'DISABLED',
        profileId: null,
      })
    ).resolves.toMatchObject({
      profileId: null,
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
    })
  })

  it('fixes the folder only while its settings name one that exists', async () => {
    const filed = token({ folderId: 'marketing' })
    expect((await resolveUploadOptions(filed)).folderId).toBe('marketing')
    expect(
      (await resolveUploadOptions(filed, { folderId: 'marketing' })).folderId
    ).toBe('marketing')
    for (const folderId of ['receipts', null])
      await expect(
        resolveUploadOptions(filed, { folderId })
      ).rejects.toMatchObject({ status: 403, message: SETTINGS })

    // Gone: the upload is unfiled, and a request may file it again.
    database.vaultFolder.findFirst.mockResolvedValueOnce(null)
    expect((await resolveUploadOptions(filed)).folderId).toBeNull()
    database.vaultFolder.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'receipts' })
    expect(
      (await resolveUploadOptions(filed, { folderId: 'receipts' })).folderId
    ).toBe('receipts')
  })

  it('lets a token whose settings name no folder choose one, as a bound token always could', async () => {
    for (const unfiled of [
      token({ visibility: 'PRIVATE' }),
      token(undefined, 'profile-one'),
      token({}),
    ])
      expect(
        (await resolveUploadOptions(unfiled, { folderId: 'marketing' }))
          .folderId
      ).toBe('marketing')
  })

  it('files into its own folder over the profile’s, and words the refusal as a bound token', async () => {
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { folderId: 'marketing' },
      updatedAt: now,
    })
    database.vaultFolder.findFirst.mockImplementation(
      async ({ where }: { where: { id: string } }) => ({ id: where.id })
    )
    expect(
      (await resolveUploadOptions(token({ folderId: 'receipts' }))).folderId
    ).toBe('receipts')
    await expect(
      resolveUploadOptions(token(undefined, 'profile-one'), {
        folderId: 'receipts',
      })
    ).rejects.toMatchObject({
      status: 403,
      message: 'This token cannot override its upload profile.',
    })
  })

  it('does not fix a folder its role cannot file uploads into', async () => {
    const filed = token({ folderId: 'marketing', visibility: 'PRIVATE' })
    filed.permissions = filed.permissions.filter(
      (permission) => permission !== 'folders.manage'
    )
    const resolved = await resolveUploadOptions(filed)
    expect(resolved).toMatchObject({ folderId: null, visibility: 'PRIVATE' })
    // The other settings stay fixed.
    await expect(
      resolveUploadOptions(filed, { visibility: 'PUBLIC' })
    ).rejects.toMatchObject({ status: 403, message: SETTINGS })
    await expect(
      resolveUploadOptions(filed, { folderId: null })
    ).resolves.toMatchObject({ folderId: null })
  })

  it('refuses a form that asks for no folder as it refuses the header', async () => {
    const refusalOf = (
      fixed: AuthenticatedUser,
      resolved: Awaited<ReturnType<typeof resolveUploadOptions>>
    ) => {
      try {
        return applyUploadOverrides(
          fixed,
          resolved,
          parseUploadFields({ folderId: '' })
        )
      } catch (error) {
        return error
      }
    }
    const filed = token({ folderId: 'marketing' })
    const resolved = await resolveUploadOptions(filed)
    expect(resolved.folderId).toBe('marketing')
    expect(refusalOf(filed, resolved)).toMatchObject({
      status: 403,
      message: SETTINGS,
    })
    // A token bound to a profile that names the folder keeps its own words.
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: { folderId: 'marketing' },
      updatedAt: now,
    })
    const bound = token(undefined, 'profile-one')
    expect(refusalOf(bound, await resolveUploadOptions(bound))).toMatchObject({
      status: 403,
      message: 'This token cannot override its upload profile.',
    })
    // Stating the folder it files into, or none where none applies, is fine.
    expect(
      applyUploadOverrides(filed, resolved, { folderId: 'marketing' }).folderId
    ).toBe('marketing')
    database.uploadProfile.findFirst.mockResolvedValue({
      id: 'profile-one',
      options: {},
      updatedAt: now,
    })
    const unfiled = token({ visibility: 'PRIVATE' })
    expect(
      applyUploadOverrides(unfiled, await resolveUploadOptions(unfiled), {
        folderId: null,
      }).folderId
    ).toBeNull()
  })

  it('refuses the upload when its saved settings cannot be read', async () => {
    const failure = await resolveUploadOptions(
      token({ visibility: 'HIDDEN' })
    ).catch((error) => error)
    const logged = vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    const response = errorResponse(failure, uploadRoutes, 'POST /api/files')
    expect(response.status).toBe(500)
    expect(logged).toHaveBeenCalled()
  })

  it('holds the same line when a chunked upload completes', async () => {
    const fixed = token({ visibility: 'PRIVATE', tagIds: ['work'] })
    const resolved = await resolveUploadOptions(fixed)
    expect(
      applyUploadOverrides(fixed, resolved, {
        visibility: 'PRIVATE',
        tagIds: ['work'],
        password: 'late-password',
      })
    ).toMatchObject({ visibility: 'PRIVATE', password: 'late-password' })
    for (const request of [
      { visibility: 'PUBLIC' },
      { tagIds: [] },
      { expiration: 'DISABLED' },
      { expiresAt: null },
    ] satisfies UploadRequestOptions[]) {
      const failure = (() => {
        try {
          return applyUploadOverrides(fixed, resolved, request)
        } catch (error) {
          return error
        }
      })()
      expect(failure).toMatchObject({ status: 403, message: SETTINGS })
    }
    // A token left with nothing chosen is held to what it resolved.
    const left = token({})
    expect(() =>
      applyUploadOverrides(left, resolved, { shareStyle: 'minimal' })
    ).toThrow(SETTINGS)
  })
})

describe('upload link outputs', () => {
  const file = {
    id: 'file-id',
    urlPath: '/alice/example.txt',
    name: 'hello [world]',
    mimeType: 'text/plain',
    size: 1,
  }

  it('returns the vanity share page for all copied links, including legacy clients', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
    const output = uploadLinks(file, { ...user, vanityId: 'orbit' })
    expect(output).toMatchObject({
      url: 'https://files.example/orbit/example.txt',
      pageUrl: 'https://files.example/orbit/example.txt',
      copyText: 'https://files.example/orbit/example.txt',
      rawUrl: 'https://files.example/api/files/alice/example.txt',
      downloadUrl: 'https://files.example/api/files/file-id/download',
      size: 1024 * 1024,
    })
  })

  it('encodes the share URL without adding display-name markup', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
    // New URL names can't hold these characters; the library spells older
    // ones the same way.
    const output = uploadLinks(
      { ...file, urlPath: '/alice/a file #1 (draft).txt', name: '<img src=x>' },
      user
    )
    expect(output.url).toBe(
      'https://files.example/alice/a%20file%20%231%20(draft).txt'
    )
    expect(output.copyText).toBe(output.url)
    expect(output.pageUrl).toBe(output.url)
  })
})
