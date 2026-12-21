import type { ByteRange } from '@/lib/http/byte-range'
import type { StorageProvider } from '@/lib/storage/types'

/**
 * Bun.serve (1.4.2) frames every `ReadableStream` body with chunked transfer
 * encoding and drops the `Content-Length` the response declares. It sends a
 * length only for bodies whose size it knows: bytes in memory and `Bun.file`
 * blobs. Node's server keeps the declared length on streams.
 */
export function sendsStreamsWithoutLength(): boolean {
  return typeof Bun !== 'undefined'
}

/**
 * The largest body read into memory before it is sent, so a small file from
 * storage without a local path (S3) or a short range of one keeps its
 * `Content-Length`. Larger bodies stream without one.
 */
export const SIZED_BODY_BYTES = 512 * 1024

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
): Blob | null {
  if (!sendsStreamsWithoutLength() || !storage.localPath) return null
  if (!Object.keys(headers).some((n) => /^content-disposition$/i.test(n)))
    return null
  const file = Bun.file(storage.localPath(path))
  return range ? file.slice(range.start, range.end + 1) : file
}
