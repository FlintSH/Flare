import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import {
  ORIGINAL_DARK_PALETTE as ORIGINAL,
  defaultDarkPalette,
} from '@/lib/customization/defaults'
import { PALETTE_PRESETS, presetPalettes } from '@/lib/customization/presets'
import {
  DARK_PALETTE,
  DEFAULT_APPEARANCE,
  appearancePackSchema,
  customizationSchema,
} from '@/lib/customization/schema'
import { themeStyles } from '@/lib/customization/theme'

const MIDNIGHT = presetPalettes(PALETTE_PRESETS.midnight).dark

function enabledTheme(dark: typeof DARK_PALETTE) {
  return {
    ...DEFAULT_APPEARANCE,
    theme: { ...DEFAULT_APPEARANCE.theme, enabled: true, dark },
  }
}

describe('default studio dark palette upgrade', () => {
  it('moves the untouched original default to the current one', () => {
    expect(defaultDarkPalette({ ...ORIGINAL })).toEqual(DARK_PALETTE)
    // Midnight is the default with the primary colour as its focus ring.
    expect(defaultDarkPalette({ ...ORIGINAL, ring: ORIGINAL.primary })).toEqual(
      MIDNIGHT
    )
    // Hex case doesn't make a palette custom.
    const upper = Object.fromEntries(
      Object.entries(ORIGINAL).map(([key, value]) => [key, value.toUpperCase()])
    ) as typeof DARK_PALETTE
    expect(defaultDarkPalette(upper)).toEqual(DARK_PALETTE)
  })

  it('keeps the original default once any colour changed', () => {
    const card = { ...ORIGINAL, card: '#123456' }
    expect(defaultDarkPalette(card)).toBe(card)
    const ring = { ...ORIGINAL, ring: '#a78bfa' }
    expect(defaultDarkPalette(ring)).toBe(ring)
  })

  it('leaves the current default, Midnight and the other presets alone', () => {
    expect(defaultDarkPalette(DARK_PALETTE)).toBe(DARK_PALETTE)
    expect(defaultDarkPalette(MIDNIGHT)).toBe(MIDNIGHT)
    for (const preset of Object.values(PALETTE_PRESETS)) {
      const { dark } = presetPalettes(preset)
      expect(defaultDarkPalette(dark)).toBe(dark)
    }
  })

  it('upgrades saved published, draft, previous and imported themes', () => {
    const published = enabledTheme({ ...ORIGINAL })
    const draft = enabledTheme({ ...ORIGINAL, ring: '#f8fafc' })
    const custom = enabledTheme({ ...ORIGINAL, background: '#000000' })
    const state = customizationSchema.parse({
      revision: 3,
      published,
      draft,
      previous: custom,
    })
    expect(state.published.theme.dark).toEqual(DARK_PALETTE)
    expect(state.draft?.theme.dark).toEqual(MIDNIGHT)
    expect(state.previous?.theme.dark).toEqual(custom.theme.dark)

    const pack = appearancePackSchema.parse({
      kind: 'flare.appearance',
      version: 1,
      name: 'Old pack',
      appearance: published,
    })
    expect(pack.appearance.theme.dark).toEqual(DARK_PALETTE)
  })

  it('renders the current default for a saved instance that kept the old one', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.customization.published = enabledTheme({
      ...ORIGINAL,
    })
    const read = configSchema.parse(config).settings.customization.published
    expect(read.theme.dark).toEqual(DARK_PALETTE)
    expect(themeStyles(read)).toContain('--card:219.1 74.2% 6.1%')
  })
})
