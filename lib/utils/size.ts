// Files and accounts record their sizes (`File.size`, `User.storageUsed`) in
// megabytes of 1024 * 1024 bytes; everything else counts bytes.
const BYTES_PER_MB = 1024 * 1024

export function bytesToMB(bytes: number): number {
  return bytes / BYTES_PER_MB
}

export function mbToBytes(mb: number): number {
  return mb * BYTES_PER_MB
}

/** A size in bytes for people, without trailing zeros: `1.5 MB`. */
export function formatBytes(bytes: number, decimals = 2) {
  if (bytes <= 0) return '0 B'

  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']

  const i = Math.min(
    sizes.length - 1,
    Math.floor(Math.log(bytes) / Math.log(k))
  )

  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(decimals))} ${sizes[i]}`
}

/** A size recorded in megabytes, for people. */
export const formatFileSize = (mb: number) =>
  formatBytes(Math.round(mbToBytes(mb)))
