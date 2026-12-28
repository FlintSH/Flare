import { getMaintenanceSnapshot } from '@/lib/maintenance/health'
import { hasPermission, namesVisibleTo } from '@/lib/permissions/catalog'

import { maintenanceRoutes } from './_helpers'

const api = maintenanceRoutes(
  '/api/settings/maintenance',
  'read',
  'Could not load maintenance status'
)

/** Live instance health, queue aggregates, hygiene counts, and last scan summary. */
export const GET = api(({ user }) =>
  getMaintenanceSnapshot({
    canRun: hasPermission(user, 'administrator'),
    ...namesVisibleTo(user),
  })
)
