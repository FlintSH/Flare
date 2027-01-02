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
  type S3ServiceException,
  UploadPartCommand,
  UploadPartCopyCommand,
} from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { Agent as HttpAgent } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { Transform, addAbortSignal } from 'node:stream'
import type { Readable } from 'node:stream'

import { contentDisposition } from '@/lib/files/content-disposition'
import { createLogger } from '@/lib/logger'
import { validateStoragePath } from '@/lib/security/paths'
import { MAX_UPLOAD_PARTS, TYPE_CHECK_BYTES } from '@/lib/uploads/defaults'

import { isMissingObject } from '../missing'
import { s3StorageTarget } from '../targets'
import type { StorageTarget } from '../targets'
import type {
  IncompleteMultipartUpload,
  ListIncompleteMultipartOptions,
  ListIncompleteMultipartResult,
  ListStorageObjectsOptions,
  ListStorageObjectsResult,
  ListedStorageObject,
  OpenedObject,
  RangeOptions,
  S3Config,
  StorageObjectInfo,
  StorageProvider,
  StoredEdit,
} from '../types'

const logger = createLogger('s3')

const MIN_PART_SIZE = 5 * 1024 * 1024

/**
 * 5 MiB parts, or larger ones for a stream expected to need more than about
 * 9,000 of them: the margin covers a hint that runs short.
 */
export function uploadPartSize(sizeHint: number): number {
  const needed = Math.ceil(sizeHint / (MAX_UPLOAD_PARTS * 0.9))
  return Math.max(MIN_PART_SIZE, Math.ceil(needed / 1024 / 1024) * 1024 * 1024)
}

/** `overwrite` sends this much again around a change, and S3 copies the rest. */
const EDIT_WINDOW = 8 * 1024 * 1024
/**
 * In windows: 256 MiB, which S3 copies well within a request's time. Objects
 * of terabytes need larger copies to stay within S3's number of parts.
 */
const COPY_WINDOWS = 32
const OVERWRITE_QUEUE = 8

/** Parts in flight at once: four, fewer as parts grow, so their buffers stay near 64 MiB. */
const UPLOAD_BUDGET = 64 * 1024 * 1024
export const uploadQueueSize = (partSize: number) =>
  Math.min(4, Math.max(1, Math.floor(UPLOAD_BUDGET / partSize)))

/**
 * Reads and writes have a client each, so neither can use up the other's
 * sockets or slow it down through the SDK's adaptive retries.
 */
const S3_CLIENT_LIMITS = {
  readMaxSockets: 512,
  controlMaxSockets: 256,
  connectionTimeoutMs: 10_000,
  /** One attempt, until the response headers arrive. */
  readHeadersTimeoutMs: 30_000,
  headTimeoutMs: 15_000,
  controlRequestTimeoutMs: 600_000,
  /** All attempts of a `GetObject` together, until its body can be read. */
  readTotalTimeoutMs: 45_000,
  headTotalTimeoutMs: 20_000,
  /** Without a byte in either direction, response bodies included. */
  socketTimeoutMs: 60_000,
}

type S3ClientLimits = typeof S3_CLIENT_LIMITS

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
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

  try {
    return await Promise.race([sdkPromise, raceAbort])
  } finally {
    settled = true
    if (timer) clearTimeout(timer)
    if (callerSignal && onCallerAbort)
      callerSignal.removeEventListener('abort', onCallerAbort)
  }
}

export class S3StorageProvider implements StorageProvider {
  readonly kind = 's3' as const
  readonly target: Readonly<Extract<StorageTarget, { provider: 's3' }>>

  /** How long a cancelled upload may take to settle before it is given up on. */
  cancelGraceMs = 30_000
  /** How long S3 may take over each step of deleting a data export. */
  cleanupDeadlineMs = 30_000

  private client: S3Client
  private readClient: S3Client
  private agents: (HttpAgent | HttpsAgent)[] = []
  private limits: S3ClientLimits
  private bucket: string

