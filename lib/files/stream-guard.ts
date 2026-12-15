import { Readable } from 'node:stream'

import { clientIp } from '@/lib/security/client-ip'

/**
 * Per-process bounds on active storage-backed file streams so a burst of
 * downloads, stalled readers, or one hot client cannot exhaust S3 sockets,
 * local file descriptors, or memory.
 */
export const FILE_STREAM_LIMITS = {
  /** Active file responses streaming from storage at once per process. */
  total: 256,
  /** Active streams one identified requester (account or IP) may hold at once. */
  perRequester: 64,
  /** Requests that may wait briefly for a slot before shedding load. */
  maxWaiting: 512,
  /** Queued requests one identified requester may hold while waiting for a slot. */
  perRequesterWaiting: 128,
  /** How long a request waits for a stream slot before answering 503. */
  queueWaitMs: 5_000,
  /** How long a streamed response may go without moving bytes before closing. */
  idleMs: 60_000,
} as const

export type FileStreamLimits = {
  total: number
  perRequester: number
  maxWaiting: number
  perRequesterWaiting: number
  queueWaitMs: number
}

type Waiter = {
  requester: string | null
  totalLimit: number
  perRequesterLimit: number
  grant: () => void
}

type StreamSlotState = {
  total: number
  requesters: Map<string, number>
  waiting: Waiter[]
  waitingByRequester: Map<string, number>
}

// Route bundles each load their own copy of this module; they share one gate.
const stateKey = Symbol.for('flare.files.stream-slots')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: StreamSlotState
}
const state: StreamSlotState = (processState[stateKey] ??= {
  total: 0,
  requesters: new Map(),
  waiting: [],
  waitingByRequester: new Map(),
})

function increment(counts: Map<string, number>, key: string | null) {
  if (!key) return
  counts.set(key, (counts.get(key) ?? 0) + 1)
}

function decrement(counts: Map<string, number>, key: string | null) {
  if (!key) return
  const next = (counts.get(key) ?? 1) - 1
  if (next > 0) counts.set(key, next)
  else counts.delete(key)
}

function grantWaiting() {
  for (let index = 0; index < state.waiting.length;) {
    const waiter = state.waiting[index]
    const active = waiter.requester
      ? (state.requesters.get(waiter.requester) ?? 0)
      : 0
    if (
      state.total < waiter.totalLimit &&
      (!waiter.requester || active < waiter.perRequesterLimit)
    ) {
      state.waiting.splice(index, 1)
      decrement(state.waitingByRequester, waiter.requester)
      state.total++
      increment(state.requesters, waiter.requester)
      waiter.grant()
      continue
    }
    index++
  }
}

function makeRelease(requester: string | null): () => void {
  let released = false
  return () => {
    if (released) return
    released = true
    state.total = Math.max(0, state.total - 1)
    decrement(state.requesters, requester)
    grantWaiting()
  }
}

/**
 * Who a file stream is counted against for fairness: the signed-in account,
 * else the client IP when headers carry one, else null (global cap only, so
 * proxies that omit client-IP headers do not force unrelated visitors into
 * one per-requester cap).
 */
export function fileRequester(
  request: Request,
  userId?: string | null
): string | null {
  if (userId) return `user:${userId}`
  const ip = clientIp(request.headers)
  return ip ? `ip:${ip}` : null
}

/**
 * Reserve one file-stream slot, waiting briefly while the process or requester
 * is at capacity. Returns an idempotent release function, `'aborted'` when the
 * caller left, or `'busy'` when the queue is full or timed out.
 */
