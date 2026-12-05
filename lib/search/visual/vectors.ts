/**
 * Vectors are stored as signed bytes: a unit vector's numbers times 127,
 * rounded. That keeps a 512-number vector to 512 bytes, and ranking comes out
 * the same as with the full numbers for all but near ties.
 */
const SCALE = 127

export function quantize(vectors: Float32Array[]): Buffer {
  const width = vectors[0]?.length ?? 0
  const out = Buffer.alloc(vectors.length * width)
  vectors.forEach((vector, row) => {
    for (let index = 0; index < width; index++)
      out.writeInt8(
        Math.max(-SCALE, Math.min(SCALE, Math.round(vector[index] * SCALE))),
        row * width + index
      )
  })
  return out
}

/** The query as integers on the stored vectors' scale, for integer sums. */
export function queryWeights(query: Float32Array): Int32Array {
  return Int32Array.from(query, (value) => Math.round(value * SCALE * 256))
}

/**
 * How alike the query is to the closest of a file's frames, as cosine
 * similarity: about 0.3 for a strong match with CLIP, 0.2 for none.
 * `vectors` holds `frames` vectors back to back.
 */
export function bestSimilarity(
  weights: Int32Array,
  vectors: Int8Array,
  frames: number
): number {
  const width = weights.length
  let best = -Infinity
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * width
    let sum = 0
    for (let index = 0; index < width; index++)
      sum += weights[index] * vectors[start + index]
    if (sum > best) best = sum
  }
  return best / (SCALE * SCALE * 256)
}

/** Lower similarities never match. Tuned on CLIP ViT-B/32 (8-bit). */
export const MATCH_FLOOR = 0.245
/**
 * Matches more than this far below the best one are left out: a clearly
 * better match means the weaker ones are mostly chance.
 */
export const MATCH_BAND = 0.035
/** Matches kept for one search at most. */
export const MATCH_LIMIT = 200

export interface Scored {
  fileId: string
  score: number
}

/** The matches worth showing, best first. */
export function selectMatches(scored: Scored[], limit = MATCH_LIMIT): Scored[] {
  const kept = scored
    .filter(({ score }) => score >= MATCH_FLOOR)
    .sort((a, b) => b.score - a.score)
  if (!kept.length) return []
  const cut = kept[0].score - MATCH_BAND
  return kept.filter(({ score }) => score >= cut).slice(0, limit)
}
