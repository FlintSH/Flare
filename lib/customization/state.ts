import { HttpError } from '@/lib/http/errors'

import {
  type AppearanceCommand,
  type AppearanceDocument,
  type CustomizationState,
  DEFAULT_APPEARANCE,
  appearanceCommandSchema,
  appearancePackSchema,
  customizationSchema,
} from './schema'

export function transitionAppearance(
  current: CustomizationState,
  input: AppearanceCommand,
  now = new Date().toISOString()
): CustomizationState {
  const command = appearanceCommandSchema.parse(input)
  if (command.revision !== current.revision) {
    throw new HttpError(
      409,
      'Appearance changed in another tab. Reload before saving your draft.'
    )
  }
  const next = { ...current, revision: current.revision + 1 }
  switch (command.action) {
    case 'save':
      return customizationSchema.parse({ ...next, draft: command.document })
    case 'import':
      return customizationSchema.parse({
        ...next,
        draft: command.pack.appearance,
      })
    case 'discard':
      return customizationSchema.parse({ ...next, draft: null })
    case 'publish':
      return customizationSchema.parse({
        ...next,
        previous: current.published,
        published: command.document,
        draft: null,
        publishedAt: now,
      })
    case 'reset-theme':
      return customizationSchema.parse({
        ...next,
        previous: current.published,
        published: { ...current.published, theme: DEFAULT_APPEARANCE.theme },
        // A saved draft keeps its identity and sharing edits.
        draft: current.draft
          ? { ...current.draft, theme: DEFAULT_APPEARANCE.theme }
          : null,
        publishedAt: now,
      })
    case 'restore':
      if (!current.previous)
        throw new HttpError(400, 'There is no previous appearance to restore.')
      return customizationSchema.parse({
        ...next,
        published: current.previous,
        previous: current.published,
        draft: null,
        publishedAt: now,
      })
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
