/**
 * Changing several files at once from the browser. Each file goes through
 * the endpoint that changes one file, a few at a time, so every file gets
 * the checks, the audit entry and the answer a single change gets, and one
 * that fails doesn't stop the rest. Deleting takes one request for all of
 * them instead. Browser-safe.
 */
import type { ExpiryAction } from '@/types/events'

import { RefusedRequest } from '@/lib/client/request'

/** Requests in flight at once: quick for 100 files, light on the server. */
const AT_ONCE = 4

const TRY_AGAIN = 'Please try again.'

/** No answer arrived: `fetch` rejects with a TypeError. */
const OFFLINE = 'Check your connection.'

/** What a failed change says: the server's reason, or that none arrived. */
export function failureReason(error: unknown) {
  if (error instanceof RefusedRequest) return error.message
  return error instanceof TypeError ? OFFLINE : TRY_AGAIN
}

export interface FileOutcome<File> {
  file: File
  /** Why it didn't change; absent when it did. */
  error?: string
  /** The server no longer has the file. */
  gone?: boolean
}

/**
 * Runs `change` for each file and answers with each file's outcome, in the
 * files' order. Files not reached before `signal` aborted have none.
 */
export async function eachFile<File>(
  files: readonly File[],
  change: (file: File) => Promise<unknown>,
  {
    signal,
    onProgress,
  }: { signal: AbortSignal; onProgress?: (done: number) => void }
): Promise<FileOutcome<File>[]> {
  const outcomes: (FileOutcome<File> | undefined)[] = files.map(() => undefined)
  let next = 0
  let done = 0
  const worker = async () => {
    while (next < files.length && !signal.aborted) {
      const index = next++
      const file = files[index]
      try {
        // A few workers share the queue, so the server changes the account's files in turn.
        await change(file)
        outcomes[index] = { file }
      } catch (error) {
        const refused = error instanceof RefusedRequest
        // A refusal is the server's answer and carries its reason. Anything
        // else is logged, unless the page that asked is gone.
        if (!refused && !signal.aborted)
          console.error('Error changing a file:', error)
        outcomes[index] = {
          file,
          error: failureReason(error),
          ...(refused && error.status === 404 ? { gone: true } : {}),
        }
      }
      onProgress?.(++done)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, files.length) }, worker)
  )
  return outcomes.filter((outcome) => outcome !== undefined)
}

/**
 * What a change that missed some files says: how many changed, which
 * didn't, and why. Null when every file changed.
 */
export function failureReport(
  outcomes: readonly FileOutcome<{ name: string }>[]
): string | null {
  const failed = outcomes.filter((outcome) => outcome.error)
  if (!failed.length) return null
  const changed = outcomes.length - failed.length
  const reasons = [...new Set(failed.map((outcome) => outcome.error))]
  const named = failed.slice(0, 3).map((outcome) => outcome.file.name)
  const names =
    failed.length > named.length
      ? `${named.join(', ')} and ${failed.length - named.length} more`
      : named.join(', ')
  return `${changed ? `Changed ${changed} of ${outcomes.length}. ` : ''}${
    failed.length === 1
      ? `${names} couldn’t be changed`
      : `${failed.length} files couldn’t be changed (${names})`
  }: ${reasons.join(' ')}`
}

type Access = 'PUBLIC' | 'PRIVATE'

/**
 * Who can open the files: the one answer when they agree (null when they
 * don't), and how many are public and private.
 */
export function sharedAccess(files: readonly { visibility: Access }[]) {
  const open = files.filter((file) => file.visibility === 'PUBLIC').length
  const closed = files.length - open
  const value: Access | null =
    !files.length || (open && closed) ? null : open ? 'PUBLIC' : 'PRIVATE'
  return { value, public: open, private: closed }
}

/**
 * When the files expire: the one deadline when every file has the same one
 * with the same outcome (null otherwise), the outcome the deadlines set
 * share (deletion when they differ or none is set), and how many files have
 * a deadline.
 */
export function sharedExpiry(
  files: readonly {
    expiresAt?: string | null
    expiryAction?: ExpiryAction | null
  }[]
) {
  const expiring = files.filter((file) => file.expiresAt)
  const outcomeOf = (file: (typeof files)[number]) =>
    file.expiryAction ?? 'DELETE'
  const at = (file: (typeof files)[number]) =>
    new Date(file.expiresAt as string).getTime()
  const [first] = expiring
  const oneOutcome =
    !!first && expiring.every((file) => outcomeOf(file) === outcomeOf(first))
  const oneDeadline =
    oneOutcome &&
    expiring.length === files.length &&
    expiring.every((file) => at(file) === at(first))
  return {
    expires: oneDeadline ? new Date(at(first)) : null,
    outcome: oneOutcome ? outcomeOf(first) : ('DELETE' as ExpiryAction),
    pending: expiring.length,
  }
}
