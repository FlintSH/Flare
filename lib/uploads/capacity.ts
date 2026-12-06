import type { FlareConfig } from '@/lib/config'
import { HttpError } from '@/lib/http/errors'
import {
  type AccountLimits,
  type LimitSource,
  type LimitSubject,
  accountLimits,
  limitSourceJson,
} from '@/lib/uploads/limits'
import { OVER_SIZE_LIMIT } from '@/lib/uploads/refusals'
import { mbToBytes } from '@/lib/utils/size'

/** An account's total storage allowance in bytes, or null when it has none. */
export function storageQuotaBytes(
  config: FlareConfig,
  access: LimitSubject
): number | null {
  return accountLimits(config, access).quotaBytes
}

/** What an account may still upload, in bytes. */
export interface UploadCapacity {
  /** The most one file may hold. */
  fileBytes: number
  /**
   * What the quota has left: Infinity without a quota, below zero when the
   * account already stores more than it allows.
   */
  quotaBytes: number
  /** Where each limit comes from, for refusals. */
  fileSource: LimitSource
  quotaSource: LimitSource
  /** The whole storage allowance in bytes, or null without one. */
  quotaTotalBytes: number | null
}

/**
 * What an account storing `usedMb` megabytes may still upload. Files are held
 * to the account's own upload size limit unless a kind of upload has its own.
 */
export function uploadCapacity(
  config: FlareConfig,
  access: LimitSubject,
  usedMb: number,
  { fileBytes }: { fileBytes?: number } = {}
): UploadCapacity {
  const limits: AccountLimits = accountLimits(config, access)
  return {
    fileBytes: fileBytes ?? limits.fileBytes,
    fileSource: limits.fileSource,
    quotaBytes:
      limits.quotaBytes === null
        ? Infinity
        : limits.quotaBytes - mbToBytes(usedMb),
    quotaSource: limits.quotaSource,
    quotaTotalBytes: limits.quotaBytes,
  }
}

/**
 * A 413 for an upload over a limit. The message stays the same for every
 * account, so clients that match it keep working; `code`, `limit` (bytes)
 * and `source` say which limit it was and where it comes from.
 */
export function overCapacity(
  limit: 'size' | 'quota',
  capacity?: Pick<
    UploadCapacity,
    'fileBytes' | 'fileSource' | 'quotaSource' | 'quotaTotalBytes'
  >
) {
  const size = limit === 'size'
  return new HttpError(
    413,
    size ? OVER_SIZE_LIMIT : 'This would exceed your storage quota.',
    {
      body: {
        code: size ? 'file_too_large' : 'storage_quota_exceeded',
        ...(capacity && {
          limit: size ? capacity.fileBytes : capacity.quotaTotalBytes,
          source: limitSourceJson(
            size ? capacity.fileSource : capacity.quotaSource
          ),
        }),
      },
    }
  )
}

/**
 * Refuses files that don't fit: any one larger than the size limit, or all of
 * them together more than the quota has left.
 */
export function assertFits(
  capacity: UploadCapacity,
  sizes: number | readonly number[]
) {
  const files = typeof sizes === 'number' ? [sizes] : sizes
  if (files.some((size) => size > capacity.fileBytes))
    throw overCapacity('size', capacity)
  if (files.reduce((total, size) => total + size, 0) > capacity.quotaBytes)
    throw overCapacity('quota', capacity)
}