  /** Build it through `createStorageProvider`, which checks the settings first. */
  constructor(config: S3Config, limits?: Partial<S3ClientLimits>) {
    this.target = Object.freeze(s3StorageTarget(config))
    this.bucket = config.bucket
    this.limits = { ...S3_CLIENT_LIMITS, ...limits }
    const connect = (maxSockets: number, requestTimeout: number) => {
      const httpAgent = new HttpAgent({ keepAlive: true, maxSockets })
      const httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets })
      this.agents.push(httpAgent, httpsAgent)
      return new S3Client({
        region: config.region,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
        retryMode: 'adaptive',
        maxAttempts: 5,
        ...(config.endpoint && {
          endpoint: config.endpoint,
          forcePathStyle: config.forcePathStyle ?? false,
        }),
        requestHandler: {
          connectionTimeout: this.limits.connectionTimeoutMs,
          socketTimeout: this.limits.socketTimeoutMs,
          requestTimeout,
          throwOnRequestTimeout: true,
          socketAcquisitionWarningTimeout: 5_000,
          httpAgent,
          httpsAgent,
          logger: handlerLogger,
        },
      })
    }
    this.client = connect(
      this.limits.controlMaxSockets,
      this.limits.controlRequestTimeoutMs
    )
    this.readClient = connect(
      this.limits.readMaxSockets,
      this.limits.readHeadersTimeoutMs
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
  ): Promise<{ size: number; head: Buffer }> {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')

    let size = 0
    let head = Buffer.alloc(0)
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        if (size < TYPE_CHECK_BYTES)
          head = Buffer.concat([
            head,
            chunk.subarray(0, TYPE_CHECK_BYTES - size),
          ])
        size += chunk.length
        callback(null, chunk)
      },
    })

    counter.on('error', () => {})
    stream.on('error', (error) => counter.destroy(error))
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
    //
    // The SDK can't interrupt a request it has sent; one S3 never answers
    // would hold the caller forever, so a cancelled upload is given up on
    // after a grace period. Its requests carry on, and if one completes the
    // object after all, it is deleted then.
    const done = upload.done()
    let giveUp: ReturnType<typeof setTimeout> | undefined
    let cancel = () => {}
    const gaveUp = new Promise<never>((_, reject) => {
      cancel = () => {
        const reason = signal?.reason
        stream.destroy(
          reason instanceof Error ? reason : new Error('Upload cancelled')
        )
        giveUp = setTimeout(() => {
          done.then(
            () =>
              this.deleteFile(path).catch((error: unknown) =>
                logger.error(
                  'Could not delete an upload that landed after it was cancelled',
                  error,
                  { key }
                )
              ),
            () => {}
          )
          reject(reason)
        }, this.cancelGraceMs)
      }
    })
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await Promise.race([done, gaveUp])
    } finally {
      clearTimeout(giveUp)
      signal?.removeEventListener('abort', cancel)
    }
    // Cancelled as it completed: the object exists, but nobody wants it.
    if (signal?.aborted) {
      await this.deleteFile(path).catch(() => {})
      signal.throwIfAborted()
    }

    return { size, head }
  }

  /**
   * S3 can't change an object, only replace it. The parts without a change are
   * copied within the bucket, so a long video doesn't travel through Flare.
   */
  async overwrite(
    path: string,
    {
      mimeType,
      size,
      edits,
    }: { mimeType: string; size: number; edits: StoredEdit[] },
    signal?: AbortSignal
  ): Promise<void> {
    const edited = async (start: number, end: number) => {
      const body = await this.getFileStream(
        path,
        { start, end: end - 1 },
        signal
      )
      const chunks: Buffer[] = []
      for await (const chunk of body) chunks.push(chunk)
      const bytes = Buffer.concat(chunks)
      if (bytes.length !== end - start)
        throw new Error('S3 answered too little')
      for (const { at, bytes: change } of edits) {
        const from = Math.max(start - at, 0)
        if (at < end && from < change.length)
          change.copy(bytes, Math.max(at - start, 0), from)
      }
      return bytes
    }
    // Too small for parts: all but the last need 5 MiB.
    if (size <= EDIT_WINDOW * 2)
      return this.uploadFile(await edited(0, size), path, mimeType)

    const changed = new Set<number>()
    for (const { at, bytes } of edits)
      for (
        let window = Math.floor(at / EDIT_WINDOW);
        window * EDIT_WINDOW < at + bytes.length;
        window++
      )
        changed.add(window)
    // Each change can leave a shorter copy on either side of it.
    const copies = MAX_UPLOAD_PARTS - changed.size * 2 - 1
    const copyWindows = Math.max(
      COPY_WINDOWS,
      Math.ceil(size / EDIT_WINDOW / copies)
    )
    const pieces: { start: number; end: number; copy: boolean }[] = []
    for (let window = 0; window * EDIT_WINDOW < size;) {
      const first = window++
      const copy = !changed.has(first)
      while (
        copy &&
        window - first < copyWindows &&
        !changed.has(window) &&
        window * EDIT_WINDOW < size
      )
        window++
      pieces.push({
        start: first * EDIT_WINDOW,
        end: Math.min(window * EDIT_WINDOW, size),
        copy,
      })
    }

    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')
    const source = `${this.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`
    const uploadId = await this.initializeMultipartUpload(path, mimeType)
    const send = async (index: number) => {
      signal?.throwIfAborted()
      const { start, end, copy } = pieces[index]
      const PartNumber = index + 1
      if (!copy) {
        const part = await edited(start, end)
        const { ETag } = await this.uploadPart(path, uploadId, PartNumber, part)
        return { ETag, PartNumber }
      }
      const answer = await this.client.send(
        new UploadPartCopyCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber,
          CopySource: source,
          CopySourceRange: `bytes=${start}-${end - 1}`,
        }),
        { abortSignal: signal }
      )
      const ETag = answer.CopyPartResult?.ETag
      if (!ETag) throw new Error('Missing ETag in part copy response')
      return { ETag, PartNumber }
    }
    try {
      const parts: { ETag: string; PartNumber: number }[] = []
      let index = 0
      const worker = async () => {
        while (index < pieces.length) parts.push(await send(index++))
      }
      const workers = await Promise.allSettled(
        Array.from({ length: OVERWRITE_QUEUE }, worker)
      )
      const failed = workers.find((result) => result.status === 'rejected')
      if (failed) throw failed.reason
      await this.completeMultipartUpload(path, uploadId, parts)
    } catch (error) {
      await this.abortMultipartUpload(path, uploadId).catch(() => {})
      throw error
    }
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
    await sendWithDeadline(
      (abortSignal) => this.abortUnfinishedUploads(key, abortSignal),
      this.cleanupDeadlineMs,
      'S3 did not abort the unfinished uploads in time',
      signal
    ).catch((error: unknown) =>
      logger.warn('Could not abort unfinished uploads of a data export', {
        key,
        error: error instanceof Error ? error.name : 'unknown',
      })
    )
    await sendWithDeadline(
      (abortSignal) =>
        this.client.send(
          new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
          { abortSignal }
        ),
      this.cleanupDeadlineMs,
      'S3 DeleteObject timed out',
      signal
    )
  }

  private async abortUnfinishedUploads(
    key: string,
    abortSignal: AbortSignal
  ): Promise<void> {
    const { Uploads = [] } = await this.client.send(
      new ListMultipartUploadsCommand({ Bucket: this.bucket, Prefix: key }),
      { abortSignal }
    )
    for (const { Key, UploadId } of Uploads)
      if (Key === key && UploadId)
        await this.client.send(
          new AbortMultipartUploadCommand({
            Bucket: this.bucket,
            Key,
            UploadId,
          }),
          { abortSignal }
        )
  }

  async getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable> {
    return (await this.getObject(path, range, signal)).stream
  }

  async openObject(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<OpenedObject | null> {
    const object = await this.getObject(path, range, signal).catch(
      (error: S3ServiceException) => {
        if (error.$metadata?.httpStatusCode === 416) return null
        throw error
      }
    )
    if (!object) return null
    const { stream: body, ContentRange, ContentLength: length } = object
    const [, start, size] = ContentRange
      ? (/^bytes (\d+)-\d+\/(\d+)$/.exec(ContentRange) ?? [])
      : ['', '0', length]
    if (length !== undefined && size !== undefined)
      return { body, size: Number(size), start: Number(start), length }
    body.destroy()
    return null
  }

  private async getObject(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ) {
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
      logger.error(`S3 stream error for ${key}`, error, { key })
    })

    // Close the response body at once if the caller gave up as headers landed.
    if (signal?.aborted) {
      stream.destroy()
      signal.throwIfAborted()
    }

    // The consumer starts reading. Resuming before it attaches discards
    // bytes while callers prepare responses or await other work.
    if (signal) addAbortSignal(signal, stream)
    return { ...response, stream }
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
    expiresIn = 21600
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

    return await getSignedUrl(this.client, command, { expiresIn })
  }

  private head(path: string, signal?: AbortSignal) {
    const key = path.replace(/^\/+/, '').replace(/^uploads\//, '')
    return sendWithDeadline(
      (abortSignal) =>
        this.readClient.send(
          new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
          { abortSignal, requestTimeout: this.limits.headTimeoutMs }
        ),
      this.limits.headTotalTimeoutMs,
      'S3 HeadObject timed out',
      signal
    )
  }

  async getFileSize(path: string, signal?: AbortSignal): Promise<number> {
    return (await this.head(path, signal)).ContentLength || 0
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
      if (!response.IsTruncated) break
      // Never use a partial list or keep asking for the same page.
      const next = Number(response.NextPartNumberMarker)
      if (
        !Number.isInteger(next) ||
        next <= Number(marker ?? 0) ||
        next > MAX_UPLOAD_PARTS
      )
        throw new Error('S3 returned an invalid part number marker')
      marker = response.NextPartNumberMarker
    }

    return parts.sort((a, b) => a.PartNumber - b.PartNumber)
  }

  async getObjectInfo(
    path: string,
    signal?: AbortSignal
  ): Promise<StorageObjectInfo | null> {
    try {
      const response = await this.head(path, signal)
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
    options: ListIncompleteMultipartOptions = {}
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
      const { name, $metadata } = error as S3ServiceException
      const status = $metadata?.httpStatusCode
      if (name === 'TimeoutError' && !signal?.aborted) {
        return { supported: true, uploads, truncated: true }
      }
      if (
        name === 'NotImplemented' ||
        name === 'MethodNotAllowed' ||
        status === 405 ||
        status === 501
      ) {
        return { supported: false, uploads: [], truncated: false }
      }
      throw error
    }
  }
}
