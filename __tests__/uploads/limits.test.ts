import { describe, expect, it } from 'vitest'

import type { FlareConfig } from '@/lib/config'
import { EVERYONE_ROLE, roleLimitsRefusal } from '@/lib/permissions/policy'
import { uploadCapacity } from '@/lib/uploads/capacity'
import { accountLimits, describeLimits } from '@/lib/uploads/limits'

const MB = 1024 ** 2
const GB = 1024 * MB

function config({
  cap = { value: 1, unit: 'GB' },
  everyone = null as { value: number; unit: 'MB' | 'GB' } | null,
  quota = null as { value: number; unit: string } | null,
} = {}) {
  return {
    settings: {
      general: {
        storage: {
          maxUploadSize: cap,
          everyoneUploadSize: everyone,
          quotas: {
            enabled: quota !== null,
            default: quota ?? { value: 10, unit: 'GB' },
          },
        },
      },
    },
  } as unknown as FlareConfig
}

let next = 0
function role(
  name: string,
  limits: {
    maxUploadMb?: number | null
    storageQuotaMb?: number | null
    unlimitedStorage?: boolean
  } = {},
  position = 10
) {
  return {
    name,
    systemKey: null,
    position: position + next++ * 0,
    maxUploadMb: limits.maxUploadMb ?? null,
    storageQuotaMb: limits.storageQuotaMb ?? null,
    unlimitedStorage: limits.unlimitedStorage ?? false,
  }
}
const everyoneRow = {
  ...role('Everyone', { maxUploadMb: 1, storageQuotaMb: 1 }, 0),
  systemKey: EVERYONE_ROLE,
}

