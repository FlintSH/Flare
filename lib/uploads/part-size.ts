/**
 * How an upload is cut into parts, the same for the web app and the command
 * an agent runs, so a proxy that lets one through lets the other through.
 * Browser-safe.
 */
const MiB = 1024 * 1024

/** A file up to this size is sent in one request. */
export const WHOLE_FILE_MAX_BYTES = 10 * MiB
/** S3 takes no part smaller than this, but for the last. */
export const MIN_PART_BYTES = 5 * MiB
/** The most parts one upload has, here and on S3. */
export const MAX_UPLOAD_PARTS = 10_000
/** The largest part, under what `PROXY_MAX_REQUEST_BYTES` says proxies pass. */
export const PROXY_MAX_PART_BYTES = 64 * MiB
/**
 * A file sent whole through a proxy such as Cloudflare, which takes requests
 * of up to 100 MB, with room for the form around it.
 */
export const PROXY_MAX_REQUEST_BYTES = 90 * MiB

/**
 * The part size for a file: small enough that a lost part costs little, large
 * enough to stay under `MAX_UPLOAD_PARTS`. Null when the file doesn't fit in
 * that many parts of `maxPartBytes`.
 */
export function partSizeFor(
  fileSize: number,
  maxPartBytes = PROXY_MAX_PART_BYTES
): number | null {
  let target: number
  if (fileSize <= 100 * MiB) target = 5 * MiB
  else if (fileSize <= 1024 * MiB) target = 8 * MiB
  else if (fileSize <= 10 * 1024 * MiB) target = 16 * MiB
  else if (fileSize <= 100 * 1024 * MiB) target = 32 * MiB
  else if (fileSize <= 600 * 1024 * MiB) target = 64 * MiB
  else target = Math.ceil(fileSize / 9500 / MiB) * MiB

  const ceiling = Math.max(MIN_PART_BYTES, maxPartBytes)
  const minForParts = Math.ceil(fileSize / MAX_UPLOAD_PARTS / MiB) * MiB
  if (minForParts > ceiling || Math.ceil(fileSize / ceiling) > MAX_UPLOAD_PARTS)
    return null
  return Math.min(ceiling, Math.max(MIN_PART_BYTES, minForParts, target))
}
