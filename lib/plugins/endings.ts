/**
 * What a run's answer means: how a background run or an action ended, the
 * file an action gets, and the calls an action may make. Shared by live runs
 * and dry ones, so a test judges a plugin exactly as Flare runs it; nothing
 * here reaches the database.
 */
import type { RunCalls } from './calls'
import type { CallAnswer, RunOutcome } from './host'
import { type ActionResult, type UploadView, readActionResult } from './results'

/** A hook's answer as the sandbox sent it: JSON text, or nothing. */
export function parseAnswer(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    // Not JSON: readUploadResult refuses it with a message for the author.
    return Symbol.for('unreadable')
  }
}

/** How a run ended, from what the sandbox answered and what its calls did. */
export type RunEnding =
  | { status: 'done' }
  | { status: 'failed'; code: string }
  | { status: 'retry'; code: string; afterMs?: number }

/**
 * Returning ends a run as done. `Fail`, a 4xx answer other than 408 or 429
 * that the plugin didn't catch, a call Flare refused, or a missing hook ends
 * it as failed at once, since trying again can't help. Anything else (time
 * limits, network errors, 408, 429, 5xx, a thrown error) is tried again.
 */
export function runEnding(
  outcome: RunOutcome,
  calls: { refused: boolean; retryAfterMs?: number }
): RunEnding {
  if (outcome.status === 'ok') return { status: 'done' }
  if (outcome.status === 'missing') return { status: 'failed', code: 'missing' }
  const { error } = outcome
  if (error.name === 'Fail') return { status: 'failed', code: 'fail' }
  if (
    error.name === 'FetchError' &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  )
    return { status: 'failed', code: 'http' }
  if (calls.refused) return { status: 'failed', code: 'refused' }
  return {
    status: 'retry',
    code: error.code ?? 'error',
    ...(calls.retryAfterMs !== undefined && { afterMs: calls.retryAfterMs }),
  }
}

/** The file an action gets: its details, and its links as the person who picked it can open them. */
export interface PickedFile extends UploadView {
  /** Its share page. It never carries a password. */
  url: string
  /** Its bytes, or null for a file with a password: that link would carry it. */
  rawUrl: string | null
}

export function pickedFile(
  view: UploadView,
  links: { page: string; content: string }
): PickedFile {
  return {
    ...view,
    url: links.page,
    rawUrl: view.hasPassword ? null : links.content,
  }
}

const REFUSED: Record<string, string> = {
  'store.get':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.set':
    'Actions keep nothing between runs; only onFileReady has a store',
  'store.delete':
    'Actions keep nothing between runs; only onFileReady has a store',
  'file.update': 'Actions can’t change files',
}

/** Answers an action's host calls other than `fetch`: every one is refused. */
export async function refuseActionCall(name: string): Promise<CallAnswer> {
  return {
    error: { message: REFUSED[name] ?? `${name} is not available here` },
  }
}

/** An action's host calls: `fetch` through `calls`, the rest refused. */
export function actionCalls(calls: RunCalls) {
  return (name: string, args: unknown): Promise<CallAnswer> =>
    name === 'fetch' ? calls.answer(name, args) : refuseActionCall(name)
}

/** How an action's run ended, from what the sandbox answered. */
export type ActionEnding =
  | { status: 'done'; result: ActionResult | null }
  | {
      status: 'failed'
      /** Flare's reason: `result`, `missing`, or the sandbox's own. */
      code: string
      message: string
      line?: number
      column?: number
    }

export function actionEnding(outcome: RunOutcome, key: string): ActionEnding {
  if (outcome.status === 'missing')
    return {
      status: 'failed',
      code: 'missing',
      message: `actions.${key}.run is not a function`,
    }
  if (outcome.status === 'error')
    return {
      status: 'failed',
      code:
        outcome.error.name === 'Fail'
          ? 'fail'
          : (outcome.error.code ?? 'error'),
      message: outcome.error.message,
      ...(outcome.error.line !== undefined && { line: outcome.error.line }),
      ...(outcome.error.column !== undefined && {
        column: outcome.error.column,
      }),
    }
  const read = readActionResult(parseAnswer(outcome.value))
  return read.ok
    ? { status: 'done', result: read.result }
    : { status: 'failed', code: 'result', message: read.message }
}
