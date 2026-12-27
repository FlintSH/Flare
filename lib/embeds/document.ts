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

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => ESCAPES[character])

const meta = (name: string, content: string | number) =>
  `<meta name="${name}" content="${escape(String(content))}">`
const property = (name: string, content: string | number) =>
  `<meta property="${name}" content="${escape(String(content))}">`

/**
 * The `<head>` tags for one file embed, ready to splice into a document `<head>`.
 */
export function embedHeadHtml(
  { url, card, media, oembed, locked }: EmbedDocument,
  /** For the share page people open, rather than a known crawler. */
  { visitor = false } = {}
): string {
  const list = [`<title>${escape(card.title)}</title>`]
  if (card.description) list.push(meta('description', card.description))
  // A lookup can resolve an alias to a different, identifying filename.
  if (locked) list.push(meta('robots', 'noindex, nofollow'))
  else
    list.push(
      `<link rel="canonical" href="${escape(url)}">`,
      property('og:url', url)
    )
  list.push(
    property('og:type', media?.kind === 'video' ? 'video.other' : 'website'),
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
  if (visitor || media?.kind !== 'video') {
    const image =
      media?.kind === 'image'
        ? media.url
        : media?.kind === 'video'
          ? media.poster
          : null
    list.push(
      meta('twitter:card', image ? 'summary_large_image' : 'summary'),
      meta('twitter:title', card.title)
    )
    if (card.description)
      list.push(meta('twitter:description', card.description))
    if (image) list.push(meta('twitter:image', image))
    if (media?.kind === 'image') list.push(meta('twitter:image:alt', media.alt))
    if (media?.kind === 'video')
      list.push(
        meta('twitter:image:width', media.width),
        meta('twitter:image:height', media.height)
      )
  }
  // The accent color would tint a visitor's browser.
  if (!visitor && card.color) list.push(meta('theme-color', card.color))
  if (oembed)
    list.push(
      `<link rel="alternate" type="application/json+oembed" href="${escape(oembed)}" title="${escape(card.title)}">`
    )
  return list.join('\n')
}

/**
 * The page a crawler is sent: the preview's tags and a link, nothing to run
 * or style, so every tag sits at the top of a small document.
 */
export function embedHtml(document: EmbedDocument): string {
  const title = escape(document.card.title)
  const link = document.locked
    ? title
    : `<a href="${escape(document.url)}">${title}</a>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${embedHeadHtml(document)}
</head>
<body>
<p>${link}</p>
</body>
</html>
`
}
