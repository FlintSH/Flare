/**
 * The embed settings' plain values and helpers, apart from the schemas that
 * validate them, so a page that only needs defaults or preview layout doesn't
 * carry the validator.
 */
import type { AppearanceDocument } from '@/lib/customization/schema'
import { characterCount } from '@/lib/utils/text'

import { isEmbedTemplate } from './template'

/**
 * How a link to a file previews where it is pasted. `direct` shows an image or
 * video on its own wherever the app can, and the card everywhere else; `rich`
 * always shows the card, with the media inside it. Browser-safe.
 */
export const EMBED_MODES = ['direct', 'rich'] as const
export type EmbedMode = (typeof EMBED_MODES)[number]

/**
 * The longest each line of the card can be, as written and as filled in. The
 * title and description keep the 500 characters earlier appearances allowed.
 */
export const EMBED_LIMITS = {
  siteName: 100,
  author: 100,
  title: 500,
  description: 500,
} as const

/** The card's text as templates. An empty line is left off the card. */
export interface EmbedCardTemplates {
  siteName: string
  author: string
  title: string
  description: string
  /** `#rrggbb`, or empty for the app's own accent. */
  color: string
}

export const DEFAULT_EMBED_CARD: EmbedCardTemplates = {
  siteName: '{{instanceName}}',
  author: '',
  title: '{{filename}} ({{size}})',
  description: 'Uploaded by {{uploader}}',
  color: '',
}

export type PersonalEmbed = {
  mode: 'inherit' | EmbedMode
  /** `custom` replaces the instance's card with the lines below. */
  design: 'inherit' | 'custom'
  siteName: string
  author: string
  title: string
  description: string
  color: string
}

export const DEFAULT_PERSONAL_EMBED: PersonalEmbed = {
  mode: 'inherit',
  design: 'inherit',
  siteName: '',
  author: '',
  title: '',
  description: '',
  color: '',
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** Browser-safe check matching `personalEmbedSchema` for form submit gating. */
export function isValidPersonalEmbed(embed: PersonalEmbed): boolean {
  if (embed.mode !== 'inherit' && !EMBED_MODES.includes(embed.mode))
    return false
  if (embed.design !== 'inherit' && embed.design !== 'custom') return false
  if (embed.color !== '' && !HEX_COLOR.test(embed.color)) return false
  return (
    characterCount(embed.siteName) <= EMBED_LIMITS.siteName &&
    isEmbedTemplate(embed.siteName) &&
    characterCount(embed.author) <= EMBED_LIMITS.author &&
    isEmbedTemplate(embed.author) &&
    characterCount(embed.title) <= EMBED_LIMITS.title &&
    isEmbedTemplate(embed.title) &&
    characterCount(embed.description) <= EMBED_LIMITS.description &&
    isEmbedTemplate(embed.description)
  )
}

type Sharing = AppearanceDocument['sharing']

/** The instance's card, which accounts start from. */
export function instanceEmbedCard(sharing: Sharing): EmbedCardTemplates {
  return {
    siteName: sharing.siteNameTemplate,
    author: sharing.authorTemplate,
    title: sharing.titleTemplate,
    description: sharing.descriptionTemplate,
    color: sharing.embedColor,
  }
}

export interface EmbedSettings {
  mode: EmbedMode
  card: EmbedCardTemplates
}

/**
 * What applies to one owner's links: their own choice where the instance
 * lets accounts make one, and the instance's otherwise.
 */
export function resolveEmbedSettings(
  sharing: Sharing,
  personal: PersonalEmbed | null
): EmbedSettings {
  const own = sharing.personalEmbeds ? personal : null
  return {
    mode: own && own.mode !== 'inherit' ? own.mode : sharing.embedMode,
    card:
      own?.design === 'custom'
        ? {
            siteName: own.siteName,
            author: own.author,
            title: own.title,
            description: own.description,
            color: own.color,
          }
        : instanceEmbedCard(sharing),
  }
}

/**
 * What an app that shows media on its own is given: the file itself, a page
 * with only its player and title, or the card.
 */
export type EmbedLayout = 'media' | 'player' | 'card'

export function embedLayout(
  mode: EmbedMode,
  media: 'image' | 'video' | 'audio' | null,
  /** Whether the app shows a link to an image as the image alone. */
  bareImages: boolean
): EmbedLayout {
  if (mode !== 'direct' || !bareImages) return 'card'
  return media === 'image' ? 'media' : media === 'video' ? 'player' : 'card'
}
