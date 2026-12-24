import { timingSafeEqual } from 'node:crypto'

/** Whether two strings are the same, in time that depends only on their length. */
export function safeEqual(a: string, b: string): boolean {
  const one = Buffer.from(a)
  const other = Buffer.from(b)
  return one.length === other.length && timingSafeEqual(one, other)
}
