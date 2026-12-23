/**
 * Text that matches itself in LIKE and ILIKE, where `\`, `%` and `_` stand
 * for something else. Prisma compares with them for `contains`, `startsWith`
 * and everything insensitive, and escapes nothing itself.
 */
export const literal = (text: string) =>
  text.replace(/[\\%_]/g, (character) => `\\${character}`)
