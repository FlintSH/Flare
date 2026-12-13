import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import {
  SUPERSEDED_DARK_PALETTES,
  defaultDarkPalette,
  defaultLightPalette,
} from '@/lib/customization/defaults'
import { CLASSIC_PALETTE } from '@/lib/customization/legacy-appearance'
import { PALETTE_PRESETS, presetPalettes } from '@/lib/customization/presets'
import {
  DARK_PALETTE,
  DEFAULT_APPEARANCE,
  LIGHT_PALETTE,
  appearancePackSchema,
  customizationSchema,
} from '@/lib/customization/schema'
import { hexToHsl, themeStyles } from '@/lib/customization/theme'

// The palettes earlier Flare versions shipped, copied from their commits
// so a change to the list is deliberate.
const FIRST_DEFAULT = {
  background: '#020817',
  foreground: '#f8fafc',
  card: '#020817',
  cardForeground: '#f8fafc',
  popover: '#020817',
  popoverForeground: '#f8fafc',
  primary: '#f8fafc',
  primaryForeground: '#0f172a',
  secondary: '#1e293b',
  secondaryForeground: '#f8fafc',
  muted: '#1e293b',
  mutedForeground: '#94a3b8',
  accent: '#1e293b',
  accentForeground: '#f8fafc',
  destructive: '#991b1b',
  destructiveForeground: '#f8fafc',
  border: '#1e293b',
  input: '#1e293b',
  ring: '#cbd5e1',
}
const LIFTED_DEFAULT = {
  ...FIRST_DEFAULT,
  card: '#0c1426',
  popover: '#162036',
  secondary: '#33445f',
  muted: '#26334d',
  mutedForeground: '#a8b5c9',
  accent: '#33445f',
  border: '#303f59',
  input: '#3a4a63',
}
const SLATE_DARK = {
  ...FIRST_DEFAULT,
  background: '#010610',
  card: '#040c1b',
  popover: '#071022',
  secondary: '#2d3b55',
  mutedForeground: '#9aa8bc',
  accent: '#26334b',
  border: '#222d40',
}
const SLATE_LIGHT = {
  background: '#f8fafc',
  foreground: '#0f172a',
  card: '#ffffff',
  cardForeground: '#0f172a',
  popover: '#ffffff',
  popoverForeground: '#0f172a',
  primary: '#0f172a',
  primaryForeground: '#f8fafc',
  secondary: '#e2e8f0',
  secondaryForeground: '#0f172a',
  muted: '#f1f5f9',
  mutedForeground: '#475569',
  accent: '#e2e8f0',
  accentForeground: '#0f172a',
  destructive: '#dc2626',
  destructiveForeground: '#ffffff',
  border: '#cbd5e1',
  input: '#cbd5e1',
  ring: '#64748b',
}
const EARLIER = [FIRST_DEFAULT, LIFTED_DEFAULT, SLATE_DARK]
const MIDNIGHT = presetPalettes(PALETTE_PRESETS.midnight).dark

function enabledTheme(dark: typeof DARK_PALETTE, light = SLATE_LIGHT) {
  return {
    ...DEFAULT_APPEARANCE,
    theme: { ...DEFAULT_APPEARANCE.theme, enabled: true, dark, light },
  }
}

it('lists the shipped light, dark and classic colors in the operator reference', () => {
  const reference = readFileSync('docs/site/hosting/configuration.md', 'utf8')
  const rows = reference
    .split('### Palette fields and defaults')[1]
    .split('\n\n')
    .find((block) => block.startsWith('| Field'))
    ?.split('\n')
    .slice(2)
    .map((row) =>
      row
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll('`', ''))
    )

  expect(rows).toEqual(
    (Object.keys(DARK_PALETTE) as (keyof typeof DARK_PALETTE)[]).map(
      (field) => [
        field,
        LIGHT_PALETTE[field],
        DARK_PALETTE[field],
        CLASSIC_PALETTE[field],
      ]
    )
  )
})

