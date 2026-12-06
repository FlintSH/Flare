// The instance's own pages: Terms, Privacy and Contact. They are plain text,
// so this module has no markup language to sanitize and stays browser-safe.

/** The longest an instance page may be, in characters. */
export const INSTANCE_PAGE_MAX = 20_000

export const INSTANCE_PAGES = ['terms', 'privacy', 'contact'] as const
export type InstancePage = (typeof INSTANCE_PAGES)[number]

export const INSTANCE_PAGE_TITLES: Record<InstancePage, string> = {
  terms: 'Terms',
  privacy: 'Privacy',
  contact: 'Contact',
}

export const INSTANCE_PAGE_PATHS: Record<InstancePage, string> = {
  terms: '/terms',
  privacy: '/privacy',
  contact: '/contact',
}

/** Which pages have text, and so are served and linked. */
export type PublishedPages = Record<InstancePage, boolean>

export function publishedPages(
  pages: Record<InstancePage, string>
): PublishedPages {
  return {
    terms: pages.terms.trim() !== '',
    privacy: pages.privacy.trim() !== '',
    contact: pages.contact.trim() !== '',
  }
}

export type TextPart =
  { kind: 'text'; text: string } | { kind: 'link'; text: string; href: string }

// A web address, or an email address. Where a web address ends is settled
// by `trimUrl`.
const LINKABLE =
  /(https?:\/\/[^\s<>"]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g

const count = (text: string, char: string) => text.split(char).length - 1

/**
 * A web address without the punctuation that ends the sentence around it:
 * a closing parenthesis stays when the address opened one, as in
 * `https://en.wikipedia.org/wiki/Flare_(software)`.
 */
function trimUrl(url: string) {
  for (;;) {
    const end = url.at(-1)!
    const unmatched = end === ')' && count(url, ')') > count(url, '(')
    if (!unmatched && !".,;:!?']".includes(end)) return url
    url = url.slice(0, -1)
  }
}

/** One line split into text and the addresses in it, which become links. */
export function linkify(line: string): TextPart[] {
  const parts: TextPart[] = []
  let last = 0
  for (const match of line.matchAll(LINKABLE)) {
    const [found, url, email] = match
    const text = url ? trimUrl(url) : found
    // Nothing is left of an address that was only a scheme.
    if (url && !/^https?:\/\/./.test(text)) continue
    const at = match.index
    if (at > last) parts.push({ kind: 'text', text: line.slice(last, at) })
    parts.push({ kind: 'link', text, href: url ? text : `mailto:${email}` })
    last = at + text.length
  }
  if (last < line.length) parts.push({ kind: 'text', text: line.slice(last) })
  return parts
}

/**
 * A page's text as paragraphs of lines: a blank line starts a paragraph, a
 * single line break stays a line break.
 */
export function paragraphs(text: string): string[][] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((paragraph) =>
      paragraph
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line, index, lines) => line || index < lines.length - 1)
    )
    .filter((lines) => lines.some((line) => line.trim()))
}
