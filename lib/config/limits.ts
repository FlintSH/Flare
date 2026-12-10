import type { FlareConfig } from './index'

/** Saved size limits are in megabytes unless their unit is GB or TB. */
export function sizeLimitBytes(limit: { value: number; unit: string }) {
  const unit = limit.unit.toUpperCase()
  if (unit === 'TB') return limit.value * 1024 ** 4
  if (unit === 'GB') return limit.value * 1024 ** 3
  return limit.value * 1024 ** 2
}

/** The largest file anyone may upload, in bytes, or Infinity when unlimited. */
export function maxUploadBytes(config: FlareConfig) {
  const limit = config.settings.general.storage.maxUploadSize
  return limit.unlimited ? Infinity : sizeLimitBytes(limit)
}

/** Serializable form of {@link maxUploadBytes} for RSC/client props: null means unlimited. */
export function maxUploadLimitBytes(config: FlareConfig): number | null {
  const bytes = maxUploadBytes(config)
  return Number.isFinite(bytes) ? bytes : null
}

/** The storage allowance accounts get, in bytes, or null when quotas are off. */
export function defaultQuotaBytes(config: FlareConfig): number | null {
  const { quotas } = config.settings.general.storage
  return quotas.enabled ? sizeLimitBytes(quotas.default) : null
}
