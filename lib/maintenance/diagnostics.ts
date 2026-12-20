import { getConfig } from '@/lib/config'

import { getMaintenanceSnapshot } from './health'

/**
 * Builds a strictly allowlisted, redacted diagnostic JSON bundle suitable for
 * GitHub issues or support requests. Contains zero secrets, credentials,
 * user emails/names, or private file paths.
 */
export async function buildRedactedDiagnostics() {
  const [snapshot, config] = await Promise.all([
    getMaintenanceSnapshot({
      canRun: false,
      accounts: false,
      files: false,
    }),
    getConfig(),
  ])

  const general = config.settings.general
  return {
    generatedAt: new Date().toISOString(),
    flare: {
      version: snapshot.systems.runtime.flareVersion,
      commit: snapshot.systems.runtime.commit,
      nodeVersion: snapshot.systems.runtime.nodeVersion,
      uptimeSeconds: snapshot.systems.runtime.uptimeSeconds,
      memory: {
        rssBytes: snapshot.systems.runtime.rssBytes,
        heapUsedBytes: snapshot.systems.runtime.heapUsedBytes,
        heapTotalBytes: snapshot.systems.runtime.heapTotalBytes,
      },
      publicOriginConfigured: Boolean(snapshot.systems.runtime.publicOrigin),
      auditRetentionDays: snapshot.systems.runtime.auditRetentionDays,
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
    checks: snapshot.systems.checks.map((check) => ({
      id: check.id,
      status: check.status,
      summary:
        check.id === 'public-origin'
          ? snapshot.systems.runtime.publicOrigin
            ? 'Configured'
            : 'Not configured'
          : check.id === 'storage'
            ? general.storage.provider
            : check.summary,
      latencyMs: check.latencyMs ?? null,
    })),
    database: {
      connected: snapshot.systems.database.connected,
      latencyMs: snapshot.systems.database.latencyMs,
      version: snapshot.systems.database.version,
      sizeBytes: snapshot.systems.database.sizeBytes,
      largestTables: snapshot.systems.database.largestTables,
    },
    disk: snapshot.systems.disk,
    lastProbe: snapshot.systems.lastProbe
      ? {
          ok: snapshot.systems.lastProbe.ok,
          checkedAt: snapshot.systems.lastProbe.checkedAt,
          writeMs: snapshot.systems.lastProbe.writeMs,
          readMs: snapshot.systems.lastProbe.readMs,
          deleteMs: snapshot.systems.lastProbe.deleteMs,
          totalMs: snapshot.systems.lastProbe.totalMs,
        }
      : null,
    queues: snapshot.queues.map((q) => ({
      id: q.id,
      pending: q.pending,
      processing: q.processing,
      failed: q.failed,
      blocked: q.blocked,
      oldestPendingAt: q.oldestPendingAt,
      workerRegistered: q.workerRegistered,
      workerRunning: q.workerRunning,
      lastRunAt: q.lastRunAt,
      lastSucceededAt: q.lastSucceededAt,
      lastFailedAt: q.lastFailedAt,
    })),
    hygiene: snapshot.hygiene,
    lastScan: snapshot.lastScan
      ? {
          scannedAt: snapshot.lastScan.scannedAt,
          durationMs: snapshot.lastScan.durationMs,
          provider: snapshot.lastScan.provider,
          graceHours: snapshot.lastScan.graceHours,
          truncated: snapshot.lastScan.truncated,
          objectsScanned: snapshot.lastScan.objectsScanned,
          referencedObjects: snapshot.lastScan.referencedObjects,
          skippedRecentCount: snapshot.lastScan.skippedRecentCount,
          skippedSymlinks: snapshot.lastScan.skippedSymlinks,
          otherTargetFileCount: snapshot.lastScan.otherTargetFileCount,
          unknownTargetFileCount: snapshot.lastScan.unknownTargetFileCount,
          suspectedUnmount: snapshot.lastScan.suspectedUnmount,
          suspectedRestore: snapshot.lastScan.suspectedRestore,
          orphansTotalCount: snapshot.lastScan.orphansTotalCount,
          orphansTotalBytes: snapshot.lastScan.orphansTotalBytes,
          missingCheckSkipped: snapshot.lastScan.missingCheckSkipped,
          missingTotalCount: snapshot.lastScan.missingTotalCount,
          tempArtifactsTotalCount: snapshot.lastScan.tempArtifactsTotalCount,
          tempArtifactsTotalBytes: snapshot.lastScan.tempArtifactsTotalBytes,
          quotaDriftCount: snapshot.lastScan.quotaDriftCount,
          unrecognizedS3PrefixCount:
            snapshot.lastScan.unrecognizedS3PrefixCount,
        }
      : null,
  }
}
