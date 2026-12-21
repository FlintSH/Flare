import type { EmbedCard } from './card'

export type EmbedMedia =
  | { kind: 'image'; url: string; type: string; alt: string }
  /**
   * Apps show the poster until the video plays; some need one to play it.
   * The size is the video's shape, which apps draw the player in.
   */
  | {
      kind: 'video'
      url: string
      type: string
      poster: string
      width: number
      height: number
    }
  | { kind: 'audio'; url: string; type: string }

/**
 * Everything a link preview says about one file. The share page's metadata
 * and the document crawlers are sent are both written from it, so they agree.
 */
export interface EmbedDocument {
  /** The share page, never carrying a file password. */
  url: string
  card: EmbedCard
  media: EmbedMedia | null
  /** Where apps read the author line from, when the card has one to give. */
  oembed: string | null
  /** A locked file: nothing about it may be indexed. */
  locked?: boolean
}

export type EmbedTag =
  | { tag: 'title'; text: string }
  | { tag: 'meta'; name: string; content: string }
  | { tag: 'property'; property: string; content: string }
  | { tag: 'link'; rel: string; href: string; type?: string; title?: string }

export interface EmbedHeadOptions {
  /**
   * Include `<meta name="theme-color">`. Enabled for crawler documents;
   * disabled on visitor share pages so the embed accent color does not tint
   * the visitor's browser chrome.
   */
  includeThemeColor?: boolean
  /**
   * Give a video a Twitter card of its poster, which a fetcher Flare doesn't
   * know can fall back on. Enabled on visitor share pages; crawler documents
   * leave it out.
   */
  includeVideoPosterCard?: boolean
}

export function embedHeadTags(
  { url, card, media, oembed, locked }: EmbedDocument,
  {
    includeThemeColor = true,
    includeVideoPosterCard = false,
  }: EmbedHeadOptions = {}
): EmbedTag[] {
  const property = (name: string, content: string | number): EmbedTag => ({
    tag: 'property',
    property: name,
    content: String(content),
  })
  const meta = (name: string, content: string): EmbedTag => ({
    tag: 'meta',
    name,
    content,
  })
  const list: EmbedTag[] = [{ tag: 'title', text: card.title }]
  if (card.description) list.push(meta('description', card.description))
  if (locked) list.push(meta('robots', 'noindex, nofollow'))
  list.push(
    { tag: 'link', rel: 'canonical', href: url },
    property('og:type', media?.kind === 'video' ? 'video.other' : 'website'),
    property('og:url', url),
    property('og:title', card.title)
  )
  if (card.description) list.push(property('og:description', card.description))
  if (card.siteName) list.push(property('og:site_name', card.siteName))
  if (media?.kind === 'image')
    list.push(
      property('og:image', media.url),
      property('og:image:type', media.type),
      property('og:image:alt', media.alt)
    )
  if (media?.kind === 'video')
    list.push(
      property('og:image', media.poster),
      property('og:image:width', media.width),
      property('og:image:height', media.height),
      property('og:video', media.url),
      property('og:video:url', media.url),
      ...(media.url.startsWith('https:')
        ? [property('og:video:secure_url', media.url)]
        : []),
      property('og:video:type', media.type),
      // Apps that can't measure a video drop it unless a size is declared.
      property('og:video:width', media.width),
      property('og:video:height', media.height)
    )
  if (media?.kind === 'audio')
    list.push(
      property('og:audio', media.url),
      property('og:audio:type', media.type)
    )
  // A crawler document describes a video by its Open Graph tags alone: a card
  // type would compete with the player in the apps known to play it.
  if (media?.kind === 'video' && includeVideoPosterCard) {
    list.push(
      meta('twitter:card', 'summary_large_image'),
      meta('twitter:title', card.title)
    )
    if (card.description)
      list.push(meta('twitter:description', card.description))
    list.push(
      meta('twitter:image', media.poster),
      meta('twitter:image:width', String(media.width)),
      meta('twitter:image:height', String(media.height))
    )
  }
  if (media?.kind !== 'video') {
    list.push(
      meta(
        'twitter:card',
        media?.kind === 'image' ? 'summary_large_image' : 'summary'
      ),
      meta('twitter:title', card.title)
    )
    if (card.description)
      list.push(meta('twitter:description', card.description))
    if (media?.kind === 'image')
      list.push(
        meta('twitter:image', media.url),
        meta('twitter:image:alt', media.alt)
      )
  }
  if (includeThemeColor && card.color)
    list.push(meta('theme-color', card.color))
  if (oembed)
    list.push({
      tag: 'link',
      rel: 'alternate',
      type: 'application/json+oembed',
      href: oembed,
      title: card.title,
    })
  return list
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => ESCAPES[character])

