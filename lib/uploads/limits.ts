import type { FlareConfig } from '@/lib/config'
import { maxUploadBytes, sizeLimitBytes } from '@/lib/config/limits'
import {
  type PermissionSubject,
  type RoleSummary,
  hasPermission,
} from '@/lib/permissions/catalog'
import { isEveryoneRole } from '@/lib/permissions/policy'
import { formatBytes, mbToBytes } from '@/lib/utils/size'

type LimitRole = Pick<
  RoleSummary,
  | 'name'
  | 'systemKey'
  | 'position'
  | 'maxUploadMb'
  | 'storageQuotaMb'
  | 'unlimitedStorage'
>

/** An account as limits are resolved for it: its permissions and roles. */
export interface LimitSubject extends PermissionSubject {
  roles?: readonly LimitRole[]
}

/**
 * Where a limit comes from: the instance's maximum upload size, the Everyone
 * role, one of the account's own roles, or a permission that lifts the
 * storage limit.
 */
export type LimitSource =
  | { kind: 'instance' }
  | { kind: 'everyone' }
  | { kind: 'role'; name: string }
  | { kind: 'exempt' }

export interface AccountLimits {
  /** The largest file the account may upload, in bytes. */
  fileBytes: number
  fileSource: LimitSource
  /** The account's storage allowance in bytes, or null for none. */
  quotaBytes: number | null
  quotaSource: LimitSource
}

/**
 * The most generous of the roles that set a value, highest role first among
 * equals, so the role named as the source is the one an admin looks for.
 */
function mostGenerous(
  roles: readonly LimitRole[],
  value: (role: LimitRole) => number | null
): { bytes: number; role: LimitRole } | null {
  let best: { bytes: number; role: LimitRole } | null = null
  for (const role of [...roles].sort((a, b) => b.position - a.position)) {
    const bytes = value(role)
    if (bytes !== null && (!best || bytes > best.bytes)) best = { bytes, role }
  }
  return best
}

/**
 * An account's upload limits. Everyone's apply unless another of the
 * account's roles sets its own; when several do, the most generous wins. No
 * file may be larger than the instance's maximum upload size, whatever a
 * role allows. Administrators and accounts that may bypass the quota have no
 * storage limit.
 */
export function accountLimits(
  config: FlareConfig,
  subject: LimitSubject
): AccountLimits {
  const { storage } = config.settings.general
  const roles = (subject.roles ?? []).filter((role) => !isEveryoneRole(role))
  const cap = maxUploadBytes(config)

  const roleFile = mostGenerous(roles, (role) =>
    role.maxUploadMb === null ? null : mbToBytes(role.maxUploadMb)
  )
  const everyoneFile = storage.everyoneUploadSize
    ? sizeLimitBytes(storage.everyoneUploadSize)
    : null
  const [wanted, wantedSource]: [number, LimitSource] = roleFile
    ? [roleFile.bytes, { kind: 'role', name: roleFile.role.name }]
    : everyoneFile !== null
      ? [everyoneFile, { kind: 'everyone' }]
      : [cap, { kind: 'instance' }]
  const [fileBytes, fileSource]: [number, LimitSource] =
    wanted > cap ? [cap, { kind: 'instance' }] : [wanted, wantedSource]

  if (hasPermission(subject, 'quotas.bypass'))
    return {
      fileBytes,
      fileSource,
      quotaBytes: null,
      quotaSource: { kind: 'exempt' },
    }
  const unlimited = [...roles]
    .sort((a, b) => b.position - a.position)
    .find((role) => role.unlimitedStorage)
  if (unlimited)
    return {
      fileBytes,
      fileSource,
      quotaBytes: null,
      quotaSource: { kind: 'role', name: unlimited.name },
    }
  const roleQuota = mostGenerous(roles, (role) =>
    role.storageQuotaMb === null ? null : mbToBytes(role.storageQuotaMb)
  )
  if (roleQuota)
    return {
      fileBytes,
      fileSource,
      quotaBytes: roleQuota.bytes,
      quotaSource: { kind: 'role', name: roleQuota.role.name },
    }
  return {
    fileBytes,
    fileSource,
    quotaBytes: storage.quotas.enabled
      ? sizeLimitBytes(storage.quotas.default)
      : null,
    quotaSource: { kind: 'everyone' },
  }
}

/** The source of a limit in words, as the uploader and account page show it. */
export function limitSourceLabel(source: LimitSource): string {
  switch (source.kind) {
    case 'instance':
      return 'the instance’s maximum upload size'
    case 'everyone':
      return 'Everyone'
    case 'role':
      return source.name
    case 'exempt':
      return 'your permissions'
  }
}

/** The machine-readable form of a source, as refusals and APIs report it. */
export function limitSourceJson(source: LimitSource) {
  return source.kind === 'role'
    ? { kind: source.kind, role: source.name }
    : { kind: source.kind }
}

/** Who a limit comes from, as the Storage card names it, if anyone. */
function sourceName(source: LimitSource): string | null {
  switch (source.kind) {
    case 'role':
      return source.name
    case 'everyone':
      return 'Everyone'
    case 'instance':
      return 'instance maximum'
    case 'exempt':
      return null
  }
}

/**
 * An account's limits in one line, as its Storage card shows them. One
 * source for both reads "From Trusted: files up to 500 MB · 20 GB of
 * storage"; different sources follow each value, as in "Files up to 100 MB
 * (instance maximum) · no storage limit (from Trusted)".
 */
export function describeLimits(limits: AccountLimits): string {
  const fileSource = sourceName(limits.fileSource)
  const quotaSource = sourceName(limits.quotaSource)
  const size = formatBytes(limits.fileBytes)
  const storage =
    limits.quotaBytes === null
      ? 'no storage limit'
      : `${formatBytes(limits.quotaBytes)} of storage`
  if (fileSource && fileSource === quotaSource)
    return `From ${fileSource}: files up to ${size} · ${storage}`
  const fileTag =
    fileSource === null
      ? ''
      : limits.fileSource.kind === 'instance'
        ? ` (${fileSource})`
        : ` (from ${fileSource})`
  const storageTag = quotaSource === null ? '' : ` (from ${quotaSource})`
  return `Files up to ${size}${fileTag} · ${storage}${storageTag}`
}
