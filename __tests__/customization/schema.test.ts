import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import {
  DEFAULT_APPEARANCE,
  DEFAULT_CUSTOMIZATION,
  appearanceDocumentSchema,
  appearancePackSchema,
  readPersonalAppearance,
  resolveShareStyle,
} from '@/lib/customization/schema'
import {
  exportAppearancePack,
  transitionAppearance,
} from '@/lib/customization/state'
import { themeStyles } from '@/lib/customization/theme'
import { renderEmbedCard } from '@/lib/embeds/card'
import { instanceEmbedCard } from '@/lib/embeds/schema'

describe('appearance migration and portable packs', () => {
  it('preserves legacy appearance while adding disabled studio defaults', () => {
    const legacy = structuredClone(DEFAULT_CONFIG)
    delete (legacy.settings as Partial<typeof legacy.settings>).customization
    legacy.settings.appearance.customColors.primary = '120 50% 50%'
    legacy.settings.advanced.customCSS = '.special { color: hotpink }'
    const migrated = configSchema.parse(legacy)
    expect(migrated.settings.appearance).toEqual(legacy.settings.appearance)
    expect(migrated.settings.advanced).toEqual(legacy.settings.advanced)
    expect(migrated.settings.customization.published.theme.enabled).toBe(false)
    expect(migrated.settings.customization.published.sharing.defaultStyle).toBe(
      'framed'
    )
    expect(
      migrated.settings.customization.published.sharing.showFooter
    ).toBeNull()
  })

  it('round-trips a pack through a draft without changing the published design', () => {
    const design = structuredClone(DEFAULT_APPEARANCE)
    design.brand.name = 'Orbit'
    design.theme.enabled = true
    design.theme.dark.primary = '#a78bfa'
    const pack = appearancePackSchema.parse(
      // react-doctor-disable-next-line react-doctor/no-json-parse-stringify-clone -- a pack is imported from its downloaded JSON text
      JSON.parse(JSON.stringify(exportAppearancePack(design)))
    )
    const imported = transitionAppearance(DEFAULT_CUSTOMIZATION, {
      action: 'import',
      revision: 0,
      pack,
    })
    expect(imported.draft).toEqual(design)
    expect(imported.published).toEqual(DEFAULT_APPEARANCE)
    expect(imported.previous).toBeNull()
  })

  it('rejects credentials, executable fields, unknown versions and externally fetched logos', () => {
    const pack = exportAppearancePack(DEFAULT_APPEARANCE)
    expect(
      appearancePackSchema.safeParse({ ...pack, password: 'secret' }).success
    ).toBe(false)
    expect(
      appearancePackSchema.safeParse({ ...pack, version: 2 }).success
    ).toBe(false)
    expect(
      appearancePackSchema.safeParse({
        ...pack,
        appearance: {
          ...pack.appearance,
          customHead: '<script>alert(1)</script>',
        },
      }).success
    ).toBe(false)
    for (const logoLight of [
      'https://example.com/tracker.png',
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:image/png;base64,PHN2Zz4=',
    ]) {
      expect(
        appearanceDocumentSchema.safeParse({
          ...DEFAULT_APPEARANCE,
          brand: { ...DEFAULT_APPEARANCE.brand, logoLight },
        }).success
      ).toBe(false)
    }
    expect(
      appearanceDocumentSchema.safeParse({
        ...DEFAULT_APPEARANCE,
        theme: {
          ...DEFAULT_APPEARANCE.theme,
          dark: {
            ...DEFAULT_APPEARANCE.theme.dark,
            primary: '</style><script>alert(1)</script>',
          },
        },
      }).success
    ).toBe(false)
  })

  it('requires valid template placeholders and bounds presentation settings', () => {
    const design = structuredClone(DEFAULT_APPEARANCE)
    design.sharing.titleTemplate = '{{filename}} · {{instanceName}}'
    expect(appearanceDocumentSchema.safeParse(design).success).toBe(true)
    for (const titleTemplate of [
      '{{password}}',
      '{{user.email}}',
      '{{filename}',
      '{filename}',
    ]) {
      expect(
        appearanceDocumentSchema.safeParse({
          ...design,
          sharing: { ...design.sharing, titleTemplate },
        }).success
      ).toBe(false)
    }
    expect(
      appearanceDocumentSchema.safeParse({
        ...design,
        theme: { ...design.theme, radius: -1 },
      }).success
    ).toBe(false)
  })
})

