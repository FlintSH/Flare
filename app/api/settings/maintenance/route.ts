import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { getMaintenanceSnapshot } from '@/lib/maintenance/health'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission, namesVisibleTo } from '@/lib/permissions/catalog'

const api = routes('/api/settings/maintenance', {
  failure: { message: 'Could not load maintenance status' },
})

/** Live instance health, queue aggregates, hygiene counts, and last scan summary. */
export const GET = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.readMaintenance,
    { refuseApiCredentials: true }
  )
  return getMaintenanceSnapshot({
    canRun: hasPermission(user, 'administrator'),
    ...namesVisibleTo(user),
  })
})
