import { describe, expect, it } from 'vitest'

import {
  NO_CHOICES,
  accountSettings,
  effectiveSettings,
  effectiveUpload,
  expiryLabel,
  expiryProblem,
  expirySettings,
  inheritSettings,
  permittedAction,
  pinnedUploadOptions,
  sameSettings,
  savableSettings,
  settingsBase,
  settingsSetHere,
  tagsInWords,
  uploadOptionsFor,
  uploadSettingsParts,
  uploadSettingsSummary,
} from '@/lib/uploads/choices'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/schema'

const saved = {
  ...UPLOAD_DEFAULTS,
  visibility: 'PUBLIC' as const,
  expiration: 'WEEK' as const,
  expiryAction: 'DELETE' as const,
  tagIds: ['tag-a'],
}

describe('what an upload comes to', () => {
  it('is the saved settings when nothing is picked', () => {
    const effective = effectiveUpload(saved, NO_CHOICES, true)
    expect(effective).toMatchObject({
      visibility: 'PUBLIC',
      expiry: { kind: 'after', after: 'WEEK' },
      expiryAction: 'DELETE',
      tagIds: ['tag-a'],
      folderId: null,
      picked: { visibility: false, expiry: false, tags: false, folder: false },
    })
  })

  it('takes each pick over the saved value, and says so', () => {
    const effective = effectiveUpload(
      saved,
      {
        ...NO_CHOICES,
        visibility: 'PRIVATE',
        expiry: { kind: 'never' },
        tagIds: [],
      },
      true
    )
    expect(effective).toMatchObject({
      visibility: 'PRIVATE',
      expiry: { kind: 'never' },
      tagIds: [],
      picked: { visibility: true, expiry: true, tags: true },
    })
  })

  it('counts a changed action alone as a picked expiration', () => {
    const effective = effectiveUpload(
      saved,
      { ...NO_CHOICES, expiryAction: 'SET_PRIVATE' },
      true
    )
    expect(effective.expiry).toEqual({ kind: 'after', after: 'WEEK' })
    expect(effective.expiryAction).toBe('SET_PRIVATE')
    expect(effective.picked.expiry).toBe(true)
  })

  it('is private for a role that cannot share, whatever is picked', () => {
    const effective = effectiveUpload(
      saved,
      { ...NO_CHOICES, visibility: 'PUBLIC' },
      false
    )
    expect(effective.visibility).toBe('PRIVATE')
    expect(effective.picked.visibility).toBe(false)
  })

  it('files into the saved folder until one is picked, Unfiled included', () => {
    const filed = { ...saved, folderId: 'folder-a' }
    expect(effectiveUpload(filed, NO_CHOICES, true)).toMatchObject({
      folderId: 'folder-a',
      picked: { folder: false },
    })
    expect(
      effectiveUpload(filed, { ...NO_CHOICES, folderId: null }, true)
    ).toMatchObject({ folderId: null, picked: { folder: true } })
    expect(
      effectiveUpload(filed, { ...NO_CHOICES, folderId: 'folder-b' }, true)
    ).toMatchObject({ folderId: 'folder-b', picked: { folder: true } })
  })
})

describe('what an upload sends', () => {
  it('sends only what was picked, so the rest stays saved', () => {
    expect(uploadOptionsFor(NO_CHOICES)).toEqual({
      profileId: undefined,
      folderId: undefined,
      visibility: undefined,
      password: undefined,
      expiryAction: undefined,
      tagIds: undefined,
    })
  })

  it('sends a time after the upload for a preset, for the server to count', () => {
    const options = uploadOptionsFor({
      ...NO_CHOICES,
      expiry: { kind: 'after', after: 'DAY' },
    })
    expect(options.expiration).toBe('DAY')
    expect(options).not.toHaveProperty('expiresAt')
  })

  it('sends an explicit null for Never and a date for a picked moment', () => {
    expect(
      uploadOptionsFor({ ...NO_CHOICES, expiry: { kind: 'never' } })
    ).toMatchObject({ expiresAt: null })
    const at = new Date('2026-12-01T12:00:00Z')
    expect(
      uploadOptionsFor({ ...NO_CHOICES, expiry: { kind: 'at', at } })
    ).toMatchObject({ expiresAt: at })
  })

  it('sends picked tags, including none', () => {
    expect(uploadOptionsFor({ ...NO_CHOICES, tagIds: [] }).tagIds).toEqual([])
  })

  it('sends a picked folder, and null for a picked Unfiled', () => {
    expect(
      uploadOptionsFor({ ...NO_CHOICES, folderId: 'folder-a' }).folderId
    ).toBe('folder-a')
    expect(uploadOptionsFor({ ...NO_CHOICES, folderId: null }).folderId).toBe(
      null
    )
  })
})

