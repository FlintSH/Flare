import { HttpError } from '@/lib/http/errors'

import {
  type AppearanceCommand,
  type AppearanceDocument,
  type CustomizationState,
  DEFAULT_APPEARANCE,
  appearancePackSchema,
} from './schema'

export function transitionAppearance(
  current: CustomizationState,
  command: AppearanceCommand,
  now = new Date().toISOString()
): CustomizationState {
  if (command.revision !== current.revision) {
    throw new HttpError(
      409,
      'Appearance changed in another tab. Reload before saving your draft.'
    )
  }
  const next = { ...current, revision: current.revision + 1 }
  switch (command.action) {
    case 'save':
      return { ...next, draft: command.document }
    case 'import':
      return {
        ...next,
        draft: command.pack.appearance,
      }
    case 'discard':
      return { ...next, draft: null }
    case 'publish':
      return {
        ...next,
        previous: current.published,
        published: command.document,
        draft: null,
        publishedAt: now,
      }
    case 'reset-theme':
      return {
        ...next,
        previous: current.published,
        published: { ...current.published, theme: DEFAULT_APPEARANCE.theme },
        // A saved draft keeps its identity and sharing edits.
        draft: current.draft
          ? { ...current.draft, theme: DEFAULT_APPEARANCE.theme }
          : null,
        publishedAt: now,
      }
    case 'restore':
      if (!current.previous)
        throw new HttpError(400, 'There is no previous appearance to restore.')
      return {
        ...next,
        published: current.previous,
        previous: current.published,
        draft: null,
        publishedAt: now,
      }
  }
}

export function exportAppearancePack(document: AppearanceDocument) {
  return appearancePackSchema.parse({
    kind: 'flare.appearance',
    version: 1,
    name: `${document.brand.name} appearance`,
    appearance: document,
  })
}
