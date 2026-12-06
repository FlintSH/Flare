import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import { FEATURES, switchedOffPermissions } from '@/lib/features'
import { FeatureOffError, assertFeature } from '@/lib/features/server'
import { settingsPatchFor } from '@/lib/mcp/tools/instance'
import { allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { settingsPatchAllowed } from '@/lib/permissions/settings'

const allOn = DEFAULT_CONFIG.settings.general.features
const off = (...names: (typeof FEATURES)[number][]) => ({
  ...allOn,
  ...Object.fromEntries(names.map((name) => [name, false])),
})
const configWith = (features: typeof allOn) => {
  const config = structuredClone(DEFAULT_CONFIG)
  config.settings.general.features = features
  return config
}

describe('feature switches', () => {
  it('start on, so upgrading changes nothing', () => {
    expect(allOn).toEqual({
      pastes: true,
      shortLinks: true,
      folderSharing: true,
      webhooks: true,
    })
    expect(switchedOffPermissions(allOn)).toEqual([])
  })

  it('hide the creating permission of each feature that is off, except webhooks', () => {
    expect(
      switchedOffPermissions(
        off('pastes', 'shortLinks', 'folderSharing', 'webhooks')
      )
    ).toEqual(['pastes.create', 'links.create', 'folders.share'])
  })

  it('make a switched-off permission read as missing, administrators included', () => {
    const admin = { permissions: ['administrator'] }
    expect(hasPermission(admin, 'pastes.create')).toBe(true)
    const switchedOff = switchedOffPermissions(off('pastes'))
    expect(hasPermission({ ...admin, switchedOff }, 'pastes.create')).toBe(
      false
    )
    expect(allows({ ...admin, switchedOff }, 'createPaste')).toBe(false)
    // Only that permission: the rest of the role is untouched.
    expect(hasPermission({ ...admin, switchedOff }, 'files.upload')).toBe(true)
  })

  it('refuse with a 403 that names the feature, in words that fit it', async () => {
    const refusal = (await assertFeature(
      'folderSharing',
      configWith(off('folderSharing'))
    ).catch((error: unknown) => error)) as FeatureOffError
    expect(refusal).toBeInstanceOf(FeatureOffError)
    expect(refusal.status).toBe(403)
    expect(refusal.message).toBe(
      'Folder sharing is turned off on this instance.'
    )
    expect(refusal.body).toEqual({
      code: 'feature_off',
      feature: 'folderSharing',
    })
    await expect(
      assertFeature('shortLinks', configWith(off('shortLinks')))
    ).rejects.toThrow('Short links are turned off on this instance.')
    await expect(
      assertFeature('shortLinks', configWith(off('pastes')))
    ).resolves.toBeUndefined()
  })

  it('are changed with settings.general, in Settings and through MCP', () => {
    expect(
      settingsPatchAllowed(
        { permissions: ['settings.general'] },
        { general: { features: { pastes: false } } }
      )
    ).toBe(true)
    expect(
      settingsPatchAllowed(
        { permissions: ['settings.storage'] },
        { general: { features: { pastes: false } } }
      )
    ).toBe(false)
    expect(
      settingsPatchFor({ features: { short_links: false, webhooks: false } })
    ).toEqual({
      general: { features: { shortLinks: false, webhooks: false } },
    })
  })
})
