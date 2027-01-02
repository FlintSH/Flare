import busboy from 'busboy'
import { Readable, pipeline } from 'node:stream'

import { HttpError } from '@/lib/http/errors'
import type { StorageProvider } from '@/lib/storage'
import { uploadDisplayName } from '@/lib/uploads/display-name'
import { LocationFilter } from '@/lib/uploads/location/remove'
import { uploadRequestOptionFields } from '@/lib/uploads/schema'

export type UploadLimit = 'size' | 'quota' | null

export interface ResolvedDestination {
  filePath: string
  urlPath: string
  displayName: string
  urlSafeName: string
}

export interface ParsedUpload extends ResolvedDestination {
  mimeType: string
  size: number
  head?: Buffer
  /** The location was looked for on the way, and needn't be again. */
  locationRemoved: boolean
}

export interface ParseUploadResult {
  upload: ParsedUpload | null
  fields: Record<string, string>
  limitHit: UploadLimit
}

interface ParseUploadOptions {
  req: Request
  storageProvider: StorageProvider
  // The largest file the configured settings will allow.
  maxBytes: number
  // The largest file the user's remaining quota will allow (Infinity when unlimited).
  quotaLimitBytes: number
  // Resolves the destination once the multipart filename is known. The file is
  // never fully buffered, so this runs before the body is streamed to storage.
  resolveDestination: (info: {
    filename: string
    mimeType: string
  }) => Promise<ResolvedDestination>
  // Called if an aborted or over-limit storage write finishes settling after
  // the bounded response grace window so late-opened files are still removed.
  onLateCleanup?: (filePath: string) => void
  /** Whether to take out where a photo or video was taken, if it says so. */
  removeLocation: () => Promise<boolean>
  /** Bounded grace period to wait for an aborted storage write to settle. */
  settleGraceMs?: number
}

const brokenForm = () => new HttpError(400, 'Invalid form data.')

/** busboy, which refuses a content type without a usable boundary. */
function formParser(config: busboy.BusboyConfig) {
  try {
    return busboy(config)
  } catch {
    throw brokenForm()
  }
}

/**
 * Parses a multipart/form-data request containing a single file and streams the
 * file directly to storage without buffering it in memory. The upload options
 * among the form's fields are returned alongside the file metadata.
 */
