import { describe, expect, it } from 'vitest'

import {
  DEFAULT_ROW,
  accountDefaultsBase,
  accountDefaultsOptions,
  accountDefaultsPatch,
  deleteConsequences,
  isPlainDefault,
  namesInWords,
  profileFromFile,
  settingsRows,
} from '@/components/upload-profiles/settings-list'

import {
  UPLOAD_DEFAULTS,
  type UploadProfileOptions,
  type UploadProfileView,
  uploadRecipe,
} from '@/lib/uploads/schema'

const profile = (
  id: string,
  name: string,
  options: UploadProfileOptions = {}
): UploadProfileView => ({
  id,
  name,
  options,
  updatedAt: '2026-12-01T00:00:00.000Z',
})

const account = {
  randomizeFileUrls: false,
  defaultFileExpiration: null,
  defaultFileExpirationAction: null,
}

describe('the rows of upload settings', () => {
  it('starts with the account’s settings when no profile is the default', () => {
    const blog = profile('p1', 'Blog', { visibility: 'PRIVATE' })
    const rows = settingsRows({
      profiles: [blog],
      defaultProfileId: null,
      accountOptions: { expiration: 'WEEK' },
    })
    expect(
      rows.map(({ key, name, isDefault }) => [key, name, isDefault])
    ).toEqual([
      [DEFAULT_ROW, 'Default', true],
      ['p1', 'Blog', false],
    ])
    expect(rows[0].profile).toBeNull()
    expect(rows[0].settings).toMatchObject({
      visibility: 'PUBLIC',
      expiration: 'WEEK',
    })
    // A profile sits over the account's settings.
    expect(rows[1].settings).toMatchObject({
      visibility: 'PRIVATE',
      expiration: 'WEEK',
    })
  })

  it('puts the default profile first, wherever it was saved', () => {
    const rows = settingsRows({
      profiles: [
        profile('p1', 'Blog'),
        profile('p2', 'Work', { visibility: 'PRIVATE' }),
        profile('p3', 'Clips'),
      ],
      defaultProfileId: 'p2',
      accountOptions: {},
    })
    expect(rows.map(({ key, name }) => [key, name])).toEqual([
      [DEFAULT_ROW, 'Work'],
      ['p1', 'Blog'],
      ['p3', 'Clips'],
    ])
    expect(rows[0]).toMatchObject({ isDefault: true, profile: { id: 'p2' } })
    expect(rows[0].settings.visibility).toBe('PRIVATE')
  })

  it('falls back to the account when the default profile is not in the list', () => {
    const rows = settingsRows({
      profiles: [profile('p1', 'Blog')],
      defaultProfileId: 'gone',
      accountOptions: {},
    })
    expect(rows[0]).toMatchObject({ key: DEFAULT_ROW, profile: null })
    expect(rows).toHaveLength(2)
  })

  it('is the Default alone when the profile named Default is the default', () => {
    const rows = settingsRows({
      profiles: [
        profile('p1', 'Blog'),
        profile('p2', 'Default', { visibility: 'PRIVATE' }),
      ],
      defaultProfileId: 'p2',
      accountOptions: {},
    })
    expect(rows.map(({ key, name }) => [key, name])).toEqual([
      [DEFAULT_ROW, 'Default'],
      ['p1', 'Blog'],
    ])
    expect(isPlainDefault(rows[0])).toBe(true)
    expect(rows[0].settings.visibility).toBe('PRIVATE')
  })

  it('keeps a person’s own default profile under its name', () => {
    const rows = settingsRows({
      profiles: [profile('p1', 'Blog'), profile('p2', 'Work')],
      defaultProfileId: 'p2',
      accountOptions: {},
    })
    expect(rows[0]).toMatchObject({ name: 'Work', isDefault: true })
    expect(isPlainDefault(rows[0])).toBe(false)
  })

  it('adds nothing to a profile’s name', () => {
    // No "(profile)" or "(default)": a name is shown as it was saved.
    const rows = settingsRows({
      profiles: [profile('p1', 'Default'), profile('p2', 'Work')],
      defaultProfileId: 'p2',
      accountOptions: {},
    })
    expect(rows.map(({ name }) => name)).toEqual(['Work', 'Default'])
    expect(rows.every(({ name }) => !name.includes('('))).toBe(true)
  })

  it('is only edited when it is the Default alone', () => {
    const named = profile('p1', 'Work')
    const made = profile('p2', 'Default')
    expect(isPlainDefault({ profile: null, isDefault: true })).toBe(true)
    expect(isPlainDefault({ profile: made, isDefault: true })).toBe(true)
    expect(isPlainDefault({ profile: named, isDefault: true })).toBe(false)
    expect(isPlainDefault({ profile: made, isDefault: false })).toBe(false)
  })
})

