import { describe, expect, it } from 'vitest'

import { fileListFilters } from '@/lib/files/list-filters'
import centers from '@/lib/search/visual/centers.json'
import { VISUAL_MODEL } from '@/lib/search/visual/model'
import { describesSomething } from '@/lib/search/visual/search'
import {
  IMAGE_CENTER,
  MATCH_BAND,
  MATCH_FLOORS,
  TEXT_CENTER,
  bestSimilarity,
  frameLengths,
  prepareQuery,
  quantize,
  selectMatches,
} from '@/lib/search/visual/vectors'

function unit(values: number[]) {
  const length = Math.hypot(...values)
  return Float32Array.from(values, (value) => value / length)
}

function random(width: number, seed: number) {
  let state = seed
  return unit(
    Array.from({ length: width }, () => {
      state = (state * 1103515245 + 12345) % 2 ** 31
      return state / 2 ** 31 - 0.5
    })
  )
}

const dot = (a: Float32Array, b: Float32Array) =>
  a.reduce((sum, value, index) => sum + value * b[index], 0)

function centered(vector: Float32Array, center: Float32Array) {
  return unit(Array.from(vector, (value, index) => value - center[index]))
}

describe('visual search vectors', () => {
  it('has centers for the model it runs', () => {
    expect(centers.model).toBe(VISUAL_MODEL.id)
    expect(TEXT_CENTER).toHaveLength(VISUAL_MODEL.dimensions)
    expect(IMAGE_CENTER).toHaveLength(VISUAL_MODEL.dimensions)
  })

  it('scores the cosine between query and frame, each from its center', () => {
    const width = 512
    const query = random(width, 1)
    const frames = [random(width, 2), random(width, 3), random(width, 4)]
    const stored = quantize(frames)
    expect(stored).toHaveLength(frames.length * width)
    const bytes = new Int8Array(stored.buffer, stored.byteOffset, stored.length)
    const lengths = frameLengths(bytes, width)
    expect(lengths).toHaveLength(frames.length)
    const prepared = prepareQuery(query)
    const expected = frames.map((frame) =>
      dot(centered(query, TEXT_CENTER), centered(frame, IMAGE_CENTER))
    )
    // One frame alone scores its own centered cosine.
    expect(
      bestSimilarity(prepared, bytes.subarray(0, width), lengths, 1)
    ).toBeCloseTo(expected[0], 2)
    // A video scores as its closest frame.
    expect(bestSimilarity(prepared, bytes, lengths, frames.length)).toBeCloseTo(
      Math.max(...expected),
      2
    )
  })

  it('keeps matches above the strictness floor and near the best, best first', () => {
    const floor = MATCH_FLOORS.balanced
    const best = floor + MATCH_BAND
    const selected = selectMatches([
      { fileId: 'weak', score: floor - 0.01 },
      { fileId: 'close', score: best - MATCH_BAND / 2 },
      { fileId: 'best', score: best },
      { fileId: 'far', score: best - MATCH_BAND - 0.001 },
    ])
    expect(selected.map(({ fileId }) => fileId)).toEqual(['best', 'close'])
    expect(selectMatches([{ fileId: 'weak', score: floor - 0.01 }])).toEqual([])
    const many = Array.from({ length: 10 }, (_, index) => ({
      fileId: String(index),
      score: 0.3,
    }))
    expect(selectMatches(many, 'balanced', 3)).toHaveLength(3)
  })

  it('lets stricter settings show fewer matches', () => {
    const scores = [0.21, 0.24, 0.27].map((score, index) => ({
      fileId: String(index),
      score,
    }))
    const shown = (strictness: 'loose' | 'balanced' | 'strict') =>
      selectMatches(scores, strictness).length
    expect([shown('loose'), shown('balanced'), shown('strict')]).toEqual([
      3, 2, 1,
    ])
    expect(MATCH_FLOORS.loose).toBeLessThan(MATCH_FLOORS.balanced)
    expect(MATCH_FLOORS.balanced).toBeLessThan(MATCH_FLOORS.strict)
  })
})

describe('what visual search looks for', () => {
  it('takes words that describe something', () => {
    for (const query of [
      'lighthouse',
      'a dog on the beach',
      'man’s red car',
      'café',
      '2 cats',
    ])
      expect(describesSomething(query), query).toBe(true)
  })

  it('leaves file names, codes and numbers to name and text matching', () => {
    for (const query of [
      'img_4102',
      'IMG_410',
      'report.pdf',
      'dsc0042',
      'uploads/2024',
      '12345',
      'ab',
      '#tag',
    ])
      expect(describesSomething(query), query).toBe(false)
  })
})

describe('library filters with visual matches', () => {
  const search = new URLSearchParams({ search: 'lighthouse' })

  it('matches the found files as well as names and image text', () => {
    const { where, sql } = fileListFilters('owner', search, ['a', 'b'])
    expect(where.AND).toEqual([
      {
        OR: [
          { name: { contains: 'lighthouse', mode: 'insensitive' } },
          { ocrText: { contains: 'lighthouse', mode: 'insensitive' } },
          { id: { in: ['a', 'b'] } },
        ],
      },
    ])
    expect(sql.sql).toContain('f.id IN')
    expect(sql.values).toEqual(
      expect.arrayContaining(['%lighthouse%', 'a', 'b'])
    )
  })

  it('searches as before without visual matches', () => {
    const { where, sql } = fileListFilters('owner', search)
    expect(where.AND).toEqual([
      {
        OR: [
          { name: { contains: 'lighthouse', mode: 'insensitive' } },
          { ocrText: { contains: 'lighthouse', mode: 'insensitive' } },
        ],
      },
    ])
    expect(sql.sql).not.toContain('f.id IN')
  })
})
