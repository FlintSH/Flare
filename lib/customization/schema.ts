import { z } from 'zod'

import {
  DEFAULT_EMBED_CARD,
  EMBED_LIMITS,
  EMBED_MODES,
} from '@/lib/embeds/defaults'
import { embedColorSchema, embedTemplateSchema } from '@/lib/embeds/schema'

import {
  DARK_PALETTE,
  DEFAULT_APPEARANCE,
  LIGHT_PALETTE,
  type Palette,
  defaultDarkPalette,
  resolveShareStyle,
} from './defaults'
import { LOGO_DATA_URL_MAX_LENGTH, isLogoDataUrl } from './logo'

export {
  DARK_PALETTE,
  DEFAULT_APPEARANCE,
  LIGHT_PALETTE,
  type Palette,
  resolveShareStyle,
}

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex color')
export const paletteSchema = z.strictObject(
  Object.fromEntries(
    (Object.keys(DARK_PALETTE) as (keyof Palette)[]).map((key) => [key, color])
  ) as Record<keyof Palette, typeof color>
)

// Packs cannot cause external requests or introduce executable image formats.
// Uploaded raster assets are embedded, so a pack remains portable.
const logoSchema = z
  .string()
  .max(LOGO_DATA_URL_MAX_LENGTH)
  .refine(
    (value) => value === '' || isLogoDataUrl(value),
    'Upload a PNG, JPEG, or WebP logo'
  )

/**
 * Appearance saved before embeds had their own settings left the preview
 * title and description empty to mean Flare's wording. Those lines are now
 * written out, and an empty one is left off the card, so such a document
 * gets the default card's lines: the title it showed, and the description
 * it showed for media. A document that names an embed mode was saved since.
 */
function withEmbedText(sharing: unknown): unknown {
  if (!sharing || typeof sharing !== 'object' || 'embedMode' in sharing)
    return sharing
  const saved = sharing as Record<string, unknown>
  return {
    ...saved,
    titleTemplate: saved.titleTemplate || DEFAULT_EMBED_CARD.title,
    descriptionTemplate:
      saved.descriptionTemplate || DEFAULT_EMBED_CARD.description,
  }
}

const embedField = (field: keyof typeof EMBED_LIMITS) =>
  embedTemplateSchema(EMBED_LIMITS[field]).default(DEFAULT_EMBED_CARD[field])
const revision = z.number().int().nonnegative()

export const appearanceDocumentSchema = z.strictObject({
  brand: z.strictObject({
    name: z.string().trim().min(1).max(60),
    tagline: z.string().trim().max(180),
    logoLight: logoSchema,
    logoDark: logoSchema,
    footerText: z.string().trim().max(200),
  }),
  theme: z.strictObject({
    enabled: z.boolean(),
    defaultMode: z.enum(['system', 'light', 'dark']),
    light: paletteSchema,
    // A theme saved with an earlier default palette reads as today's.
    dark: paletteSchema.transform(defaultDarkPalette),
    radius: z.number().min(0).max(1.5),
    background: z.enum(['glow', 'plain', 'grid']),
    font: z.enum(['inter', 'system', 'mono']),
  }),
  sharing: z.preprocess(
    withEmbedText,
    z.strictObject({
      defaultStyle: z.enum(['minimal', 'framed', 'delivery']),
      showUploader: z.boolean(),
      showFilename: z.boolean(),
      showSize: z.boolean(),
      /** Tell visitors how long a file with a scheduled expiry has left. */
      showExpiry: z.boolean().default(true),
      showFooter: z.boolean().nullable(),
      imageFit: z.enum(['contain', 'cover']).default('contain'),
      embedMode: z.enum(EMBED_MODES).default('direct'),
      /** Whether accounts may choose their own embed mode and card. */
      personalEmbeds: z.boolean().default(true),
      siteNameTemplate: embedField('siteName'),
      authorTemplate: embedField('author'),
      titleTemplate: embedField('title'),
      descriptionTemplate: embedField('description'),
      embedColor: embedColorSchema.default(DEFAULT_EMBED_CARD.color),
    })
  ),
})

export type AppearanceDocument = z.infer<typeof appearanceDocumentSchema>
export type ShareStyle = AppearanceDocument['sharing']['defaultStyle']

export const customizationSchema = z.strictObject({
  version: z.literal(1).default(1),
  revision: revision.default(0),
  published: appearanceDocumentSchema.prefault(DEFAULT_APPEARANCE),
  draft: appearanceDocumentSchema.nullable().default(null),
  previous: appearanceDocumentSchema.nullable().default(null),
  publishedAt: z.string().datetime().nullable().default(null),
})

export type CustomizationState = z.infer<typeof customizationSchema>
export const DEFAULT_CUSTOMIZATION = customizationSchema.parse({})

export const appearancePackSchema = z.strictObject({
  kind: z.literal('flare.appearance'),
  version: z.literal(1),
  name: z.string().trim().min(1).max(80),
  appearance: appearanceDocumentSchema,
})

export const appearanceCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.enum(['save', 'publish']),
    revision,
    document: appearanceDocumentSchema,
  }),
  // `reset-theme` puts the studio theme and classic colors back to Flare's
  // defaults and publishes that at once. Identity and sharing choices are kept.
  z.strictObject({
    action: z.enum(['restore', 'reset-theme', 'discard']),
    revision,
  }),
  z.strictObject({
    action: z.literal('import'),
    revision,
    pack: appearancePackSchema,
  }),
])
export type AppearanceCommand = z.infer<typeof appearanceCommandSchema>

export const personalAppearanceSchema = z.strictObject({
  themeMode: z.enum(['inherit', 'system', 'light', 'dark']).default('inherit'),
})
export type PersonalAppearance = z.infer<typeof personalAppearanceSchema>

export function readPersonalAppearance(
  preferences: unknown
): PersonalAppearance {
  const saved =
    preferences && typeof preferences === 'object'
      ? (preferences as Record<string, unknown>).customization
      : undefined
  const result = personalAppearanceSchema.safeParse(saved || {})
  return result.success ? result.data : { themeMode: 'inherit' }
}
