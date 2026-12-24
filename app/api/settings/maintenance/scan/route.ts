import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import {
  ADMINISTRATOR_VIEWER,
  formatScanForViewer,
  getMaintenanceSnapshot,
} from '@/lib/maintenance/health'
import { runStorageIntegrityScan } from '@/lib/maintenance/scanner'
import { runExclusively } from '@/lib/maintenance/store'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/maintenance/scan', {
  failure: { message: 'Storage integrity scan failed' },
})

/** Runs a bounded, dry-run storage integrity scan across the active storage target. */
export const POST = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.runMaintenance, {
    refuseApiCredentials: true,
    fresh: true,
  })
  const scan = await runExclusively(runStorageIntegrityScan)
  return {
    scan: formatScanForViewer(scan, ADMINISTRATOR_VIEWER),
    snapshot: await getMaintenanceSnapshot(ADMINISTRATOR_VIEWER),
  }
})
