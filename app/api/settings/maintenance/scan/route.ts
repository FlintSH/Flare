import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import {
  formatScanForViewer,
  getMaintenanceSnapshot,
} from '@/lib/maintenance/health'
import { runStorageIntegrityScan } from '@/lib/maintenance/scanner'
import { maintenanceScanRequestSchema } from '@/lib/maintenance/schema'
import { withMaintenanceLease } from '@/lib/maintenance/store'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/maintenance/scan', {
  headers: { 'Cache-Control': 'private, no-store' },
  failure: { message: 'Storage integrity scan failed' },
})

/** Runs a bounded, dry-run storage integrity scan across the active storage target. */
export const POST = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.runMaintenance,
    { refuseApiCredentials: true, fresh: true }
  )
  const parsed = await readJson(request, maintenanceScanRequestSchema)
  const viewer = { canRun: true, accounts: true, files: true }
  const actorName = user.name || user.email || user.id

  const scan = await withMaintenanceLease('scan', (lease) =>
    runStorageIntegrityScan({
      graceHours: parsed.graceHours,
      actorName,
      lease,
    })
  )

  return {
    scan: formatScanForViewer(scan, viewer),
    snapshot: await getMaintenanceSnapshot(viewer),
  }
})
