import { PALETTE_PRESETS, presetPalettes } from '@/lib/customization/presets'
import type { AppearanceDocument } from '@/lib/customization/schema'

export const SETUP_APPEARANCE_PRESETS = [
  { id: 'flare', name: 'Flare default', ...PALETTE_PRESETS.midnight },
  { id: 'orbit', name: 'Orbit', ...PALETTE_PRESETS.orbit },
  { id: 'tide', name: 'Tide', ...PALETTE_PRESETS.tide },
  { id: 'ember', name: 'Ember', ...PALETTE_PRESETS.ember },
] as const

export type SetupAppearancePreset =
  (typeof SETUP_APPEARANCE_PRESETS)[number]['id']

export function createSetupAppearance(
  published: AppearanceDocument,
  {
    name,
    tagline,
    preset,
  }: { name: string; tagline: string; preset: SetupAppearancePreset }
): AppearanceDocument {
  const document = structuredClone(published)
  document.brand.name = name
  document.brand.tagline = tagline
  // Keeping Flare's default must never activate the studio palette.
  document.theme =
    preset === 'flare'
      ? { ...document.theme, enabled: false }
      : {
          ...document.theme,
          enabled: true,
          ...presetPalettes(
            SETUP_APPEARANCE_PRESETS.find((item) => item.id === preset)!
          ),
        }
  return document
}
