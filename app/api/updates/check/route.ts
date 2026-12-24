import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { checkForUpdates, getBuildInfo } from '@/lib/releases'

const api = routes('/api/updates/check', {
  failure: { message: 'Failed to check for updates' },
})

export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.readSettings)
  return checkForUpdates(getBuildInfo())
})
