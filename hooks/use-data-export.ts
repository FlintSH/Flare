import { useEffect } from 'react'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  RefusedRequest,
  type RequestOptions,
  apiRequest,
  retryable,
} from '@/lib/client/request'
import { type PreparedExport, isActiveExport } from '@/lib/users/export-shared'

import { ACCOUNT_DATA, accountKey, useSessionScope } from './use-account-query'
import { useToast } from './use-toast'

export const PREPARED_EXPORT_URL = '/api/profile/export/prepared'
/** The download of one finished export, so a replaced one is never served. */
export const exportDownloadUrl = (id: string) =>
  `${PREPARED_EXPORT_URL}/download?id=${encodeURIComponent(id)}`

/** How often the page asks about an export being prepared while it's in view. */
export const WATCH_MS = 1_000
/** How long to wait after a check that couldn't reach Flare. */
const RETRY_MS = 10_000
/** How often, and for how long, to look for a start or cancel that got no answer. */
const UNSURE_MS = 3_000
const UNSURE_FOR_MS = 45_000
/** Timers can't wait longer than about 24 days. */
const LONGEST_TIMER_MS = 2 ** 31 - 1
/** File names kept on screen, newest first. */
const RECENT_NAMES = 4
/**
 * A check that hasn't answered by then counts as Flare being unreachable,
 * and a start or cancel as failed.
 */
const ANSWER_TIMEOUT_MS = 15_000

type Shown = {
  export: PreparedExport | null
  /** Names of the files most recently seen being added, newest first. */
  recent: string[]
}

const UNREACHABLE = 'Can’t reach Flare right now. Trying again…'
const SIGNED_OUT = 'Sign in again to keep this page up to date.'
const NO_ACCESS =
  'You no longer have access to exports. Ask your administrator about your role.'
const STUCK = 'Couldn’t check on your export. Reload the page to try again.'

/** What to tell the owner when a check fails. */
function noticeFor(error: Error) {
  if (retryable(error)) return UNREACHABLE
  const status = error instanceof RefusedRequest ? error.status : null
  return status === 401 ? SIGNED_OUT : status === 403 ? NO_ACCESS : STUCK
}

/** What the account has now, with the names seen so far while files are added. */
function following(
  before: Shown | undefined,
  { export: next }: Pick<Shown, 'export'>
): Shown {
  // A retry starts over, so names from the run before go too.
  if (next?.status !== 'running') return { export: next, recent: [] }
  const names = new Set([next.current, ...(before?.recent ?? [])])
  return {
    export: next,
    recent: [...names].filter((name) => name !== null).slice(0, RECENT_NAMES),
  }
}

/** Asks the export route, for no longer than `ANSWER_TIMEOUT_MS`. */
function ask(path: string, options?: RequestOptions) {
  return apiRequest<Pick<Shown, 'export'>>(path, {
    ...options,
    whole: true,
    signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  })
}

/** The account's data export, followed while it is prepared. */
export function useDataExport() {
  const { toast } = useToast()
  const client = useQueryClient()
  const scope = useSessionScope()
  const queryKey = accountKey('data-export', scope)

  // Each names the export on screen, so a page left open never acts on one
  // started or replaced elsewhere; the answer shows what the account has.
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (method: 'POST' | 'DELETE') => {
      const seen = data?.export?.id ?? null
      return method === 'POST'
        ? ask(PREPARED_EXPORT_URL, { method, body: { replaces: seen } })
        : ask(`${PREPARED_EXPORT_URL}?id=${encodeURIComponent(seen ?? '')}`, {
            method,
          })
    },
    onSuccess: async (answer) => {
      // A check already on its way answers for before this.
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, following(undefined, answer))
    },
    onError: (error, method) => {
      toast({
        title:
          method === 'POST'
            ? 'Couldn’t start the export'
            : 'Couldn’t remove the export',
        // Only the time limit aborts a request, and Chrome before 124 doesn't
        // call that a TimeoutError.
        description:
          error instanceof DOMException
            ? 'Flare didn’t answer in time.'
            : error.message,
        variant: 'destructive',
      })
      void client.invalidateQueries({ queryKey })
    },
  })

  const { data, error, refetch } = useQuery({
    ...ACCOUNT_DATA,
    queryKey,
    queryFn: async () => {
      const answer = await ask(PREPARED_EXPORT_URL)
      return following(client.getQueryData<Shown>(queryKey), answer)
    },
    enabled: !!scope,
    networkMode: 'always',
    // The interval asks again; a failure is shown at once.
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: ({ state }) => {
      // Asking again can't help until the owner comes back to the page.
      if (state.error && !retryable(state.error)) return false
      const current = state.data?.export
      if (isActiveExport(current)) return WATCH_MS
      if (state.error) return RETRY_MS
      // One that got no answer may still go through.
      if (
        change.error &&
        retryable(change.error) &&
        Date.now() < change.submittedAt + UNSURE_FOR_MS
      )
        return UNSURE_MS
      if (!current?.expiresAt) return false
      const left = Date.parse(current.expiresAt) - Date.now()
      return left > 0 ? Math.min(left + 1_000, LONGEST_TIMER_MS) : RETRY_MS
    },
  })

  // As on coming back from signing in again in another window, which React
  // Query doesn't notice.
  useEffect(() => {
    const look = () => void refetch({ cancelRefetch: false })
    window.addEventListener('focus', look)
    return () => window.removeEventListener('focus', look)
  }, [refetch])

  const notice = error && noticeFor(error)
  return {
    /** `undefined` until the first answer arrives, then null for none. */
    export: data?.export,
    recent: data?.recent ?? [],
    pending: change.isPending,
    /** Why the page can't show the export's current state, when it can't. */
    notice,
    /** Starting can't work until the owner signs in again or regains access. */
    blocked: notice === SIGNED_OUT || notice === NO_ACCESS,
    start: () => change.mutate('POST'),
    discard: () => change.mutate('DELETE'),
  }
}
