import type { CSSProperties } from 'react'

import type { AppearanceDocument, Palette } from '@/lib/customization/schema'
import { paletteVariables } from '@/lib/customization/theme'

/** The inline styles that show `theme` with `palette` inside a preview. */
export function previewVariables(
  theme: AppearanceDocument['theme'],
  palette: Palette
) {
  return {
    ...paletteVariables(palette),
    '--radius': `${theme.radius}rem`,
    fontFamily:
      theme.font === 'mono'
        ? 'ui-monospace, monospace'
        : theme.font === 'system'
          ? 'system-ui, sans-serif'
          : 'var(--font-inter)',
  } as CSSProperties
}
