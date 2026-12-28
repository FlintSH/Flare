import { formatDistanceStrict } from 'date-fns'

/**
 * When a file's stored upload options say it expires, if they do. Earlier
 * versions stored the upload request's own ISO form (`+02:00`, no seconds), so
 * the record is read as an instant, never compared as text.
 */
export function recordedExpiry(uploadOptions: unknown): Date | null {
  if (!uploadOptions || typeof uploadOptions !== 'object') return null
  const { expiresAt } = uploadOptions as { expiresAt?: unknown }
  if (typeof expiresAt !== 'string') return null
  const instant = new Date(expiresAt)
  return Number.isNaN(instant.getTime()) ? null : instant
}

/**
 * Whether a file's recorded expiry has passed and nothing has applied it yet:
 * the worker is behind, or deleting the file failed. Such a file is private.
 */
export function expiryPassed(uploadOptions: unknown): boolean {
  const expiresAt = openExpiry(uploadOptions)
  return expiresAt !== null && expiresAt.getTime() <= Date.now()
}

/** The recorded expiry, unless it was applied: its file may have been made public again. */
function openExpiry(uploadOptions: unknown): Date | null {
  const expiresAt = recordedExpiry(uploadOptions)
  if (!expiresAt) return null
  const { lastAppliedExpiryEvent } = uploadOptions as {
    lastAppliedExpiryEvent?: unknown
  }
  // 3.2.2 and earlier kept this from an earlier expiry when a new one was set.
  return lastAppliedExpiryEvent && expiresAt.getTime() <= Date.now()
    ? null
    : expiresAt
}

/** Whole seconds until a file expires, 0 once it has; null without an expiry. */
export function secondsToExpiry(uploadOptions: unknown): number | null {
  const expiresAt = openExpiry(uploadOptions)
  return (
    expiresAt &&
    Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000))
  )
}

/** "Expires in 3 days" for an expiry still ahead; null once it has passed. */
export function expiryNotice(expiresAt: Date, now = new Date()): string | null {
  const remaining = expiresAt.getTime() - now.getTime()
  if (remaining <= 0) return null
  if (remaining < 60_000) return 'Expires in less than a minute'
  return `Expires in ${formatDistanceStrict(expiresAt, now)}`
}

export function expiresSoon(expiresAt: Date, now = new Date()) {
  return expiresAt.getTime() - now.getTime() < 3 * 86_400_000
}
