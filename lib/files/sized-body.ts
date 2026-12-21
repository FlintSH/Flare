import { open } from 'node:fs/promises'
import type { Readable } from 'node:stream'

import type { ByteRange } from '@/lib/http/byte-range'
import { getRequestContext } from '@/lib/runtime/request-scope'
import type { StorageProvider } from '@/lib/storage/types'
import { untilAborted } from '@/lib/storage/unanswered'

/**
 * Bun.serve (1.4.2 and 1.5.0) frames every `ReadableStream` body with chunked transfer
 * encoding and drops the `Content-Length` the response declares. It sends a
 * length only for bodies whose size it knows: bytes in memory and `Bun.file`
 * blobs. Node's server keeps the declared length on streams.
 */
export function sendsStreamsWithoutLength(): boolean {
  return typeof Bun !== 'undefined'
}

/**
 * The largest body read into memory before it is sent, so an object from
 * storage without a local path (S3), a range of one, or an archive entry
 * keeps its `Content-Length`. Larger bodies stream without one.
 */
export const SIZED_BODY_BYTES = 8 * 1024 * 1024

/**
 * The bytes of such bodies one process holds at once, counted from when it
 * starts reading a body until the server has sent it or the client has gone.
 * A body that doesn't fit streams without a length rather than waiting.
 * Reading a body from S3 takes about as much memory again until it is
 * collected: 64 concurrent 8 MiB reads peaked about 160 MiB above streaming
 * them all with this budget, 330 MiB above with 128 MiB.
 */
export const SIZED_BODY_BUDGET = 64 * 1024 * 1024

/**
 * How long a body may take to arrive. One still arriving after that is sent
 * as a stream, from the bytes already read, so slow storage delays its first
 * byte by at most this long.
 */
export const SIZED_BODY_WAIT_MS = 1000

/** How often bodies the server is still sending are checked. */
const SENT_CHECK_MS = 100

type Sending = { sent: () => boolean; release: () => void }

// Route bundles each load their own copy of this module; they share one budget.
const budgetKey = Symbol.for('flare.files.sized-body-budget')
const processState = globalThis as typeof globalThis & {
  [budgetKey]?: {
    reserved: number
    sending: Set<Sending>
    timer?: ReturnType<typeof setInterval>
    soon?: ReturnType<typeof setImmediate>
  }
}
const budget = (processState[budgetKey] ??= {
  reserved: 0,
  sending: new Set(),
})

/** Bytes of in-memory bodies this process holds now. */
export function sizedBodyBytesHeld(): number {
  return budget.reserved
}

function isSent(sent: () => boolean) {
  try {
    return sent()
  } catch {
    return true
  }
}

function checkSending() {
  for (const body of budget.sending)
    if (isSent(body.sent)) {
      budget.sending.delete(body)
      body.release()
    }
  if (!budget.sending.size) {
    clearInterval(budget.timer)
    budget.timer = undefined
  }
}

/** Room in the budget for one body, taken by `reserveSizedBody`. */
export interface SizedBodyReservation {
  /** Give the room back, as when the body won't be sent from memory. */
  release(): void
  /**
   * Keep the room until the server has sent the response this request
   * returns, or the client has gone. Without a server that can tell, the
   * room is given back now.
   */
  holdUntilSent(): void
}

/**
 * Room for a body of `bytes` to be read into memory, or null when it is
 * larger than `SIZED_BODY_BYTES` or the process holds too many already.
 * Call this inside the request that sends the body.
 */
export function reserveSizedBody(bytes: number): SizedBodyReservation | null {
  if (bytes > SIZED_BODY_BYTES || budget.reserved + bytes > SIZED_BODY_BUDGET)
    return null
  budget.reserved += bytes
  const sent = getRequestContext()?.responseSent
  let released = false
  const release = () => {
    if (released) return
    released = true
    budget.reserved -= bytes
  }
  return {
    release,
    holdUntilSent() {
      if (released) return
      if (!sent || isSent(sent)) return release()
      budget.sending.add({ sent, release })
      if (!budget.timer) {
        budget.timer = setInterval(checkSending, SENT_CHECK_MS)
        budget.timer.unref?.()
      }
      // A body the socket takes at once is sent before the next turn.
      budget.soon ??= setImmediate(() => {
        budget.soon = undefined
        checkSending()
      })
    },
  }
}

