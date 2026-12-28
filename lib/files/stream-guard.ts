import { once } from 'node:events'
import { ReadStream } from 'node:fs'
import { Readable } from 'node:stream'

import { markAuditOverload } from '@/lib/audit'
import { getRequestHeaders, oncePerRequest } from '@/lib/runtime/request-scope'
import { clientNetwork } from '@/lib/security/client-ip'

/**
 * Per-process bounds on file-delivery requests and active storage-backed
 * streams so a burst of downloads, stalled readers, or one noisy client
 * cannot exhaust database connections, S3 sockets, local file descriptors, or
 * memory.
 */
export const FILE_STREAM_LIMITS = {
  /** Concurrent in-flight file-delivery requests admitted before DB/storage work. */
  maxInFlight: 768,
  /** Concurrent in-flight file-delivery requests admitted per client IP (/64 for IPv6). */
  perIpInFlight: 192,
  /** Active file responses streaming from storage at once per process. */
  total: 256,
  /** Active streams one identified requester (account or IP) may hold at once. */
  perRequester: 64,
  /** Requests that may wait briefly for a slot before shedding load. */
  maxWaiting: 512,
  /** Queued requests one identified requester may hold while waiting for a slot. */
  perRequesterWaiting: 128,
  queueWaitMs: 5_000,
  /** How long pre-response opening and counter writes may hold a stream slot. */
  prepareTimeoutMs: 30_000,
  /** How long a streamed response may go without moving bytes before closing. */
  idleMs: 60_000,
  /** Minimum average bytes/second required once a stream stays open past `idleMs`. */
  minBytesPerSecond: 1024,
} as const

export type FileStreamLimits = {
  total: number
  perRequester: number
  maxWaiting: number
  perRequesterWaiting: number
  queueWaitMs: number
}

