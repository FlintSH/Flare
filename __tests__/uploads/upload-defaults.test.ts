import { describe, expect, it } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_CONFIG, type FlareConfig } from '@/lib/config'
import {
  type AccountUploadDefaults,
  accountUploadOptions,
  effectiveUploadRevision,
  withUsableExpiry,
} from '@/lib/uploads/effective-settings'
import { describeUploadDefaults } from '@/lib/uploads/instance-defaults'
import { applyUploadOverrides } from '@/lib/uploads/options'
import { mergeUploadOptions } from '@/lib/uploads/schema'
import { profileStart } from '@/lib/uploads/usable-expiry'

type Defaults = FlareConfig['settings']['general']['storage']['uploadDefaults']

function config(defaults: Partial<Defaults> = {}): FlareConfig {
  const next = structuredClone(DEFAULT_CONFIG)
  Object.assign(next.settings.general.storage.uploadDefaults, defaults)
  return next
}

/** An account that leaves every upload default to the instance. */
const following: AccountUploadDefaults = {
  randomizeFileUrls: null,
  defaultFileExpiration: null,
  defaultFileExpirationAction: null,
  defaultFileVisibility: null,
}

const sharer = { permissions: ['files.share'] }
const deleter = { permissions: ['files.delete', 'files.share'] }

describe('the instance’s upload defaults', () => {
  it('start as Flare’s built-in defaults, so upgrading changes nothing', () => {
    expect(DEFAULT_CONFIG.settings.general.storage.uploadDefaults).toEqual({
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
      expiryAction: 'DELETE',
      randomizeFileUrls: false,
    })
  })

  it('apply to every default an account leaves to the instance', () => {
    expect(
      accountUploadOptions(
        following,
        config({
          visibility: 'PRIVATE',
          randomizeFileUrls: true,
          expiration: 'WEEK',
          expiryAction: 'SET_PRIVATE',
        })
      )
    ).toMatchObject({
      visibility: 'PRIVATE',
      randomizeFileUrls: true,
      expiration: 'WEEK',
      expiryAction: 'SET_PRIVATE',
      expiryFromInstance: true,
    })
  })

  it('give way to what an account chose, one default at a time', () => {
    expect(
      accountUploadOptions(
        {
          ...following,
          defaultFileVisibility: 'PUBLIC',
          defaultFileExpiration: 'DISABLED',
        },
        config({ visibility: 'PRIVATE', expiration: 'WEEK' })
      )
    ).toMatchObject({
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
      expiryFromInstance: false,
    })
  })

  it('count an expiry as the account’s once it chose either its length or its action', () => {
    expect(
      accountUploadOptions(
        { ...following, defaultFileExpirationAction: 'DELETE' },
        config({ expiration: 'WEEK' })
      ).expiryFromInstance
    ).toBe(false)
  })
})

describe('an instance expiry the uploader can’t use', () => {
  const now = new Date('2026-12-06T12:00:00.000Z')
  const weekDelete = accountUploadOptions(
    following,
    config({ expiration: 'WEEK', expiryAction: 'DELETE' })
  )
  const settle = (
    profile: Parameters<typeof mergeUploadOptions>[1],
    request: Parameters<typeof mergeUploadOptions>[2],
    access: { permissions: string[] }
  ) =>
    withUsableExpiry(
      mergeUploadOptions(weekDelete, profile, request, now),
      access
    )

  it('means no expiry while nothing chose another', () => {
    // Deleting needs files.delete, which this role lacks.
    expect(settle({}, {}, sharer)).toMatchObject({
      expiration: 'DISABLED',
      expiresAt: null,
    })
    expect(settle({}, {}, deleter)).toMatchObject({ expiration: 'WEEK' })
  })

  it('keeps its length when a profile or request chooses only an action this role can use', () => {
    // A week, then made private: sharing is enough.
    expect(settle({ expiryAction: 'SET_PRIVATE' }, {}, sharer)).toMatchObject({
      expiration: 'WEEK',
      expiryAction: 'SET_PRIVATE',
      expiryFromInstance: false,
    })
    expect(settle({}, { expiryAction: 'SET_PRIVATE' }, sharer)).toMatchObject({
      expiration: 'WEEK',
      expiryAction: 'SET_PRIVATE',
    })
  })

  it('stays when someone chose it, so publishing refuses it as before', () => {
    expect(settle({}, { expiryAction: 'DELETE' }, sharer)).toMatchObject({
      expiration: 'WEEK',
      expiryAction: 'DELETE',
      expiryFromInstance: false,
    })
    expect(settle({ expiration: 'DAY' }, {}, sharer)).toMatchObject({
      expiration: 'DAY',
      expiryFromInstance: false,
    })
    expect(
      withUsableExpiry(
        accountUploadOptions(
          { ...following, defaultFileExpiration: 'DAY' },
          config()
        ),
        sharer
      )
    ).toMatchObject({ expiration: 'DAY' })
  })
})

