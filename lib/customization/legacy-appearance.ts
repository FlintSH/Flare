import { z } from 'zod'

import {
  CLASSIC_PALETTE,
  LEGACY_COLOR_MESSAGE,
  LEGACY_THEMES,
  type LegacyTheme,
  MAX_LEGACY_COLORS,
  ORIGINAL_CLASSIC_PALETTE,
  SUPERSEDED_CLASSIC_PALETTES,
  defaultClassicColors,
  isLegacyColorKey,
  legacyColorValue,
  legacyColors,
  legacyTheme,
} from './legacy-palette'

export {
  CLASSIC_PALETTE,
  LEGACY_COLOR_MESSAGE,
  LEGACY_THEMES,
  type LegacyTheme,
  MAX_LEGACY_COLORS,
  ORIGINAL_CLASSIC_PALETTE,
  SUPERSEDED_CLASSIC_PALETTES,
  defaultClassicColors,
  isLegacyColorKey,
  legacyColorValue,
  legacyColors,
  legacyTheme,
}

export const legacyAppearanceUpdateSchema = z.object({
  theme: z
    .enum(LEGACY_THEMES, {
      error: 'Choose dark, light, or system for the classic theme.',
    })
    .optional(),
  customColors: z
    .record(z.string(), z.string())
    .superRefine((colors, context) => {
      const entries = Object.entries(colors)
      if (entries.length > MAX_LEGACY_COLORS)
        context.addIssue({
          code: 'custom',
          message: `Classic appearance supports at most ${MAX_LEGACY_COLORS} colors.`,
        })
      for (const [key, color] of entries) {
        if (!isLegacyColorKey(key))
          context.addIssue({
            code: 'custom',
            path: [key],
            message:
              'Classic color names start with a lowercase letter and use only letters and digits.',
          })
        else if (legacyColorValue(color) === null)
          context.addIssue({
            code: 'custom',
            path: [key],
            message: LEGACY_COLOR_MESSAGE,
          })
      }
    })
    .optional(),
})
