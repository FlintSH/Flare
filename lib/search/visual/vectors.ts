import centers from './centers.json'
import type { MatchStrictness } from './strictness'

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

/**
 * The model's average text and average image (`centers.json`, written by
 * `scripts/visual-search/centers.mjs`). CLIP puts every text in one region
 * and every image in another, and some images, like busy photos and
 * screenshots, sit near every text. Measured from these centers instead of
 * from zero, a file has to look like what the query names more than it looks
 * like anything, and scores from different queries can share one floor.
 */
export const TEXT_CENTER = Float32Array.from(centers.text)
export const IMAGE_CENTER = Float32Array.from(centers.image)

const IMAGE_CENTER_LENGTH_SQUARED = IMAGE_CENTER.reduce(
  (sum, value) => sum + value * value,
  0
)

/** A query ready to score stored frames. */
export interface VisualQuery {
  /** The centered, unit-length query on the stored vectors' scale. */
  weights: Int32Array
  /** How alike the query is to the image center. */
  offset: number
}

/** The query measured from the text center, as integers for integer sums. */
export function prepareQuery(query: Float32Array): VisualQuery {
  const centered = Float32Array.from(
    query,
    (value, index) => value - TEXT_CENTER[index]
  )
  const length = Math.hypot(...centered) || 1
  let offset = 0
  const weights = Int32Array.from(centered, (value, index) => {
    const unit = value / length
    offset += unit * IMAGE_CENTER[index]
    return Math.round(unit * SCALE * 256)
  })
  return { weights, offset }
}

/**
 * Each stored frame's distance from the image center, the length a
 * centered score is divided by. Computed once when an account's vectors are
 * read, not for every search.
 */
export function frameLengths(vectors: Int8Array, width: number): Float32Array {
  const count = Math.floor(vectors.length / width)
  const lengths = new Float32Array(count)
  for (let frame = 0; frame < count; frame++) {
    const start = frame * width
    let squared = 0
    let toCenter = 0
    for (let index = 0; index < width; index++) {
      const value = vectors[start + index] / SCALE
      squared += value * value
      toCenter += value * IMAGE_CENTER[index]
    }
    lengths[frame] =
      Math.sqrt(squared - 2 * toCenter + IMAGE_CENTER_LENGTH_SQUARED) || 1
  }
  return lengths
}

/**
 * How alike the query is to the closest of a file's frames, as the cosine
 * between the query and the frame, each measured from its center: about
 * 0.3 for a clear match with CLIP ViT-B/32, around 0 for none. `vectors`
 * holds `frames` vectors back to back; `lengths` holds `frameLengths` for
 * them.
 */
export function bestSimilarity(
  query: VisualQuery,
  vectors: Int8Array,
  lengths: Float32Array,
  frames: number
): number {
  const { weights, offset } = query
  const width = weights.length
  let best = -Infinity
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * width
    let sum = 0
    for (let index = 0; index < width; index++)
      sum += weights[index] * vectors[start + index]
    const score = (sum / (SCALE * SCALE * 256) - offset) / lengths[frame]
    if (score > best) best = score
  }
  return best
}

/**
 * The lowest centered similarity that matches, by strictness. Measured on
 * 600 labelled COCO photos and 150 screenshots with 107 queries: `loose`
 * finds about as many right files as the old raw floor did with 38% fewer
 * wrong ones; `balanced` shows 60% fewer wrong files for about a sixth fewer
 * right ones; `strict` is right three times in four.
 */
export const MATCH_FLOORS: Record<MatchStrictness, number> = {
  loose: 0.2,
  balanced: 0.23,
  strict: 0.26,
}
/** The lowest floor: scores below it never match at any strictness. */
export const LOWEST_FLOOR = Math.min(...Object.values(MATCH_FLOORS))
/**
 * Matches more than this far below the best one are left out: a clearly
 * better match means the weaker ones are mostly chance.
 */
export const MATCH_BAND = 0.1
/** Matches kept for one search at most. */
export const MATCH_LIMIT = 200

export interface Scored {
  fileId: string
  score: number
}

/** The matches worth showing at `strictness`, best first. */
export function selectMatches(
  scored: Scored[],
  strictness: MatchStrictness = 'balanced',
  limit = MATCH_LIMIT
): Scored[] {
  const floor = MATCH_FLOORS[strictness]
  const kept = scored
    .filter(({ score }) => score >= floor)
    .sort((a, b) => b.score - a.score)
  if (!kept.length) return []
  const cut = kept[0].score - MATCH_BAND
  return kept.filter(({ score }) => score >= cut).slice(0, limit)
}
