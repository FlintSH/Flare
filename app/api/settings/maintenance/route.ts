import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import {
  type MaintenanceViewer,
  getMaintenanceSnapshot,
} from '@/lib/maintenance/health'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'

function maintenanceViewer(
  user: Parameters<typeof hasPermission>[0]
): MaintenanceViewer {
  return {
    canRun: hasPermission(user, 'administrator'),
    accounts: hasPermission(user, 'users.read'),
    files: hasPermission(user, 'content.read'),
  }
}

const api = routes('/api/settings/maintenance', {
  headers: { 'Cache-Control': 'private, no-store' },
  failure: { message: 'Could not load maintenance status' },
})

/** Live instance health, queue aggregates, hygiene counts, and last scan summary. */
export const GET = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.readMaintenance,
    { refuseApiCredentials: true }
  )
  return getMaintenanceSnapshot(maintenanceViewer(user))
})
