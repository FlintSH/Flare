import { DEFAULT_CONFIG, type FlareConfig } from '@/lib/config'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
import {
  defaultClassicColors,
  legacyColors,
} from '@/lib/customization/legacy-palette'
import { themeStyles } from '@/lib/customization/theme'

export function initialThemeStyles(
  config: FlareConfig,
  recovery = false
): string {
  // Older setup flows saved an empty palette. Always keep the original Flare
  // tokens available, including when only a few legacy colors were customized.
  // This string is raw <style> content: only validated names and HSL values.
  const customColors = {
    ...DEFAULT_CONFIG.settings.appearance.customColors,
    ...(!recovery &&
      defaultClassicColors(
        legacyColors(config.settings.appearance.customColors)
      )),
  }
  const appearance = recovery
    ? {
        ...DEFAULT_APPEARANCE,
        theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
      }
    : config.settings.customization.published

  const cssVariables = Object.entries(customColors)
    .map(([key, value]) => {
      const cssKey = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
      return `--${cssKey}: ${value};`
    })
    .join('\n')

  return `:root {
    ${cssVariables}
    --radius: 0.75rem;
  }${themeStyles(appearance)}`
}
