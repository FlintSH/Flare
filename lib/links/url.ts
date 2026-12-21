/**
 * Short-link constants, types, URL builder and browser-safe input checks,
 * apart from the Zod schemas in `schema.ts`, so client routes don't bundle
 * the validator.
 */
import { characterCount } from '@/lib/utils/text'

/** The most characters a custom ending may have. */
export const SHORT_CODE_MAX_LENGTH = 64

export const SHORT_LINK_SCHEME_MESSAGE = 'Only HTTP and HTTPS URLs are allowed'
export const SHORT_CODE_PATTERN = /^[A-Za-z0-9_-]+$/
export const SHORT_CODE_PATTERN_MESSAGE =
  'Endings can use letters, numbers, - and _ only.'

/** A short link as the API sends it to its owner. */
export interface ShortLink {
  id: string
  shortCode: string
  targetUrl: string
  clicks: number
  createdAt: string
  userId: string
}

/** Moderators list one account's links, so each leaves out the owner. */
export type AccountShortLink = Omit<ShortLink, 'userId'>

export interface AccountShortLinkPage {
  urls: AccountShortLink[]
  pagination: { total: number; pages: number; page: number; limit: number }
}

/** The public redirect for a code; absolute when given the instance origin. */
export function shortLinkUrl(shortCode: string, origin = '') {
  return `${origin}/u/${shortCode}`
}

/** Browser-safe destination check matching `shortLinkUpdateSchema`. */
export function validateShortLinkDestination(url: string): string | null {
  try {
    new URL(url)
  } catch {
    return 'Invalid URL'
  }
  if (!url.startsWith('https://') && !url.startsWith('http://'))
    return SHORT_LINK_SCHEME_MESSAGE
  return null
}

/** Browser-safe create input check matching `shortLinkInputSchema`. */
export function validateShortLinkInput(input: {
  url: string
  code?: string | null
}):
  | { ok: true; data: { url: string; code: string | undefined } }
  | { ok: false; error: string } {
  const urlProblem = validateShortLinkDestination(input.url)
  if (urlProblem) return { ok: false, error: urlProblem }
  const code = input.code?.trim() || undefined
  if (code !== undefined) {
    if (characterCount(code) > SHORT_CODE_MAX_LENGTH)
      return {
        ok: false,
        error: `Endings can be at most ${SHORT_CODE_MAX_LENGTH} characters.`,
      }
    if (!SHORT_CODE_PATTERN.test(code))
      return { ok: false, error: SHORT_CODE_PATTERN_MESSAGE }
  }
  return { ok: true, data: { url: input.url, code } }
}
