/**
 * How the library's folder and tag names are written and compared, apart from
 * the Zod schema helper in `names.ts`, so browser components stay Zod-free.
 */

/** A name as Flare stores and shows it: NFKC, trimmed, single spaces. */
export function normalizeName(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ')
}

/** Names are unique without regard to letter case: the stored `normalizedName`. */
export function nameKey(name: string) {
  return name.toLowerCase()
}

export function isPlainName(name: string) {
  return !/[\p{Cc}\p{Cf}]/u.test(name)
}

export const PLAIN_NAME_MESSAGE = 'Use a plain-text name.'
