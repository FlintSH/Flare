/**
 * What an update changes in a plugin's source, line by line, for its
 * review: unified hunks with three lines of context. Myers' algorithm, so a
 * small change to a long file stays cheap. Two sources that differ in more
 * than `MAX_EDITS` lines aren't compared; the review offers both files
 * instead. Browser-safe.
 */

export interface DiffLine {
  kind: 'same' | 'added' | 'removed'
  text: string
}

export interface DiffHunk {
  /** 1-based, as in a unified diff's `@@ -oldStart,oldLines +newStart,newLines @@`. */
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export interface SourceDiff {
  hunks: DiffHunk[]
  added: number
  removed: number
}

const CONTEXT = 3
export const MAX_EDITS = 1000

function split(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** The edit script from `a` to `b`, or null past `MAX_EDITS` changed lines. */
function script(a: string[], b: string[]): DiffLine[] | null {
  // Lines shared at both ends aren't part of the search.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const head = a.slice(0, start).map((text) => same(text))
  const tail = a.slice(endA).map((text) => same(text))
  const middle = myers(a.slice(start, endA), b.slice(start, endB))
  return middle && [...head, ...middle, ...tail]
}

const same = (text: string): DiffLine => ({ kind: 'same', text })

function myers(a: string[], b: string[]): DiffLine[] | null {
  const n = a.length
  const m = b.length
  const limit = Math.min(n + m, MAX_EDITS)
  const offset = limit + 1
  const v = new Int32Array(2 * limit + 3)
  // For each number of edits, the furthest x on each diagonal k reached
  // with one fewer: trace[d][k + d + 1].
  const trace: Int32Array[] = []
  for (let d = 0; d <= limit; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2))
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])
          ? v[offset + k + 1]
          : v[offset + k - 1] + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) return backtrack(trace, a, b, d)
    }
  }
  return null
}

function backtrack(
  trace: Int32Array[],
  a: string[],
  b: string[],
  edits: number
): DiffLine[] {
  const out: DiffLine[] = []
  let x = a.length
  let y = b.length
  for (let d = edits; d > 0; d--) {
    const v = trace[d]
    const at = (k: number) => v[k + d + 1]
    const k = x - y
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1))
    const fromX = at(down ? k + 1 : k - 1)
    // Back along the same lines to just after the one edit.
    const afterEdit = down ? fromX : fromX + 1
    while (x > afterEdit) {
      out.push(same(a[x - 1]))
      x--
      y--
    }
    if (down) {
      out.push({ kind: 'added', text: b[y - 1] })
      y--
    } else {
      out.push({ kind: 'removed', text: a[x - 1] })
      x--
    }
  }
  while (x > 0 && y > 0) {
    out.push(same(a[x - 1]))
    x--
    y--
  }
  return out.reverse()
}

/** The changes from `before` to `after`, or null when they're too different to show. */
export function diffSources(before: string, after: string): SourceDiff | null {
  const lines = script(split(before), split(after))
  if (!lines) return null
  // Each entry's line number in the old and the new source.
  const oldAt: number[] = []
  const newAt: number[] = []
  const changed: number[] = []
  let oldLine = 1
  let newLine = 1
  let added = 0
  let removed = 0
  for (const [index, line] of lines.entries()) {
    oldAt.push(oldLine)
    newAt.push(newLine)
    if (line.kind !== 'added') oldLine++
    if (line.kind !== 'removed') newLine++
    if (line.kind === 'added') added++
    if (line.kind === 'removed') removed++
    if (line.kind !== 'same') changed.push(index)
  }
  const hunks: DiffHunk[] = []
  for (let first = 0; first < changed.length;) {
    // Changes closer than twice the context share a hunk.
    let last = first
    while (
      last + 1 < changed.length &&
      changed[last + 1] - changed[last] - 1 <= 2 * CONTEXT
    )
      last++
    const from = Math.max(0, changed[first] - CONTEXT)
    const to = Math.min(lines.length, changed[last] + CONTEXT + 1)
    const slice = lines.slice(from, to)
    hunks.push({
      oldStart: oldAt[from],
      oldLines: slice.filter((line) => line.kind !== 'added').length,
      newStart: newAt[from],
      newLines: slice.filter((line) => line.kind !== 'removed').length,
      lines: slice,
    })
    first = last + 1
  }
  return { hunks, added, removed }
}