/**
 * Read the `length` bytes of `stream` into one ArrayBuffer, which a response
 * sends without copying it. Resolves null when they haven't all arrived
 * within `waitMs`: a copy of what was read goes back to the front of `stream`,
 * which is left paused for the caller to stream. The caller keeps the body's
 * reservation until the response is sent, since those bytes go out from memory
 * first. Rejects, and destroys `stream`, when
 * it fails, closes, ends early or runs long, sends nothing for `idleMs`
 * (rejecting with `stalled()`), or `signal` aborts. A `progress` event on the
 * stream counts as activity too.
 */
export function readSizedBody(
  stream: Readable,
  length: number,
  options: {
    idleMs: number
    waitMs?: number
    signal?: AbortSignal
    stalled?: () => Error
    progress?: string
  }
): Promise<ArrayBuffer | null> {
  const { idleMs, waitMs = SIZED_BODY_WAIT_MS, signal, progress } = options
  // A late error after this gives up must not become an uncaught one.
  stream.on('error', () => {})
  return new Promise<ArrayBuffer | null>((resolve, reject) => {
    const bytes = new ArrayBuffer(length)
    const view = new Uint8Array(bytes)
    let filled = 0
    let settled = false
    const stop = () => {
      settled = true
      clearTimeout(idle)
      clearTimeout(wait)
      stream.off('data', onData)
      stream.off('end', onEnd)
      stream.off('error', fail)
      stream.off('close', onClose)
      if (progress) stream.off(progress, onProgress)
      signal?.removeEventListener('abort', onAbort)
    }
    const fail = (error: unknown) => {
      if (settled) return
      stop()
      stream.destroy()
      reject(error)
    }
    const onData = (chunk: Buffer) => {
      if (filled + chunk.length > length)
        return fail(
          new Error(`Storage sent more than ${length} expected bytes`)
        )
      view.set(chunk, filled)
      filled += chunk.length
      idle.refresh()
    }
    const onProgress = () => idle.refresh()
    const onEnd = () => {
      if (filled !== length)
        return fail(
          new Error(`Storage sent ${filled} of ${length} expected bytes`)
        )
      stop()
      stream.destroy()
      resolve(bytes)
    }
    const onClose = () =>
      fail(stream.errored ?? new Error('Storage stream closed before its end'))
    const onAbort = () => fail(signal!.reason)
    const idle = setTimeout(
      () =>
        fail(
          options.stalled?.() ??
            Object.assign(
              new Error(`Storage stream timed out after ${idleMs} ms idle`),
              { name: 'TimeoutError' }
            )
        ),
      idleMs
    )
    const wait = setTimeout(() => {
      if (settled) return
      // Paused before its listener goes, so no chunk is emitted to nobody.
      stream.pause()
      stop()
      // A copy, so the stream holds only the bytes read, not the whole buffer.
      if (filled) stream.unshift(Buffer.from(view.subarray(0, filled)))
      resolve(null)
    }, waitMs)
    if (signal?.aborted) return onAbort()
    if (stream.destroyed) return onClose()
    signal?.addEventListener('abort', onAbort, { once: true })
    if (progress) stream.on(progress, onProgress)
    stream.on('error', fail)
    stream.once('end', onEnd)
    stream.once('close', onClose)
    stream.on('data', onData)
  })
}

/** A stored object on this machine's disk, for Bun to send. */
export interface LocalFileBody {
  /** The file, or the range of it, as a body Bun sends with its length. */
  body: Blob
  /**
   * Open the file for reading and close it again. Bun opens `body` only after
   * the handler returns and passes a file it can't open to the server's error
   * handler, so a missing or unreadable file has to fail here instead.
   */
  check(signal?: AbortSignal): Promise<void>
}

/**
 * A stored object on this machine's disk as a body Bun sends with its length,
 * using `sendfile` for large files. `null` when the bytes have to stream: not
 * running on Bun, storage without a local path, or a response without
 * `Content-Disposition`, for which Bun would add a `filename` naming the stored
 * object. `range` is inclusive, as `parseByteRange` returns it.
 */
export function localFileBody(
  storage: Pick<StorageProvider, 'localPath'>,
  path: string,
  range: ByteRange | null,
  headers: Record<string, string>
): LocalFileBody | null {
  if (!sendsStreamsWithoutLength() || !storage.localPath) return null
  if (!Object.keys(headers).some((n) => /^content-disposition$/i.test(n)))
    return null
  const fullPath = storage.localPath(path)
  const file = Bun.file(fullPath)
  return {
    body: range ? file.slice(range.start, range.end + 1) : file,
    // The handle is closed even when the wait for it is given up.
    check: (signal) =>
      untilAborted(
        open(fullPath, 'r').then((handle) => handle.close()),
        signal
      ),
  }
}