describe('account limits', () => {
  it('gives an account with no other roles Everyone’s, which start at the instance maximum', () => {
    expect(accountLimits(config(), { roles: [everyoneRow] })).toEqual({
      fileBytes: GB,
      fileSource: { kind: 'instance' },
      quotaBytes: null,
      quotaSource: { kind: 'everyone' },
    })
    expect(
      accountLimits(
        config({
          everyone: { value: 25, unit: 'MB' },
          quota: { value: 1, unit: 'GB' },
        }),
        { roles: [everyoneRow] }
      )
    ).toEqual({
      fileBytes: 25 * MB,
      fileSource: { kind: 'everyone' },
      quotaBytes: GB,
      quotaSource: { kind: 'everyone' },
    })
  })

  it('lets another role replace Everyone’s, lower or higher', () => {
    const settings = config({
      everyone: { value: 25, unit: 'MB' },
      quota: { value: 1, unit: 'GB' },
    })
    const guests = role('Guests', { maxUploadMb: 5, storageQuotaMb: 100 })
    expect(accountLimits(settings, { roles: [guests] })).toMatchObject({
      fileBytes: 5 * MB,
      fileSource: { kind: 'role', name: 'Guests' },
      quotaBytes: 100 * MB,
    })
    const trusted = role('Trusted', {
      maxUploadMb: 500,
      storageQuotaMb: 20 * 1024,
    })
    expect(accountLimits(settings, { roles: [trusted] })).toMatchObject({
      fileBytes: 500 * MB,
      quotaBytes: 20 * GB,
      quotaSource: { kind: 'role', name: 'Trusted' },
    })
  })

  it('takes the most generous of several roles, each limit on its own', () => {
    const settings = config({ quota: { value: 1, unit: 'GB' } })
    const limits = accountLimits(settings, {
      roles: [
        role('Big files', { maxUploadMb: 800 }),
        role('Lots of space', { maxUploadMb: 50, storageQuotaMb: 50 * 1024 }),
        role('Small', { storageQuotaMb: 10 }),
      ],
    })
    expect(limits).toMatchObject({
      fileBytes: 800 * MB,
      fileSource: { kind: 'role', name: 'Big files' },
      quotaBytes: 50 * GB,
      quotaSource: { kind: 'role', name: 'Lots of space' },
    })
    // A role that leaves a limit to Everyone takes no part in it.
    expect(
      accountLimits(settings, {
        roles: [role('Plain'), role('Small', { storageQuotaMb: 10 })],
      }).quotaBytes
    ).toBe(10 * MB)
  })

  it('never lets a file go above the instance maximum', () => {
    const limits = accountLimits(config({ cap: { value: 100, unit: 'MB' } }), {
      roles: [role('Trusted', { maxUploadMb: 500 })],
    })
    expect(limits.fileBytes).toBe(100 * MB)
    expect(limits.fileSource).toEqual({ kind: 'instance' })
  })

  it('lifts the storage limit for unlimited roles and for quota bypass, never the file limit', () => {
    const settings = config({
      everyone: { value: 25, unit: 'MB' },
      quota: { value: 1, unit: 'GB' },
    })
    expect(
      accountLimits(settings, {
        roles: [
          role('Sized', { storageQuotaMb: 99 * 1024 }),
          role('Unlimited', { unlimitedStorage: true }),
        ],
      })
    ).toMatchObject({
      fileBytes: 25 * MB,
      quotaBytes: null,
      quotaSource: { kind: 'role', name: 'Unlimited' },
    })
    for (const permissions of [['quotas.bypass'], ['administrator']])
      expect(accountLimits(settings, { permissions, roles: [] })).toMatchObject(
        {
          fileBytes: 25 * MB,
          quotaBytes: null,
          quotaSource: { kind: 'exempt' },
        }
      )
  })

  it('counts what is left from the account’s own quota', () => {
    const capacity = uploadCapacity(
      config({ quota: { value: 1, unit: 'GB' } }),
      { roles: [role('Trusted', { storageQuotaMb: 2048 })] },
      1024
    )
    expect(capacity.quotaBytes).toBe(GB)
    expect(capacity.quotaTotalBytes).toBe(2 * GB)
  })

  it('says the limits and where they come from in one line', () => {
    expect(
      describeLimits({
        fileBytes: 500 * MB,
        fileSource: { kind: 'role', name: 'Trusted' },
        quotaBytes: 20 * GB,
        quotaSource: { kind: 'everyone' },
      })
    ).toBe(
      'Files up to 500 MB (from Trusted) · 20 GB of storage (from Everyone)'
    )
    expect(
      describeLimits({
        fileBytes: GB,
        fileSource: { kind: 'instance' },
        quotaBytes: null,
        quotaSource: { kind: 'exempt' },
      })
    ).toBe('Files up to 1 GB (instance maximum) · no storage limit')
    expect(
      describeLimits({
        fileBytes: 25 * MB,
        fileSource: { kind: 'everyone' },
        quotaBytes: 10 * GB,
        quotaSource: { kind: 'everyone' },
      })
    ).toBe('From Everyone: files up to 25 MB · 10 GB of storage')
    expect(
      describeLimits({
        fileBytes: 100 * MB,
        fileSource: { kind: 'instance' },
        quotaBytes: null,
        quotaSource: { kind: 'role', name: 'Trusted' },
      })
    ).toBe(
      'Files up to 100 MB (instance maximum) · no storage limit (from Trusted)'
    )
  })
})

describe('changing role limits', () => {
  const none = {
    maxUploadMb: null,
    storageQuotaMb: null,
    unlimitedStorage: false,
  }
  const admin = { permissions: ['administrator'] }
  const manager = { permissions: ['roles.manage'] }
  const plain = { systemKey: null }

  it('lets only an administrator change another role’s limits', () => {
    const raised = { ...none, maxUploadMb: 500 }
    expect(roleLimitsRefusal(admin, plain, none, raised)).toBeNull()
    expect(roleLimitsRefusal(manager, plain, none, raised)).toMatch(
      /Only an administrator/
    )
    // Saving a role without touching its limits needs no more than before.
    expect(roleLimitsRefusal(manager, plain, raised, raised)).toBeNull()
    // A size kept alongside unlimited storage is the same limit.
    expect(
      roleLimitsRefusal(
        manager,
        plain,
        { ...none, unlimitedStorage: true },
        { ...none, unlimitedStorage: true, storageQuotaMb: 5 }
      )
    ).toBeNull()
  })

  it('keeps Everyone’s limits in the instance settings', () => {
    expect(
      roleLimitsRefusal(admin, { systemKey: EVERYONE_ROLE }, none, {
        ...none,
        storageQuotaMb: 10,
      })
    ).toMatch(/Settings/)
  })
})
