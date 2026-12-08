import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

import { embedText } from './embedder'
import { modelPresent } from './model'
import { forgetDeleted, scoreAccount } from './store'
import { LOWEST_FLOOR, type Scored, selectMatches } from './vectors'

const logger = loggers.visualSearch

/** Shorter queries describe too little to look for. */
export const VISUAL_MINIMUM = 3
/** Longer ones are cut: the model reads about 60 words at most. */
const VISUAL_MAXIMUM = 300
/**
 * A search doesn't wait longer than this for the model; it answers with the
 * other matches instead. Starting the model from cold takes 1 to 2 seconds.
 */
const WAIT_MS = 8_000
/** Recent queries' vectors, so paging and the timeline don't embed again. */
const REMEMBERED_QUERIES = 256
/** The best-scoring files checked against the files table, at most. */
const CANDIDATES = 2_000

const stateKey = Symbol.for('flare.search.visualQueries')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: Map<string, Promise<Float32Array>>
}
const queries: Map<string, Promise<Float32Array>> = (processState[stateKey] ??=
  new Map())

function queryVector(text: string): Promise<Float32Array> {
  const known = queries.get(text)
  if (known) {
    queries.delete(text)
    queries.set(text, known)
    return known
  }
  const vector = embedText(text)
  queries.set(text, vector)
  // A failure isn't remembered.
  vector.catch(() => queries.delete(text))
  for (const oldest of queries.keys()) {
    if (queries.size <= REMEMBERED_QUERIES) break
    queries.delete(oldest)
  }
  return vector
}

/**
 * The scores of files that still exist. Held vectors can include files
 * deleted since they were read, and a deleted file's score would otherwise
 * set the bar the live matches are held to.
 */
async function liveOnly(userId: string, scored: Scored[]) {
  const candidates = scored
    .filter(({ score }) => score >= LOWEST_FLOOR)
    .sort((a, b) => b.score - a.score)
    .slice(0, CANDIDATES)
  if (!candidates.length) return candidates
  const live = new Set(
    (
      await prisma.file.findMany({
        where: { userId, id: { in: candidates.map(({ fileId }) => fileId) } },
        select: { id: true },
      })
    ).map(({ id }) => id)
  )
  if (live.size === candidates.length) return candidates
  forgetDeleted(userId)
  return candidates.filter(({ fileId }) => live.has(fileId))
}

/**
 * Whether the query reads as words describing something, rather than a file
 * name, code or number, which the model would match by chance: at least one
 * word of three letters, and nothing like `IMG_4102`, `report.pdf` or a path.
 */
export function describesSomething(query: string) {
  const words = query.split(' ')
  if (
    words.some((word) =>
      /[_/\\@#]|\p{L}\p{N}|\p{N}\p{L}|\.\p{L}{1,5}$/u.test(word)
    )
  )
    return false
  return words.some((word) =>
    /^\p{L}{3,}$/u.test(word.replace(/[^\p{L}]+$/u, ''))
  )
}

function normalized(query: string) {
  return query
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, VISUAL_MAXIMUM)
    .toLowerCase()
}

/**
 * The account's images and videos that look like what the query describes,
 * best first. Empty when visual search is off, the model isn't downloaded,
 * the query is too short, or the model doesn't answer in time: search then
 * matches by name and text alone, as it does without visual search.
 */
export async function visualMatches(
  userId: string,
  query: string | null | undefined
): Promise<Scored[]> {
  const text = normalized(query ?? '')
  if (text.length < VISUAL_MINIMUM || !describesSomething(text)) return []
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const config = await getConfig()
    if (!config.settings.general.visualSearch.enabled) return []
    if (!(await modelPresent())) return []
    const vector = await Promise.race([
      queryVector(text),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), WAIT_MS)
      }),
    ])
    if (!vector) return []
    return selectMatches(
      await liveOnly(userId, await scoreAccount(userId, vector)),
      config.settings.general.visualSearch.strictness
    )
  } catch (error) {
    logger.debug('Visual search unavailable for a query', {
      error: error instanceof Error ? error.message : String(error),
    })
    return []
  } finally {
    clearTimeout(timer)
  }
}

/** The IDs of `visualMatches`, for filters. */
export async function visualMatchIds(
  userId: string,
  query: string | null | undefined
): Promise<string[]> {
  return (await visualMatches(userId, query)).map(({ fileId }) => fileId)
}
