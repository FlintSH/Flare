import { getConfig } from '@/lib/config'

import { getMaintenanceSnapshot } from './health'
import { pick } from './store'

const PROBE_FIELDS = 'ok checkedAt writeMs readMs deleteMs totalMs'
const SCAN_FIELDS =
  'scannedAt durationMs provider truncated objectsScanned referencedObjects skippedRecentCount skippedSymlinks otherTargetFileCount unknownTargetFileCount suspectedUnmount suspectedRestore orphansTotalCount orphansTotalBytes missingCheckSkipped missingTotalCount tempArtifactsTotalCount tempArtifactsTotalBytes unrecognizedS3PrefixCount'

/**
 * Builds a strictly allowlisted, redacted diagnostic JSON bundle suitable for
 * GitHub issues or support requests. Contains zero secrets, credentials,
 * user emails/names, or private file paths.
 */
export async function buildRedactedDiagnostics() {
  const [snapshot, config] = await Promise.all([
    getMaintenanceSnapshot({ canRun: false, accounts: false, files: false }),
    getConfig(),
  ])

  const { general } = config.settings
  const { checks, database, disk, lastProbe, runtime } = snapshot.systems
  const { lastScan } = snapshot
  return {
    generatedAt: new Date().toISOString(),
    flare: {
      version: runtime.flareVersion,
      ...pick(runtime, 'commit nodeVersion uptimeSeconds auditRetentionDays'),
      memory: pick(runtime, 'rssBytes heapUsedBytes heapTotalBytes'),
      publicOriginConfigured: Boolean(runtime.publicOrigin),
    },
    features: {
      storageProvider: general.storage.provider,
      registrationsEnabled: general.registrations.enabled,
      oidcEnabled: general.oidc.enabled,
      mcpEnabled: general.mcp.enabled,
      ocrEnabled: general.ocr.enabled,
      visualSearchEnabled: general.visualSearch.enabled,
      quotasEnabled: general.storage.quotas.enabled,
    },
    checks: checks.map((check) => ({
      id: check.id,
      status: check.status,
      summary:
        check.id === 'public-origin'
          ? runtime.publicOrigin
            ? 'Configured'
            : 'Not configured'
          : check.id === 'storage'
            ? general.storage.provider
            : check.summary,
      latencyMs: check.latencyMs ?? null,
    })),
    database,
    disk,
    lastProbe: lastProbe ? pick(lastProbe, PROBE_FIELDS) : null,
    queues: snapshot.queues.map(
      ({ label: _label, workerKey: _workerKey, note: _note, ...q }) => q
    ),
    hygiene: snapshot.hygiene,
    lastScan: lastScan ? pick(lastScan, SCAN_FIELDS) : null,
  }
}
