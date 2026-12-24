import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { Agent as HttpAgent, type IncomingMessage } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { Transform, addAbortSignal } from 'node:stream'
import type { Readable } from 'node:stream'

import { contentDisposition } from '@/lib/files/content-disposition'
import { loggers } from '@/lib/logger'
import { validateStoragePath } from '@/lib/security/paths'

import { isMissingObject } from '../missing'
import { s3StorageTarget } from '../targets'
import type { StorageTarget } from '../targets'
import type {
  IncompleteMultipartUpload,
  ListIncompleteMultipartResult,
  ListStorageObjectsOptions,
  ListStorageObjectsResult,
  ListedStorageObject,
  RangeOptions,
  S3Config,
  StorageObjectInfo,
  StorageProvider,
} from '../types'

const logger = loggers.storage.getChildLogger('s3')

const MIN_PART_SIZE = 5 * 1024 * 1024
/** S3 refuses a multipart upload of more parts than this. */
const MAX_PARTS = 10_000

/**
 * 5 MiB parts, or larger ones for a stream expected to need more than about
 * 9,000 of them: the margin covers a hint that runs short.
 */
export function uploadPartSize(sizeHint: number): number {
  const needed = Math.ceil(sizeHint / (MAX_PARTS * 0.9))
  return Math.max(MIN_PART_SIZE, Math.ceil(needed / 1024 / 1024) * 1024 * 1024)
}

/** Parts in flight at once: four, fewer as parts grow, so their buffers stay near 64 MiB. */
const UPLOAD_BUDGET = 64 * 1024 * 1024
export const uploadQueueSize = (partSize: number) =>
  Math.min(4, Math.max(1, Math.floor(UPLOAD_BUDGET / partSize)))

/**
 * Socket pools and timeouts for S3/R2 requests, split across three isolated
 * clients so streaming reads, metadata probes, and writes/deletes cannot
 * starve each other or share adaptive retry budgets.
 */
export const S3_CLIENT_LIMITS = {
  readMaxSockets: 512,
  readMaxFreeSockets: 128,
  metaMaxSockets: 128,
  metaMaxFreeSockets: 32,
  controlMaxSockets: 256,
  controlMaxFreeSockets: 64,
  keepAliveMsecs: 15_000,
  readConnectionTimeoutMs: 10_000,
  metaConnectionTimeoutMs: 10_000,
  controlConnectionTimeoutMs: 15_000,
  readHeadersTimeoutMs: 30_000,
  /** Total deadline across retries for `GetObject` headers/error bodies. */
  readTotalTimeoutMs: 45_000,
  metaHeadersTimeoutMs: 15_000,
  /** Total deadline across retries for `HeadObject`. */
  metaTotalTimeoutMs: 20_000,
  controlRequestTimeoutMs: 600_000,
  /** Socket inactivity timeout installed immediately on returned `GetObject` bodies. */
  bodyIdleTimeoutMs: 60_000,
  socketTimeoutMs: 60_000,
  socketWarningTimeoutMs: 5_000,
} as const

type S3ClientLimits = {
  -readonly [K in keyof typeof S3_CLIENT_LIMITS]: number
}

function isAbortError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'ResponseAborted')
  )
}

const handlerLogger = {
  trace() {},
  debug() {},
  info() {},
  warn(...content: unknown[]) {
    logger.warn(content.map(String).join(' '))
  },
  error(...content: unknown[]) {
    logger.error(content.map(String).join(' '))
  },
}

function attachImmediateBodySocketTimeout(
  client: S3Client,
  idleTimeoutMs: number
) {
  if (idleTimeoutMs <= 0) return
  const handler = client.config.requestHandler as {
    handle: (
      request: unknown,
      options?: unknown
    ) => Promise<{ response?: { body?: unknown } }>
  }
  const baseHandle = handler.handle.bind(handler)
  handler.handle = async (request, options) => {
    const result = await baseHandle(request, options)
    const body = result?.response?.body
    if (body && typeof body === 'object' && 'socket' in body) {
      const msg = body as IncomingMessage
      const socket = msg.socket
      if (
        socket &&
        !msg.complete &&
        !msg.readableEnded &&
        !msg.destroyed &&
        !socket.destroyed
      ) {
        let cleared = false
        const onSocketTimeout = () => {
          clear()
          msg.destroy(
            Object.assign(
              new Error(
                `S3 response stream timed out after ${idleTimeoutMs} ms of inactivity`
              ),
              { name: 'TimeoutError' }
            )
          )
        }
        const clear = () => {
          if (cleared) return
          cleared = true
          socket.removeListener('timeout', onSocketTimeout)
          socket.setTimeout(0)
        }
        socket.setTimeout(idleTimeoutMs, onSocketTimeout)
        msg.once('end', clear)
        msg.once('close', clear)
      }
    }
    return result
  }
}

