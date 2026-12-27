/** Keep user input literal in PostgreSQL LIKE and Prisma's insensitive filters. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}
