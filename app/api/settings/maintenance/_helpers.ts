import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { sessionRoutes } from '@/lib/utils/route-helpers'

export const maintenanceRoutes = (
  subpath: string,
  mode: 'read' | 'run',
  message: string
) =>
  sessionRoutes(`/api/settings/maintenance${subpath}`, {
    permission:
      mode === 'run'
        ? ADMIN_PERMISSIONS.runMaintenance
        : ADMIN_PERMISSIONS.readMaintenance,
    refuseApiCredentials: true,
    fresh: mode === 'run',
    failure: { message },
  })