describe('appearance publication', () => {
  it('publishes atomically, retains a prior revision, and can restore it', () => {
    const document = structuredClone(DEFAULT_APPEARANCE)
    document.brand.name = 'Orbit'
    const saved = transitionAppearance(DEFAULT_CUSTOMIZATION, {
      action: 'save',
      revision: 0,
      document,
    })
    const published = transitionAppearance(
      saved,
      { action: 'publish', revision: 1, document },
      '2026-09-13T10:00:00.000Z'
    )
    expect(published.published.brand.name).toBe('Orbit')
    expect(published.draft).toBeNull()
    expect(published.previous).toEqual(DEFAULT_APPEARANCE)
    const restored = transitionAppearance(published, {
      action: 'restore',
      revision: 2,
    })
    expect(restored.published).toEqual(DEFAULT_APPEARANCE)
    expect(restored.previous?.brand.name).toBe('Orbit')
    expect(restored.revision).toBe(3)
  })

  it('rejects stale saves and restores without history', () => {
    expect(() =>
      transitionAppearance(
        { ...DEFAULT_CUSTOMIZATION, revision: 2 },
        { action: 'save', revision: 1, document: DEFAULT_APPEARANCE }
      )
    ).toThrow('another tab')
    expect(() =>
      transitionAppearance(DEFAULT_CUSTOMIZATION, {
        action: 'restore',
        revision: 0,
      })
    ).toThrow('no previous')
  })

  it('resets only the theme, publishes it, and keeps the old theme restorable', () => {
    const custom = structuredClone(DEFAULT_APPEARANCE)
    custom.brand.name = 'Orbit'
    custom.sharing.defaultStyle = 'delivery'
    custom.theme = {
      ...custom.theme,
      enabled: true,
      defaultMode: 'light',
      radius: 0,
      background: 'grid',
      font: 'mono',
      dark: { ...custom.theme.dark, primary: '#ff0000' },
    }
    const draft = structuredClone(custom)
    draft.brand.name = 'Orbit draft'
    const current = {
      ...DEFAULT_CUSTOMIZATION,
      revision: 4,
      published: custom,
      draft,
    }
    const reset = transitionAppearance(
      current,
      { action: 'reset-theme', revision: 4 },
      '2026-11-12T10:00:00.000Z'
    )
    expect(reset.revision).toBe(5)
    expect(reset.published.theme).toEqual(DEFAULT_APPEARANCE.theme)
    expect(reset.published.brand.name).toBe('Orbit')
    expect(reset.published.sharing.defaultStyle).toBe('delivery')
    expect(reset.draft?.theme).toEqual(DEFAULT_APPEARANCE.theme)
    expect(reset.draft?.brand.name).toBe('Orbit draft')
    expect(reset.previous).toEqual(custom)
    expect(reset.publishedAt).toBe('2026-11-12T10:00:00.000Z')
    const restored = transitionAppearance(reset, {
      action: 'restore',
      revision: 5,
    })
    expect(restored.published.theme.font).toBe('mono')
    expect(() =>
      transitionAppearance(current, { action: 'reset-theme', revision: 3 })
    ).toThrow('another tab')
  })

  it('discards only the draft', () => {
    const saved = transitionAppearance(DEFAULT_CUSTOMIZATION, {
      action: 'save',
      revision: 0,
      document: {
        ...DEFAULT_APPEARANCE,
        brand: { ...DEFAULT_APPEARANCE.brand, name: 'Unpublished' },
      },
    })
    expect(
      transitionAppearance(saved, { action: 'discard', revision: 1 }).published
    ).toEqual(DEFAULT_APPEARANCE)
  })
})

describe('share page details', () => {
  const parse = (sharing: object) =>
    appearanceDocumentSchema.parse({ ...DEFAULT_APPEARANCE, sharing }).sharing

  // Appearances and packs saved before the setting existed have no value
  // for it, and the notice is on unless an administrator turns it off.
  it('shows the expiration notice unless it is turned off', () => {
    expect(DEFAULT_APPEARANCE.sharing.showExpiry).toBe(true)
    const { showExpiry: _unset, ...earlier } = DEFAULT_APPEARANCE.sharing
    expect(parse(earlier).showExpiry).toBe(true)
    expect(parse({ ...earlier, showExpiry: false }).showExpiry).toBe(false)
  })

  // They have none for this one either, and it is off until an administrator
  // turns it on, so an upgrade never says on its own who used an agent.
  it('says that an AI agent uploaded a file only once that is turned on', () => {
    expect(DEFAULT_APPEARANCE.sharing.showAgent).toBe(false)
    const { showAgent: _unset, ...earlier } = DEFAULT_APPEARANCE.sharing
    expect(parse(earlier).showAgent).toBe(false)
    expect(parse({ ...earlier, showAgent: true }).showAgent).toBe(true)
  })
})

describe('public disclosure and personal scope', () => {
  it('omits hidden fields from both the default and a custom embed card', () => {
    const design = structuredClone(DEFAULT_APPEARANCE)
    design.sharing.showUploader = false
    design.sharing.showFilename = false
    design.sharing.showSize = false
    const file = {
      name: 'confidential.png',
      size: '123 MB',
      mimeType: 'image/png',
      uploader: 'Private Person',
      uploadedAt: new Date('2026-11-12T10:00:00Z'),
      views: 4,
    }
    const card = () =>
      renderEmbedCard(instanceEmbedCard(design.sharing), file, design)
    expect(JSON.stringify(card())).not.toMatch(
      /confidential|123 MB|Private Person/
    )
    expect(card()).toMatchObject({ title: 'Shared file', description: '' })
    design.sharing.titleTemplate =
      '{{instanceName}} {{filename}} {{uploader}} {{size}}'
    design.sharing.authorTemplate = '{{uploader}}'
    expect(card()).toMatchObject({ title: 'Flare Shared file', author: '' })
  })

  it('uses only supported file profile styles and keeps absent preferences inherited', () => {
    expect(resolveShareStyle({ shareStyle: 'minimal' }, 'framed')).toBe(
      'minimal'
    )
    expect(resolveShareStyle({ shareStyle: 'unknown' }, 'delivery')).toBe(
      'delivery'
    )
    expect(
      readPersonalAppearance({ uploadProfiles: { default: 'one' } })
    ).toEqual({ themeMode: 'inherit' })
    expect(
      readPersonalAppearance({ customization: { themeMode: 'light' } })
    ).toEqual({ themeMode: 'light' })
  })

  it('keeps legacy dark variables untouched and supports an explicit personal light choice', () => {
    const css = themeStyles(DEFAULT_APPEARANCE)
    expect(css.startsWith('.light{')).toBe(true)
    expect(css).not.toContain(':root')
    expect(css).not.toContain('.dark')
    const themed = themeStyles({
      ...DEFAULT_APPEARANCE,
      theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
    })
    expect(themed).toContain('.dark{')
    expect(themed).toContain('--primary:')
  })
})