describe('what deleting a profile says', () => {
  it('lists names in words', () => {
    expect(namesInWords([])).toBe('')
    expect(namesInWords(['ShareX'])).toBe('ShareX')
    expect(namesInWords(['ShareX', 'CI'])).toBe('ShareX and CI')
    expect(namesInWords(['ShareX', 'CI', 'Blog'])).toBe('ShareX, CI and Blog')
    expect(namesInWords(['ShareX', 'CI', 'Blog', 'Phone'])).toBe(
      'ShareX, CI and 2 more'
    )
  })

  it('says only that files stay when nothing uses the profile', () => {
    expect(
      deleteConsequences({
        usedBy: [],
        isDefault: false,
        account: UPLOAD_DEFAULTS,
        canShare: true,
      })
    ).toEqual(['Files already uploaded stay as they are.'])
  })

  it('says the connections bound to it keep its settings', () => {
    const lines = (...names: string[]) =>
      deleteConsequences({
        usedBy: names.map((name, index) => ({ id: `t${index}`, name })),
        isDefault: false,
        account: UPLOAD_DEFAULTS,
        canShare: true,
      })
    expect(lines('ShareX')).toEqual([
      'ShareX keeps these settings.',
      'Files already uploaded stay as they are.',
    ])
    expect(lines('ShareX', 'Blog uploader')[0]).toBe(
      'ShareX and Blog uploader keep these settings.'
    )
    expect(lines('ShareX', 'CI', 'Blog', 'Phone')[0]).toBe(
      'ShareX, CI and 2 more keep these settings.'
    )
    // Nothing falls back to the Default any more.
    expect(lines('ShareX').join(' ')).not.toContain('instead')
  })

  it('says what new uploads get only when it was the default', () => {
    const lines = deleteConsequences({
      usedBy: [{ id: 't1', name: 'ShareX' }],
      isDefault: true,
      account: { ...UPLOAD_DEFAULTS, expiration: 'WEEK' },
      canShare: true,
    })
    expect(lines).toEqual([
      'ShareX keeps these settings.',
      'New uploads will be Public · Deleted after 1 week · Unfiled.',
      'Files already uploaded stay as they are.',
    ])
    expect(lines.join(' ')).not.toContain('—')
  })

  it('says private for a role that cannot share', () => {
    expect(
      deleteConsequences({
        usedBy: [],
        isDefault: true,
        account: UPLOAD_DEFAULTS,
        canShare: false,
      })[0]
    ).toBe('New uploads will be Private · Never expires · Unfiled.')
  })
})

describe('the account’s own defaults, for a role without upload profiles', () => {
  it('holds only what differs from Flare’s defaults', () => {
    expect(accountDefaultsOptions(account)).toEqual({})
    expect(
      accountDefaultsOptions({
        randomizeFileUrls: true,
        defaultFileExpiration: 'DAY',
        defaultFileExpirationAction: 'SET_PRIVATE',
      })
    ).toEqual({
      expiration: 'DAY',
      expiryAction: 'SET_PRIVATE',
      randomizeFileUrls: true,
    })
    // An action saved without an expiry is not a setting yet.
    expect(
      accountDefaultsOptions({
        ...account,
        defaultFileExpiration: 'DISABLED',
        defaultFileExpirationAction: 'SET_PRIVATE',
      })
    ).toEqual({})
  })

  it('keeps the saved action underneath, so an expiry starts from it', () => {
    expect(accountDefaultsBase(account)).toEqual(UPLOAD_DEFAULTS)
    expect(
      accountDefaultsBase({
        ...account,
        defaultFileExpirationAction: 'SET_PRIVATE',
      }).expiryAction
    ).toBe('SET_PRIVATE')
  })

  it('writes nothing when nothing changed', () => {
    expect(accountDefaultsPatch(account, {})).toBeNull()
    const saved = {
      randomizeFileUrls: true,
      defaultFileExpiration: 'DAY' as const,
      defaultFileExpirationAction: 'DELETE' as const,
    }
    expect(
      accountDefaultsPatch(saved, accountDefaultsOptions(saved))
    ).toBeNull()
  })

  it('writes only the columns that changed', () => {
    expect(accountDefaultsPatch(account, { randomizeFileUrls: true })).toEqual({
      randomizeFileUrls: true,
    })
    expect(
      accountDefaultsPatch(account, {
        expiration: 'WEEK',
        expiryAction: 'DELETE',
      })
    ).toEqual({
      defaultFileExpiration: 'WEEK',
      defaultFileExpirationAction: 'DELETE',
    })
    expect(
      accountDefaultsPatch(
        {
          randomizeFileUrls: false,
          defaultFileExpiration: 'WEEK',
          defaultFileExpirationAction: 'DELETE',
        },
        { expiration: 'WEEK', expiryAction: 'SET_PRIVATE' }
      )
    ).toEqual({ defaultFileExpirationAction: 'SET_PRIVATE' })
  })

  it('goes back to Never and original names, leaving the action as saved', () => {
    expect(
      accountDefaultsPatch(
        {
          randomizeFileUrls: true,
          defaultFileExpiration: 'WEEK',
          defaultFileExpirationAction: 'SET_PRIVATE',
        },
        {}
      )
    ).toEqual({ defaultFileExpiration: 'DISABLED', randomizeFileUrls: false })
  })

  it('never writes a setting the account does not hold', () => {
    const patch = accountDefaultsPatch(account, {
      visibility: 'PRIVATE',
      tagIds: ['t1'],
      folderId: 'f1',
      shareStyle: 'minimal',
      randomizeFileUrls: true,
    })
    expect(patch).toEqual({ randomizeFileUrls: true })
  })
})

