import { describe, expect, it } from 'vitest'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { DEFAULT_CONFIG, type FlareConfig } from '@/lib/config'
import {
  type AccountUploadDefaults,
  accountUploadOptions,
} from '@/lib/uploads/effective-settings'
import { describeUploadDefaults } from '@/lib/uploads/instance-defaults'
import { applyUploadOverrides } from '@/lib/uploads/options'
import { mergeUploadOptions } from '@/lib/uploads/schema'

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
        }),
        sharer
      )
    ).toMatchObject({
      visibility: 'PRIVATE',
      randomizeFileUrls: true,
      expiration: 'WEEK',
      expiryAction: 'SET_PRIVATE',
      expirationFromInstance: true,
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
        config({ visibility: 'PRIVATE', expiration: 'WEEK' }),
        deleter
      )
    ).toMatchObject({
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
      expirationFromInstance: false,
    })
  })

  it('mean no expiry for an account whose role can’t use the instance’s action', () => {
    // Deleting needs files.delete, which this role lacks.
    expect(
      accountUploadOptions(following, config({ expiration: 'DAY' }), sharer)
    ).toMatchObject({ expiration: 'DISABLED', expirationFromInstance: true })
    expect(
      accountUploadOptions(following, config({ expiration: 'DAY' }), deleter)
    ).toMatchObject({ expiration: 'DAY' })
  })

  it('keep an expiry the account chose, so publishing can refuse it as before', () => {
    expect(
      accountUploadOptions(
        { ...following, defaultFileExpiration: 'DAY' },
        config(),
        sharer
      )
    ).toMatchObject({ expiration: 'DAY', expirationFromInstance: false })
  })
})

describe('where an upload’s expiry came from', () => {
  const now = new Date('2026-12-06T12:00:00.000Z')
  const fromInstance = accountUploadOptions(
    following,
    config({ expiration: 'WEEK' }),
    deleter
  )

  it('is the instance only while no profile or request chose one', () => {
    expect(
      mergeUploadOptions(fromInstance, {}, {}, now).expiryFromInstance
    ).toBe(true)
    expect(
      mergeUploadOptions(fromInstance, { expiration: 'DAY' }, {}, now)
        .expiryFromInstance
    ).toBe(false)
    expect(
      mergeUploadOptions(fromInstance, {}, { expiration: 'HOUR' }, now)
        .expiryFromInstance
    ).toBe(false)
    expect(
      mergeUploadOptions(
        fromInstance,
        {},
        { expiresAt: '2026-12-07T12:00:00.000Z' },
        now
      ).expiryFromInstance
    ).toBe(false)
  })

  it('stays the instance through form fields that leave the expiry alone', () => {
    const user = { permissions: [] } as unknown as AuthenticatedUser
    const resolved = mergeUploadOptions(fromInstance, {}, {}, now)
    expect(
      applyUploadOverrides(user, resolved, { visibility: 'PRIVATE' })
        .expiryFromInstance
    ).toBe(true)
    expect(
      applyUploadOverrides(user, resolved, { expiration: 'DAY' })
        .expiryFromInstance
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
