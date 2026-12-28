import { getConfig } from '@/lib/config'

import { getMaintenanceSnapshot } from './health'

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
      commit: runtime.commit,
      nodeVersion: runtime.nodeVersion,
      uptimeSeconds: runtime.uptimeSeconds,
      memory: {
        rssBytes: runtime.rssBytes,
        heapUsedBytes: runtime.heapUsedBytes,
        heapTotalBytes: runtime.heapTotalBytes,
      },
      publicOriginConfigured: Boolean(runtime.publicOrigin),
      auditRetentionDays: runtime.auditRetentionDays,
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
    database: {
      latencyMs: database.latencyMs,
      version: database.version,
      sizeBytes: database.sizeBytes,
      largestTables: database.largestTables,
    },
    disk,
    lastProbe: lastProbe
      ? {
          ok: lastProbe.ok,
          checkedAt: lastProbe.checkedAt,
          writeMs: lastProbe.writeMs,
          readMs: lastProbe.readMs,
          deleteMs: lastProbe.deleteMs,
          totalMs: lastProbe.totalMs,
        }
      : null,
    queues: snapshot.queues.map(
      ({ label: _label, workerKey: _workerKey, note: _note, ...q }) => q
    ),
    hygiene: snapshot.hygiene,
    lastScan: lastScan
      ? {
          scannedAt: lastScan.scannedAt,
          durationMs: lastScan.durationMs,
          provider: lastScan.provider,
          truncated: lastScan.truncated,
          objectsScanned: lastScan.objectsScanned,
          referencedObjects: lastScan.referencedObjects,
          skippedRecentCount: lastScan.skippedRecentCount,
          skippedSymlinks: lastScan.skippedSymlinks,
          otherTargetFileCount: lastScan.otherTargetFileCount,
          unknownTargetFileCount: lastScan.unknownTargetFileCount,
          suspectedUnmount: lastScan.suspectedUnmount,
          suspectedRestore: lastScan.suspectedRestore,
          orphansTotalCount: lastScan.orphansTotalCount,
          orphansTotalBytes: lastScan.orphansTotalBytes,
          missingCheckSkipped: lastScan.missingCheckSkipped,
          missingTotalCount: lastScan.missingTotalCount,
          tempArtifactsTotalCount: lastScan.tempArtifactsTotalCount,
          tempArtifactsTotalBytes: lastScan.tempArtifactsTotalBytes,
          unrecognizedS3PrefixCount: lastScan.unrecognizedS3PrefixCount,
        }
      : null,
  }
}
