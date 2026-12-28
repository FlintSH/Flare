import { z } from 'zod'

import {
  DEFAULT_PERSONAL_EMBED,
  EMBED_LIMITS,
  EMBED_MODES,
  type PersonalEmbed,
} from './defaults'
import { EMBED_PLACEHOLDER_MESSAGE, isEmbedTemplate } from './template'

export const embedTemplateSchema = (limit: number) =>
  z.string().max(limit).refine(isEmbedTemplate, EMBED_PLACEHOLDER_MESSAGE)

export const embedColorSchema = z.union([
  z.literal(''),
  z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex color'),
])

/** An account's own choice, kept in its preferences. */
export const personalEmbedSchema = z.strictObject({
  mode: z.enum(['inherit', ...EMBED_MODES]).default('inherit'),
  /** `custom` replaces the instance's card with the lines below. */
  design: z.enum(['inherit', 'custom']).default('inherit'),
  siteName: embedTemplateSchema(EMBED_LIMITS.siteName).default(''),
  author: embedTemplateSchema(EMBED_LIMITS.author).default(''),
  title: embedTemplateSchema(EMBED_LIMITS.title).default(''),
  description: embedTemplateSchema(EMBED_LIMITS.description).default(''),
  color: embedColorSchema.default(''),
})

/** The embed choice saved in an account's preferences; the default if unreadable. */
export function readPersonalEmbed(preferences: unknown): PersonalEmbed {
  if (!preferences || typeof preferences !== 'object') {
    return DEFAULT_PERSONAL_EMBED
  }
  const embed = (preferences as Record<string, unknown>).embed
  if (!embed || typeof embed !== 'object' || Array.isArray(embed)) {
    return DEFAULT_PERSONAL_EMBED
  }
  const result = personalEmbedSchema.safeParse(embed)
  return result.success ? result.data : DEFAULT_PERSONAL_EMBED
}