describe('what a waiting file sends', () => {
  const effective = effectiveUpload(saved, NO_CHOICES, true)

  it('spells out what the profile gave it, so a later change can’t', () => {
    expect(
      pinnedUploadOptions({ ...NO_CHOICES, profileId: 'p1' }, effective, {
        share: true,
        tag: true,
        folder: true,
      })
    ).toEqual({
      profileId: 'p1',
      folderId: null,
      visibility: 'PUBLIC',
      password: undefined,
      expiration: 'WEEK',
      expiryAction: 'DELETE',
      tagIds: ['tag-a'],
    })
  })

  it('keeps Never explicit and leaves out its action', () => {
    const never = effectiveUpload(
      { ...saved, expiration: 'DISABLED' },
      NO_CHOICES,
      true
    )
    expect(
      pinnedUploadOptions(NO_CHOICES, never, {
        share: true,
        tag: true,
        folder: true,
      })
    ).toMatchObject({ expiresAt: null, expiryAction: undefined })
  })

  it('pins the saved folder it was added with', () => {
    const filed = effectiveUpload(
      { ...saved, folderId: 'folder-a' },
      NO_CHOICES,
      true
    )
    expect(
      pinnedUploadOptions(NO_CHOICES, filed, {
        share: true,
        tag: true,
        folder: true,
      }).folderId
    ).toBe('folder-a')
  })

  it('leaves a saved folder that could not be checked to the server', () => {
    const filed = effectiveUpload(
      { ...saved, folderId: 'folder-a' },
      NO_CHOICES,
      true
    )
    const options = pinnedUploadOptions(
      NO_CHOICES,
      { ...filed, folderUnchecked: true },
      { share: true, tag: true, folder: true }
    )
    // Not named by the request: the saved settings file it, or ignore a
    // folder that is gone.
    expect(options.folderId).toBeUndefined()
    expect(options.tagIds).toEqual(['tag-a'])
  })

  it('leaves visibility, tags and the folder to the server for roles that can’t choose them', () => {
    const options = pinnedUploadOptions(NO_CHOICES, effective, {
      share: false,
      tag: false,
      folder: false,
    })
    expect(options.visibility).toBeUndefined()
    expect(options.tagIds).toBeUndefined()
    expect(options.folderId).toBeUndefined()
    expect(options.expiration).toBe('WEEK')
  })
})

describe('expiration and profile wording', () => {
  it.each([
    [{ kind: 'never' } as const, 'DELETE' as const, 'Never expires'],
    [
      { kind: 'after', after: 'DAY' } as const,
      'DELETE' as const,
      'Deleted after 1 day',
    ],
    [
      { kind: 'after', after: 'MONTH' } as const,
      'SET_PRIVATE' as const,
      'Private after 1 month',
    ],
  ])('names %j then %s as %j', (expiry, action, label) => {
    expect(expiryLabel(expiry, action)).toBe(label)
  })

  it('names a picked moment with its date', () => {
    expect(
      expiryLabel({ kind: 'at', at: new Date(2026, 11, 1, 15, 0) }, 'DELETE')
    ).toBe('Deleted Dec 1, 3:00 PM')
  })
})

describe('an expiration the role can carry out', () => {
  const only =
    (...allowed: string[]) =>
    (action: string) =>
      allowed.includes(action)

  it('keeps a permitted action and swaps a forbidden one for the other', () => {
    expect(permittedAction('DELETE', only('DELETE', 'SET_PRIVATE'))).toBe(
      'DELETE'
    )
    expect(permittedAction('DELETE', only('SET_PRIVATE'))).toBe('SET_PRIVATE')
    expect(permittedAction('SET_PRIVATE', only('DELETE'))).toBe('DELETE')
    expect(permittedAction('DELETE', only())).toBeNull()
  })

  it('flags a saved expiration the role cannot carry out, before uploading', () => {
    const after = { kind: 'after', after: 'DAY' } as const
    expect(
      expiryProblem({ expiry: after, expiryAction: 'DELETE' }, only('DELETE'))
    ).toBeNull()
    expect(
      expiryProblem(
        { expiry: { kind: 'never' }, expiryAction: 'DELETE' },
        only()
      )
    ).toBeNull()
    expect(
      expiryProblem(
        { expiry: after, expiryAction: 'DELETE' },
        only('SET_PRIVATE')
      )
    ).toMatch(/can’t delete files.*Make it private or Never/)
    expect(
      expiryProblem({ expiry: after, expiryAction: 'SET_PRIVATE' }, only())
    ).toMatch(/can’t schedule expirations.*Never/)
  })
})