describe('default studio palette upgrades', () => {
  it('recognizes exactly the earlier defaults', () => {
    expect(SUPERSEDED_DARK_PALETTES).toEqual(EARLIER)
    for (const earlier of EARLIER) expect(earlier).not.toEqual(DARK_PALETTE)
  })

  it.each(EARLIER)(
    'moves untouched earlier default %# to the current one',
    (earlier) => {
      expect(defaultDarkPalette({ ...earlier })).toEqual(DARK_PALETTE)
      // Midnight is the default with the primary colour as its focus ring.
      expect(defaultDarkPalette({ ...earlier, ring: earlier.primary })).toEqual(
        MIDNIGHT
      )
      // Hex case doesn't make a palette custom.
      const upper = Object.fromEntries(
        Object.entries(earlier).map(([key, value]) => [
          key,
          value.toUpperCase(),
        ])
      ) as typeof DARK_PALETTE
      expect(defaultDarkPalette(upper)).toEqual(DARK_PALETTE)
    }
  )

  it.each(EARLIER)(
    'keeps earlier default %# once any colour changed',
    (earlier) => {
      const card = { ...earlier, card: '#123456' }
      expect(defaultDarkPalette(card)).toBe(card)
      const ring = { ...earlier, ring: '#a78bfa' }
      expect(defaultDarkPalette(ring)).toBe(ring)
    }
  )

  it('leaves the current default, Midnight and the other presets alone', () => {
    expect(defaultDarkPalette(DARK_PALETTE)).toBe(DARK_PALETTE)
    expect(defaultDarkPalette(MIDNIGHT)).toBe(MIDNIGHT)
    for (const preset of Object.values(PALETTE_PRESETS)) {
      const { dark, light } = presetPalettes(preset)
      expect(defaultDarkPalette(dark)).toBe(dark)
      expect(defaultLightPalette(light)).toBe(light)
      if (preset !== PALETTE_PRESETS.midnight) {
        expect(light).toEqual({
          ...SLATE_LIGHT,
          primary: preset.lightAccent,
          ring: preset.lightAccent,
        })
        expect(dark).toEqual({
          ...SLATE_DARK,
          background: preset.background,
          card: preset.background,
          popover: preset.background,
          secondary: preset.line,
          muted: preset.line,
          mutedForeground: preset.mutedForeground,
          accent: preset.line,
          border: preset.line,
          input: preset.line,
          primary: preset.accent,
          ring: preset.accent,
        })
      }
    }
  })

  it('upgrades saved published, draft, previous and imported themes', () => {
    const published = enabledTheme({ ...LIFTED_DEFAULT })
    const draft = enabledTheme(
      { ...FIRST_DEFAULT, ring: FIRST_DEFAULT.primary },
      { ...SLATE_LIGHT, ring: SLATE_LIGHT.primary }
    )
    const custom = enabledTheme({ ...FIRST_DEFAULT, background: '#000000' })
    const state = customizationSchema.parse({
      revision: 3,
      published,
      draft,
      previous: custom,
    })
    expect(state.published.theme.dark).toEqual(DARK_PALETTE)
    expect(state.draft?.theme.dark).toEqual(MIDNIGHT)
    expect(state.previous?.theme.dark).toEqual(custom.theme.dark)
    expect(state.published.theme.light).toEqual(LIGHT_PALETTE)
    expect(state.draft?.theme.light).toEqual(LIGHT_PALETTE)
    expect(state.previous?.theme.light).toEqual(LIGHT_PALETTE)

    const pack = appearancePackSchema.parse({
      kind: 'flare.appearance',
      version: 1,
      name: 'Old pack',
      appearance: published,
    })
    expect(pack.appearance.theme.dark).toEqual(DARK_PALETTE)
    expect(pack.appearance.theme.light).toEqual(LIGHT_PALETTE)
  })

  it('keeps light customizations when the dark palette upgrades', () => {
    for (const key of Object.keys(SLATE_LIGHT)) {
      const light = { ...SLATE_LIGHT, [key]: '#123456' }
      const state = customizationSchema.parse({
        published: enabledTheme(SLATE_DARK, light),
      })
      expect(state.published.theme.light).toEqual(light)
      expect(state.published.theme.dark).toEqual(DARK_PALETTE)
    }
  })

  it('renders the current default for a saved instance that kept the old one', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.customization.published = enabledTheme({
      ...LIFTED_DEFAULT,
    })
    const read = configSchema.parse(config).settings.customization.published
    expect(read.theme.dark).toEqual(DARK_PALETTE)
    expect(themeStyles(read)).toContain(`--card:${hexToHsl(DARK_PALETTE.card)}`)
    expect(themeStyles(read)).toContain(
      `--primary:${hexToHsl(LIGHT_PALETTE.primary)}`
    )
  })
})