describe('a profile read from an exported file', () => {
  const file = uploadRecipe({
    name: 'Blog shots',
    options: {
      visibility: 'PRIVATE',
      expiration: 'WEEK',
      tagIds: ['t1', 't2', 't3'],
      folderId: 'f1',
    },
  })

  it('keeps everything the account has', () => {
    expect(
      profileFromFile(file, { tagIds: ['t1', 't2', 't3'], folderIds: ['f1'] })
    ).toEqual({ name: 'Blog shots', options: file.profile.options, left: null })
  })

  it('leaves out tags and a folder from another account, and says so', () => {
    const read = profileFromFile(file, { tagIds: ['t2'], folderIds: [] })
    expect(read.options).toEqual({
      visibility: 'PRIVATE',
      expiration: 'WEEK',
      tagIds: ['t2'],
    })
    expect(read.left).toBe(
      'Left out 2 tags and the folder, which aren’t in your account.'
    )
  })

  it('says nothing about tags when every tag was left out', () => {
    const read = profileFromFile(file, { tagIds: [], folderIds: ['f1'] })
    expect(read.options).toEqual({
      visibility: 'PRIVATE',
      expiration: 'WEEK',
      folderId: 'f1',
    })
    expect(read.left).toBe('Left out 3 tags, which aren’t in your account.')
    // A file that itself lists no tags keeps saying so.
    const none = uploadRecipe({ name: 'Bare', options: { tagIds: [] } })
    expect(
      profileFromFile(none, { tagIds: [], folderIds: [] }).options
    ).toEqual({ tagIds: [] })
  })

  it('words one thing left out in the singular', () => {
    expect(
      profileFromFile(file, { tagIds: ['t1', 't2'], folderIds: ['f1'] }).left
    ).toBe('Left out 1 tag, which isn’t in your account.')
    expect(
      profileFromFile(file, { tagIds: ['t1', 't2', 't3'], folderIds: [] }).left
    ).toBe('Left out the folder, which isn’t in your account.')
  })

  it('leaves a list that has not loaded for the server to judge', () => {
    const read = profileFromFile(file, { tagIds: null, folderIds: null })
    expect(read.options).toEqual(file.profile.options)
    expect(read.left).toBeNull()
  })

  it('keeps "no folder" as the file states it', () => {
    const none = uploadRecipe({ name: 'Loose', options: { folderId: null } })
    expect(
      profileFromFile(none, { tagIds: [], folderIds: [] }).options
    ).toEqual({ folderId: null })
  })

  it('refuses a file that is not an exported profile', () => {
    expect(() =>
      profileFromFile({ name: 'x' }, { tagIds: null, folderIds: null })
    ).toThrow()
    expect(() =>
      profileFromFile(
        { ...file, version: 2 },
        { tagIds: null, folderIds: null }
      )
    ).toThrow()
    expect(() =>
      profileFromFile(
        { ...file, profile: { name: '', options: {} } },
        { tagIds: null, folderIds: null }
      )
    ).toThrow()
  })
})