export async function acquireFileStreamSlot(
  requester: string | null,
  signal?: AbortSignal,
  limits: FileStreamLimits = FILE_STREAM_LIMITS
): Promise<(() => void) | 'busy' | 'aborted'> {
  if (signal?.aborted) return 'aborted'
  const requesterActive = requester ? (state.requesters.get(requester) ?? 0) : 0
  if (
    state.total < limits.total &&
    (!requester || requesterActive < limits.perRequester)
  ) {
    state.total++
    increment(state.requesters, requester)
    return makeRelease(requester)
  }
  const requesterWaiting = requester
    ? (state.waitingByRequester.get(requester) ?? 0)
    : 0
  if (
    state.waiting.length >= limits.maxWaiting ||
    (requester && requesterWaiting >= limits.perRequesterWaiting)
  )
    return 'busy'

  return await new Promise<(() => void) | 'busy' | 'aborted'>((resolve) => {
    let settled = false
    const removeFromQueue = () => {
      const index = state.waiting.indexOf(waiter)
      if (index >= 0) {
        state.waiting.splice(index, 1)
        decrement(state.waitingByRequester, requester)
      }
    }
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (settled) return
      settled = true
      removeFromQueue()
      cleanup()
      resolve('aborted')
    }
    const onTimeout = () => {
      if (settled) return
      settled = true
      removeFromQueue()
      cleanup()
      resolve('busy')
    }
    const waiter: Waiter = {
      requester,
      totalLimit: limits.total,
      perRequesterLimit: limits.perRequester,
      grant: () => {
        const release = makeRelease(requester)
        if (settled || signal?.aborted) {
          release()
          if (!settled) {
            settled = true
            cleanup()
            resolve('aborted')
          }
          return
        }
        settled = true
        cleanup()
        resolve(release)
      },
    }
    const timer = setTimeout(onTimeout, limits.queueWaitMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    state.waiting.push(waiter)
    increment(state.waitingByRequester, requester)
  })
}

export function busyStreamResponse(): Response {
  return new Response(
    'Too many files are being served right now. Try again shortly.',
    {
      status: 503,
      headers: {
        'Cache-Control': 'no-store',
        'Retry-After': '1',
      },
    }
  )
}

export function isStreamAbort(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'ResponseAborted')
  )
}

/**
 * Wrap a paused Node `Readable` in a Web `ReadableStream` that never leaks its
 * underlying socket or file descriptor:
 * - Keeps `body` paused until the consumer actually pulls, so delayed readers
 *   do not lose initial chunks.
 * - Destroys `body` when `signal` aborts, even if the framework skips reading
 *   the response body after a pre-pipe client disconnect.
 * - Destroys `body` if no bytes move for `idleMs` (an unread response, a
 *   paused client, or stalled storage).
 * - Invokes `onClose` exactly once when the underlying stream ends or aborts.
 */
export function toGuardedWebStream(
  body: Readable,
  options: {
    signal?: AbortSignal
    idleMs?: number
    onClose?: () => void
  } = {}
): ReadableStream<Uint8Array> {
  const idleMs = options.idleMs ?? FILE_STREAM_LIMITS.idleMs
  let released = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let pulling = false

  const release = () => {
    if (released) return
    released = true
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    options.onClose?.()
  }

  const destroy = (error?: Error) => {
    release()
    if (!body.destroyed) body.destroy(error)
  }

  const onAbort = () => destroy()

  const arm = () => {
    clearTimeout(timer)
    if (released || idleMs <= 0) return
    timer = setTimeout(
      () => destroy(new Error('Storage stream timed out while idle')),
      idleMs
    )
    // Keep the timer alive while a reader is actively waiting for a chunk;
    // unref while idle so an unconsumed test response does not delay exit.
    if (!pulling) timer.unref?.()
  }

  // Keep errors handled even if nobody reads the stream before it fails.
  body.on('error', () => {})
  body.once('close', release)

  const source = Readable.toWeb(body) as ReadableStream<Uint8Array>

  if (options.signal?.aborted) {
    destroy()
  } else if (body.closed) {
    release()
  } else {
    options.signal?.addEventListener('abort', onAbort, { once: true })
    arm()
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= source.getReader()
      pulling = true
      arm()
      try {
        const { done, value } = await reader.read()
        pulling = false
        if (done) {
          release()
          controller.close()
          return
        }
        arm()
        controller.enqueue(value)
      } catch (error) {
        pulling = false
        destroy()
        controller.error(error)
      }
    },
    async cancel(reason) {
      pulling = false
      release()
      try {
        if (reader) await reader.cancel(reason)
        else await source.cancel(reason)
      } catch {
        /* Source already closed or errored. */
      }
      if (!body.destroyed) body.destroy()
    },
  })
}