async function sendWithDeadline<T>(
  send: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  callerSignal?: AbortSignal,
  onLateResolve?: (value: T) => void
): Promise<T> {
  callerSignal?.throwIfAborted()
  const deadlineAbort = new AbortController()
  const timeoutError = Object.assign(new Error(timeoutMessage), {
    name: 'TimeoutError',
  })
  let timedOut = false
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let onCallerAbort: (() => void) | undefined

  const combined = callerSignal
    ? AbortSignal.any([callerSignal, deadlineAbort.signal])
    : deadlineAbort.signal

  const raceAbort = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      settled = true
      deadlineAbort.abort(timeoutError)
      reject(timeoutError)
    }, timeoutMs)
    timer.unref?.()
    if (callerSignal) {
      onCallerAbort = () => {
        settled = true
        reject(callerSignal.reason)
      }
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  })

  const sdkPromise = send(combined).then(
    (value) => {
      if (settled) {
        onLateResolve?.(value)
      }
      return value
    },
    (error: unknown) => {
      if (settled) return undefined as never
      if (callerSignal?.aborted) throw callerSignal.reason
      if (timedOut || deadlineAbort.signal.aborted) throw timeoutError
      throw error
    }
  )
  sdkPromise.catch(() => {})

  try {
    return await Promise.race([sdkPromise, raceAbort])
  } finally {
    settled = true
    if (timer) clearTimeout(timer)
    if (callerSignal && onCallerAbort)
      callerSignal.removeEventListener('abort', onCallerAbort)
  }
}

function createAgentPair(
  maxSockets: number,
  maxFreeSockets: number,
  keepAliveMsecs: number
) {
  const options = {
    keepAlive: true,
    keepAliveMsecs,
    maxSockets,
    maxFreeSockets,
  }
  return {
    httpAgent: new HttpAgent(options),
    httpsAgent: new HttpsAgent(options),
  }
}

type PendingSize = {
  controller: AbortController
  waiters: Set<object>
  promise: Promise<number>
}

export class S3StorageProvider implements StorageProvider {
  readonly kind = 's3' as const
  readonly target: Readonly<Extract<StorageTarget, { provider: 's3' }>>

  /** How long a cancelled upload may take to settle before it is given up on. */
  cancelGraceMs = 30_000
  /** How long a data export's cleanup waits for S3 to list its unfinished uploads. */
  cleanupDeadlineMs = 30_000

  private client: S3Client
  private metaClient: S3Client
  private readClient: S3Client
  private agents: (HttpAgent | HttpsAgent)[]
  private limits: S3ClientLimits
  private bucket: string
  private pendingSizes = new Map<string, PendingSize>()

