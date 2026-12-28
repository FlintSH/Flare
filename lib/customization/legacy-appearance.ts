import { z } from 'zod'

import {
  LEGACY_COLOR_MESSAGE,
  LEGACY_THEMES,
  MAX_LEGACY_COLORS,
  isLegacyColorKey,
  legacyColorValue,
} from './legacy-palette'

export const legacyAppearanceUpdateSchema = z.object({
  theme: z
    .enum(LEGACY_THEMES, {
      error: 'Choose dark, light, or system for the classic theme.',
    })
    .optional(),
  customColors: z
    .record(z.string(), z.string())
    .superRefine((colors, context) => {
      const add = (message: string, path?: string[]) =>
        context.addIssue({ code: 'custom', message, ...(path && { path }) })
      const entries = Object.entries(colors)
      if (entries.length > MAX_LEGACY_COLORS)
        add(`Classic appearance supports at most ${MAX_LEGACY_COLORS} colors.`)
      for (const [key, color] of entries) {
        if (!isLegacyColorKey(key))
          add(
            'Classic color names start with a lowercase letter and use only letters and digits.',
            [key]
          )
        else if (legacyColorValue(color) === null)
          add(LEGACY_COLOR_MESSAGE, [key])
      }
    })
    .optional(),
})
