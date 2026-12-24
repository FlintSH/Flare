/**
 * A string's length as zod's `min`, `max` and `length` count it: in code
 * points, so an emoji is one character where `.length` counts two UTF-16
 * units. Browser checks that stand in for a schema must count the same way.
 */
export function characterCount(value: string): number {
  return [...value].length
}

/** "1 file", "6 files", kept on one line (a no-break space). */
export function countOf(value: number, noun: string, plural = `${noun}s`) {
  return `${value.toLocaleString('en-US')} ${value === 1 ? noun : plural}`
}