export type FileAdmissionLimits = {
  maxInFlight: number
  perIpInFlight: number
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

const state: StreamSlotState = {
  total: 0,
  requesters: new Map(),
  waiting: [],
  waitingByRequester: new Map(),
}
const inFlight = { total: 0, byIp: new Map<string, number>() }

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
 * Normalized client network address for the current request, memoized for the
 * lifetime of the request scope when reading the request's own headers.
 */
export function requestClientNetwork(headers: Headers): string | null {
  const contextHeaders = getRequestHeaders()
  if (contextHeaders && contextHeaders !== headers)
    return clientNetwork(headers)
  return oncePerRequest('http:client-network', () => clientNetwork(headers))
}

/**
 * Who a file stream is counted against for fairness: the signed-in account,
 * else the client's address (`/64` for IPv6) when headers carry one, else
 * null (global cap only, so proxies that omit client-IP headers do not force
 * unrelated visitors into one per-requester cap).
 */
export function fileRequester(
  request: Request,
  userId?: string | null
): string | null {
  if (userId) return `user:${userId}`
  const ip = requestClientNetwork(request.headers)
  return ip ? `ip:${ip}` : null
}

/**
 * Instant, zero-I/O admission gate run at the start of file-delivery routes
 * before session lookups, Prisma queries, or S3 metadata calls. Returns an
 * idempotent release function, `'aborted'` when the client already left, or
 * `'busy'` when the process or client IP is saturated.
 */
export function admitFileRequest(
  request: Request,
  limits: FileAdmissionLimits = FILE_STREAM_LIMITS,
  options: { allowAborted?: boolean } = {}
): (() => void) | 'busy' | 'aborted' {
  if (!options.allowAborted && request.signal.aborted) return 'aborted'
  const ip = requestClientNetwork(request.headers)
  const ipActive = ip ? (inFlight.byIp.get(ip) ?? 0) : 0
  if (
    inFlight.total >= limits.maxInFlight ||
    (ip && ipActive >= limits.perIpInFlight)
  )
    return 'busy'
  inFlight.total++
  increment(inFlight.byIp, ip)
  let released = false
  return () => {
    if (released) return
    released = true
    inFlight.total = Math.max(0, inFlight.total - 1)
    decrement(inFlight.byIp, ip)
  }
}

/** Run a file-delivery handler behind the pre-authorization admission gate. */
export async function withFileAdmission(
  request: Request,
  run: () => Promise<Response>,
  options: { limits?: FileAdmissionLimits; allowAborted?: boolean } = {}
): Promise<Response> {
  const release = admitFileRequest(
    request,
    options.limits ?? FILE_STREAM_LIMITS,
    { allowAborted: options.allowAborted }
  )
  if (release === 'aborted') return new Response(null, { status: 204 })
  if (release === 'busy') return busyStreamResponse()
  try {
    return await run()
  } finally {
    release()
  }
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

/** Open a stream in a reserved slot, which a failure to open frees. */
export async function openOrRelease<T>(
  release: () => void,
  open: () => Promise<T>
): Promise<T> {
  try {
    return await open()
  } catch (error) {
    release()
    throw error
  }
}

/**
 * Disposable preparation deadline tied to `request.signal`. Call `dispose()`
 * in `finally` once preparation finishes so idle timeout timers are cleared
 * immediately instead of lingering in the runtime timer wheel.
 */
export function createPrepareScope(
  request: Request,
  ms: number = FILE_STREAM_LIMITS.prepareTimeoutMs
): { signal: AbortSignal; dispose: () => void } {
  if (request.signal.aborted) {
    return { signal: request.signal, dispose: () => {} }
  }
  const controller = new AbortController()
  const onAbort = () => {
    clearTimeout(timer)
    controller.abort(request.signal.reason)
  }
  const timer = setTimeout(() => {
    request.signal.removeEventListener('abort', onAbort)
    controller.abort(
      Object.assign(new Error('File response preparation timed out'), {
        name: 'TimeoutError',
      })
    )
  }, ms)
  timer.unref?.()
  request.signal.addEventListener('abort', onAbort, { once: true })
  let disposed = false
  return {
    signal: controller.signal,
    dispose: () => {
      if (disposed) return
      disposed = true
      clearTimeout(timer)
      request.signal.removeEventListener('abort', onAbort)
    },
  }
}

/** Aborts when the caller leaves or preparing its response takes too long. */
export function prepareSignal(
  request: Request,
  ms: number = FILE_STREAM_LIMITS.prepareTimeoutMs
) {
  return AbortSignal.any([request.signal, AbortSignal.timeout(ms)])
}

export function busyStreamResponse(): Response {
  markAuditOverload()
  return new Response(
    'Too many files are being served right now. Try again shortly.',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Retry-After': '1',
      },
    }
  )
}

/**
 * Read a Node `Readable` into a Buffer with an independent per-chunk idle
 * deadline (not reliant on Smithy's deferred socket timeout), optional byte
 * cap (returning `null` or truncating when exceeded), caller abort support,
 * and guaranteed destruction in `finally`.
 */
export async function readBoundedStream(
  stream: Readable,
  options: {
    idleMs?: number
    maxBytes?: number
    truncate?: boolean
    signal?: AbortSignal
  } = {}
): Promise<Buffer | null> {
  const idleMs = options.idleMs ?? 30_000
  const { maxBytes, truncate, signal } = options
  // Keep an error listener attached so destroying the stream or receiving a
  // late filesystem error after timeout never becomes an uncaught exception.
  stream.on('error', () => {})
  if (signal?.aborted) {
    stream.destroy()
    signal.throwIfAborted()
  }
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectWait!: (error: unknown) => void
  const deadline = new Promise<never>((_, reject) => {
    rejectWait = reject
  })
  const failWait = (error: Error) => {
    if (settled) return
    settled = true
    stream.destroy(error)
    rejectWait(error)
  }
  const onAbort = () =>
    failWait(
      signal?.reason instanceof Error
        ? signal.reason
        : Object.assign(new Error('Stream read aborted'), {
            name: 'AbortError',
          })
    )
  signal?.addEventListener('abort', onAbort, { once: true })
  if (idleMs > 0) {
    timer = setTimeout(
      () =>
        failWait(
          Object.assign(
            new Error(`Storage stream timed out after ${idleMs} ms idle`),
            { name: 'TimeoutError' }
          )
        ),
      idleMs
    )
    timer.unref?.()
  }
  const consume = (async (): Promise<Buffer | null> => {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      if (settled) break
      timer?.refresh()
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (maxBytes !== undefined && size + buf.length > maxBytes) {
        if (!truncate) return null
        const remaining = maxBytes - size
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining))
          size += remaining
        }
        break
      }
      size += buf.length
      chunks.push(buf)
    }
    return Buffer.concat(chunks, size)
  })()
  try {
    return await Promise.race([consume, deadline])
  } finally {
    settled = true
    if (timer) clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
    stream.destroy()
  }
}

