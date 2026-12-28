import {
  ADMINISTRATOR_VIEWER,
  formatScanForViewer,
  getMaintenanceSnapshot,
} from '@/lib/maintenance/health'
import { runStorageIntegrityScan } from '@/lib/maintenance/scanner'
import { runExclusively } from '@/lib/maintenance/store'

import { maintenanceRoutes } from '../_helpers'

const api = maintenanceRoutes(
  '/api/settings/maintenance/scan',
  'run',
  'Storage integrity scan failed'
)

/** Runs a bounded, dry-run storage integrity scan across the active storage target. */
export const POST = api(async () => ({
  scan: formatScanForViewer(
    await runExclusively(runStorageIntegrityScan),
    ADMINISTRATOR_VIEWER
  ),
  snapshot: await getMaintenanceSnapshot(ADMINISTRATOR_VIEWER),
}))
