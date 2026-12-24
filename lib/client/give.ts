/**
 * Reading what someone hands Flare outside its tools (a paste on any page,
 * or into Find) and doing the one thing it's for. Nothing here sends what
 * was pasted anywhere until the person chooses the action. Browser-safe.
 */
import { withScheme } from '@/lib/links/compose'
import { findSecret } from '@/lib/paste/insights'
import { FIND_MINIMUM } from '@/lib/search/contract'

/** Text longer than this, or on several lines, is never treated as a search. */
export const SEARCHABLE_MAX = 200

export type Gift =
  | { kind: 'files'; files: File[] }
  | {
      kind: 'text'
      text: string
      lines: number
      /** What credential the text seems to hold, in words, or null. */
      secret: string | null
    }

/**
 * How the names of query and fragment values that hold a credential or a
 * one-time code end: reset_token, apiKey, X-Amz-Signature. `invite` is
 * Flare's own invite links.
 */
const CREDENTIAL_WORDS =
  'token|code|key|secret|signature|sig|password|passwd|pass|pwd|auth|session|sid|otp|ticket|credential|invite|apikey|accesstoken|authtoken|sessionid|token[-_]?[Hh]ash'.split(
    '|'
  )
/** The word on its own or after a separator, in any case. */
const SEPARATED_KEY = new RegExp(
  `[?&#](?:[^=&?#]*[\\s_.+-])?(?:${CREDENTIAL_WORDS.join('|')})=[^&#]`,
  'i'
)
/** The word starting with a capital in a name that runs together. */
const CAMEL_KEY = new RegExp(
  `[?&#][^=&?#]*(?:${CREDENTIAL_WORDS.map((word) => word[0].toUpperCase() + word.slice(1)).join('|')})=[^&#]`
)
const SIGNED_IN_ADDRESS = /https?:\/\/[^/?#\s]*@/i

function addressCarries(address: string): string | null {
  // As written, where an encoded # or & is part of a value, and decoded once,
  // so a link inside another (?redirect=…) counts as well.
  const forms = [
    address,
    address.replace(/%[0-7][\da-f]/gi, (escaped) =>
      decodeURIComponent(escaped)
    ),
  ]
  if (forms.some((form) => SIGNED_IN_ADDRESS.test(form))) return 'a password'
  return forms.some((form) => SEPARATED_KEY.test(form) || CAMEL_KEY.test(form))
    ? 'a token'
    : null
}

/**
 * What a link seems to carry that makes it private, in words ("a token"), or
 * null: a password in its address, a credential-like value, or a known token
 * shape anywhere in it.
 */
export const linkCarriesCredential = (url: string): string | null =>
  addressCarries(url) ?? findSecret(url)

const LOOKS_LIKE_ADDRESS =
  /https?:\/\/|www\.|localhost[:/?#]|\w\.\w+(?::\d+)?[/?#]/i

/** What the first such link in the first 1 MB of a text carries, or null. */
export function credentialIn(text: string): string | null {
  for (const [word] of text.slice(0, 1 << 20).matchAll(/[^\s<>"'`]+/g)) {
    const carries = LOOKS_LIKE_ADDRESS.test(word) && addressCarries(word)
    if (carries) return carries
  }
  return null
}

/**
 * Endings of sites people type bare, none of them a common file extension
 * (so not .ai, an Illustrator file, or .md, .sh).
 */
const SITE_SUFFIXES =
  /\.(?:com|org|net|io|dev|app|co|me|gg|xyz|info|edu|gov|tv|uk|de|fr|nl|eu|ca|us|ly|site|page|blog|tech|cloud)$/i

/** A whole string that is one web address, with the scheme it would get. */
export function asLink(text: string): string | null {
  const value = text.trim()
  if (!value || value.length > 4096 || /\s/.test(value)) return null
  const schemed = /^https?:\/\//i.test(value)
  const url = withScheme(value)
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const parsed = new URL(url)
    // Typed with its scheme, any host counts (an intranet name, an IP).
    // Without one, a lone dotted word is a file name as often as a site
    // (canyon.jpg, notes.md), so it takes www., a path, a query or a port,
    // or ends in a suffix that only sites use (example.com).
    if (schemed) return url
    const addressed =
      /^www\./i.test(value) ||
      /^[^/?#]+[/?#:]/.test(value) ||
      SITE_SUFFIXES.test(parsed.hostname)
    return addressed &&
      (parsed.hostname.includes('.') || parsed.hostname === 'localhost')
      ? url
      : null
  } catch {
    return null
  }
}

/** Outside Links a standalone address needs no paste card. */
export function readGift(payload: {
  files: readonly File[]
  text: string
}): Gift | null {
  if (payload.files.length) return { kind: 'files', files: [...payload.files] }
  const text = payload.text
  if (!text.trim() || asLink(text)) return null
  return {
    kind: 'text',
    text,
    lines: text.replace(/\n$/, '').split('\n').length,
    secret: findSecret(text) ?? credentialIn(text),
  }
}

/**
 * Why typed text isn't sent to the server, if it isn't, and the secret it
 * holds: a long paste is scanned once for both.
 */
export function searchHold(query: string): {
  reason: 'short' | 'secret' | 'link' | 'long' | null
  secret: string | null
} {
  const trimmed = query.trim()
  if (trimmed.length < FIND_MINIMUM) return { reason: 'short', secret: null }
  // A link of any length (up to an address's limit) is a link, and a secret
  // of any length or shape is a secret, before either counts as long text.
  if (asLink(trimmed)) return { reason: 'link', secret: null }
  // A credential-carrying link anywhere in it (beside other words, in <…>,
  // in Markdown) counts too: neither the search nor the library's address
  // sees it.
  const secret = findSecret(trimmed) ?? credentialIn(trimmed)
  if (secret) return { reason: 'secret', secret }
  if (trimmed.length > SEARCHABLE_MAX || /\n/.test(query))
    return { reason: 'long', secret: null }
  return { reason: null, secret: null }
}

/**
 * Whether a paste goes to a search field whole: more than one line, a secret
 * or a link carrying a credential. A pasted secret (or credential link)
 * replaces what's there, so it's judged, and held back, on its own.
 */
export function pasteIsWhole(pasted: string) {
  const alone = searchHold(pasted).reason
  const credentialLink =
    alone === 'link' &&
    Boolean(linkCarriesCredential(asLink(pasted.trim()) ?? ''))
  return /\n/.test(pasted.trim()) || alone === 'secret' || credentialLink
}