export async function parseSingleFileUpload({
  req,
  storageProvider,
  maxBytes,
  quotaLimitBytes,
  resolveDestination,
  onLateCleanup,
  removeLocation,
  settleGraceMs = 10_000,
}: ParseUploadOptions): Promise<ParseUploadResult> {
  const contentType = req.headers.get('content-type') || ''
  const effectiveLimit = Math.min(maxBytes, quotaLimitBytes)
  const quotaIsBinding = quotaLimitBytes < maxBytes

  if (!req.body) throw brokenForm()
  req.signal.throwIfAborted()

  return await new Promise<ParseUploadResult>((resolve, reject) => {
    const bb = formParser({
      headers: { 'content-type': contentType },
      limits: {
        // busboy reports a limit only when a file reaches it exactly. 1.2 MB is
        // 1,258,291.2 bytes, which none does, and the file would be cut off in
        // silence. So stop at the first whole byte that doesn't fit.
        ...(Number.isFinite(effectiveLimit) && {
          fileSize: Math.floor(effectiveLimit) + 1,
        }),
      },
      // Browsers and curl send the filename as raw UTF-8; busboy assumes
      // Latin-1 unless told otherwise. `filename*` still declares its own.
      defParamCharset: 'utf8',
    })

    const nodeStream = Readable.fromWeb(
      req.body as unknown as Parameters<typeof Readable.fromWeb>[0]
    )

    const fields: Record<string, string> = {}
    const uploadAbort = new AbortController()
    const openFileStreams = new Set<Readable>()
    let upload: ParsedUpload | null = null
    let filePromise: Promise<void> = Promise.resolve()
    let uploadSettled = true
    let resolvedFilePath = ''
    let limitHit: UploadLimit = null
    let settled = false

    const stopStreams = (reason: Error) => {
      if (!uploadAbort.signal.aborted) uploadAbort.abort(reason)
      for (const stream of openFileStreams) {
        if (!stream.destroyed) stream.destroy(reason)
      }
      openFileStreams.clear()
      nodeStream.unpipe(bb)
      if (!nodeStream.destroyed) nodeStream.destroy()
      if (!bb.destroyed) bb.destroy()
    }

    // Wait briefly for an active storage write to close its file descriptor or
    // abort its S3 upload before returning/rejecting so caller cleanup never
    // races a still-opening write stream. If the write still settles after the
    // grace window (e.g. a slow local open), run `onLateCleanup` once it does.
    const settleActiveUpload = async () => {
      if (uploadSettled) return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        filePromise.catch(() => {}),
        new Promise<void>((done) => {
          timer = setTimeout(done, settleGraceMs)
          timer.unref?.()
        }),
      ])
      if (timer) clearTimeout(timer)
      if (!uploadSettled) {
        void filePromise
          .catch(() => {})
          .finally(() => {
            if (resolvedFilePath) onLateCleanup?.(resolvedFilePath)
          })
      }
    }

    const cleanup = () => {
      req.signal.removeEventListener('abort', onRequestAbort)
    }

    const finish = (result: ParseUploadResult) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const fail = (error: Error) => {
      if (settled) return
      settled = true
      cleanup()
      stopStreams(error)
      // A stream/parse error after we already detected an oversized upload is
      // expected (we abort the request on purpose), so wait for the write to
      // settle and surface the limit instead.
      if (limitHit) {
        const hit = limitHit
        void settleActiveUpload().then(() =>
          resolve({ upload: null, fields, limitHit: hit })
        )
        return
      }
      void settleActiveUpload().then(() => reject(error))
    }

    const onRequestAbort = () => {
      const reason =
        req.signal.reason instanceof Error
          ? req.signal.reason
          : Object.assign(new Error('Upload aborted'), { name: 'AbortError' })
      fail(reason)
    }
    req.signal.addEventListener('abort', onRequestAbort, { once: true })

    // Keeping every field would let a form fill the memory: they count
    // towards no limit.
    bb.on('field', (name, value) => {
      if (Object.hasOwn(uploadRequestOptionFields, name)) fields[name] = value
    })

    // A part with a filename or the type application/octet-stream comes as a
    // file. A second one may hold the password, so it can't be ignored.
    let files = 0
    const countFile = () => {
      files++
      if (files === 2)
        queueMicrotask(() =>
          fail(
            new HttpError(
              400,
              'Send one file per request, and every option as a text field.'
            )
          )
        )
    }

    bb.on('file', (name, fileStream, info) => {
      // Attach an error listener immediately before checking the field name so
      // destroying Busboy on client disconnect can never emit an uncaught error
      // on an ignored or unread file stream.
      fileStream.on('error', () => {})
      openFileStreams.add(fileStream)
      fileStream.once('close', () => openFileStreams.delete(fileStream))

      // A file input that a form leaves empty has no filename and no content.
      const isUpload = name === 'file' && files === 0
      if (isUpload || info.filename) countFile()
      else fileStream.once('data', countFile)
      if (!isUpload) {
        fileStream.resume()
        return
      }

      const mimeType = info.mimeType || 'application/octet-stream'

      // Listen before any await: busboy can reach the limit while the
      // destination is still being resolved, and a missed event would store
      // the cut-off file as if it were complete.
      fileStream.on('limit', () => {
        limitHit = quotaIsBinding ? 'quota' : 'size'
        const limitError = new Error('FILE_SIZE_LIMIT')
        fileStream.destroy(limitError)
        // busboy still writes to its own state after this event, so it can
        // only be destroyed once this returns.
        queueMicrotask(() => fail(limitError))
      })

      uploadSettled = false
      filePromise = (async () => {
        try {
          const destination = await resolveDestination({
            filename: uploadDisplayName(info.filename ?? '') ?? 'file',
            mimeType,
          })
          resolvedFilePath = destination.filePath
          if (limitHit || settled || uploadAbort.signal.aborted) {
            fileStream.destroy()
            return
          }

          const filter = new LocationFilter(removeLocation)
          // Either one failing ends the other.
          pipeline(fileStream, filter, () => {})
          const { size, head } = await storageProvider.uploadStream(
            filter,
            destination.filePath,
            mimeType,
            uploadAbort.signal
          )

          if (!limitHit && !settled && !uploadAbort.signal.aborted) {
            upload = {
              ...destination,
              mimeType,
              size,
              head,
              locationRemoved: filter.complete,
            }
          }
        } finally {
          uploadSettled = true
        }
      })()

      // An unread file stream stalls the whole request, so a failure before or
      // during storage ends the parse now and lets the rest of the body drain.
      filePromise.catch((error) => {
        fileStream.resume()
        // An unfinished form ends the file with busboy's error, which the
        // storage write can report before busboy does.
        fail(error === bb.errored ? brokenForm() : error)
      })
    })

    bb.on('error', () => fail(brokenForm()))

    bb.on('close', () => {
      filePromise
        .then(() =>
          finish({ upload: limitHit ? null : upload, fields, limitHit })
        )
        .catch((error) => fail(error as Error))
    })

    nodeStream.on('error', (error) => fail(error as Error))
    nodeStream.pipe(bb)
  })
}
