import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { checkForUpdates, getBuildInfo } from '@/lib/releases'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/updates/check', {
  permission: ADMIN_PERMISSIONS.readSettings,
  failure: { message: 'Failed to check for updates' },
})

export const GET = api(() => checkForUpdates(getBuildInfo()))
