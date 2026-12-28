import { type Words, auditedModels } from './models'

// Metadata is an allowlist, including at each nested level. New integrations
// must deliberately choose a safe field; raw payloads and errors never pass.
const detailGroups = [
  'before beforeObserved after changedFields count operation reason roleIds settingsKeys tagName',
  'model name fileId folderId ownerId size bytes expiresAt attempts provider durationMs tokenId truncated eventId confidence textLength',
  'authMethod includesCurrent ipAddress userAgent expiryAction eventType retry accountId accountName retentionDays cutoff complete',
  'scanId objectsScanned orphansTotalCount orphansTotalBytes missingTotalCount unknownTargetFileCount tempArtifactsTotalCount quotaDriftCount suspectedUnmount suspectedRestore',
  'ok writeMs readMs deleteMs totalMs requested deleted cleaned removed updated dismissed cleared affected skipped failed reclaimedBytes totalDeltaMb total queue mode worker files',
] as const
/** Naming another detail in an event doesn't compile, because it would be dropped. */
export type AuditDetails = Partial<
  Record<Words<(typeof detailGroups)[number]>, unknown>
>
const keys = new Set<string>([
  ...Object.values(auditedModels).flatMap((model) => model?.fields ?? []),
  ...detailGroups.flatMap((group) => group.split(' ')),
])
const safeField = /^[a-zA-Z][a-zA-Z0-9_.]{0,99}$/
const isScalar = (value: unknown): value is number | boolean =>
  typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value))

export function auditText(value: unknown, limit = 300): string | undefined {
  if (typeof value !== 'string') return undefined
  // Cutting can leave half an emoji, which PostgreSQL refuses.
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, limit)
    .toWellFormed()
}

export function sanitizeAuditDetails(
  value: unknown,
  depth = 0
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 4)
    return {}
  const output: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value).slice(0, 100)) {
    if (!keys.has(key)) continue
    if (field === null || isScalar(field)) output[key] = field
    else if (field instanceof Date) {
      if (Number.isFinite(field.getTime())) output[key] = field.toISOString()
    } else if (typeof field === 'string') output[key] = auditText(field)
    else if (Array.isArray(field)) {
      output[key] = field
        .slice(0, 100)
        .flatMap<string | number | boolean>((item) => {
          if (typeof item === 'string')
            return (key === 'changedFields' || key === 'settingsKeys') &&
              !safeField.test(item)
              ? []
              : [auditText(item)!]
          return isScalar(item) ? [item] : []
        })
    } else if (typeof field === 'object')
      output[key] = sanitizeAuditDetails(field, depth + 1)
  }
  return output
}
