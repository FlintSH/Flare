import { useCallback, useEffect, useRef, useState } from 'react'

import { RefusedRequest, apiRequest, retryable } from '@/lib/client/request'
import { type PreparedExport, isActiveExport } from '@/lib/users/export-shared'

import { useToast } from './use-toast'

export const PREPARED_EXPORT_URL = '/api/profile/export/prepared'
/** The download of one finished export, so a replaced one is never served. */
export const exportDownloadUrl = (id: string) =>
  `${PREPARED_EXPORT_URL}/download?id=${encodeURIComponent(id)}`

/** How often the page asks about an export being prepared while it's in view. */
export const WATCH_MS = 1_000
const HIDDEN_WATCH_MS = 10_000
/** File names kept on screen, newest first. */
const RECENT_NAMES = 4
/**
 * A check that hasn't answered by then counts as Flare being unreachable,
 * and a start or cancel as failed.
 */
const CHECK_TIMEOUT_MS = 15_000

type Answer = { export: PreparedExport | null }

const UNREACHABLE = 'Can’t reach Flare right now. Trying again…'
const SIGNED_OUT = 'Sign in again to keep this page up to date.'
const NO_ACCESS =
  'You no longer have access to exports. Ask your administrator about your role.'
const STUCK = 'Couldn’t check on your export. Reload the page to try again.'

/** What to tell the owner when a check fails, and whether checking again can help. */
function failedCheck(error: unknown): { notice: string; again: boolean } {
  if (retryable(error)) return { notice: UNREACHABLE, again: true }
  const status = error instanceof RefusedRequest ? error.status : null
  return {
    notice: status === 401 ? SIGNED_OUT : status === 403 ? NO_ACCESS : STUCK,
    again: false,
  }
}

/**
 * The account's data export, followed while it is prepared: `undefined`
 * until the first answer arrives, then null for none. `recent` holds the
 * names of the files most recently seen being added, newest first.
 */
/**
 * Calls `fn` after `ms`, unless `signal` has stopped first: an effect stops
 * every timer it started, including ones set after an answer arrives, with
 * one abort. Returns a cancel for this timer alone.
 */
function after(ms: number, fn: () => void, signal: AbortSignal): () => void {
  if (signal.aborted) return () => {}
  const cancel = () => {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', cancel)
    fn()
  }, ms)
  signal.addEventListener('abort', cancel)
  return cancel
}