  /** Build it through `createStorageProvider`, which checks the settings first. */
  constructor(config: S3Config, limits?: Partial<S3ClientLimits>) {
    this.target = Object.freeze(s3StorageTarget(config))
    this.bucket = config.bucket
    this.limits = { ...S3_CLIENT_LIMITS, ...limits }
    const shared = {
      region: config.region,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      retryMode: 'adaptive' as const,
      ...(config.endpoint && {
        endpoint: config.endpoint,
        forcePathStyle: config.forcePathStyle ?? false,
      }),
    }
    const controlAgents = createAgentPair(
      this.limits.controlMaxSockets,
      this.limits.controlMaxFreeSockets,
      this.limits.keepAliveMsecs
    )
    const metaAgents = createAgentPair(
      this.limits.metaMaxSockets,
      this.limits.metaMaxFreeSockets,
      this.limits.keepAliveMsecs
    )
    const readAgents = createAgentPair(
      this.limits.readMaxSockets,
      this.limits.readMaxFreeSockets,
      this.limits.keepAliveMsecs
    )
    this.agents = [
      controlAgents.httpAgent,
      controlAgents.httpsAgent,
      metaAgents.httpAgent,
      metaAgents.httpsAgent,
      readAgents.httpAgent,
      readAgents.httpsAgent,
    ]
    this.client = new S3Client({
      ...shared,
      maxAttempts: 5,
      requestHandler: {
        connectionTimeout: this.limits.controlConnectionTimeoutMs,
        socketTimeout: this.limits.socketTimeoutMs,
        requestTimeout: this.limits.controlRequestTimeoutMs,
        throwOnRequestTimeout: true,
        socketAcquisitionWarningTimeout: this.limits.socketWarningTimeoutMs,
        httpAgent: controlAgents.httpAgent,
        httpsAgent: controlAgents.httpsAgent,
        logger: handlerLogger,
      },
    })
    this.metaClient = new S3Client({
      ...shared,
      maxAttempts: 3,
      requestHandler: {
        connectionTimeout: this.limits.metaConnectionTimeoutMs,
        socketTimeout: this.limits.socketTimeoutMs,
        requestTimeout: this.limits.metaHeadersTimeoutMs,
        throwOnRequestTimeout: true,
        socketAcquisitionWarningTimeout: this.limits.socketWarningTimeoutMs,
        httpAgent: metaAgents.httpAgent,
        httpsAgent: metaAgents.httpsAgent,
        logger: handlerLogger,
      },
    })
    this.readClient = new S3Client({
      ...shared,
      maxAttempts: 5,
      requestHandler: {
        connectionTimeout: this.limits.readConnectionTimeoutMs,
        socketTimeout: this.limits.socketTimeoutMs,
        requestTimeout: this.limits.readHeadersTimeoutMs,
        throwOnRequestTimeout: true,
        socketAcquisitionWarningTimeout: this.limits.socketWarningTimeoutMs,
        httpAgent: readAgents.httpAgent,
        httpsAgent: readAgents.httpsAgent,
        logger: handlerLogger,
      },
    })
    // Smithy defers socketTimeout installation by 3s and clears its timer when
    // response headers arrive, leaving fast-header responses (including 4xx/5xx
    // error XML bodies and checksum-wrapped streams) without an inactivity
    // timeout. Attach an immediate socket timeout at the HTTP handler layer on
    // all three pools so every incomplete body stays bounded.
    attachImmediateBodySocketTimeout(this.client, this.limits.bodyIdleTimeoutMs)
    attachImmediateBodySocketTimeout(
      this.metaClient,
      Math.min(this.limits.bodyIdleTimeoutMs, this.limits.metaHeadersTimeoutMs)
    )
    attachImmediateBodySocketTimeout(
      this.readClient,
      this.limits.bodyIdleTimeoutMs
    )
  }

  /**
   * Release idle keep-alive sockets after this provider is replaced and stop
   * retaining newly freed sockets while allowing in-flight operations to
   * finish cleanly.
   */
  retire(): void {
    for (const agent of this.agents) {
      agent.keepSocketAlive = () => false
      for (const sockets of Object.values(agent.freeSockets)) {
        for (const socket of sockets ?? []) socket.destroy()
      }
    }
  }

