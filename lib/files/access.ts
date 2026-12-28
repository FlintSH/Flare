import { hasPermission } from '@/lib/permissions/catalog'
import { verifyPassword } from '@/lib/security/password-hash'

import { expiryPassed } from './expiry-notice'
import {
  admitFilePasswordAttempt,
  clearFilePasswordFailures,
  filePasswordAttempt,
  filePasswordBlock,
  isVerifiedFilePassword,
  rememberVerifiedFilePassword,
  verifiedFilePasswordKey,
} from './password-attempts'

export type FileAccessInfo = {
  id: string
  visibility: 'PUBLIC' | 'PRIVATE'
  userId: string
  password: string | null
  /** Holds the file's expiry, which makes it private from that moment. */
  uploadOptions: unknown
}

export type SessionInfo = {
  user?: { id: string; permissions?: readonly string[] }
} | null

export type FileAccessAllowed = {
  allowed: true
  isOwner: boolean
  canModerate: boolean
}

export type FileAccessDenied = {
  allowed: false
  reason:
    | 'private'
    | 'password_required'
    | 'password_invalid'
    | 'password_rate_limited'
  status: 401 | 404 | 429
  /** Set when too many incorrect passwords paused new checks for this file. */
  retryAfterSeconds?: number
}

export type FileAccessResult = FileAccessAllowed | FileAccessDenied

export type FileAccessOptions = {
  /**
   * The client address for password attempt limits, from the request's
   * forwarded headers. Without one, only the file's own limit applies.
   */
  requester?: string | null
}

export async function checkFileAccess(
  file: FileAccessInfo,
  session: SessionInfo,
  providedPassword?: string | null,
  options: FileAccessOptions = {}
): Promise<FileAccessResult> {
  const isOwner =
    session?.user?.id === file.userId &&
    hasPermission(session?.user, 'files.read')
  const canModerate = hasPermission(session?.user, 'content.read')

  // Set on the file itself, so the cache headers of an answer to its owner
  // follow it too.
  if (expiryPassed(file.uploadOptions)) file.visibility = 'PRIVATE'

  if (file.visibility === 'PRIVATE' && !isOwner && !canModerate) {
    return { allowed: false, reason: 'private', status: 404 }
  }

  const storedHash = file.password
  if (storedHash && !isOwner && !canModerate) {
    if (!providedPassword) {
      return { allowed: false, reason: 'password_required', status: 401 }
    }

    const requester = options.requester || null
    const verifiedKey = await verifiedFilePasswordKey(
      file.id,
      storedHash,
      providedPassword,
      requester
    )
    const verified = isVerifiedFilePassword(verifiedKey)
    const limited = (retryAfterSeconds: number): FileAccessDenied => ({
      allowed: false,
      reason: 'password_rate_limited',
      status: 429,
      retryAfterSeconds,
    })
    if (verified && requester) {
      // An address that recently proved the password keeps access during a
      // pause, so other people's guessing cannot interrupt its playback. It
      // counts as a correct password, so that address starts counting again.
      clearFilePasswordFailures(file.id, requester)
    } else if (verified) {
      const block = filePasswordBlock(file.id, null)
      if (block) return limited(block.retryAfterSeconds)
    } else {
      // Everyone else is refused before comparing, revealing nothing.
      const admission = admitFilePasswordAttempt(
        file.id,
        requester,
        await filePasswordAttempt(file.id, storedHash, providedPassword)
      )
      if (!admission.admitted) return limited(admission.retryAfterSeconds)
      let isPasswordValid = false
      try {
        isPasswordValid = await admission.compare(() =>
          verifyPassword(providedPassword, storedHash)
        )
      } finally {
        admission.settle(isPasswordValid)
      }
      if (!isPasswordValid) {
        return { allowed: false, reason: 'password_invalid', status: 401 }
      }
      rememberVerifiedFilePassword(verifiedKey)
    }
  }

  return { allowed: true, isOwner, canModerate }
}

/** Whole minutes until a paused file accepts passwords again, for messages. */
export function retryAfterMinutes(access: FileAccessDenied) {
  return Math.max(1, Math.ceil((access.retryAfterSeconds ?? 60) / 60))
}
