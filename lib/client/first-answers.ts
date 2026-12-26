import type { SpaBootstrapPayload } from '@/client/bootstrap'

/** How long after a page load what came with it still counts as just read. */
const FRESH_MS = 10_000

let session: string | undefined
let answers = new Map<string, unknown>()

export function pageJustLoaded() {
  return performance.now() < FRESH_MS
}

/** Keeps the API answers the server put in the page. */
export function keepFirstAnswers(
  page: Pick<SpaBootstrapPayload, 'session' | 'answers'>
) {
  const user = page.session?.user
  session = user && JSON.stringify([user.id, user.sessionId])
  answers = new Map(Object.entries(page.answers ?? {}))
}

/** The answer to `path` that came with the page, until it has been shown. */
export function firstAnswer<T>(scope: string | undefined, path: string) {
  return scope && scope === session && pageJustLoaded()
    ? (answers.get(path) as T | undefined)
    : undefined
}

/**
 * Lets go of an answer once everything drawn with it has it. What is shown
 * later reads it again, so a change made elsewhere since then appears.
 */
export function firstAnswerShown(path: string) {
  if (answers.has(path)) setTimeout(() => answers.delete(path))
}