  async uploadFile(
    file: Buffer,
    path: string,
    mimeType: string
  ): Promise<void> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file,
        ContentType: mimeType,
      })
    )
  }

  async uploadStream(
    stream: Readable,
    path: string,
    mimeType: string,
    signal?: AbortSignal,
    sizeHint = 0
  ): Promise<{ size: number }> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    let size = 0
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length
        callback(null, chunk)
      },
    })

    // Sources can fail or be cancelled while the SDK is loading.
    let sourceError: Error | undefined
    counter.on('error', () => {})
    stream.on('error', (error) => {
      sourceError = error as Error
      counter.destroy(sourceError)
    })
    const { Upload } = await import('@aws-sdk/lib-storage')
    if (sourceError) throw sourceError
    if (signal?.aborted) {
      stream.destroy()
      counter.destroy()
      signal.throwIfAborted()
    }

    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: stream.pipe(counter),
        ContentType: mimeType,
      },
      queueSize: uploadQueueSize(uploadPartSize(sizeHint)),
      partSize: uploadPartSize(sizeHint),
    })

    // Cancelling fails the body rather than calling `upload.abort()`, which
    // only stops waiting: requests already sent, a completing upload among
    // them, would carry on after this returned. A failed body lets every
    // request settle and gives the uploaded parts back first, unless S3 takes
    // longer than the grace period below to answer.
    const abort = () =>
      stream.destroy(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error('Upload cancelled')
      )
    // The SDK can't interrupt a request it has sent; one S3 never answers
    // would hold the caller forever, so a cancelled upload is given up on
    // after a grace period. Its requests carry on, and if one completes the
    // object after all, it is deleted then.
    const done = upload.done()
    let giveUp: ReturnType<typeof setTimeout> | undefined
    let startGrace = () => {}
    const gaveUp = new Promise<never>((_, reject) => {
      startGrace = () => {
        giveUp = setTimeout(() => {
          done.then(
            () =>
              this.deleteFile(path).catch((error: unknown) =>
                logger.error(
                  'Could not delete a data export ZIP that landed after it was cancelled',
                  error as Error,
                  { key }
                )
              ),
            () => {}
          )
          reject(signal?.reason)
        }, this.cancelGraceMs)
      }
    })
    gaveUp.catch(() => {})
    signal?.addEventListener('abort', abort, { once: true })
    signal?.addEventListener('abort', startGrace, { once: true })
    try {
      await Promise.race([done, gaveUp])
    } finally {
      clearTimeout(giveUp)
      signal?.removeEventListener('abort', abort)
      signal?.removeEventListener('abort', startGrace)
    }
    // Cancelled as it completed: the object exists, but nobody wants it.
    if (signal?.aborted) {
      await this.deleteFile(path).catch(() => {})
      signal.throwIfAborted()
    }

    return { size }
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    // A data export's ZIP is written as it is built, so a process that
    // stopped part-way leaves uploaded parts that no object owns.
    // Best effort: some S3-compatible services can't list uploads, and the
    // object itself must still go.
    // Only a caller that will try again sets a deadline: one that can't,
    // like deleting a file, waits for S3's answer.
    if (!key.startsWith('.exports/')) {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        signal && { abortSignal: signal }
      )
      return
    }
    // Requests S3 never answers mustn't hold up the deletion queue or the
    // export worker: the SDK is asked to stop them, and this stops waiting
    // either way. Tidying unfinished uploads gets its own time, so it can't
    // use up the deletion's; a deletion that times out is tried again.
    await this.abortUnfinishedUploads(
      key,
      this.withCleanupDeadline(signal)
    ).catch((error: unknown) =>
      logger.warn('Could not abort unfinished uploads of a data export', {
        key,
        error: error instanceof Error ? error.name : 'unknown',
      })
    )
    signal?.throwIfAborted()
    await this.withCleanupDeadline(signal)((abortSignal) =>
      this.client.send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
        { abortSignal }
      )
    )
  }

  private withCleanupDeadline(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(this.cleanupDeadlineMs)
    const abortSignal = signal ? AbortSignal.any([timeout, signal]) : timeout
    const timedOut = new Promise<never>((_, reject) =>
      abortSignal.addEventListener('abort', () => reject(abortSignal.reason), {
        once: true,
      })
    )
    timedOut.catch(() => {})
    return <T>(request: (abortSignal: AbortSignal) => Promise<T>) =>
      Promise.race([request(abortSignal), timedOut])
  }

  private async abortUnfinishedUploads(
    key: string,
    send: ReturnType<S3StorageProvider['withCleanupDeadline']>
  ): Promise<void> {
    const { Uploads = [] } = await send((abortSignal) =>
      this.client.send(
        new ListMultipartUploadsCommand({ Bucket: this.bucket, Prefix: key }),
        { abortSignal }
      )
    )
    for (const { Key, UploadId } of Uploads)
      if (Key === key && UploadId)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- there is at most one upload per export key; each abort shares the cleanup deadline
        await send((abortSignal) =>
          this.client.send(
            new AbortMultipartUploadCommand({
              Bucket: this.bucket,
              Key,
              UploadId,
            }),
            { abortSignal }
          )
        )
  }

  async getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const options: { Range?: string } = {}
    if (range) {
      options.Range = `bytes=${range.start || 0}-${typeof range.end !== 'undefined' ? range.end : ''}`
    }

    signal?.throwIfAborted()
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...options,
    })
    // Bound connect, retry backoff, response headers, and error-body reads with
    // one total deadline, destroying any late body that arrives after timeout
    // or caller abort.
    const response = await sendWithDeadline(
      (abortSignal) => this.readClient.send(command, { abortSignal }),
      this.limits.readTotalTimeoutMs,
      'S3 read timed out waiting for response headers',
      signal,
      (late) => {
        const lateBody = late?.Body as Readable | undefined
        if (lateBody && !lateBody.destroyed) lateBody.destroy()
      }
    )

    if (!response.Body) {
      throw new Error('No file body returned from S3')
    }

    const stream = response.Body as Readable

    stream.on('error', (error) => {
      if (signal?.aborted || isAbortError(error)) return
      logger.error(`S3 stream error for ${key}`, error as Error, { key })
    })

    // Close the response body at once if the caller gave up as headers landed.
    if (signal?.aborted) {
      stream.destroy()
      signal.throwIfAborted()
    }

    // The consumer starts reading. Resuming before it attaches discards
    // bytes while callers prepare responses or await other work.
    return signal ? addAbortSignal(signal, stream) : stream
  }

  async getPublicUrl(
    path: string,
    contentType?: string
  ): Promise<string | null> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      // The type Flare recorded wins over the one the object was stored
      // with, which an upload that named no type leaves generic.
      ResponseContentType: contentType,
    })

    return await getSignedUrl(this.client, command, { expiresIn: 21600 })
  }

  async getDownloadUrl(
    path: string,
    filename?: string,
    contentType?: string,
    expiresIn = 21600,
    signedAt?: Date
  ): Promise<string> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: filename
        ? contentDisposition(filename, 'attachment')
        : undefined,
      ResponseContentType: contentType,
      // A whole account's data: nothing on the way may keep a copy.
      ResponseCacheControl: key.startsWith('.exports/')
        ? 'private, no-store'
        : undefined,
    })

    return await getSignedUrl(this.client, command, {
      expiresIn,
      signingDate: signedAt,
    })
  }

  async getFileSize(path: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    let entry = this.pendingSizes.get(key)
    if (!entry) {
      const controller = new AbortController()
      const waiters = new Set<object>()
      const created: PendingSize = {
        controller,
        waiters,
        promise: Promise.resolve(0),
      }
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: key,
      })
      created.promise = sendWithDeadline(
        (abortSignal) =>
          this.metaClient.send(command, {
            abortSignal,
            requestTimeout: this.limits.metaHeadersTimeoutMs,
          }),
        this.limits.metaTotalTimeoutMs,
        'S3 HeadObject timed out',
        controller.signal
      )
        .then((response) => response.ContentLength || 0)
        .finally(() => {
          if (this.pendingSizes.get(key) === created)
            this.pendingSizes.delete(key)
        })
      // Avoid an unhandled rejection if every caller aborts before S3 settles.
      created.promise.catch(() => {})
      this.pendingSizes.set(key, created)
      entry = created
    }

    const active = entry
    const waiter = {}
    active.waiters.add(waiter)

    if (!signal) {
      try {
        return await active.promise
      } finally {
        active.waiters.delete(waiter)
      }
    }

    return await new Promise<number>((resolve, reject) => {
      const onAbort = () => {
        active.waiters.delete(waiter)
        if (active.waiters.size === 0) {
          if (this.pendingSizes.get(key) === active)
            this.pendingSizes.delete(key)
          active.controller.abort(signal.reason)
        }
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      active.promise.then(
        (size) => {
          signal.removeEventListener('abort', onAbort)
          active.waiters.delete(waiter)
          if (signal.aborted) reject(signal.reason)
          else resolve(size)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          active.waiters.delete(waiter)
          reject(signal.aborted ? signal.reason : error)
        }
      )
    })
  }

  async initializeMultipartUpload(
    path: string,
    mimeType: string
  ): Promise<string> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const response = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: mimeType,
      })
    )

    if (!response.UploadId) {
      throw new Error('Failed to initialize multipart upload')
    }

    return response.UploadId
  }

  async getPresignedPartUploadUrl(
    path: string,
    uploadId: string,
    partNumber: number
  ): Promise<string> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const command = new UploadPartCommand({
      Bucket: this.bucket,
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber,
    })

    return getSignedUrl(this.client, command, { expiresIn: 3600 })
  }

  async completeMultipartUpload(
    path: string,
    uploadId: string,
    parts: { ETag: string; PartNumber: number }[]
  ): Promise<void> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.sort((a, b) => a.PartNumber - b.PartNumber),
        },
      })
    )
  }

  async abortMultipartUpload(path: string, uploadId: string): Promise<void> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
      })
    )
  }

  async uploadPart(
    path: string,
    uploadId: string,
    partNumber: number,
    data: Buffer
  ): Promise<{ ETag: string }> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    const response = await this.client.send(
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: data,
      })
    )

    if (!response.ETag) {
      throw new Error('Missing ETag in upload part response')
    }

    return { ETag: response.ETag }
  }

  async listUploadedParts(
    path: string,
    uploadId: string
  ): Promise<{ PartNumber: number; ETag: string; size: number }[]> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')
    const parts: { PartNumber: number; ETag: string; size: number }[] = []
    let marker: string | undefined

    for (;;) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- S3 paginates ListParts sequentially via NextPartNumberMarker
      const response = await this.client.send(
        new ListPartsCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumberMarker: marker,
        })
      )
      for (const part of response.Parts ?? []) {
        if (
          typeof part.PartNumber === 'number' &&
          typeof part.ETag === 'string' &&
          part.ETag.length > 0
        ) {
          parts.push({
            PartNumber: part.PartNumber,
            ETag: part.ETag,
            size: part.Size ?? 0,
          })
        }
      }
      if (!response.IsTruncated || !response.NextPartNumberMarker) break
      marker = response.NextPartNumberMarker
    }

    return parts.sort((a, b) => a.PartNumber - b.PartNumber)
  }

  async getObjectInfo(
    path: string,
    signal?: AbortSignal
  ): Promise<StorageObjectInfo | null> {
    signal?.throwIfAborted()
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')
    try {
      const response = await sendWithDeadline(
        (abortSignal) =>
          this.metaClient.send(
            new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
            { abortSignal, requestTimeout: this.limits.metaHeadersTimeoutMs }
          ),
        this.limits.metaTotalTimeoutMs,
        'S3 HeadObject timed out',
        signal
      )
      return {
        size: response.ContentLength ?? 0,
        modifiedAt: response.LastModified ?? new Date(0),
      }
    } catch (error) {
      if (isMissingObject(error)) return null
      throw error
    }
  }

  private isFlareKey(key: string, knownUrlIds?: ReadonlySet<string>): boolean {
    if (
      key === 'favicon.png' ||
      key.startsWith('avatars/') ||
      key.startsWith('favicons/') ||
      key.startsWith('.exports/')
    ) {
      return true
    }
    if (!knownUrlIds || knownUrlIds.size === 0) return false
    const segments = key.split('/')
    if (segments.length >= 2 && knownUrlIds.has(segments[0] ?? '')) {
      return true
    }
    return false
  }

  async listObjects(
    options: ListStorageObjectsOptions = {}
  ): Promise<ListStorageObjectsResult> {
    const maxObjects = options.maxObjects ?? 50_000
    const deadline = Date.now() + (options.deadlineMs ?? 25_000)
    const signal = options.signal
    const knownUrlIds = options.knownUrlIds
    const objects: ListedStorageObject[] = []
    const unrecognized = new Map<string, { count: number; bytes: number }>()
    let truncated = false
    let continuationToken: string | undefined

    for (;;) {
      signal?.throwIfAborted()
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        truncated = true
        break
      }
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- S3 ListObjectsV2 paginates sequentially via ContinuationToken
      const response = await sendWithDeadline(
        (abortSignal) =>
          this.client.send(
            new ListObjectsV2Command({
              Bucket: this.bucket,
              ContinuationToken: continuationToken,
              MaxKeys: 1000,
            }),
            { abortSignal }
          ),
        Math.min(remainingMs, 15_000),
        'S3 ListObjectsV2 timed out',
        signal
      ).catch((error: unknown) => {
        // Nothing listed yet means storage is not answering, not a partial list.
        if (
          !continuationToken ||
          signal?.aborted ||
          (error as Error).name !== 'TimeoutError'
        )
          throw error
        return null
      })
      if (!response) {
        truncated = true
        break
      }
      for (const item of response.Contents ?? []) {
        const key = item.Key
        if (!key || key.endsWith('/')) continue
        if (key.startsWith('.models/') || key.startsWith('.flare-health/')) {
          continue
        }
        const size = item.Size ?? 0
        if (!this.isFlareKey(key, knownUrlIds)) {
          const slash = key.indexOf('/')
          const prefix =
            slash === -1 ? '(bucket root)' : `${key.slice(0, slash)}/`
          const prev = unrecognized.get(prefix) ?? { count: 0, bytes: 0 }
          prev.count += 1
          prev.bytes += size
          unrecognized.set(prefix, prev)
          continue
        }
        let canonical: string
        try {
          canonical = validateStoragePath(`uploads/${key.replace(/^\/+/, '')}`)
        } catch {
          continue
        }
        if (objects.length >= maxObjects) {
          truncated = true
          break
        }
        objects.push({
          path: canonical,
          size,
          modifiedAt: item.LastModified ?? new Date(0),
        })
      }
      if (truncated) break
      if (!response.IsTruncated || !response.NextContinuationToken) break
      continuationToken = response.NextContinuationToken
    }

    return {
      objects,
      truncated,
      skippedSymlinks: 0,
      unrecognizedPrefixes: [...unrecognized.entries()]
        .map(([prefix, stats]) => ({ prefix, ...stats }))
        .sort((a, b) => b.bytes - a.bytes),
    }
  }

  async listIncompleteMultipartUploads(
    options: {
      maxUploads?: number
      deadlineMs?: number
      knownUrlIds?: ReadonlySet<string>
      olderThan?: Date
      excludeUploadIds?: ReadonlySet<string>
      signal?: AbortSignal
    } = {}
  ): Promise<ListIncompleteMultipartResult> {
    const maxUploads = options.maxUploads ?? 1000
    const deadline = Date.now() + (options.deadlineMs ?? 15_000)
    const signal = options.signal
    const knownUrlIds = options.knownUrlIds
    const olderThanMs = options.olderThan?.getTime() ?? null
    const excludeUploadIds = options.excludeUploadIds
    const uploads: IncompleteMultipartUpload[] = []
    let truncated = false
    let keyMarker: string | undefined
    let uploadIdMarker: string | undefined

    try {
      for (;;) {
        signal?.throwIfAborted()
        const remainingMs = deadline - Date.now()
        if (remainingMs <= 0) {
          truncated = true
          break
        }
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- S3 paginates ListMultipartUploads sequentially
        const response = await sendWithDeadline(
          (abortSignal) =>
            this.client.send(
              new ListMultipartUploadsCommand({
                Bucket: this.bucket,
                KeyMarker: keyMarker,
                UploadIdMarker: uploadIdMarker,
                MaxUploads: 1000,
              }),
              { abortSignal }
            ),
          Math.min(remainingMs, 10_000),
          'S3 ListMultipartUploads timed out',
          signal
        )
        for (const item of response.Uploads ?? []) {
          if (!item.Key || !item.UploadId) continue
          if (
            item.Key.startsWith('.models/') ||
            item.Key.startsWith('.flare-health/') ||
            !this.isFlareKey(item.Key, knownUrlIds)
          ) {
            continue
          }
          const initiatedAt = item.Initiated ?? new Date(0)
          if (
            excludeUploadIds?.has(item.UploadId) ||
            (olderThanMs !== null && initiatedAt.getTime() > olderThanMs)
          ) {
            continue
          }
          let canonical: string
          try {
            canonical = validateStoragePath(
              `uploads/${item.Key.replace(/^\/+/, '')}`
            )
          } catch {
            continue
          }
          if (uploads.length >= maxUploads) {
            truncated = true
            break
          }
          uploads.push({
            path: canonical,
            uploadId: item.UploadId,
            initiatedAt,
          })
        }
        if (truncated) break
        if (!response.IsTruncated || !response.NextKeyMarker) break
        keyMarker = response.NextKeyMarker
        uploadIdMarker = response.NextUploadIdMarker
      }
      return { supported: true, uploads, truncated }
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null
          ? String(
              (error as { name?: unknown; Code?: unknown }).name ??
                (error as { Code?: unknown }).Code ??
                ''
            )
          : ''
      const httpStatus =
        typeof error === 'object' &&
        error !== null &&
        '$metadata' in error &&
        typeof (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode === 'number'
          ? (error as { $metadata: { httpStatusCode: number } }).$metadata
              .httpStatusCode
          : undefined
      if (code === 'TimeoutError' && !signal?.aborted) {
        return { supported: true, uploads, truncated: true }
      }
      if (
        code === 'NotImplemented' ||
        code === 'MethodNotAllowed' ||
        httpStatus === 405 ||
        httpStatus === 501
      ) {
        return { supported: false, uploads: [], truncated: false }
      }
      throw error
    }
  }
}