describe('where an upload’s expiry came from', () => {
  const now = new Date('2026-12-06T12:00:00.000Z')
  const fromInstance = accountUploadOptions(
    following,
    config({ expiration: 'WEEK' })
  )

  it('is the instance only while no profile or request chose one', () => {
    expect(
      mergeUploadOptions(fromInstance, {}, {}, now).expiryFromInstance
    ).toBe(true)
    for (const [profile, request] of [
      [{ expiration: 'DAY' }, {}],
      [{ expiryAction: 'SET_PRIVATE' }, {}],
      [{}, { expiration: 'HOUR' }],
      [{}, { expiryAction: 'DELETE' }],
      [{}, { expiresAt: '2026-12-07T12:00:00.000Z' }],
    ] as const)
      expect(
        mergeUploadOptions(fromInstance, profile, request, now)
          .expiryFromInstance
      ).toBe(false)
  })

  it('stays the instance through form fields that leave the expiry alone', () => {
    const user = { permissions: [] } as unknown as AuthenticatedUser
    const resolved = mergeUploadOptions(fromInstance, {}, {}, now)
    expect(
      applyUploadOverrides(user, resolved, { visibility: 'PRIVATE' })
        .expiryFromInstance
    ).toBe(true)
    for (const override of [
      { expiration: 'DAY' },
      { expiryAction: 'DELETE' },
    ] as const)
      expect(
        applyUploadOverrides(user, resolved, override).expiryFromInstance
      ).toBe(false)
  })
})

describe('the Everyone role’s summary of the defaults', () => {
  it('says what a new upload starts as', () => {
    expect(
      describeUploadDefaults(config().settings.general.storage.uploadDefaults)
    ).toBe('Public, original names, kept until deleted')
    expect(
      describeUploadDefaults({
        visibility: 'PRIVATE',
        randomizeFileUrls: true,
        expiration: 'WEEK',
        expiryAction: 'SET_PRIVATE',
      })
    ).toBe('Private, random names, made private after a week')
  })
})

describe('what an upload with a profile starts from', () => {
  const weekDelete = accountUploadOptions(
    following,
    config({ expiration: 'WEEK', expiryAction: 'DELETE' })
  )

  it('is no expiry when the instance’s action is one the role can’t use', () => {
    expect(profileStart(weekDelete, {}, sharer)).toMatchObject({
      expiration: 'DISABLED',
    })
    expect(
      profileStart(weekDelete, { visibility: 'PRIVATE' }, sharer)
    ).toMatchObject({ expiration: 'DISABLED', visibility: 'PRIVATE' })
    expect(profileStart(weekDelete, {}, deleter)).toMatchObject({
      expiration: 'WEEK',
      expiryAction: 'DELETE',
    })
  })

  it('keeps the instance’s length when the profile picks an action the role can use', () => {
    expect(
      profileStart(weekDelete, { expiryAction: 'SET_PRIVATE' }, sharer)
    ).toMatchObject({ expiration: 'WEEK', expiryAction: 'SET_PRIVATE' })
  })

  it('keeps an expiry the profile chose, so publishing refuses it', () => {
    expect(
      profileStart(weekDelete, { expiration: 'DAY' }, sharer)
    ).toMatchObject({ expiration: 'DAY', expiryAction: 'DELETE' })
  })

  it('carries no bookkeeping fields to the page', () => {
    const start = profileStart(weekDelete, {}, sharer)
    expect(start).not.toHaveProperty('expiryFromInstance')
    expect(start).not.toHaveProperty('expiresAt')
  })
})

describe('a profile’s reviewed revision', () => {
  const weekDelete = accountUploadOptions(
    following,
    config({ expiration: 'WEEK', expiryAction: 'DELETE' })
  )
  const revision = (access: { permissions: string[] }) =>
    effectiveUploadRevision('user-1', 'profile-1', weekDelete, {}, access)

  it('changes when losing a permission changes the instance expiry it gets', () => {
    expect(revision(deleter)).not.toBe(revision(sharer))
  })

  it('stays put when a permission change leaves the outcome alone', () => {
    const own = accountUploadOptions(
      { ...following, defaultFileExpiration: 'DISABLED' },
      config({ expiration: 'WEEK' })
    )
    expect(
      effectiveUploadRevision('user-1', 'profile-1', own, {}, deleter)
    ).toBe(effectiveUploadRevision('user-1', 'profile-1', own, {}, sharer))
  })
})