export function useDataExport() {
  const [current, setCurrent] = useState<PreparedExport | null | undefined>()
  const [recent, setRecent] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  /** Why the page can't show the export's current state, when it can't. */
  const [notice, setNotice] = useState<string | null>(null)
  const { toast } = useToast()
  const generation = useRef(0)

  const show = useCallback((next: PreparedExport | null) => {
    setCurrent(next)
    // A retry starts over, so names from the run before go too.
    if (!isActiveExport(next) || next?.status === 'queued') return setRecent([])
    const name = next?.current
    if (name)
      setRecent((names) =>
        names[0] === name
          ? names
          : [name, ...names.filter((item) => item !== name)].slice(
              0,
              RECENT_NAMES
            )
      )
  }, [])

  const refresh = useCallback(async () => {
    const asked = generation.current
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), CHECK_TIMEOUT_MS)
    const answer = await apiRequest<Answer>(PREPARED_EXPORT_URL, {
      whole: true,
      signal: timeout.signal,
    }).finally(() => clearTimeout(timer))
    // An answer that left before a start or cancel would undo it.
    if (asked !== generation.current) return
    setNotice(null)
    show(answer.export)
  }, [show])

  // Until the first answer, nothing can be started: the account may already
  // have an export that starting another would replace.
  // A refused first load asks again on coming back to the page, as after
  // signing in from another tab.
  useEffect(() => {
    const effect = new AbortController()
    const { signal } = effect
    let refused = false
    const load = () => {
      refused = false
      refresh().catch((error) => {
        if (signal.aborted) return
        const failed = failedCheck(error)
        setNotice(failed.notice)
        if (failed.again) after(HIDDEN_WATCH_MS, load, signal)
        else refused = true
      })
    }
    const look = () => {
      if (refused && document.visibilityState === 'visible') load()
    }
    load()
    document.addEventListener('visibilitychange', look, { signal })
    window.addEventListener('focus', look, { signal })
    return () => effect.abort()
  }, [refresh])

  // One check at a time, however many reasons there are to look. A failed
  // check keeps what is on screen, and says whether looking again can help:
  // 'stop' when it can't, as when the session has ended.
  const checking = useRef<Promise<'ok' | 'retry' | 'stop'> | null>(null)
  const check = useCallback(() => {
    const asked = generation.current
    if (checking.current) return checking.current
    const started: Promise<'ok' | 'retry' | 'stop'> = refresh()
      .then(
        () => 'ok' as const,
        (error) => {
          const failed = failedCheck(error)
          // A start or cancel since has shown what the account has now, so
          // this failure says nothing about it: keep looking.
          if (asked !== generation.current) return 'ok' as const
          setNotice(failed.notice)
          return failed.again ? ('retry' as const) : ('stop' as const)
        }
      )
      .finally(() => {
        // A start or cancel may have let a newer check go first.
        if (checking.current === started) checking.current = null
      })
    checking.current = started
    return started
  }, [refresh])

  const active = isActiveExport(current)
  useEffect(() => {
    if (!active) return
    const effect = new AbortController()
    const { signal } = effect
    let cancel = () => {}
    const next = () => {
      cancel()
      cancel = after(
        document.visibilityState === 'visible' ? WATCH_MS : HIDDEN_WATCH_MS,
        tick,
        signal
      )
    }
    const tick = () =>
      void check().then((answered) => {
        if (answered !== 'stop') next()
      })
    const visible = () => {
      if (document.visibilityState === 'visible') tick()
    }
    next()
    // Focus too, as on coming back from signing in again in another window.
    document.addEventListener('visibilitychange', visible, { signal })
    window.addEventListener('focus', visible, { signal })
    return () => effect.abort()
  }, [active, check])

  // A finished export can expire, or be deleted or replaced in another tab:
  // look again on coming back to the page, and once it runs out, until an
  // answer arrives that no longer offers it.
  const ready = current?.status === 'ready'
  const unreachable = notice === UNREACHABLE
  const readyUntil = ready ? current.expiresAt : null
  useEffect(() => {
    if (!ready) return
    const effect = new AbortController()
    const { signal } = effect
    let cancelRetry = () => {}
    // A look that couldn't reach Flare tries again, as its notice says.
    const look = () => {
      if (document.visibilityState !== 'visible') return
      cancelRetry()
      void check().then((answered) => {
        if (answered === 'retry')
          cancelRetry = after(HIDDEN_WATCH_MS, look, signal)
      })
    }
    const atExpiry = () => {
      const left = readyUntil ? Date.parse(readyUntil) - Date.now() : Infinity
      if (!Number.isFinite(left)) return
      // Timers can't wait longer than about 24 days.
      if (left > 0) after(Math.min(left + 1_000, 2 ** 31 - 1), atExpiry, signal)
      else
        void check().then((answered) => {
          if (answered !== 'stop') after(HIDDEN_WATCH_MS, atExpiry, signal)
        })
    }
    atExpiry()
    // While it says it is trying again, it does, until Flare answers.
    if (unreachable) cancelRetry = after(HIDDEN_WATCH_MS, look, signal)
    document.addEventListener('visibilitychange', look, { signal })
    window.addEventListener('focus', look, { signal })
    return () => effect.abort()
  }, [ready, readyUntil, unreachable, check])

  // With no export being prepared, coming back to the page looks again, for
  // one started in another tab or by a start whose answer was lost.
  // While it says it is trying again, it does, until Flare answers.
  const idle = current === null || current?.status === 'failed'
  useEffect(() => {
    if (!idle) return
    const effect = new AbortController()
    const { signal } = effect
    let cancel = () => {}
    const look = () => {
      cancel()
      if (document.visibilityState !== 'visible') return
      void check().then((answered) => {
        if (answered === 'retry') cancel = after(HIDDEN_WATCH_MS, look, signal)
      })
    }
    if (unreachable) cancel = after(HIDDEN_WATCH_MS, look, signal)
    document.addEventListener('visibilitychange', look, { signal })
    window.addEventListener('focus', look, { signal })
    return () => effect.abort()
  }, [idle, unreachable, check])

  // A start or cancel that didn't answer may still go through later, so the
  // page looks a few more times before trusting what it shows.
  const followUps = useRef<ReturnType<typeof setTimeout>[]>([])
  const stopFollowUps = useCallback(() => {
    followUps.current.forEach(clearTimeout)
    followUps.current = []
  }, [])
  // An action still on its way when the card goes away mustn't schedule
  // follow-ups nothing will clear.
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      stopFollowUps()
    }
  }, [stopFollowUps])

  // Each names the export on screen, so a page left open never acts on one
  // started or replaced elsewhere; the answer shows what the account has.
  const act = async (
    method: 'POST' | 'DELETE',
    failure: string
  ): Promise<void> => {
    setPending(true)
    // A new action answers for itself; earlier follow-ups would only repeat.
    stopFollowUps()
    generation.current++
    // A check already on its way answers for before this; the next one
    // shouldn't have to wait for it.
    checking.current = null
    const seen = current?.id ?? null
    // One that never answers mustn't leave the buttons off: it stops, and
    // the check below shows whether it went through.
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), CHECK_TIMEOUT_MS)
    try {
      const answer = await apiRequest<Answer>(
        method === 'DELETE' && seen
          ? `${PREPARED_EXPORT_URL}?id=${encodeURIComponent(seen)}`
          : PREPARED_EXPORT_URL,
        {
          method,
          whole: true,
          signal: timeout.signal,
          ...(method === 'POST' && { body: { replaces: seen } }),
        }
      )
      setRecent([])
      // A check sent while this was on its way answered for before it.
      generation.current++
      setNotice(null)
      show(answer.export)
    } catch (error) {
      toast({
        title: failure,
        description: timeout.signal.aborted
          ? 'Flare didn’t answer in time.'
          : error instanceof Error
            ? error.message
            : 'Please try again.',
        variant: 'destructive',
      })
      // The card has gone: nothing is left to show the answer.
      if (!gone.current) lookAgain(timeout.signal.aborted || retryable(error))
    }
    clearTimeout(timer)
    setPending(false)
  }

  // After a failed start or cancel: look now, and a few more times when it
  // may still go through.
  const lookAgain = (mayGoThrough: boolean) => {
    // Through check(), one at a time, so a failure says why (as after
    // signing out) and an older answer can't overwrite a newer one.
    void check().then((answered) => {
      if (answered === 'stop') stopFollowUps()
    })
    // One that timed out, or that a proxy answered for, may still go
    // through: look a few more times.
    if (mayGoThrough)
      for (const wait of [3_000, 10_000, 30_000])
        followUps.current.push(
          setTimeout(
            () =>
              void check().then((answered) => {
                // Signed out or refused: looking again won't change it.
                if (answered === 'stop') stopFollowUps()
              }),
            wait
          )
        )
  }

  return {
    export: current,
    recent,
    pending,
    notice,
    /** Starting can't work until the owner signs in again or regains access. */
    blocked: notice === SIGNED_OUT || notice === NO_ACCESS,
    start: () => act('POST', 'Couldn’t start the export'),
    discard: () => act('DELETE', 'Couldn’t remove the export'),
  }
}
