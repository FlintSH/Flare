/**
 * The link-preview fetchers Flare answers with a purpose-built preview, by the
 * token each sends in its User-Agent. Search engines and unknown clients are
 * not listed: they get the share page, which carries the same tags.
 */
export interface Crawler {
  /** A token no browser sends, so in-app browsers still get the page. */
  pattern: RegExp
  /**
   * Shows a pasted link that answers with image bytes as the image on its
   * own. Other apps need a page with tags to show anything.
   */
  bareImages: boolean
  /** Shows no preview unless the page has a description. */
  needsDescription?: boolean
}

// The first match wins. Telegram's agent also names TwitterBot, and Apple
// Messages sends facebookexternalhit with Twitterbot, so those come first.
const CRAWLERS: readonly Crawler[] = [
  { pattern: /Discordbot/i, bareImages: true },
  { pattern: /TelegramBot/i, bareImages: true },
  { pattern: /Slackbot/i, bareImages: true },
  // Facebook, Messenger and Apple Messages.
  { pattern: /facebookexternalhit|Facebot/i, bareImages: true },
  { pattern: /Synapse \(bot/i, bareImages: true },
  // Signal sends WhatsApp's agent too.
  { pattern: /WhatsApp\//i, bareImages: false, needsDescription: true },
  {
    pattern:
      /Twitterbot|LinkedInBot|Mastodon\/|Pleroma|Akkoma|Misskey|Lemmy\/|Friendica|Bluesky Cardyb|SkypeUriPreview|MicrosoftPreview|redditbot|Pinterestbot|vkShare|Embedly|Iframely|kakaotalk-scrap|Snap URL Preview|Google-PageRenderer|bitlybot/i,
    bareImages: false,
  },
]

const ANY_CRAWLER = new RegExp(
  CRAWLERS.map((crawler) => `(?:${crawler.pattern.source})`).join('|'),
  'i'
)

export function identifyCrawler(
  userAgent: string | null | undefined
): Crawler | null {
  if (!userAgent || !ANY_CRAWLER.test(userAgent)) return null
  return CRAWLERS.find((crawler) => crawler.pattern.test(userAgent)) ?? null
}
