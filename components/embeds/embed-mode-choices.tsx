import type { ReactNode } from 'react'

import { EMBED_MODES, type EmbedMode } from '@/lib/embeds/schema'

export interface EmbedModeOption<T extends string> {
  value: T
  title: string
  description: string
  /** A small drawing of the choice, for the tile beside its name. */
  glyph: ReactNode
}

/** How each mode is named and explained wherever it is offered. */
export const EMBED_MODE_CHOICES: Record<
  EmbedMode,
  Omit<EmbedModeOption<EmbedMode>, 'value'>
> = {
  direct: {
    title: 'Direct media',
    description:
      'Images and videos appear on their own. Other files show the card.',
    glyph: <span className="h-6 w-7 rounded-sm bg-primary/20" />,
  },
  rich: {
    title: 'Rich embed',
    description: 'Every link shows the card, with the image or video inside.',
    glyph: (
      <span className="flex h-6 w-7 flex-col justify-between rounded-sm border-l-[3px] border-primary/40 bg-primary/10 p-1">
        <span className="h-0.5 w-3 rounded-full bg-primary/40" />
        <span className="h-2 rounded-[2px] bg-primary/25" />
      </span>
    ),
  },
}

export const EMBED_MODE_OPTIONS: readonly EmbedModeOption<EmbedMode>[] =
  EMBED_MODES.map((value) => ({ value, ...EMBED_MODE_CHOICES[value] }))
