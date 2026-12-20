import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { runMaintenanceAction } from '@/lib/maintenance/actions'
import { maintenanceActionSchema } from '@/lib/maintenance/schema'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/maintenance/actions', {
  headers: { 'Cache-Control': 'private, no-store' },
  failure: { message: 'Maintenance action failed' },
})

/** Executes a single validated, audited maintenance repair or cleanup action. */
export const POST = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.runMaintenance,
    { refuseApiCredentials: true, fresh: true }
  )
  const input = await readJson(request, maintenanceActionSchema)
  const actorName = user.name || user.email || user.id
  return runMaintenanceAction(input, actorName, {
    canRun: true,
    accounts: true,
    files: true,
  })
})
