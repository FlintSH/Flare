import { describe, expect, it } from 'vitest'

import { MAX_EDITS, diffSources } from '@/lib/plugins/diff'

const lines = (count: number, prefix = 'line') =>
  Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`)
const text = (items: string[]) => `${items.join('\n')}\n`

describe('diffSources', () => {
  it('finds nothing between two copies, whatever their line endings', () => {
    expect(diffSources('a\nb\n', 'a\r\nb')).toEqual({
      hunks: [],
      added: 0,
      removed: 0,
    })
  })

  it('shows one change with three lines either side', () => {
    const before = lines(20)
    const after = [...before]
    after[9] = 'changed'
    const diff = diffSources(text(before), text(after))
    expect(diff).toMatchObject({ added: 1, removed: 1 })
    expect(diff?.hunks).toHaveLength(1)
    expect(diff?.hunks[0]).toMatchObject({
      oldStart: 7,
      oldLines: 7,
      newStart: 7,
      newLines: 7,
    })
    expect(diff?.hunks[0].lines.map((line) => line.kind)).toEqual([
      'same',
      'same',
      'same',
      'removed',
      'added',
      'same',
      'same',
      'same',
    ])
  })

  it('keeps changes close together in one hunk and far apart in two', () => {
    const before = lines(40)
    const near = [...before]
    near[5] = 'a'
    near[11] = 'b'
    expect(diffSources(text(before), text(near))?.hunks).toHaveLength(1)
    const far = [...before]
    far[5] = 'a'
    far[30] = 'b'
    const hunks = diffSources(text(before), text(far))?.hunks
    expect(hunks).toHaveLength(2)
    expect(hunks?.[1]).toMatchObject({ oldStart: 28, newStart: 28 })
  })

  it('numbers lines after an insertion in the new source', () => {
    const before = lines(10)
    const after = [...before.slice(0, 2), 'new', ...before.slice(2)]
    const diff = diffSources(text(before), text(after))
    expect(diff).toMatchObject({ added: 1, removed: 0 })
    expect(diff?.hunks[0]).toMatchObject({
      oldStart: 1,
      oldLines: 5,
      newStart: 1,
      newLines: 6,
    })
  })

  it('rebuilds the new source from its hunks', () => {
    const before = lines(60)
    const after = before
      .filter((_, index) => index % 7 !== 3)
      .map((line, index) => (index % 11 === 0 ? `${line}!` : line))
    const diff = diffSources(text(before), text(after))
    expect(diff).not.toBeNull()
    const rebuilt = [...before]
    for (const hunk of [...(diff?.hunks ?? [])].reverse())
      rebuilt.splice(
        hunk.oldStart - 1,
        hunk.oldLines,
        ...hunk.lines
          .filter((line) => line.kind !== 'removed')
          .map((line) => line.text)
      )
    expect(rebuilt).toEqual(after)
  })

  it('gives up past the edit limit, so the review shows the new source', () => {
    const before = lines(MAX_EDITS, 'old')
    const after = lines(MAX_EDITS, 'new')
    expect(diffSources(text(before), text(after))).toBeNull()
  })
})
