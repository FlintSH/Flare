import { describe, expect, it } from 'vitest'

import { initialThemeStyles } from '@/components/theme/initial-theme-styles'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import {
  CLASSIC_PALETTE,
  defaultClassicColors,
} from '@/lib/customization/legacy-palette'
import { DARK_PALETTE, LIGHT_PALETTE } from '@/lib/customization/schema'
import { hexToHsl, paletteVariables } from '@/lib/customization/theme'

// A frozen copy of the default earlier versions saved, so a change to the
// recognizer's own palette cannot move the test input with it.
const ORIGINAL_DEFAULT = {
  background: '222.2 84% 4.9%',
  foreground: '210 40% 98%',
  card: '222.2 84% 4.9%',
  cardForeground: '210 40% 98%',
  popover: '222.2 84% 4.9%',
  popoverForeground: '210 40% 98%',
  primary: '210 40% 98%',
  primaryForeground: '222.2 47.4% 11.2%',
  secondary: '217.2 32.6% 17.5%',
  secondaryForeground: '210 40% 98%',
  muted: '217.2 32.6% 17.5%',
  mutedForeground: '215 20.2% 65.1%',
  accent: '217.2 32.6% 17.5%',
  accentForeground: '210 40% 98%',
  destructive: '0 62.8% 30.6%',
  destructiveForeground: '210 40% 98%',
  border: '217.2 32.6% 17.5%',
  input: '217.2 32.6% 17.5%',
  ring: '212.7 26.8% 83.9%',
}

function declarations(css: string, selector: string) {
  const body = css.slice(css.indexOf(`${selector}{`) + selector.length + 1)
  return Object.fromEntries(
    body
      .slice(0, body.indexOf('}'))
      .split(';')
      .filter((value) => value.includes(':'))
      .map((value) => value.split(':').map((part) => part.trim()))
  )
}

describe('initial server-rendered theme', () => {
  it('upgrades a saved untouched original default but retains a customized palette', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.appearance.customColors = { ...ORIGINAL_DEFAULT }
    expect(configSchema.parse(config).settings.appearance.customColors).toEqual(
      CLASSIC_PALETTE
    )
    expect(initialThemeStyles(config)).toContain(
      `--card: ${CLASSIC_PALETTE.card};`
    )
    config.settings.appearance.customColors.primary = '120 50% 50%'
    expect(
      configSchema.parse(config).settings.appearance.customColors.card
    ).toBe(ORIGINAL_DEFAULT.card)
    expect(initialThemeStyles(config)).toContain(
      `--card: ${ORIGINAL_DEFAULT.card};`
    )
    expect(initialThemeStyles(config)).toContain('--primary: 120 50% 50%;')
  })

  it('leaves the original default alone when a color is missing or added', () => {
    const { ring: _ring, ...missing } = ORIGINAL_DEFAULT
    expect(defaultClassicColors(missing)).toEqual(missing)
    const extended = { ...ORIGINAL_DEFAULT, sidebar: '217.2 32.6% 17.5%' }
    expect(defaultClassicColors(extended)).toEqual(extended)
  })

  it('leaves the current default alone', () => {
    expect(defaultClassicColors({ ...CLASSIC_PALETTE })).toEqual(
      CLASSIC_PALETTE
    )
  })

  it('keeps the classic and studio dark defaults the same colors', () => {
    const numbers = (hsl: string) =>
      hsl.split(' ').map((part) => parseFloat(part))
    for (const [key, value] of Object.entries(CLASSIC_PALETTE)) {
      // The classic palette keeps its original deeper red.
      if (key === 'destructive') continue
      const studio = DARK_PALETTE[key as keyof typeof DARK_PALETTE]
      expect([key, numbers(value)]).toEqual([key, numbers(hexToHsl(studio))])
    }
  })

  it('fills every default Flare HSL token after setup saved an empty palette', () => {
    const fresh = structuredClone(DEFAULT_CONFIG)
    const completed = structuredClone(DEFAULT_CONFIG)
    completed.settings.general.setup.completed = true
    completed.settings.appearance.customColors = {}

    const before = initialThemeStyles(fresh)
    const after = initialThemeStyles(completed)
    expect(after).toBe(before)
    for (const [key, value] of Object.entries(
      DEFAULT_CONFIG.settings.appearance.customColors
    )) {
      const cssKey = key.replace(
        /[A-Z]/g,
        (letter) => `-${letter.toLowerCase()}`
      )
      expect(after).toContain(`--${cssKey}: ${value};`)
    }
    expect(after).not.toContain('.dark{')
  })

  it('fills missing legacy colors while retaining each explicit customization', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.appearance.customColors = { primary: '120 50% 50%' }
    const css = initialThemeStyles(config)
    expect(css).toContain('--primary: 120 50% 50%;')
    expect(css).toContain(`--background: ${CLASSIC_PALETTE.background};`)
    expect(css).toContain('--foreground: 210 40% 98%;')
    expect(css).toContain(`--input: ${CLASSIC_PALETTE.input};`)
    expect(css).not.toContain('.dark{')
  })

  it('supplies a complete readable light palette for empty and sparse legacy settings', () => {
    const palettes: Record<string, string>[] = [{}, { primary: '120 50% 50%' }]
    for (const customColors of palettes) {
      const config = structuredClone(DEFAULT_CONFIG)
      config.settings.appearance.theme = 'light'
      config.settings.appearance.customColors = customColors
      const css = initialThemeStyles(config)
      expect(declarations(css, '.light')).toEqual(
        paletteVariables(config.settings.customization.published.theme.light)
      )
      expect(css).toContain(`--background: ${CLASSIC_PALETTE.background};`)
    }
  })

  it('keeps the default light palette while the studio palette is off', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.appearance.theme = 'light'
    const theme = config.settings.customization.published.theme
    // Trying a preset in the studio and switching its palette off again.
    theme.light = { ...theme.light, primary: '#0f766e', ring: '#0f766e' }
    theme.enabled = false
    const css = initialThemeStyles(config)
    expect(declarations(css, '.light')).toEqual(paletteVariables(LIGHT_PALETTE))
    // The tried teal appears nowhere, in either mode.
    expect(css).not.toContain(paletteVariables(theme.light)['--primary'])
  })

  it('lets an explicitly enabled appearance studio own the palette after fallback colors', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.appearance.customColors = { primary: '120 50% 50%' }
    const { theme } = config.settings.customization.published
    theme.enabled = true
    theme.dark.primary = '#ff0000'
    theme.light.primary = '#0000ff'
    const css = initialThemeStyles(config)
    expect(declarations(css, '.dark')).toEqual(paletteVariables(theme.dark))
    expect(declarations(css, '.light')).toMatchObject(
      paletteVariables(theme.light)
    )
    expect(css.indexOf('.dark{')).toBeGreaterThan(
      css.indexOf('--primary: 120 50% 50%;')
    )
  })

  it('recovery ignores both legacy and published custom colors', () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.appearance.customColors = { primary: '123 45% 67%' }
    config.settings.customization.published.theme.enabled = true
    config.settings.customization.published.theme.dark.primary = '#ff0000'
    const css = initialThemeStyles(config, true)
    expect(css).not.toContain('123 45% 67%')
    expect(declarations(css, '.dark')).toEqual(
      paletteVariables(
        DEFAULT_CONFIG.settings.customization.published.theme.dark
      )
    )
    expect(css).toContain(`--background: ${CLASSIC_PALETTE.background};`)
  })
})