function element(tag: EmbedTag): string {
  if (tag.tag === 'title') return `<title>${escape(tag.text)}</title>`
  if (tag.tag === 'meta')
    return `<meta name="${escape(tag.name)}" content="${escape(tag.content)}">`
  if (tag.tag === 'property')
    return `<meta property="${escape(tag.property)}" content="${escape(tag.content)}">`
  const attributes = [
    `rel="${escape(tag.rel)}"`,
    ...(tag.type ? [`type="${escape(tag.type)}"`] : []),
    `href="${escape(tag.href)}"`,
    ...(tag.title ? [`title="${escape(tag.title)}"`] : []),
  ]
  return `<link ${attributes.join(' ')}>`
}

/**
 * The `<head>` tags for one file embed, ready to splice into a document `<head>`.
 */
export function embedHeadHtml(
  document: EmbedDocument,
  options?: EmbedHeadOptions
): string {
  return embedHeadTags(document, options).map(element).join('\n')
}

/**
 * The page a crawler is sent: the preview's tags and a link, nothing to run
 * or style, so every tag sits at the top of a small document.
 */
export function embedHtml(document: EmbedDocument): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${embedHeadHtml(document)}
</head>
<body>
<p><a href="${escape(document.url)}">${escape(document.card.title)}</a></p>
</body>
</html>
`
}

export interface EmbedMetadata {
  title: string
  description: string | null
  metadataBase: URL
  robots?: { index: boolean; follow: boolean }
  alternates: {
    canonical: string
    types?: {
      'application/json+oembed': Array<{ url: string; title: string }>
    }
  }
  openGraph: {
    type: 'video.other' | 'website'
    url: string
    title: string
    description?: string
    siteName?: string
    images?: Array<
      | { url: string; type: string; alt: string }
      | { url: string; width: number; height: number }
    >
    videos?: Array<{
      url: string
      secureUrl?: string
      type: string
      width: number
      height: number
    }>
    audio?: Array<{ url: string; type: string }>
  }
  twitter: {
    card: 'summary_large_image' | 'summary'
    title: string
    description?: string
    images?: Array<
      | { url: string; alt: string }
      | { url: string; width: number; height: number }
    >
  }
}

/**
 * Structured representation of the same preview as the share page's `<head>`.
 * Leaves out the accent color, which would also tint a visitor's browser.
 */
export function embedMetadata({
  url,
  card,
  media,
  oembed,
  locked,
}: EmbedDocument): EmbedMetadata {
  const description = card.description || undefined
  return {
    title: card.title,
    // Null stops the page inheriting the instance's tagline.
    description: description ?? null,
    metadataBase: new URL(url),
    ...(locked ? { robots: { index: false, follow: false } } : {}),
    alternates: {
      canonical: url,
      ...(oembed
        ? {
            types: {
              'application/json+oembed': [{ url: oembed, title: card.title }],
            },
          }
        : {}),
    },
    openGraph: {
      type: media?.kind === 'video' ? 'video.other' : 'website',
      url,
      title: card.title,
      description,
      siteName: card.siteName || undefined,
      ...(media?.kind === 'image'
        ? { images: [{ url: media.url, type: media.type, alt: media.alt }] }
        : {}),
      ...(media?.kind === 'video'
        ? {
            images: [
              { url: media.poster, width: media.width, height: media.height },
            ],
            videos: [
              {
                url: media.url,
                ...(media.url.startsWith('https:')
                  ? { secureUrl: media.url }
                  : {}),
                type: media.type,
                width: media.width,
                height: media.height,
              },
            ],
          }
        : {}),
      ...(media?.kind === 'audio'
        ? { audio: [{ url: media.url, type: media.type }] }
        : {}),
    },
    twitter: {
      card:
        media?.kind === 'image' || media?.kind === 'video'
          ? 'summary_large_image'
          : 'summary',
      title: card.title,
      description,
      ...(media?.kind === 'image'
        ? { images: [{ url: media.url, alt: media.alt }] }
        : {}),
      ...(media?.kind === 'video'
        ? {
            images: [
              { url: media.poster, width: media.width, height: media.height },
            ],
          }
        : {}),
    },
  }
}