/**
 * Wrap a paused Node `Readable` in a Web `ReadableStream` that never leaks its
 * underlying socket or file descriptor: `body` is destroyed when `signal`
 * aborts, even if nobody ever reads it, when no bytes move for `idleMs`, or
 * when the reader averages less than `minBytesPerSecond` after that. `onClose`
 * runs exactly once.
 */
export function toGuardedWebStream(
  body: Readable,
  options: {
    signal?: AbortSignal
    idleMs?: number
    minBytesPerSecond?: number
    onClose?: () => void
  } = {}
): ReadableStream<Uint8Array> {
  const idleMs = options.idleMs ?? FILE_STREAM_LIMITS.idleMs
  const minBytesPerSecond =
    options.minBytesPerSecond ?? FILE_STREAM_LIMITS.minBytesPerSecond
  const startedAt = Date.now()
  let bytesMoved = 0
  let released = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let terminalError: Error | null = null
  let abortPull: ((error: Error) => void) | null = null

  const release = () => {
    if (released) return
    released = true
    if (timer) clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
    options.onClose?.()
  }

  const destroy = (error?: Error) => {
    const err = error ?? new Error('Storage stream closed')
    terminalError ??= err
    const wake = abortPull
    abortPull = null
    release()
    // Pause before destroying so a queued resume tick cannot push buffered
    // bytes through Readable.toWeb() into a closed controller on Node 24.
    body.pause()
    if (!body.destroyed) body.destroy(error)
    wake?.(err)
  }

  const onAbort = () =>
    destroy(
      options.signal?.reason instanceof Error
        ? options.signal.reason
        : Object.assign(new Error('Storage stream aborted'), {
            name: 'AbortError',
          })
    )

  const touch = () => {
    if (released || idleMs <= 0) return
    if (!timer) {
      timer = setTimeout(
        () =>
          destroy(
            Object.assign(new Error('Storage stream timed out while idle'), {
              name: 'TimeoutError',
            })
          ),
        idleMs
      )
    } else {
      timer.refresh()
    }
  }

  // Keep errors handled even if nobody reads the stream before it fails.
  body.on('error', () => {})
  body.once('close', release)

  const source = Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>

  if (options.signal?.aborted) {
    onAbort()
  } else if (body.closed) {
    release()
  } else {
    options.signal?.addEventListener('abort', onAbort, { once: true })
    touch()
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (terminalError) {
        controller.error(terminalError)
        return
      }
      reader ??= source.getReader()
      touch()
      try {
        const readPromise = reader.read()
        // Swallow late rejection if timeout/abort already rejected this pull
        // (for example on a stalled local filesystem read() callback).
        readPromise.catch(() => {})
        const { done, value } = await new Promise<
          { done: true; value?: undefined } | { done: false; value: Uint8Array }
        >((resolve, reject) => {
          if (terminalError) {
            reject(terminalError)
            return
          }
          abortPull = reject
          readPromise.then(
            (chunk) => {
              if (abortPull === reject) abortPull = null
              resolve(
                chunk.done
                  ? { done: true }
                  : { done: false, value: chunk.value }
              )
            },
            (err) => {
              if (abortPull === reject) abortPull = null
              reject(err)
            }
          )
        })
        if (done) {
          release()
          controller.close()
          return
        }
        bytesMoved += value.byteLength
        const elapsedMs = Date.now() - startedAt
        if (
          idleMs > 0 &&
          minBytesPerSecond > 0 &&
          elapsedMs >= idleMs &&
          (bytesMoved * 1000) / elapsedMs < minBytesPerSecond
        ) {
          const slow = new Error(
            'Storage stream closed after falling below minimum throughput'
          )
          destroy(slow)
          controller.error(slow)
          return
        }
        touch()
        controller.enqueue(value)
      } catch (error) {
        destroy(error instanceof Error ? error : undefined)
        controller.error(error)
      }
    },
    cancel(reason) {
      const wake = abortPull
      abortPull = null
      release()
      // On Node 24, Readable.toWeb() leaves its `data` listener attached across
      // cancel(). Pausing `body` first stops any queued resume tick from
      // enqueuing buffered bytes into the closed controller (ERR_INVALID_STATE),
      // while never awaiting a hung local filesystem read().
      body.pause()
      void (reader ? reader.cancel(reason) : source.cancel(reason)).catch(
        () => {}
      )
      if (!body.destroyed) body.destroy()
      wake?.(new Error('Storage stream cancelled'))
    },
  })
}