describe('saved settings over what they inherit', () => {
  const account = { ...UPLOAD_DEFAULTS, expiration: 'DAY' as const }
  const data = {
    accountOptions: { expiration: 'DAY' as const },
    profiles: [
      { id: 'blog', options: { visibility: 'PUBLIC' as const } },
      { id: 'work', options: { folderId: 'folder-a', tagIds: ['tag-a'] } },
    ],
    defaultProfileId: 'blog',
  }

  it('takes each setting that is set, and inherits the rest', () => {
    expect(
      effectiveSettings(account, { visibility: 'PUBLIC', folderId: 'folder-a' })
    ).toEqual({ ...account, visibility: 'PUBLIC', folderId: 'folder-a' })
  })

  it('inherits a setting that is present but undefined', () => {
    expect(
      effectiveSettings(
        { ...account, folderId: 'folder-a' },
        { visibility: undefined, folderId: undefined }
      )
    ).toEqual({ ...account, folderId: 'folder-a' })
  })

  it('keeps an explicit no folder over an inherited folder', () => {
    expect(
      effectiveSettings(
        { ...account, folderId: 'folder-a' },
        { folderId: null }
      ).folderId
    ).toBeNull()
  })

  it('reads the account’s own settings over the built-in ones', () => {
    expect(accountSettings(data)).toEqual(account)
    expect(accountSettings({ accountOptions: {} })).toEqual(UPLOAD_DEFAULTS)
  })

  it('sits over the default profile when no profile is named', () => {
    expect(settingsBase(data)).toEqual({ ...account, visibility: 'PUBLIC' })
    expect(settingsBase(data, null)).toEqual({
      ...account,
      visibility: 'PUBLIC',
    })
  })

  it('sits over the named profile, not the default', () => {
    expect(settingsBase(data, 'work')).toEqual({
      ...account,
      folderId: 'folder-a',
      tagIds: ['tag-a'],
    })
  })

  it('sits over the account alone with no default or a profile that is gone', () => {
    expect(settingsBase({ ...data, defaultProfileId: null })).toEqual(account)
    expect(settingsBase(data, 'deleted')).toEqual(account)
  })

  it('says which chips set something themselves', () => {
    expect(settingsSetHere({})).toEqual({
      visibility: false,
      expiry: false,
      folder: false,
      tags: false,
      naming: false,
      page: false,
    })
    expect(
      settingsSetHere({
        expiryAction: 'SET_PRIVATE',
        folderId: null,
        tagIds: [],
        shareStyle: 'minimal',
      })
    ).toEqual({
      visibility: false,
      expiry: true,
      folder: true,
      tags: true,
      naming: false,
      page: true,
    })
  })

  it('returns settings to inherited, dropping undefined ones too', () => {
    const options = {
      visibility: 'PUBLIC' as const,
      expiration: 'WEEK' as const,
      expiryAction: 'DELETE' as const,
      randomizeFileUrls: undefined,
    }
    expect(inheritSettings(options, 'expiration', 'expiryAction')).toEqual({
      visibility: 'PUBLIC',
    })
    expect(inheritSettings(options)).toEqual({
      visibility: 'PUBLIC',
      expiration: 'WEEK',
      expiryAction: 'DELETE',
    })
  })

  it('saves Never alone, a timed expiry with its action, and no fixed date', () => {
    expect(expirySettings({ kind: 'never' }, 'DELETE')).toEqual({
      expiration: 'DISABLED',
    })
    expect(
      expirySettings({ kind: 'after', after: 'DAY' }, 'SET_PRIVATE')
    ).toEqual({ expiration: 'DAY', expiryAction: 'SET_PRIVATE' })
    expect(
      expirySettings({ kind: 'at', at: new Date('2026-12-01') }, 'DELETE')
    ).toEqual({})
  })
})

describe('what Save as profile and Save as default write', () => {
  const profile = { visibility: 'PUBLIC' as const, tagIds: ['tag-a'] }

  it('is the profile as it stands when nothing is picked', () => {
    expect(
      savableSettings(profile, effectiveUpload(saved, NO_CHOICES, true))
    ).toEqual(profile)
    expect(
      savableSettings(null, effectiveUpload(saved, NO_CHOICES, true))
    ).toEqual({})
  })

  it('puts each pick over the profile', () => {
    const effective = effectiveUpload(
      saved,
      {
        ...NO_CHOICES,
        visibility: 'PRIVATE',
        expiry: { kind: 'after', after: 'MONTH' },
        folderId: 'folder-a',
        tagIds: ['tag-b', 'tag-c'],
      },
      true
    )
    expect(savableSettings(profile, effective)).toEqual({
      visibility: 'PRIVATE',
      expiration: 'MONTH',
      expiryAction: 'DELETE',
      folderId: 'folder-a',
      tagIds: ['tag-b', 'tag-c'],
    })
  })

  it('saves a picked Unfiled and a picked Never', () => {
    const effective = effectiveUpload(
      { ...saved, folderId: 'folder-a' },
      { ...NO_CHOICES, folderId: null, expiry: { kind: 'never' } },
      true
    )
    expect(savableSettings({}, effective)).toEqual({
      expiration: 'DISABLED',
      folderId: null,
    })
  })

  it('leaves out a fixed date and a password', () => {
    const effective = effectiveUpload(
      saved,
      {
        ...NO_CHOICES,
        password: 'secret',
        expiry: { kind: 'at', at: new Date('2026-12-01') },
      },
      true
    )
    expect(savableSettings(profile, effective)).toEqual(profile)
  })

  it('leaves visibility alone for a role that can’t share', () => {
    const effective = effectiveUpload(
      saved,
      { ...NO_CHOICES, visibility: 'PUBLIC' },
      false
    )
    expect(savableSettings({}, effective)).toEqual({})
  })
})

describe('sameSettings', () => {
  it('ignores tag order and undefined settings', () => {
    expect(
      sameSettings(
        { tagIds: ['a', 'b'], visibility: undefined },
        { tagIds: ['b', 'a'] }
      )
    ).toBe(true)
    expect(sameSettings({}, {})).toBe(true)
  })

  it('tells a set value from an inherited one', () => {
    expect(sameSettings({ folderId: null }, {})).toBe(false)
    expect(sameSettings({ tagIds: [] }, {})).toBe(false)
    expect(sameSettings({ tagIds: ['a'] }, { tagIds: ['a', 'b'] })).toBe(false)
    expect(
      sameSettings({ visibility: 'PUBLIC' }, { visibility: 'PRIVATE' })
    ).toBe(false)
  })
})

describe('uploadSettingsSummary', () => {
  it('uses the drop overlay’s words', () => {
    expect(uploadSettingsSummary(UPLOAD_DEFAULTS)).toBe(
      'Public · Never expires · Unfiled'
    )
  })

  it('names the folder and counts the tags', () => {
    const settings = {
      ...saved,
      visibility: 'PRIVATE' as const,
      folderId: 'folder-a',
      tagIds: ['tag-a', 'tag-b'],
    }
    expect(uploadSettingsParts(settings, { folderName: 'Receipts' })).toEqual([
      'Private',
      'Deleted after 1 week',
      'into Receipts',
      '2 tags',
    ])
    expect(uploadSettingsSummary(settings)).toBe(
      'Private · Deleted after 1 week · into a folder · 2 tags'
    )
    expect(uploadSettingsParts({ ...settings, tagIds: ['tag-a'] })[3]).toBe(
      '1 tag'
    )
  })

  it('names the tags when it is told their names: two, then how many more', () => {
    const names: Record<string, string> = {
      a: 'wip',
      b: 'blog',
      c: 'travel',
      d: 'receipts',
    }
    const tagName = (id: string) => names[id]
    const tags = (...tagIds: string[]) =>
      uploadSettingsParts({ ...saved, tagIds }, { tagName })[3]
    expect(tags('b')).toBe('blog')
    // In one order however they were ticked.
    expect(tags('a', 'b')).toBe('blog, wip')
    expect(tags('b', 'a')).toBe('blog, wip')
    expect(tags('a', 'b', 'c')).toBe('blog, travel and 1 more')
    expect(tags('a', 'b', 'c', 'd')).toBe('blog, receipts and 2 more')
    expect(tagsInWords(['blog', 'wip', 'x', 'y'])).toBe('blog, wip and 2 more')
    expect(
      uploadSettingsSummary(
        { ...UPLOAD_DEFAULTS, tagIds: ['a', 'b'] },
        { tagName }
      )
    ).toBe('Public · Never expires · Unfiled · blog, wip')
  })

  it('counts the tags until every name is known', () => {
    const tagName = (id: string) => (id === 'a' ? 'wip' : undefined)
    expect(
      uploadSettingsParts({ ...saved, tagIds: ['a', 'b'] }, { tagName })[3]
    ).toBe('2 tags')
    // No tags, no part, with or without names.
    expect(
      uploadSettingsParts({ ...saved, tagIds: [] }, { tagName })
    ).toHaveLength(3)
  })

  it('is private for a role that can’t share', () => {
    expect(uploadSettingsParts(saved, { canShare: false })[0]).toBe('Private')
  })
})