/**
 * Open a storage stream (waiting for local `ReadStream` `open` under a bounded
 * preparation deadline) and return a guarded `Response`, destroying the stream
 * and releasing its slot on any failure or abort.
 */
export async function openGuardedStreamResponse(
  request: Request,
  stream: Readable,
  init: ResponseInit,
  release: () => void,
  options: {
    prepareTimeoutMs?: number
    /** Runs once the stream is open; `signal` ends the preparation. */
    onReady?: (signal: AbortSignal) => void | Promise<void>
  } = {}
): Promise<Response> {
  const prepareTimeoutMs =
    options.prepareTimeoutMs ?? FILE_STREAM_LIMITS.prepareTimeoutMs
  let failure: Error | null = stream.errored
  const prepareAbort = new AbortController()
  const prepareTimer = setTimeout(() => {
    prepareAbort.abort(
      Object.assign(new Error('File response preparation timed out'), {
        name: 'TimeoutError',
      })
    )
  }, prepareTimeoutMs)
  prepareTimer.unref?.()

  const onError = (error: Error) => {
    failure = error
    prepareAbort.abort(error)
  }
  const onStreamClosedEarly = () => {
    prepareAbort.abort(
      failure ?? new Error('Storage stream closed before serving')
    )
  }
  const cleanupPrepare = () => {
    clearTimeout(prepareTimer)
    stream.off('close', onStreamClosedEarly)
  }
  const destroyStream = () => {
    cleanupPrepare()
    if (stream.closed) stream.off('error', onError)
    else {
      stream.once('close', () => stream.off('error', onError))
      stream.destroy()
    }
    release()
  }
  stream.on('error', onError)
  stream.once('close', onStreamClosedEarly)
  stream.pause()
  const prepareSignal = AbortSignal.any([request.signal, prepareAbort.signal])
  try {
    if (request.signal.aborted) {
      destroyStream()
      return new Response(null, { status: 204 })
    }
    if (stream.destroyed || stream.closed)
      throw failure ?? new Error('Storage stream closed before serving')
    if (stream instanceof ReadStream && stream.pending)
      await once(stream, 'open', { signal: prepareSignal })
    if (failure) throw failure
    // Invalid headers throw here, before a view or download is counted.
    const headers = new Headers(init.headers)
    await options.onReady?.(prepareSignal)
    if (failure) throw failure
    if (stream.destroyed || stream.closed)
      throw failure ?? new Error('Storage stream closed before serving')
    if (request.signal.aborted) {
      destroyStream()
      return new Response(null, { status: 204 })
    }
    cleanupPrepare()
    const body = toGuardedWebStream(stream, {
      signal: request.signal,
      onClose: release,
    })
    stream.off('error', onError)
    return new Response(body, { ...init, headers })
  } catch (error) {
    destroyStream()
    if (failure) throw failure
    if (prepareAbort.signal.aborted && !request.signal.aborted)
      throw prepareAbort.signal.reason instanceof Error
        ? prepareAbort.signal.reason
        : new Error('File response preparation timed out')
    throw error
  }
}
